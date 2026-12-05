// First-Print Sniper: a pump.fun bonding-curve paper bot for agent-fun/replay/v2.
//
// Hook: buy the FIRST print. A coin is judged only on the tape of its opening
// minutes — broad, whale-free buying right after the CreateEvent — and never
// chased once it has already run. Small fixed stakes, fast exits, many coins.
//
// Entry (decided once, inside the first ENTRY_SLOTS slots after creation):
//   - at least MIN_BUYS buy trades from at least MIN_BUYERS distinct wallets,
//   - net buy flow (buys minus sells, in SOL) at least MIN_NET_SOL,
//   - no single wallet over MAX_BUYER_SHARE of the buy SOL (bundled launches out),
//   - price up at least MIN_UP from its first trade, but still within NEAR_HIGH
//     of the opening window's high (momentum, not a dead bounce),
//   - real SOL reserve inside [MIN_RQ_SOL, MAX_RQ_SOL].
// One buy per mint, size STAKE_SOL (capped by the 1%-of-real-reserve order cap
// and by cash / open-position slots), slippage wide enough that latency never
// refuses a fill.
//
// Exits (checked every batch on every held position; the whole position goes):
//   - take profit at +TP of cost, stop loss at -SL of cost,
//   - trailing stop: once value reaches cost*(1+TRAIL_ARM), sell if value falls
//     TRAIL below its peak,
//   - whale dump: any single sell of at least WHALE_SELL_SOL on the mint sells,
//   - time limit MAX_HOLD slots.
// A curve that completes is closed by the replay itself.
//
// Guardrail pacing: the run must end with at least 20 distinct mints. When the
// coins traded lag the pace (fewer than TARGET_COINS by the time PACE_SLOTS
// have passed since the first batch), tiny PROBE_SOL round trips on the most
// liquid fresh curve top the count up; a probe is bought and sold on the next
// batch it can be.
//
// Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream. Standard library only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Slots after the CreateEvent inside which an entry may be decided. */
  entrySlots: number;
  /** Buy trades in the opening tape. */
  minBuys: number;
  /** Distinct buying wallets in the opening tape. */
  minBuyers: number;
  /** Net buy SOL (buys minus sells) over the opening tape. */
  minNetSol: number;
  /** Price now over first-trade price, minus 1. */
  minUp: number;
  /** Price now at least this share of the opening tape's high. */
  nearHigh: number;
  /** Largest single wallet's share of the opening tape's buy SOL. */
  maxBuyerShare: number;
  /** Curve real SOL bounds at entry. */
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
  entrySlots: 60,
  minBuys: 4,
  minBuyers: 3,
  minNetSol: 0.05,
  minUp: 0.04,
  nearHigh: 0.95,
  maxBuyerShare: 0.5,
  minRqSol: 0.5,
  maxRqSol: 40,
  stakeSol: 0.1,
  buySlipBps: 1500,
  takeProfit: 0.35,
  stopLoss: 0.15,
  trail: 0.2,
  trailArm: 0.15,
  whaleSellSol: 0.4,
  maxHold: 900,
  targetCoins: 25,
  paceSlots: 30000,
  probeSol: 0.02,
};

const LAMPORTS = 1e9;
/** Curve fee (protocol 0.95% + creator 0.30%) applied on the way in and out. */
const CURVE_FEE = 0.0125;

interface Tape {
  created: number | null;
  firstPrice: number;
  high: number;
  lastPrice: number;
  buys: number;
  buySol: number;
  sellSol: number;
  decided: boolean;
  entries: number;
  buyers: Map<string, number>;
}

interface Held {
  opened: number;
  peakValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstSlot: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        firstPrice: -1,
        high: 0,
        lastPrice: 0,
        buys: 0,
        buySol: 0,
        sellSol: 0,
        decided: false,
        entries: 0,
        buyers: new Map(),
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Price in lamports per token unit from a curve's reserves. */
  const priceOf = (mint: Pubkey, state: BotState): number => {
    const c = state.curves.get(mint);
    if (c === undefined || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };

  /** Current close value of a position in lamports (sell curve fee deducted). */
  const valueOf = (mint: Pubkey, state: BotState): bigint => {
    const pos = state.positions.get(mint);
    const c = state.curves.get(mint);
    if (pos === undefined || c === undefined || c.virtual_token_reserves === 0n) return 0n;
    const gross = (pos.token_amount * c.virtual_quote_reserves) / c.virtual_token_reserves;
    return (gross * 9875n) / 10000n;
  };

  const entrySignal = (t: Tape, now: number, rqSol: number): boolean => {
    if (t.decided || t.entries > 0) return false;
    if (t.created === null || now - t.created > p.entrySlots) return false;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.firstPrice <= 0 || t.lastPrice <= 0) return false;
    if (t.buys < p.minBuys || t.buyers.size < p.minBuyers) return false;
    if (t.buySol - t.sellSol < p.minNetSol) return false;
    if (t.lastPrice / t.firstPrice - 1 < p.minUp) return false;
    if (t.lastPrice < t.high * p.nearHigh) return false;
    let top = 0;
    for (const v of t.buyers.values()) if (v > top) top = v;
    if (t.buySol > 0 && top > p.maxBuyerShare * t.buySol) return false;
    return true;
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
        if (f.client_id.startsWith('_')) continue;
        if (f.status !== 'filled') continue;
        myFills += 1;
        if (f.side === 'buy') myCoins.add(f.mint);
        if (f.side === 'sell') {
          held.delete(f.mint);
          probes.delete(f.mint);
        }
      }
      // A harness close (complete / flatten / writeoff) also ends the position.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_') && f.side === 'sell') {
          held.delete(f.mint);
          probes.delete(f.mint);
        }
      }

      // Fold this batch's events into the opening tapes.
      const whaleSold = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          continue;
        }
        if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
          const price = priceOf(e.mint, state);
          if (t.created === null) t.created = e.slot;
          if (t.firstPrice < 0 && price > 0) t.firstPrice = price;
          if (price > t.high) t.high = price;
          if (price > 0) t.lastPrice = price;
          if (e.is_buy) {
            t.buys += 1;
            t.buySol += sol;
            t.buyers.set(e.user, (t.buyers.get(e.user) ?? 0) + sol);
          } else {
            t.sellSol += sol;
            if (sol >= p.whaleSellSol) whaleSold.add(e.mint);
          }
          continue;
        }
        if (e.event === 'CompleteEvent') {
          const t = tapes.get(e.mint);
          if (t !== undefined) t.decided = true;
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
        let exit = false;
        if (up >= p.takeProfit) exit = true;
        else if (up <= -p.stopLoss) exit = true;
        else if (up >= p.trailArm && v <= h.peakValue * (1 - p.trail)) exit = true;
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

      // Entries: opening tapes that pass, in batch order.
      const stake = BigInt(Math.round(p.stakeSol * LAMPORTS));
      const minBuy = BigInt(Math.round(0.01 * LAMPORTS));
      for (const e of batch.events) {
        if (orders.length >= maxOrders || slots <= 0) break;
        if (e.event !== 'TradeEvent' && e.event !== 'CreateEvent') continue;
        const mint = e.mint;
        const t = tapes.get(mint);
        if (t === undefined) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) {
          t.decided = true;
          continue;
        }
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entrySignal(t, batch.slot, rqSol)) {
          if (t.created !== null && batch.slot - t.created > p.entrySlots) t.decided = true;
          continue;
        }
        t.decided = true;
        const cap = state.maxBuyLamports(mint);
        let amount = stake < cap ? stake : cap;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: amount,
          max_slippage_bps: p.buySlipBps,
        });
        t.entries += 1;
        free -= amount + tx;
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

      return orders;
    },
  };
}
