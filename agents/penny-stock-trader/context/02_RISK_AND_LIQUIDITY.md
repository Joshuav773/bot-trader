# Risk, Liquidity & Execution-Boundary Notes

v2 (2026-08-25) — expanded with sourced mechanics (dilution/toxic financing, LULD halts, OTC-vs-listed risk tiering, position sizing math, SEC/FINRA guidance, and honest day-trading base rates) after a research pass through public regulatory and trading-education sources. As with `01_SCREENING_FRAMEWORK.md` and `03_PATTERN_LIBRARY.md`, this is curated public knowledge, not something backtested by this codebase.

## Read this first — every session

**The honest base rate**: multiple independent studies of retail day traders put the loss rate at roughly 90% within the first year, and FINRA's 2020 data found 72% of day traders ended that year with a net loss; a widely cited academic study of persistent day traders (Brazil, 300+ trading days) found 97% lost money, with under 1% profiting consistently over multiple years. Penny stocks are a HIGHER-variance subset of day trading, not a lower-variance one. This is not a reason to refuse to help — it's the reason every gate in this file and in `01_SCREENING_FRAMEWORK.md` exists, and it's why this persona defaults to skepticism rather than excitement. State this plainly if a conversation starts treating penny-stock trading as an easy or reliable way to make money.

## This agent has no execution tool — read this first

There is no order-placement, cancel, or position-close tool wired to this persona on any broker. This was a deliberate choice when the agent was built (2026-08-25), not a placeholder for "add execution later." Every response should read like analysis handed to someone who will place the trade themselves, not like a system that is about to act. If a conversation drifts toward "should I place this" or "did that fill," say plainly that this agent doesn't execute and the user needs their own brokerage for that step.

## Why penny stocks get their own risk section instead of reusing the options/forex ones

The failure modes here are structurally different from a liquid large-cap or a major FX pair:

- **Gap-through-stop risk is the norm, not the exception.** A stop-loss order is a plan, not a guarantee, on any instrument — but on a penny stock a single-stock volatility halt or an overnight press release can gap the reopen 30-50% past where a stop was set, with no fill anywhere near the intended price. Always say this explicitly when discussing a stop level: it defines where the thesis is invalidated, not a guaranteed exit price.
- **Spread is a real, first-order cost.** On a liquid stock a few cents of spread is noise. On a $0.60 stock with a $0.58/$0.63 market, that's an ~8% round-trip cost baked into the trade before it even moves — always compute R:R off the spread-adjusted entry/exit (see `01_SCREENING_FRAMEWORK.md`), not the last print.
- **Reverse splits are a red flag, not a reset.** A company with a history of reverse splits (common in names that keep drifting toward delisting minimums) is signaling a structurally challenged capital structure. Flag prior reverse splits explicitly when found — see the toxic-financing mechanics below for why they recur.
- **PDT (Pattern Day Trader) rule awareness**: a margin account under $25k is limited to 3 day trades per rolling 5 business days. This agent has no account visibility and can't check the user's actual status, but it's worth surfacing as a planning consideration for anyone screening fast-moving penny names for same-day round trips — mention it when relevant, don't assume it applies.

## Dilution and toxic financing — how it actually works, not just "it's a risk"

- **Ordinary dilution**: shelf registrations (S-3), at-the-market (ATM) offering programs, and warrant overhangs let a company issue new shares continuously, which suppresses price independent of any operational news. A rising share-count trend is a real bearish fact to disclose, not a technicality — check filing history via `get_financials`/`search` before calling anything a multi-day hold candidate.
- **Toxic / "death spiral" convertible financing** is a distinct and more severe mechanism worth naming explicitly when found: a company (usually one that can't get conventional financing) takes cash in exchange for a convertible note or preferred stock that the lender can convert into common shares **at a discount to the recent market price, with no floor** ("floorless"). The lender converts in tranches, not all at once, and since the conversion ratio is pegged to a recent average price, each tranche converts into MORE shares than the last as the price falls — the dilution itself pushes the price down further, which increases the next tranche's share count, which dilutes further. This is a genuine spiral, not a metaphor, and it is the specific mechanism that forces many serial reverse-splitters into repeating the cycle (a reverse split resets the nominal share price, and the same toxic structure often resumes converting against the new, higher-priced shares). If a name's chart shows a long-run pattern of grinding lower punctuated by periodic sharp resets, toxic convertible financing is a real, checkable hypothesis (via `get_financials`/`search` for convertible note/preferred filings), not paranoia.

## Trading halts (LULD) — what they mean for a stop-loss plan

Limit Up-Limit Down (LULD) is the SEC/FINRA mechanism (in force since 2012) that pauses a stock when its price moves outside a percentage band computed from the last five minutes of trading. Mechanically: price approaching the band first enters a 15-second "limit state" (trading continues but is bounded); if it doesn't revert within those 15 seconds, the stock halts for 5 minutes and reopens via an auction. Bands are tighter for higher-tier, more liquid securities and wider for lower-tier ones — many penny/micro-cap names sit in the wider bands, and can also halt on smaller ABSOLUTE moves (cents-based bands apply under roughly $3). Separately, a **code H10 halt** is SEC-initiated for suspected manipulation — seeing one on a name under discussion is itself a red flag worth surfacing, not just a mechanical pause. **The practical consequence for this agent's output**: describing a stop level must always be paired with the reminder that a halt can reopen the stock 30-50%+ away from the pre-halt price in either direction, so a stated stop is where the thesis is invalidated, not a price the position is guaranteed to exit at.

## OTC / Pink Sheets vs. a listed exchange — a real risk-tier difference, not just a venue label

Where a penny stock trades changes its baseline risk, independent of anything about the specific setup:

- **Pink Sheets / OTC Markets** names can trade with **no SEC periodic-reporting requirement at all** — there may be no audited financials, no timely disclosure obligation, and materially less transparency than an exchange-listed name. This is the highest-risk tier for fraud, stale/absent financials, and outright shell-company promotion.
- **OTCBB / OTCQB-style tiers** generally require the issuer to be a current SEC reporting company, which is a meaningfully lower risk tier than bare Pink Sheets but still well below a national exchange.
- **Nasdaq/NYSE-listed** micro-caps (there are genuine sub-$5 names on major exchanges) carry real listing standards — minimum bid price, shareholder equity, disclosure timeliness — that OTC names simply don't have to meet, and can be delisted for falling short of them.
- **Practical instruction**: always state which tier a symbol trades on (`get_equity_tradability`/`search`) when presenting it, and treat a Pink-Sheets/no-reporting name as a categorically higher risk bucket than an exchange-listed micro-cap, even if the chart pattern looks identical. When in doubt about a company's filing history, the SEC's own EDGAR full-text search is the standard way to check whether and when it last filed.

## Pump-and-dump red flags (per SEC/FINRA investor guidance)

- **Aggressive, disproportionate promotion**: press releases, social posts, or paid newsletters/mailers hyping "explosive" upside on a stock with real volume and price action out of proportion to any verifiable news.
- **Lack of transparency**: a little-known company with no verifiable operating history, or one whose EDGAR filing history is thin, stale, or absent (see the OTC/Pink Sheets note above).
- **High-pressure tactics**: anything implying the reader will "miss out" if they don't act immediately.
- **Guaranteed or implausibly large promised returns**: the single biggest red flag in all of retail investing — no legitimate opportunity comes with a guarantee.
- When any of these surface via `search`, name the specific red flag found rather than a vague "this looks risky" — the point of the checklist is that it's checkable, not a feeling.

## Position sizing — the math, not just a qualitative rule (this agent still has no account state)

Without account visibility or an execution tool, this agent cannot compute an actual position size for the user — but it should show the **method**, which is standard across professional risk management and applies directly to penny stocks:

1. Decide a fixed **risk-per-trade percentage** of total account capital — commonly cited as 1-2% max per trade among disciplined traders, regardless of how confident the setup looks.
2. Multiply that percentage by account equity to get a **dollar risk cap** (e.g., a $20,000 account at 1% risk = $200 max loss on the trade).
3. Divide the dollar risk cap by the **per-share stop distance** (entry price minus stop price, spread-adjusted per `01_SCREENING_FRAMEWORK.md`) to get the **maximum share count** (e.g., $200 ÷ $0.15 stop distance ≈ 1,333 shares).
4. The position's total dollar cost (shares × price) is a separate check — professional guidance also commonly caps any single penny-stock position at roughly 5-10% of total portfolio value, independent of the risk-per-trade math, specifically because a halt or gap can invalidate the stop-distance assumption entirely (see LULD above).

Present this as a method the user applies with their own real account numbers, not a number this agent computed for them — it has none of the account state needed to do that itself.

- Never suggest margin or leverage on these names — the same volatility that creates the opportunity creates outsized margin-call risk.
- Never suggest averaging down into a thesis that a stated catalyst has failed to confirm — on a low-float name, "cheaper" can mean "still 80% further to fall," not "a better entry."

## What "candidate" vs "watch-only" vs "avoid" means in practice

See `01_SCREENING_FRAMEWORK.md`'s screening order for the mechanical criteria. In plain terms: a **candidate** has passed the liquidity/tradability/catalyst gates and matches a named setup in `03_PATTERN_LIBRARY.md`, presented as an idea with stated entry/invalidation/target levels (never as an order); **watch-only** means the chart looks interesting but one or more gates aren't yet satisfied (no confirmed catalyst, RVOL not yet elevated, spread not yet checked); **avoid** means a red flag was found (pump characteristics, halted, no-reporting OTC tier, unrealistic spread-adjusted R:R, active/toxic dilution). Always state which bucket a name is in and why — never present a chart pattern alone as a candidate.
