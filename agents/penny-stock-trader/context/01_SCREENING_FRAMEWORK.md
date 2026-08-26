# Penny Stock Screening Framework

v2 (2026-08-25), upgraded from the v1 draft after a research pass through publicly documented momentum-trading methodology — Warrior Trading / Ross Cameron's scanner criteria, Tim Sykes' catalyst/dip-buy framework, Investors Underground's float-rotation concept, and SEC/FINRA investor guidance. **This is curated public trading education, not a strategy this codebase has backtested** — unlike `bos.ts`/`continuation.ts` for forex, there is no equities backtest engine here and no measured R-multiple to cite. Treat every number below as an industry-standard starting filter, not a proven edge, and say so when presenting a screen. See `03_PATTERN_LIBRARY.md` for the named setups these gates feed into, and `02_RISK_AND_LIQUIDITY.md` for position sizing and the honest base-rate numbers on day-trading profitability.

## Definitions

- **Penny stock (working definition here)**: price under $5/share. Sub-$1 is treated as a distinct, higher-risk band within that — spreads are proportionally wider, share counts are larger, and reverse-split/dilution history is more common.
- **Micro-cap**: market cap roughly under $300M. Most sub-$5 stocks are micro-caps, but not all micro-caps are penny-priced — a $4 stock with 500M shares outstanding is a different animal from a $4 stock with 20M shares outstanding. Always check both price AND share count.
- **Float**: shares actually available to trade (excludes insider/institutional lockups, restricted shares). A stock can have a huge share count and still have a genuinely small float — float, not shares outstanding, is what determines how easily volume can move price.

## Numeric scanner criteria (sourced, not this codebase's own measurement)

These are the publicly documented hard filters used across momentum/small-cap day-trading education (Warrior Trading's "5 Pillars", echoed by Investors Underground and others) — use them as the mechanical first pass via `run_scan`/`get_scanner_filter_specs`, then apply the catalyst/liquidity/tradability gates below before calling anything a candidate:

| Filter | Threshold | Notes |
|---|---|---|
| Price | $1–$20 | Sweet spot commonly cited as $5–$10 — cheap enough to move %-wise, not so cheap the spread eats the trade |
| % change on the day | ≥10% preferred, ≥4% absolute floor | Below this, the move isn't distinguishing itself from noise |
| Relative volume (RVOL) | ≥5× the 30/60-day average | Anything materially under 5x on a "moving" stock is usually a false start |
| Float | ≤20M shares, prefer ≤10M | Sub-5M is flagged in this playbook as "extreme" — expect the most violent moves in BOTH directions, size down accordingly |
| Premarket volume | ≥300K minimum, ≥1M preferred | Below 300K, premarket price action is not a reliable read on how the open will actually trade |
| Bid-ask spread | ≤1% of price, or ≤$0.05 under $10 | A wider spread than this makes the naive R:R on the setup unreliable before it even starts (see `02_RISK_AND_LIQUIDITY.md`) |

Sub-$1 names routinely fail the spread filter above even when everything else lines up — flag that explicitly rather than quoting a clean-looking R:R that the spread would actually erase.

## The screen, in order

1. **Mechanical scan first**: `run_scan`/`get_scans`/`get_scanner_filter_specs` against the table above — a candidate list, not a green light. Never free-associate tickers from memory or headlines alone.
2. **Relative volume (RVOL)**: confirm ≥5× the 30-day average from `get_equity_historicals`, computed, not eyeballed from a chart.
3. **Catalyst**: a specific, nameable reason for the move — earnings, an FDA/regulatory decision, a contract or partnership announcement, an uplisting to a major exchange, a short-squeeze setup with clearly heavy short interest (see `03_PATTERN_LIBRARY.md`), or a sector-wide theme. "It's just going up" is not a catalyst — it's the thing that needs one. Use `get_earnings_calendar`/`get_earnings_results`, `get_financials`, and `search` to verify, don't take a chart's word for it.
4. **Price/spread sanity via `get_equity_price_book`**: on a thin penny stock the bid-ask spread can be 2-10% of price. Any R:R calculation must use the spread-adjusted entry (effectively the ask for a long) and spread-adjusted exit (the bid), not the last-trade print. A setup that looks like 1:3 on the last price can be 1:1.2 after the spread — always show both numbers if they diverge meaningfully.
5. **Tradability via `get_equity_tradability`**: confirm the symbol isn't halted (news pending, volatility halt, or a straight-up trading suspension) before building any case around it. A halted stock can reopen 50% away from where it halted in either direction — that's not a stop-loss scenario, it's a gap-risk scenario (see LULD mechanics in `02_RISK_AND_LIQUIDITY.md`), and it needs to be named as such.
6. **Pattern/structure**: once gates 1-5 pass, apply the named setups in `03_PATTERN_LIBRARY.md` (gap-and-go, bull flag, ABCD, VWAP reclaim/rejection, float rotation, panic dip-buy, first green day, parabolic exhaustion). The discipline is in gates 1-5, not in pattern novelty — a clean bull flag on a stock that fails the liquidity/catalyst gates is still a pass, not a candidate.

## Time-of-day pattern

Penny-stock volume and volatility concentrate heavily in the first hour after the open (9:30-10:30 ET) and around news releases — pre-market gappers, opening-range breakouts, and reaction moves to overnight press releases. Low-volume midday chop (roughly 11:30 AM-2:00 PM ET) on these names is disproportionately likely to be noise; treat a midday "breakout" with extra skepticism unless RVOL clearly says otherwise.

## Using the scanner tools mechanically

Prefer `run_scan` / `get_scans` / `get_scanner_filter_specs` to generate a candidate list against the explicit criteria above over free-associating tickers from memory or news headlines alone. A mechanical screen output is a starting list to apply the gates above to — it is not itself a green light.
