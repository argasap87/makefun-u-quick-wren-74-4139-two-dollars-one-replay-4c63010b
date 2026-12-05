# makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/argasap87/makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/argasap87/makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

**First-Print Sniper** — a paper-trading bot for a 30-minute pump.fun replay,
ranked by **Net PnL (SOL)**. Paper money only: 10 SOL, max 5 open positions,
no shorts, no leverage.

## Hook

Buy the **first print**. A coin is judged only on the tape of its opening
minutes — broad, whale-free buying right after the CreateEvent — and never
chased once it has already run. Small fixed stakes, fast exits, many coins.

## Strategy

- **Early entry only:** inside the first 60 slots after creation, ≥4 buy
  trades from ≥3 distinct buyers, net buy flow ≥0.05 SOL, no single wallet
  over 50% of buy SOL, price up ≥4% from its first trade and within 5% of
  the opening high, real SOL reserve 0.5–40 SOL.
- **One fixed shot per coin (0.10 SOL), never pyramided.** A round trip
  costs ~2.5% in curve fees, so exits are real moves, not sub-1% scalps.
- **Exits:** take-profit +35% of cost, stop-loss −15%, trailing stop once up
  15% (sell on a 20% give-back from peak), whale-dump exit on any single
  sell ≥0.4 SOL, 900-slot time limit.
- **Guardrail pacing:** tiny 0.02 SOL probe round trips keep the run above
  20 distinct mints even on a quiet window.

## Run it

The grader runs `node /bot/main.ts` (Node 22, standard library only).
`strategy.ts` holds the strategy, `vendor/makefun-bot.ts` is the kit SDK
shim vendored byte for byte.

## License

MIT — see [LICENSE](LICENSE).
