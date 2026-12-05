# Bromo Run — Two Dollars, One Replay

[![make.fun bounty](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/fulede9394/makefun-paper-replay-bot/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/fulede9394/makefun-paper-replay-bot/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

Entry for the [make.fun bounty](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b): a paper-trading bot for the pump.fun replay. It starts with 10 SOL of paper money and trades the house's replayed Solana chain data; the best paper result takes the $2.

## Strategy

Fresh bonding curves either catch a bid and run, or fade back to nothing. Bromo Run only steps in once a coin has proven it can attract real SOL:

- at least 5 trades seen, at least 3 of the last 5 a buy;
- price already up 12% over its first trade, but not more than 80% (too late);
- real reserves of at least 12 SOL, so a meaningful stake fits under the 1%-of-reserve order cap.

It stakes at most 0.25 SOL per coin (at least 0.03 SOL, or it skips the coin), holds at most 5 positions, and never re-enters a mint it already traded. Every position exits on the first of: +20% take-profit, −12% hard stop, −10% from its peak since entry, or 2,400 slots held. Buys are placed with tight 1% slippage so a fill that ran away in the two-slot latency is refused instead of chased; sells allow 10% slippage so a crashing position can still get out. All prices are compared as bigint fractions, never floats, and every decision is deterministic — no clock, no environment, no randomness — so the two grading runs produce identical action logs.

## How it runs

The grader runs `node main.ts`. `main.ts` is a thin entrypoint; the strategy lives in `strategy.ts`, and the wire protocol in `vendor/makefun-bot.ts` (the kit's SDK shim, vendored as instructed). Standard library only.
