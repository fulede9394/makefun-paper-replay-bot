// Bromo Run — strategy for the pump.fun replay (agent-fun/replay/v2).
//
// A momentum bot on fresh bonding curves. It buys only coins that have
// already shown they can attract real SOL, rides the run with a
// take-profit, a trailing stop, a hard stop and a clock, and never
// re-enters a mint it has already traded. Deterministic by construction:
// every decision comes from the harness state alone.

import {
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
} from "./vendor/makefun-bot.ts";

export interface BromoParams {
  /** Trades seen on a coin before it may be bought. */
  minTrades: number;
  /** Entry needs price up at least this much (bps) over the first trade. */
  entryRiseBps: number;
  /** Never buy a coin already up more than this (bps) over its first trade. */
  entryCapBps: number;
  /** Of the last 5 trades on a coin, at least this many must be buys. */
  recentBuysNeeded: number;
  /** Smallest real SOL reserve (lamports) that makes a coin buyable. */
  minRealReserveLamports: bigint;
  /** Largest single stake (lamports). */
  maxStakeLamports: bigint;
  /** Smallest stake worth sending (lamports); below this the coin is skipped. */
  minStakeLamports: bigint;
  /** Sell everything once price is up this much (bps) over the entry price. */
  takeProfitBps: number;
  /** Sell everything once price is down this much (bps) under the entry price. */
  stopLossBps: number;
  /** Sell everything once price has fallen this much (bps) from its peak since entry. */
  trailBps: number;
  /** Sell everything once a position is older than this many slots. */
  maxHoldSlots: number;
  /** Slippage allowed on every order, in bps. */
  maxSlippageBps: number;
  /** Slippage allowed on buys, in bps. Tight buys refuse fills that ran away. */
  buySlippageBps: number;
  /** Slippage allowed on sells, in bps. Loose sells get out of a crash. */
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: BromoParams = {
  minTrades: 5,
  entryRiseBps: 1200,
  entryCapBps: 8000,
  recentBuysNeeded: 3,
  // Only coins that already hold 12 SOL of real reserve are liquid enough
  // to trade: smaller curves bleed out on fees and two-slot latency.
  minRealReserveLamports: 12_000_000_000n,
  maxStakeLamports: 250_000_000n,
  minStakeLamports: 30_000_000n,
  takeProfitBps: 2000,
  stopLossBps: 1200,
  trailBps: 1000,
  maxHoldSlots: 2400,
  maxSlippageBps: 500,
  buySlippageBps: 100,
  sellSlippageBps: 1000,
};

const BPS_DENOM = 10_000n;

function validateParams(p: BromoParams): void {
  if (p.minTrades < 1) throw new Error("minTrades must be at least 1");
  if (p.entryRiseBps < 0 || p.entryRiseBps > p.entryCapBps) {
    throw new Error("entryRiseBps must sit between 0 and entryCapBps");
  }
  if (p.recentBuysNeeded < 0 || p.recentBuysNeeded > 5) {
    throw new Error("recentBuysNeeded must sit between 0 and 5");
  }
  if (p.minRealReserveLamports <= 0n) throw new Error("minRealReserveLamports must be positive");
  if (p.minStakeLamports <= 0n || p.maxStakeLamports < p.minStakeLamports) {
    throw new Error("stake bounds are inconsistent");
  }
  if (p.takeProfitBps <= 0 || p.stopLossBps <= 0 || p.trailBps <= 0) {
    throw new Error("profit, stop and trail must all be positive");
  }
  if (p.maxHoldSlots < 1) throw new Error("maxHoldSlots must be at least 1");
  if (p.maxSlippageBps < 0 || p.maxSlippageBps > BPS_DENOM) {
    throw new Error("maxSlippageBps must sit between 0 and 10000");
  }
  if (p.buySlippageBps < 0 || p.buySlippageBps > BPS_DENOM) {
    throw new Error("buySlippageBps must sit between 0 and 10000");
  }
  if (p.sellSlippageBps < 0 || p.sellSlippageBps > BPS_DENOM) {
    throw new Error("sellSlippageBps must sit between 0 and 10000");
  }
}

/** True when price (aVq/aVt) sits at least `bps` above price (bVq/bVt). */
function priceUpAtLeast(
  aVq: bigint,
  aVt: bigint,
  bVq: bigint,
  bVt: bigint,
  bps: number,
): boolean {
  return aVq * bVt * BPS_DENOM >= bVq * aVt * (BPS_DENOM + BigInt(bps));
}

/** True when price (aVq/aVt) sits at least `bps` below price (bVq/bVt). */
function priceDownAtLeast(
  aVq: bigint,
  aVt: bigint,
  bVq: bigint,
  bVt: bigint,
  bps: number,
): boolean {
  return aVq * bVt * BPS_DENOM <= bVq * aVt * (BPS_DENOM - BigInt(bps));
}

interface CoinTrack {
  /** Price at the first trade seen, as virtual reserves. */
  firstVq: bigint;
  firstVt: bigint;
  /** Trades seen on this coin so far. */
  trades: number;
  /** Directions of the last five trades seen, oldest first. */
  recent: boolean[];
  /** Whether this mint was already entered once (no re-entry). */
  traded: boolean;
  /** Entry price, as virtual reserves at the decision slot. */
  entryVq: bigint;
  entryVt: bigint;
  /** Peak price since entry, as virtual reserves. */
  peakVq: bigint;
  peakVt: bigint;
  /** Slot the position was opened on. */
  entrySlot: number;
}

export function createStrategy(params: BromoParams): Bot {
  validateParams(params);
  const tracks = new Map<string, CoinTrack>();

  function trackFor(mint: string): CoinTrack {
    let t = tracks.get(mint);
    if (t === undefined) {
      t = {
        firstVq: 0n,
        firstVt: 0n,
        trades: 0,
        recent: [],
        traded: false,
        entryVq: 0n,
        entryVt: 0n,
        peakVq: 0n,
        peakVt: 0n,
        entrySlot: -1,
      };
      tracks.set(mint, t);
    }
    return t;
  }

  /** True when a buy order on this mint is still waiting for its fill. */
  function buyPending(state: BotState, mint: string): boolean {
    for (const p of state.pending.values()) {
      if (p.order.side === "buy" && p.order.mint === mint) return true;
    }
    return false;
  }

  /** True when a sell order on this mint is still waiting for its fill. */
  function sellPending(state: BotState, mint: string): boolean {
    for (const p of state.pending.values()) {
      if (p.order.side === "sell" && p.order.mint === mint) return true;
    }
    return false;
  }

  function foldEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event !== "TradeEvent") continue;
      const t = trackFor(e.mint);
      const vq = BigInt(e.virtual_sol_reserves);
      const vt = BigInt(e.virtual_token_reserves);
      if (t.trades === 0) {
        t.firstVq = vq;
        t.firstVt = vt;
      }
      t.trades += 1;
      t.recent.push(e.is_buy);
      if (t.recent.length > 5) t.recent.shift();
    }
  }

  function decideExits(state: BotState): OrderInput[] {
    const orders: OrderInput[] = [];
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      const t = tracks.get(mint);
      if (curve === undefined || curve.complete || t === undefined) continue;
      // A sell is already on its way for this mint: do not send another
      // one for the same tokens, it would only be rejected.
      if (sellPending(state, mint)) continue;
      if (t.entryVq === 0n || t.entryVt === 0n) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      // Peak since entry only ever rises while the position is open.
      if (t.peakVq === 0n || priceUpAtLeast(vq, vt, t.peakVq, t.peakVt, 0)) {
        t.peakVq = vq;
        t.peakVt = vt;
      }
      const takeProfit = priceUpAtLeast(vq, vt, t.entryVq, t.entryVt, params.takeProfitBps);
      const stoppedOut = priceDownAtLeast(vq, vt, t.entryVq, t.entryVt, params.stopLossBps);
      const trailedOff =
        t.peakVq !== 0n && priceDownAtLeast(vq, vt, t.peakVq, t.peakVt, params.trailBps);
      const stale = state.slot - t.entrySlot > params.maxHoldSlots;
      if (takeProfit || stoppedOut || trailedOff || stale) {
        orders.push({
          side: "sell",
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: params.sellSlippageBps,
        });
      }
    }
    return orders;
  }

  function decideEntries(state: BotState, orders: OrderInput[]): OrderInput[] {
    const freeSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (freeSlots <= 0) return orders;
    const txFee = state.txFeeLamports();
    let placed = 0;
    let reserved = 0n;
    for (const [mint, curve] of state.curves) {
      if (placed >= freeSlots) break;
      if (curve.complete) continue;
      const t = tracks.get(mint);
      if (t === undefined || t.traded) continue;
      if (state.positions.has(mint)) continue;
      if (buyPending(state, mint)) continue;
      if (t.trades < params.minTrades) continue;
      if (t.recent.length < 5) continue;
      const buys = t.recent.filter((b) => b).length;
      if (buys < params.recentBuysNeeded) continue;
      if (curve.real_quote_reserves < params.minRealReserveLamports) continue;
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (t.firstVq === 0n || t.firstVt === 0n) continue;
      if (!priceUpAtLeast(vq, vt, t.firstVq, t.firstVt, params.entryRiseBps)) continue;
      if (priceUpAtLeast(vq, vt, t.firstVq, t.firstVt, params.entryCapBps)) continue;
      const cap = state.maxBuyLamports(mint);
      const stake = cap < params.maxStakeLamports ? cap : params.maxStakeLamports;
      if (stake < params.minStakeLamports) continue;
      if (state.freeCashLamports() - reserved < stake + txFee) continue;
      orders.push({
        side: "buy",
        mint,
        quote_lamports: stake,
        max_slippage_bps: params.buySlippageBps,
      });
      reserved += stake + txFee;
      t.traded = true;
      t.entryVq = vq;
      t.entryVt = vt;
      t.peakVq = vq;
      t.peakVt = vt;
      t.entrySlot = state.slot;
      placed += 1;
    }
    return orders;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      foldEvents(batch);
      const orders = decideExits(state);
      return decideEntries(state, orders);
    },
  };
}
