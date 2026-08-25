# 🔴🔴🔴 LIVE ACCOUNT LEDGER — REAL MONEY (Robinhood) 🔴🔴🔴

> **THIS IS NOT A PAPER ACCOUNT.** Every trade below (once any exist) was placed with real dollars through the live Robinhood Agentic account (····3480). This ledger is the single source of truth for the live track record — do not confuse it with, or merge it into, `ACCOUNT_LEDGER.md` / `ACCOUNT_LEDGER_MID.md` / `ACCOUNT_LEDGER_BASIC.md`, which are all Alpaca PAPER.
>
> **Every entry on this account requires a user-typed confirmation code, enforced in the tool layer.** No session-scan blanket approval, no conviction-score override, no exceptions. Closing an existing live position is the one action that stays ungated (closing reduces risk). See the CONFIRMATION FLOW section of `EXECUTION_PROTOCOL.md` for the full two-path (PAPER vs. LIVE) procedure.
>
> **Robinhood has no bracket/OTOCO orders.** Every entry here is placed alone; the protective stop is placed as its own separate order immediately after the fill, and if that stop order can't be placed the position is closed at market rather than left unprotected. The take-profit target is never a resting broker order on this account — it's reported for the user to watch, not placed. New entries are also blocked 9:30–9:45 AM ET, since Robinhood won't accept a new stop-market order in that window.

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| **Account** | **Robinhood LIVE — Agentic Account (····3480) ONLY** |
| Account Type | **Margin Individual** (changed from Cash Individual, confirmed Aug 20, 2026) |
| Options Level | **Level 3** ✅ (upgraded from Level 2, confirmed Aug 20, 2026 — adds credit/debit spreads, iron condors, iron butterflies, calendar spreads on top of Level 2's long calls/puts, covered calls, cash-secured puts) |
| Agentic Trading | ✅ `agentic_allowed: true` |
| **⚠️ HARD RULE** | **ONLY ever trade on Agentic account ····3480. The default margin account ····9959 has `agentic_allowed: false` — NEVER touch it.** |
| Environment flag | `ROBINHOOD_TRADING_ENV=live` — no sandbox, this is real money |
| **Approximate equity** | **~$100.00** (as of Aug 18, 2026) |
| **Risk tier** | **$0–$1,000 → max ~25% of equity at risk per trade (~$25), via the −50% premium stop below — see Sizing Formula** |
| Max concurrent positions | **1** (one trade at a time) |
| Permitted instruments | **Long calls/puts only — Option C (swing, 7–21 DTE) or Option D (scalp, 0–3 DTE, added Aug 20, 2026), selected per-candidate by which screen it clears and whether a live M5 trigger fires. No TQQQ/SQQQ/UVXY stock scalping (Option B, retired Aug 18, 2026).** |
| Confirmation requirement | **Every new entry requires a user-typed confirmation code before `robinhood_place_order` is called.** Closing via `robinhood_close_position` does not require a code. |

> **⚡ Multi-leg spreads shipped (Aug 24, 2026).** `robinhood_place_spread_order` / `robinhood_close_spread_order` now place defined-risk multi-leg combos as ONE atomic broker order (`agent_chat_ui/api/_lib/robinhood.ts`, backed by the pure classification/risk module `option-spreads.ts`). Supported: vertical spreads (debit/credit), iron condors, iron butterflies, calendar spreads, diagonal spreads, long straddles, long strangles — all structurally re-derived and risk-priced server-side, never trusted from the model's own claim. **Deliberately still unsupported, on purpose:** naked calls/puts (unchanged single-leg guard), short straddles/strangles, and any combo with an uncovered short leg — these are undefined-risk and rejected outright by `classifySpread`, not a gap to be closed later. **⚠️ Unverified against a live schema capture** — the multi-leg broker payload (`direction` enum, per-leg fields) was built from Robinhood's documented single-leg schema note, not a captured live multi-leg `tools/list` dump. Treat the first real spread order as the verification step, not a foregone conclusion; if the broker rejects it on schema grounds, report the raw error rather than retrying with guessed field names. See the "Spread Strategies" section below for the full per-type risk model and the mechanics section of `EXECUTION_PROTOCOL.md` for order-placement details.

---

## 🎯 ROBINHOOD STRATEGY — Option C: Cheap Options on Low-Priced Names (Approved Aug 18, 2026)

**Replaces Option B (QQQ proxy stock scalps, TQQQ/SQQQ/UVXY) entirely.** Scoped to this account only — Alpaca PAPER's sector-leader scan, conviction scoring, and tiered %-of-equity sizing are unchanged; none of this section applies there.

### Philosophy
At $100 equity, mega-cap names (SPY, QQQ, NVDA, META, TSLA, etc.) are unaffordable — their near-money option premium runs well above what a single contract here can absorb. Instead, screen for liquid, moderately-priced underlyings whose near-money options genuinely trade in the $0.15–$1.00 band, so a real directional options position (not a leveraged-ETF proxy) fits inside the account.

### Screening Rule (dynamic — run every session, not a fixed watchlist)
A candidate must clear ALL of the following. Start by pulling quotes/chains on names like SMCI, UBER, OXY, and any other liquid mid-priced name in play that session — this is a starting point for the scan, not an exhaustive or fixed list.

| Filter | Threshold |
|---|---|
| Underlying price | **$15 – $150** |
| Option premium (ask) | **$0.15 – $1.00** |
| Days to expiration | **7 – 21 DTE** |
| Delta | **0.20 – 0.40** |
| Liquidity floor | Option volume ≥ 100 **or** open interest ≥ 500 |
| Bid/ask spread | **≤ 15% of premium** (overrides EXECUTION_PROTOCOL.md's general 5% options rule — 5% is unrealistic on a sub-$1 contract; this 15% cap applies to this account's cheap-options screen only, not Alpaca PAPER) |

Conviction scoring (Greeks/chart/technical/liquidity, ≥65 threshold) still applies on top of this screen — the screen narrows the universe to affordable names first, conviction scoring still decides whether a specific setup is worth taking.

### Risk Rules
| Parameter | Value |
|---|---|
| Max deploy per trade | **50% of equity** (~$50 at $100) |
| Stop loss | **−50% of premium**, placed as a separate broker stop-market order immediately after entry fills (per CONFIRMATION FLOW / ORDER PLACEMENT MECHANICS in EXECUTION_PROTOCOL.md) — bounds max loss to ~25% of equity (~$25) |
| Take profit | **+75% of premium** (watched manually — never a resting broker order; Robinhood has no bracket/OTOCO on options, same as stocks) |
| Max concurrent positions | **1** |
| Contracts per trade | **1**, while equity < $500 |
| Max hold | Hard exit by **3 DTE** regardless of P&L — theta accelerates in the final days |
| Entry window | **9:45 AM – 3:45 PM ET** (avoids the 9:30–9:45 stop-market block and thin last-15-minutes liquidity; a swing hold, not a scalp — no 90-minute cap) |
| Daily loss limit | **None while total account equity is under $2,000** (added Aug 24, 2026, user directive). At $2,000+, reverts to −20% of equity — stop all trading that day |
| Weekly loss limit | **None while total account equity is under $2,000.** At $2,000+, reverts to −35% of equity — paper trade only until next Monday |

### Sizing Formula
```
max_deploy   = equity × 0.50
contracts    = 1   (fixed while equity < $500 — see Growth Roadmap)
cost_check   = contracts × premium × 100
IF cost_check > max_deploy → NO TRADE (premium too rich for current equity, even inside the $0.15–$1.00 screen)
stop_price   = premium × 0.50   (the option's own price, −50%)
target_price = premium × 1.75   (the option's own price, +75%)
max_risk     = contracts × premium × 100 × 0.50   (≈ what the −50% stop bounds the loss to)
```

### Growth Roadmap
| Equity | Strategy |
|---|---|
| $100 (now) | Cheap-options screen above, 1 contract, 50% max deploy |
| $250 | Same screen, up to 2 contracts per trade (still 1 concurrent position) |
| $500 | Premium band widens to $0.15–$2.00; underlying price band widens to $15–$300 |
| $1,000+ | Transition to the full tiered risk schedule + conviction-multiplier sizing shared with Alpaca PAPER (EXECUTION_PROTOCOL.md) |

**Option D (scalp, below) is available every session, alongside Option C — not gated by VIX or equity.**

---

## ⚡ ROBINHOOD STRATEGY — Option D: Scalp Mode (added Aug 20, 2026)

**Runs alongside Option C every session — not a regime switch.** Both screens are live at all times; which one a given candidate falls under is decided by the screen it clears and whether a real M5 trigger is actually firing on it, not by checking VIX or any other macro precondition first. Same account, same $100 equity, same confirmation-code requirement on every entry — only the screen, hold time, and stop/target scale differ between the two.

### Philosophy
Option C's 7–21 DTE swing hold suits a candidate with a clean directional thesis but no immediate trigger — it gives the move days to develop. Option D exists for the opposite case: a candidate where a real intraday momentum signal is firing right now (a level breaking on volume, a VWAP reclaim, an ORB, a flag break) — the edge is in capturing that move same-day, not waiting on it. Run both screens every session; take whichever kind of setup actually shows up. If nothing on either screen clears conviction, PASS.

**Unvalidated like Option B and Option C were at launch — no coded backtest backs this (unlike the forex-trader system in this repo). Treat every result as a live, real-money experiment and log it honestly in Lessons below, win or lose.**

### Screening Rule (dynamic, runs every session alongside Option C's)
Same underlying/liquidity filters as Option C; narrower DTE/delta band for more gamma per point of underlying movement:

| Filter | Value |
|---|---|
| Underlying price | **$15 – $150** (unchanged from Option C) |
| Option premium (ask) | **$0.15 – $1.00** (unchanged from Option C) |
| Days to expiration | **0 – 3 DTE** (vs Option C's 7–21 — a same-day scalp doesn't need weeks of extrinsic value it will never use) |
| Delta | **0.30 – 0.50** (vs Option C's 0.20–0.40 — more directional punch per point of underlying move) |
| Liquidity floor | Option volume ≥ 100 **or** open interest ≥ 500 (unchanged) |
| Bid/ask spread | **≤ 15% of premium** (unchanged override — see Option C's Screening Rule) |

Conviction scoring (≥65) still applies on top of this screen, same as Option C.

### Entry Signal — M15 context, M5 trigger
1. **M15 chart** — establish context: the level being traded (VWAP, prior swing high/low, opening range high/low) and the prevailing intraday trend.
2. **M5 chart** — the trigger, reusing the exact signals already defined for Alpaca's high-VIX scalp mode (EXECUTION_PROTOCOL.md's Scalp Trigger Signals):
   - 5min candle close through the M15 level with **>1.5× average volume**
   - VWAP reclaim or rejection with confirmed momentum
   - Opening Range Breakout (ORB) — valid after 9:45 AM ET
   - Bull/bear flag on 5min with volume contraction → expansion break
3. Do not take an M5 signal that contradicts the M15 context — an M5 breakout against the M15 trend is a fade candidate, not a scalp entry, at this account size.

### Risk Rules
| Parameter | Value |
|---|---|
| Max deploy per trade | **50% of equity** (~$50 at $100 — unchanged from Option C) |
| Stop loss | **−30% of premium**, placed as a real broker stop-market order immediately after entry fills — same mechanics as Option C (see ORDER PLACEMENT MECHANICS in EXECUTION_PROTOCOL.md), just a tighter percentage |
| Take profit | **+45% of premium** (watched manually — never a resting broker order, same as Option C) |
| Max concurrent positions | **1** (unchanged) |
| Contracts per trade | **1**, while equity < $500 (unchanged) |
| Max hold | **Exit if the thesis hasn't played out within 30 minutes. Hard cap: 2 hours, regardless of P&L.** Replaces Option C's 3-DTE cap — a position that needs days to work was never a scalp. |
| Entry window | **9:45 AM – 2:00 PM ET** (tighter than Option C's 3:45 PM cutoff — a scalp entered late has no session time left for the thesis to resolve; also avoids the 9:30–9:45 stop-market block) |
| Daily loss limit | **None while total account equity is under $2,000** (added Aug 24, 2026 — same threshold as Option C; scalp mode is the one that would reach any daily limit fastest, since it can produce multiple round trips in a session where Option C produces at most one). At $2,000+, reverts to −20% of equity |
| Weekly loss limit | **None while total account equity is under $2,000.** At $2,000+, reverts to −35% of equity |

### Sizing Formula
Identical structure to Option C's — only the stop/target percentages change:
```
max_deploy   = equity × 0.50
contracts    = 1   (fixed while equity < $500)
cost_check   = contracts × premium × 100
IF cost_check > max_deploy → NO TRADE
stop_price   = premium × 0.70   (−30% of premium)
target_price = premium × 1.45   (+45% of premium)
max_risk     = contracts × premium × 100 × 0.30
```

---

## 🧩 SPREAD STRATEGIES (Option E, added Aug 24, 2026 — multi-leg, defined-risk only)

A third, structurally different family alongside Option C/D — those are always a single long call or put; these are 2–4 leg combos placed as ONE atomic broker order via `robinhood_place_spread_order` / closed via `robinhood_close_spread_order`. Same account, same confirmation-code requirement on every entry, same $100 equity and tiered risk cap — only the position shape and risk model differ.

**Every spread is independently re-classified and re-priced server-side** (`option-spreads.ts`) — the model's `strategy_hint` is informational only and never trusted for risk math. Only structurally defined-risk shapes are accepted; anything with an uncovered short leg (a naked short, or a short straddle/strangle) is rejected outright, the same reasoning Option C/D's long-only guard already applies to a single leg.

| Strategy | Legs | Max loss (dollar risk gated against the tiered cap) | Max profit | Notes |
|---|---|---|---|---|
| Vertical debit | 2 (1 long, 1 short, same expiration) | Net debit paid × 100 × qty | (Width − debit) × 100 × qty | Long leg closer to the money (calls) or farther (puts) |
| Vertical credit | 2 | (Width − credit) × 100 × qty | Net credit × 100 × qty | Short leg closer to the money (calls) or farther (puts) |
| Iron condor | 4 (2 puts + 2 calls, short strikes differ) | (Wider wing width − credit) × 100 × qty | Net credit × 100 × qty | Short put strike < short call strike |
| Iron butterfly | 4 (short strikes equal, ATM) | (Wing width − credit) × 100 × qty | Net credit × 100 × qty | Special case of iron condor |
| Calendar | 2 (same strike, short near / long far) | Net debit × 100 × qty (rigorously bounded — the long leg can never be worth less than $0) | Not computed (depends on IV/time decay at front-leg expiration) | **Close before the short leg's own expiration** — an operational/assignment-risk rule, not a max-loss dependency |
| Diagonal | 2 (different strike AND expiration, short near / long far) | Net debit × 100 × qty | Not computed | Same close-before-front-expiration rule as calendar |
| Straddle (long) | 2 (same strike/expiration, call + put, both long) | Net debit × 100 × qty | Not computed (unbounded upside on whichever side moves) | Two breakevens |
| Strangle (long) | 2 (different strikes, call + put, both long) | Net debit × 100 × qty | Not computed | Two breakevens |

**Mechanics**: all legs submitted together at a net limit price — never as separate calls (that would risk filling only one leg and leaving a naked position, exactly what atomic combo orders exist to prevent). No protective stop is placed after fill — a defined-risk combo's maximum loss is already capped by construction; the ticket states max loss instead. Closing also submits all legs atomically; if that fails, the tool falls back to closing the **short leg(s) first** (eliminates the unbounded-risk side immediately), then the long leg(s) — never the reverse.

**⚠️ Unverified against a live schema capture** (see the warning at the top of this file) — the multi-leg `place_option_order` payload (`direction` enum, per-leg fields) was built from Robinhood's documented single-leg schema note, not a captured live multi-leg dump. If the broker ever rejects a spread order on schema grounds, report the raw error rather than retrying with guessed field names — this is the one part of the feature that still needs live confirmation.

No spread trades placed yet — this is unvalidated in live conditions, same disclosure convention as Option B/C/D at their own launches. Log every result honestly in Lessons below, win or lose.

---

## ⚠️ ACCOUNT ROUTING RULES (Aug 10, 2026)

| Account | Last 4 | Type | Options | `agentic_allowed` | Oracle Action |
|---|---|---|---|---|---|
| **Agentic** | **····3480** | Margin | **Level 3** | ✅ YES | **ONLY account for all live trading** |
| Default | ····9959 | Margin | None | ❌ NO | **NEVER — completely off-limits** |

---

## 📈 Trade History

**No trades have been placed on this account yet.** Columns are ready for the first fill.

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Confirmation Code Used | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Option C — Cheap Options Screen (swing) | 0 | 0 | 0 | — | $0 |
| Option D — Scalp Mode | 0 | 0 | 0 | — | $0 |
| Option E — Spread Strategies | 0 | 0 | 0 | — | $0 |

**Combined Total P&L: $0 (no trades placed)**
**Starting equity: ~$100.00 (Agentic account ····3480, Aug 18, 2026 — Option C rules active; Option D added Aug 20, 2026; Option E spreads added Aug 24, 2026 — all additive, none a replacement)**

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (20%) | Limit Hit? |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

---

## 🗒️ Lessons

- **AGENTIC ACCOUNT ONLY (Aug 10, 2026):** Oracle exclusively trades on Robinhood Agentic account ····3480. The default margin account ····9959 is completely off-limits.
- **Option C approved (Aug 18, 2026):** Strategy changed from Option B (QQQ proxy stock scalps — TQQQ/SQQQ/UVXY, retired) to cheap options ($0.15–$1.00 premium) on liquid $15–$150 underlyings, screened dynamically each session rather than a fixed watchlist. Reason: at $100 equity, mega-cap names' near-money premium is unaffordable, and stock scalping on leveraged ETFs was replaced with real directional options exposure sized to fit the account.
- **Confirmation code required on every entry** — non-negotiable. Closing is ungated. Unchanged by the Option B → C switch.
- Immediately after any fill, place the protective stop as its own separate order and confirm it's live. If it fails, close at market right away. Unchanged — Robinhood has no bracket/OTOCO on options either.
- **Spread cap for this account's screen is 15% of premium, not the general 5% options rule** in EXECUTION_PROTOCOL.md — 5% is unrealistic on a sub-$1 contract. This override is scoped to Robinhood's cheap-options screen only, both Option C and Option D.
- Historical: Option B (Aug 11–18, 2026) ran TQQQ/SQQQ/UVXY stock scalps with VIX gate removed, −1%/+2% stop/target, 90-minute max hold. No trades were ever placed under it. Superseded entirely — see git history for the full ruleset if ever needed.
- **Option D added (Aug 20, 2026):** a scalp mode alongside Option C, not a replacement for it — both screens run every session; a candidate goes to Option D (scalp, 0–3 DTE, M15-context/M5-trigger entries, −30%/+45% premium stop/target, 30min-no-progress exit with a 2h hard cap) if a real M5 trigger is firing on it, otherwise Option C (swing, 7–21 DTE) applies. No VIX or other macro precondition gates either one — originally shipped VIX-gated, corrected same-day (Aug 20, 2026) per direct correction: this is meant to be a scalping capability, not something locked behind a volatility regime. Reuses Alpaca's existing 5min scalp trigger signals (level break + volume, VWAP reclaim/rejection, ORB, flag break) rather than a new signal set. Unlike Option B (which removed the VIX gate entirely) or Alpaca Basic's manual-SL-alert scalp workaround, Option D keeps a real broker stop order on every entry, same as Option C — Robinhood supports single-leg stops even without brackets. No trades placed yet under either Robinhood strategy; this is unvalidated in live conditions and should be logged honestly here regardless of outcome.
- **Account upgraded to Margin + Level 3 (confirmed Aug 20, 2026):** was Cash Individual / Level 2 (long calls/puts, covered calls, cash-secured puts only) since account opening; now Margin Individual / Level 3, which on Robinhood's side permits credit spreads, debit spreads, iron condors, iron butterflies, and calendar spreads.
- **Option E — multi-leg spreads shipped (Aug 24, 2026):** `robinhood_place_spread_order`/`robinhood_close_spread_order` closed the gap the Aug 20 entry above flagged — spreads now execute as atomic combo orders, re-classified and risk-priced independently server-side (`option-spreads.ts`), never trusting the model's own claim. Supported: vertical (debit/credit), iron condor, iron butterfly, calendar, diagonal, long straddle, long strangle — see the Spread Strategies section above for the full risk model per type. Still and deliberately unsupported: anything with an uncovered short leg (naked options, short straddles/strangles) — rejected outright by `classifySpread`, the same undefined-risk reasoning Option C/D's long-only guard already applies. **Unverified against a live schema capture** — flagged loudly in the tool description and above; treat the first real spread order as the verification step. No spread trades placed yet; unvalidated in live conditions, log honestly regardless of outcome.
- **Market data now sourced from Robinhood's own MCP connector, preferred over Alpaca (Aug 25, 2026, direct user directive):** `get_equity_quotes`/`get_option_chains`/`get_equity_historicals` — this account's own live real-time feed — are now the default for quotes, chains, and Greeks across ALL accounts, not just this one; Alpaca's quote/bars/option-chain tools became the fallback (unavailable-connector case only). Native Greeks off `get_option_chains` replace the manual BSM derivation Alpaca's Greeks-less chain required, wherever the connector is used. Same day, follow-up: a new native tool `robinhood_get_sector_performance` (in `robinhood.ts`, one `get_equity_historicals` call per sector ETF, 11 total) replaced `alpaca_get_sector_performance` as the preferred sector-momentum source too — the original plan to leave sector data on Alpaca permanently (no Robinhood-connector batch-history endpoint) was superseded once the user asked for it to be rebuilt as a native Robinhood tool instead; `get_equity_historicals`' field shape is unverified against a live capture, unlike the quotes/chains tools confirmed 2026-08-06. Full detail in `PROTOCOL.md`'s STEP 2/3 and DATA SOURCES table.
- **Daily/weekly loss limits eliminated below $2,000 equity (Aug 24, 2026, direct user directive):** Option C and Option D's −20% daily / −35% weekly aggregate loss limits no longer apply while total account equity is under $2,000 — trading is not required to stop after a losing day or week at this account size. **This is a prompt-level policy only, not code-enforced** — unlike the per-trade risk-tier cap (`tierForEquity`, still fully in force and unchanged: ~25% of equity max risk per single trade under $1,000 equity) or the live confirmation-code gate, there was never a hard check in `robinhood.ts` stopping trading after a daily/weekly drawdown — the limit only ever worked because the persona was instructed to self-enforce it. Removing it removes a paper constraint, not a code guardrail; per-trade sizing and the confirmation-code requirement are the only things still bounding a bad session. The account reverts to the standard −20%/−35% limits automatically once equity reaches $2,000.

---

**Last Updated:** Aug 25, 2026 — Robinhood's MCP connector is now the preferred market-data source (quotes/chains/Greeks) across all accounts, Alpaca demoted to fallback except `alpaca_get_sector_performance`. Aug 24, 2026: Option E (multi-leg spreads) shipped: vertical/iron condor/iron butterfly/calendar/diagonal/straddle/strangle now execute as atomic combo orders. Unverified against a live Robinhood schema capture — see the warning at the top of this file. Daily/weekly loss limits eliminated while equity is under $2,000 (prompt-level policy only, not code-enforced — per-trade risk-tier cap is unchanged).
**Positions:** None
**Account:** Robinhood LIVE — Agentic (····3480), Margin, Level 3 options, ~$100
