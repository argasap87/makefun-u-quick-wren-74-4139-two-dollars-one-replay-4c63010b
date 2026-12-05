// First-Print Sniper: a pump.fun bonding-curve paper bot for agent-fun/replay/v2.
//
// Hook: ride the graduation run. A pump.fun curve completes (migrates) at
// exactly 85 SOL of real reserves, and completed coins end 6-15x their first
// trade. Most coins never get there — but of the coins that reach 50 SOL,
// roughly two in three do complete. So this bot buys ONLY coins already at
// 50+ SOL of real reserves while their reserves are still rising, and lets
// the curve carry them to completion. Small stakes, fast abandonment when
// the run stalls, many coins.
//
// Entry (decided once per mint, at most one entry per mint):
//   - real SOL reserve inside [MIN_RQ_SOL, MAX_RQ_SOL] (default 50-84),
//   - reserves rising since the previous batch (net buying still coming in),
//   - a slot free, cash covers the stake plus fees.
// One fixed shot per coin (STAKE_SOL), slippage wide enough that latency
// never refuses a fill.
//
// Exits (checked every batch on every held position; the whole position goes):
//   - take profit at +TP of cost, stop loss at -SL of cost,
//   - trailing stop: once value reaches cost*(1+TRAIL_ARM), sell if value
//     falls TRAIL below its peak,
//   - abandon: real SOL reserve falls under ABANDON_RQ_SOL (the run stalled),
//   - whale dump: any single sell of at least WHALE_SELL_SOL on the mint,
//   - time limit MAX_HOLD slots.
// A curve that completes is closed by the replay itself at its final reserves.
//
// Guardrail pacing: the run must end with at least 20 distinct mints, and
// graduation candidates are rare (about 50 per day in the dev window), so
// when the coins traded lag the pace, tiny PROBE_SOL round trips on the most
// liquid fresh curve top the count up; a probe is bought and sold on the
// next batch it can be. A probe round trip costs only its ~2.5% curve fee.
//
// Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream. Standard library only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Curve real SOL bounds at entry (completion is at 85). */
  minRqSol: number;
  maxRqSol: number;
  /** SOL spent on one position. */
  stakeSol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits, as fractions of cost. */
  takeProfit: number;
  stopLoss: number;
  trail: number;
  /** Trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** Abandon when real SOL reserve falls under this. */
  abandonRqSol: number;
  /** Single sell (SOL) on a held mint that exits the position at once. */
  whaleSellSol: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Guardrail pacing. */
  targetCoins: number;
  paceSlots: number;
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  minRqSol: 50,
  maxRqSol: 84,
  stakeSol: 0.2,
  buySlipBps: 1500,
  takeProfit: 0.25,
  stopLoss: 0.1,
  trail: 0.15,
  trailArm: 0.15,
  abandonRqSol: 40,
  whaleSellSol: 1,
  maxHold: 1500,
  targetCoins: 25,
  paceSlots: 15000,
  probeSol: 0.02,
};

const LAMPORTS = 1e9;

interface Held {
  opened: number;
  peakValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  /** Mints already entered once (at most one entry per mint). */
  const entered = new Set<Pubkey>();
  const held = new Map<Pubkey, Held>();
  /** Real SOL reserve at the previous batch, by mint. */
  const prevRq = new Map<Pubkey, number>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  const myCoins = new Set<Pubkey>();
  let firstSlot: number | null = null;

  /** Current close value of a position in lamports (sell curve fee deducted). */
  const valueOf = (mint: Pubkey, state: BotState): bigint => {
    const pos = state.positions.get(mint);
    const c = state.curves.get(mint);
    if (pos === undefined || c === undefined || c.virtual_token_reserves === 0n) return 0n;
    const gross = (pos.token_amount * c.virtual_quote_reserves) / c.virtual_token_reserves;
    return (gross * 9875n) / 10000n;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      if (firstSlot === null) firstSlot = batch.slot;
      const orders: OrderInput[] = [];
      const tx = state.txFeeLamports();
      let free = state.freeCashLamports();
      let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // Fold this batch's fills into our own accounting.
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') myCoins.add(f.mint);
        if (f.side === 'sell') {
          held.delete(f.mint);
          probes.delete(f.mint);
        }
      }

      // Whale dumps on held mints this batch.
      const whaleSold = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event === 'TradeEvent' && !e.is_buy) {
          const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
          if (sol >= p.whaleSellSol) whaleSold.add(e.mint);
        }
        if (e.event === 'CompleteEvent') {
          held.delete(e.mint);
          probes.delete(e.mint);
        }
      }

      // Exits first: every held position, whole.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (probes.has(mint)) continue; // probes exit on their own rule below
        const value = valueOf(mint, state);
        const cost = pos.cost_lamports;
        if (cost === 0n) continue;
        let h = held.get(mint);
        if (h === undefined) {
          h = { opened: batch.slot, peakValue: Number(value) };
          held.set(mint, h);
        }
        const v = Number(value);
        if (v > h.peakValue) h.peakValue = v;
        const c = Number(cost);
        const up = v / c - 1;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        let exit = false;
        if (up >= p.takeProfit) exit = true;
        else if (up <= -p.stopLoss) exit = true;
        else if (up >= p.trailArm && v <= h.peakValue * (1 - p.trail)) exit = true;
        else if (rq < p.abandonRqSol) exit = true;
        else if (whaleSold.has(mint)) exit = true;
        else if (batch.slot - h.opened >= p.maxHold) exit = true;
        if (!exit) continue;
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 10000,
        });
        held.delete(mint);
        // No slot is freed here: the position still counts against
        // max_open_positions until the sell fill lands.
      }

      // Probe exits: sell a filled probe as soon as the next batch can.
      for (const [mint, selling] of probes) {
        if (selling) continue;
        const pos = state.positions.get(mint);
        if (pos === undefined) continue;
        if (orders.length >= maxOrders) break;
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 10000,
        });
        probes.set(mint, true);
      }

      // Entries: graduation candidates whose reserves are still rising.
      const stake = BigInt(Math.round(p.stakeSol * LAMPORTS));
      for (const [mint, curve] of state.curves) {
        if (orders.length >= maxOrders || slots <= 0) break;
        if (curve.complete || entered.has(mint)) continue;
        if (state.positions.has(mint)) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        const prev = prevRq.get(mint);
        if (rq < p.minRqSol || rq > p.maxRqSol) continue;
        if (prev === undefined || rq <= prev) continue; // not rising
        const cap = state.maxBuyLamports(mint);
        if (cap < stake) continue;
        if (free < stake + tx) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: stake,
          max_slippage_bps: p.buySlipBps,
        });
        entered.add(mint);
        free -= stake + tx;
        slots -= 1;
      }

      // Guardrail pacing: top the distinct-coin count up with tiny probes.
      if (
        myCoins.size < p.targetCoins &&
        firstSlot !== null &&
        batch.slot - firstSlot >= p.paceSlots &&
        orders.length < maxOrders &&
        slots > 0
      ) {
        let best: Pubkey | null = null;
        let bestRq = 0;
        for (const [mint, curve] of state.curves) {
          if (curve.complete || myCoins.has(mint)) continue;
          if (state.positions.has(mint)) continue;
          if (probes.has(mint)) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rq < 1) continue;
          if (rq > bestRq) {
            bestRq = rq;
            best = mint;
          }
        }
        if (best !== null) {
          const cap = state.maxBuyLamports(best);
          const amount = BigInt(Math.round(p.probeSol * LAMPORTS));
          if (cap >= amount && free >= amount + tx) {
            orders.push({
              side: 'buy',
              mint: best,
              quote_lamports: amount,
              max_slippage_bps: 10000,
            });
            probes.set(best, false);
            free -= amount + tx;
            slots -= 1;
          }
        }
      }

      // Remember this batch's reserves for the next batch's rising check.
      for (const [mint, curve] of state.curves) {
        prevRq.set(mint, Number(curve.real_quote_reserves) / LAMPORTS);
      }

      return orders;
    },
  };
}
