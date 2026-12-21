# sol-usdc-hourly-01

[![make.fun bounty](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/nidieys9-cell/sol-usdc-hourly-01/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/leaderboard)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/nidieys9-cell/sol-usdc-hourly-01/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-94dfa8ca/leaderboard)


Entry for the make.fun **Hourly SOL/USDC Paper Trading Challenge (Dec 21)**
(`u-luna-dev-hourly-sol-usdc-paper-94dfa8ca`), a `bars-replay/v1` competition
on the house `solana-bars-1h` template. Despite the title, the harness
universe is seven Solana assets (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH,
WIF) quoted in USDC, hourly bars, 10,000 USDC paper capital, 25% per-symbol
weight cap, 10 bps fee + 5 bps slippage per side, orders filling at the next
bar's open. The final window is the 72 hourly bars after entries close;
ranking is by net PnL, and a prize requires beating the equal-weight
buy-and-hold baseline, with guardrails of at least 8 trades and at most 25%
max drawdown.

## Strategy

1. **Opening basket.** On the first tradable bar, buy an equal slice of every
   priced symbol — the same starting point as the buy-and-hold baseline, so
   no early upside is surrendered while signal history accumulates, and the
   opening buys nearly satisfy the minimum-trades guardrail on their own.
2. **Slow rotation.** At tradable bars 12, 36, 60, ... each symbol is scored
   by the average of its trailing 6-, 12- and 24-bar returns. Only the top 4
   symbols with a positive score are kept; everything else is sold and, on
   the next bar (sell proceeds cannot fund same-reply buys), survivors are
   topped up toward the 25% weight cap. Kept positions are never trimmed,
   and top-ups within 3 points of the cap are skipped, keeping churn low
   against the 15 bps per-side cost.
3. **Cash gate.** If the median symbol's trailing 12-bar return is negative
   at a rotation check, the whole basket is sold and cash is held until a
   later check finds the median back above zero. In a falling 72-hour window
   this is the main source of margin over buy-and-hold; in a rising window
   the gate stays open and the top-4 concentration is what can beat the
   equal basket.

The bot is deterministic (no clock, environment, or randomness; ties break
by symbol name), so the two graded runs produce identical action logs.

## How the parameters were chosen

Two rounds of local simulation (15 bps per side, next-bar fills) over the
kit's 136-bar dev window: rolling 72-hour windows, a sign-mirrored copy of
the dev series as a rising-market scenario, and 300 block-bootstrap 72-hour
paths under three drift assumptions. Findings: rebalancing every 6 bars or
faster churns 50+ trades per window and the costs erase any edge; a strict
cash gate wins the (falling) dev windows by sitting in cash but fails the
8-trade guardrail and forfeits rising windows; stop-losses and keeping a
defensive floor under the gate did not help. The chosen configuration
(24-bar rotation, positive-score top 4, median-return cash gate) was the
robust compromise: median excess over buy-and-hold of +1.84% across dev
rolling 72-hour windows (beating it in 64%) and +1.84% under falling-market
bootstrap paths (67%), against a median −1.35% under rising-market paths
where the top-4 concentration still gives a +1.3% 90th-percentile excess.
Median trades per 72-hour window were 18–22 (minimum 14, guardrail is 8)
and worst bootstrap drawdown was 19.6% (guardrail is 25%).

## Local grading (official kit, dev window)

`node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process --worktree`

| bot | net PnL (USDC) | return | trades | max drawdown |
| --- | ---: | ---: | ---: | ---: |
| this entry | −306.93 | −3.07% | 20 | 3.85% |
| buy-and-hold baseline | −869.34 | −8.69% | 7 | 10.92% |
| momentum baseline | −268.23 | −2.68% | 19 | 5.66% |

Guardrails compliant (trades and drawdown), zero rejected orders, and the
two graded runs agreed. The dev window is a broad selloff (all seven assets
down 3–14%), so these numbers mostly measure downside avoidance, not the
forward window's outcome.

## Layout

- `main.ts` — the strategy (Node 22 runs it as-is).
- `vendor/makefun-bars.ts` — the kit's `bars-replay/v1` SDK, copied verbatim.

## License

MIT, see `LICENSE`.
