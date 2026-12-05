// Bromo Run — a momentum bot for the pump.fun replay (agent-fun/replay/v2).
//
// Idea: fresh bonding curves either catch a bid and run, or fade back to
// nothing. The bot watches every new curve, and only steps in once a coin
// has proven it can attract real SOL: several trades, mostly buys, price
// already up double digits from its first trade, real reserves deep enough
// that a meaningful stake fits under the 1%-of-reserve order cap. It then
// rides the run with a take-profit, a trailing stop, a hard stop and a
// clock: pump.fun coins retrace fast, so no position is allowed to sit
// around hoping. One entry per mint, never a re-entry, at most five open
// positions, never all-in. Every decision is deterministic: no clock, no
// environment, no randomness — the same replay always gives the same
// orders, so the two grading runs agree byte for byte.
//
// Price is always a fraction (virtual SOL reserves over virtual token
// reserves) compared with bigint cross-multiplication, never a float.

import { runBot } from "./vendor/makefun-bot.ts";
import { createStrategy, DEFAULT_PARAMS } from "./strategy.ts";

await runBot(createStrategy(DEFAULT_PARAMS));
