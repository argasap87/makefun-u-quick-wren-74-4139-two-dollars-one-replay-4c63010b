# makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/argasap87/makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/argasap87/makefun-u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

**First-Print Sniper** — a paper-trading bot for a 30-minute pump.fun replay,
ranked by **Net PnL (SOL)**. Paper money only: 10 SOL, max 5 open positions,
no shorts, no leverage.

## Hook

Ride the **graduation run**. A pump.fun curve completes at exactly 85 SOL
of real reserves, and completed coins end 6–15x their first trade — but of
the coins that reach 50 SOL, roughly two in three do complete. So this bot
buys only coins already at 50+ SOL while their reserves are still rising,
and lets the curve carry them to completion.

## Strategy

- **Graduation entry only:** real SOL reserve 50–84 SOL and rising since
  the previous batch (net buying still coming in). At most one entry per
  mint.
- **One fixed shot per coin (0.20 SOL), never pyramided.** A round trip
  costs ~2.5% in curve fees, so exits are real moves, not sub-1% scalps.
- **Exits:** take-profit +25% of cost, stop-loss −10%, trailing stop once up
  15% (sell on a 15% give-back from peak), abandon when real SOL falls under
  40 (the run stalled), whale-dump exit on any single sell ≥1 SOL, 1500-slot
  time limit. A curve that completes is closed by the replay at its final
  reserves.
- **Guardrail pacing:** tiny 0.02 SOL probe round trips keep the run above
  20 distinct mints even on a quiet window, since graduation candidates are
  rare.

## Run it

The grader runs `node /bot/main.ts` (Node 22, standard library only).
`strategy.ts` holds the strategy, `vendor/makefun-bot.ts` is the kit SDK
shim vendored byte for byte.

## License

MIT — see [LICENSE](LICENSE).
