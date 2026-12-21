// Hourly SOL/USDC Paper Trading Challenge (Dec 21) — bars-replay/v1 entry.
//
// Strategy (written from scratch for this competition; see README.md for the
// backtest notes behind every constant):
//
//   1. Opening basket. On the first tradable bar, buy an equal slice of every
//      priced symbol in the universe. The prize baseline is an equal-weight
//      buy-and-hold of the same universe, so starting from that basket means
//      the bot never gives up the first hours of a rising market while it is
//      still accumulating the history its signals need, and the opening buys
//      alone nearly satisfy the minimum-trades guardrail.
//   2. Slow rotation. At tradable bars 12, 36, 60, ... (every 24 bars after
//      the first check) each symbol is scored by the average of its trailing
//      6-, 12- and 24-bar returns (shorter when history is shorter). The bot
//      keeps only the top 4 symbols whose score is positive, sells everything
//      else, and on the next bar tops the survivors up toward the 25%
//      per-symbol weight cap. Kept positions are never trimmed, and a top-up
//      is skipped when the position is already within 3 points of the cap,
//      so churn (and the 15 bps fee+slippage per side) stays low.
//   3. Cash gate. If the median symbol's trailing 12-bar return is negative
//      at a rotation check, the market as a whole is falling: sell everything
//      and hold cash until a later check finds the median back above zero.
//      In a falling 72-hour window this is the main source of margin over
//      buy-and-hold; in a rising window the gate stays open and the
//      concentration in the top 4 is what can beat the equal basket.
//
// Deterministic: no clock, no environment, no randomness. Prices are compared
// as ratios of the harness's integer closes; ordering ties break by symbol
// name so the two graded runs produce byte-identical action logs.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

/** First rotation check, in tradable bars after the opening basket. */
const FIRST_CHECK = 12;
/** Bars between rotation checks. */
const CHECK_EVERY = 24;
/** Most symbols held after a rotation (4 x 25% weight cap = fully invested). */
const TOP_N = 4;
/** Trailing windows (bars) averaged into the rotation score. */
const SCORE_WINDOWS = [6, 12, 24];
/** Window (bars) for the median-return cash gate. */
const GATE_WINDOW = 12;
/** Skip a top-up when the position is already this close to the weight cap. */
const TOPUP_TOLERANCE_BPS = 300n;
/** Wide slippage bound: hourly memecoin bars can gap; a rejected order costs more than a wide fill. */
const MAX_SLIPPAGE_BPS = 1000;

/** Latest close of every symbol per batch seq (null before its first bar). */
const history = new Map<string, (bigint | null)[]>();
let opened = false;
/** Symbols to top up on this bar, chosen on the previous bar whose sells have now filled. */
let toppingUp: string[] | null = null;

/** Trailing return over the last `window` bars as a float, or null without the history. */
function trailingReturn(symbol: string, seq: number, window: number): number | null {
  const closes = history.get(symbol);
  if (closes === undefined) return null;
  const now = closes[seq];
  const back = Math.min(window, seq);
  const then = back > 0 ? closes[seq - back] : null;
  if (now === null || now === undefined || then === null || then === undefined || then === 0n) return null;
  // Closes share a price scale per symbol, so the ratio is scale-free. Both
  // fit comfortably in a double's integer range at these scales.
  return Number(now) / Number(then) - 1;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Buy orders topping each listed symbol up toward the weight cap, within cash and caps. */
function topUpOrders(state: BarsState, symbols: readonly string[]): OrderInput[] {
  // Revision after the first local check: with non-positive equity the
  // tolerance below goes negative and every symbol looks underweight, so
  // refuse to top up at all rather than spend cash the account may not have.
  if (state.equity <= 0n || state.cash <= 0n) return [];
  const { caps, fees } = state.hello;
  const minNotional = BigInt(fees.min_notional_quote_units);
  const tolerance = (TOPUP_TOLERANCE_BPS * state.equity) / BPS;
  let cashLeft = state.cash;
  const orders: OrderInput[] = [];
  for (const symbol of symbols) {
    if (orders.length >= caps.max_orders_per_bar) break;
    if (state.close(symbol) === null) continue;
    if (!state.positions.has(symbol) && state.positions.size + orders.length >= caps.max_open_positions) continue;
    const room = state.weightRoom(symbol);
    if (room <= tolerance) continue;
    const spend = room < cashLeft ? room : cashLeft;
    if (spend < minNotional) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cashLeft -= spend;
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(state.close(symbol));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];
    const tradable = batch.seq - state.warmupBars;

    // 1. Opening basket: equal slices of every priced symbol, weight-capped.
    if (!opened) {
      const { caps, fees } = state.hello;
      const priced = state.hello.symbols.map((s) => s.symbol).filter((symbol) => state.close(symbol) !== null);
      if (priced.length === 0) return [];
      opened = true;
      const n = Math.min(priced.length, caps.max_open_positions, caps.max_orders_per_bar);
      const even = state.cash / BigInt(n);
      const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
      const slice = even < byWeight ? even : byWeight;
      if (slice < BigInt(fees.min_notional_quote_units)) return [];
      return priced
        .slice(0, n)
        .map((symbol): OrderInput => ({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    }

    // Top-ups deferred from the previous bar, whose sells have now filled.
    if (toppingUp !== null) {
      const orders = topUpOrders(state, toppingUp);
      toppingUp = null;
      return orders;
    }

    // 2./3. Rotation checks at tradable bars 12, 36, 60, ...
    if (tradable < FIRST_CHECK || (tradable - FIRST_CHECK) % CHECK_EVERY !== 0) return [];

    const symbols = state.hello.symbols.map((s) => s.symbol);
    const gateReturns = symbols
      .map((symbol) => trailingReturn(symbol, batch.seq, GATE_WINDOW))
      .filter((r): r is number => r !== null);
    const marketFalling = gateReturns.length > 0 && median(gateReturns) < 0;

    let keep: string[] = [];
    if (!marketFalling) {
      const scored = symbols
        .map((symbol) => {
          const parts = SCORE_WINDOWS.map((w) => trailingReturn(symbol, batch.seq, w)).filter(
            (r): r is number => r !== null,
          );
          return { symbol, score: parts.length === 0 ? null : parts.reduce((a, b) => a + b, 0) / parts.length };
        })
        .filter((x): x is { symbol: string; score: number } => x.score !== null && x.score > 0);
      scored.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
      keep = scored.slice(0, TOP_N).map((x) => x.symbol);
    }

    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => !keep.includes(symbol))
      .map(([symbol, p]) => ({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    if (sells.length > 0) {
      // A sell's proceeds never fund a buy of the same reply: top up next bar.
      toppingUp = keep;
      return sells;
    }
    return topUpOrders(state, keep);
  },
});
