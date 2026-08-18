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
| Account Type | Cash Individual |
| Options Level | **Level 2** ✅ (long calls/puts, covered calls, cash-secured puts) |
| Agentic Trading | ✅ `agentic_allowed: true` |
| **⚠️ HARD RULE** | **ONLY ever trade on Agentic account ····3480. The default margin account ····9959 has `agentic_allowed: false` — NEVER touch it.** |
| Environment flag | `ROBINHOOD_TRADING_ENV=live` — no sandbox, this is real money |
| **Approximate equity** | **~$100.00** (as of Aug 18, 2026) |
| **Risk tier** | **$0–$1,000 → max ~25% of equity at risk per trade (~$25), via the −50% premium stop below — see Sizing Formula** |
| Max concurrent positions | **1** (one trade at a time) |
| Permitted instruments | **Long calls/puts only, screened per the dynamic rule below — no TQQQ/SQQQ/UVXY stock scalping (retired Aug 18, 2026).** |
| Confirmation requirement | **Every new entry requires a user-typed confirmation code before `robinhood_place_order` is called.** Closing via `robinhood_close_position` does not require a code. |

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
| Daily loss limit | **−20% of equity** (~$20) — stop all trading that day |
| Weekly loss limit | **−35% of equity** (~$35) — paper trade only until next Monday |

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

---

## ⚠️ ACCOUNT ROUTING RULES (Aug 10, 2026)

| Account | Last 4 | Type | Options | `agentic_allowed` | Oracle Action |
|---|---|---|---|---|---|
| **Agentic** | **····3480** | Cash | **Level 2** | ✅ YES | **ONLY account for all live trading** |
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
| Option C — Cheap Options Screen | 0 | 0 | 0 | — | $0 |

**Combined Total P&L: $0 (no trades placed)**
**Starting equity: ~$100.00 (Agentic account ····3480, Aug 18, 2026 — Option C rules active)**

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
- **Spread cap for this account's screen is 15% of premium, not the general 5% options rule** in EXECUTION_PROTOCOL.md — 5% is unrealistic on a sub-$1 contract. This override is scoped to Robinhood's cheap-options screen only.
- Historical: Option B (Aug 11–18, 2026) ran TQQQ/SQQQ/UVXY stock scalps with VIX gate removed, −1%/+2% stop/target, 90-minute max hold. No trades were ever placed under it. Superseded entirely — see git history for the full ruleset if ever needed.

---

**Last Updated:** Aug 18, 2026 — Option C (cheap options on low-priced names) approved and active, replacing Option B.
**Positions:** None
**Account:** Robinhood LIVE — Agentic (····3480), Cash, Level 2 options, ~$100
