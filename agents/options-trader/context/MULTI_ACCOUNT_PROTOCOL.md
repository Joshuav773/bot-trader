# 🏦 MULTI-ACCOUNT PROTOCOL

**Version:** 3.5
**Last Updated:** August 24, 2026 — Robinhood gained Option E: multi-leg spreads (vertical/iron condor/iron butterfly/calendar/diagonal/straddle/strangle) via `robinhood_place_spread_order`, placed as atomic combo orders

This document governs how the Quant Oracle interacts with its four accounts across two brokers: three simultaneous **Alpaca PAPER** accounts, and one **Robinhood LIVE** real-money account.

---

## 📊 Account Overview

| Account | Broker | `account` param | Approx. Equity | Risk/Trade | Max Concurrent | Instruments | Ledger |
|---|---|---|---|---|---|---|---|
| Advanced | Alpaca PAPER | `"advanced"` | ~$112,224 | 2% | 1 | Stocks + Options | `ACCOUNT_LEDGER.md` |
| Mid | Alpaca PAPER | `"mid"` | ~$25,365 | 3% | 2 | Options preferred, stocks ok | `ACCOUNT_LEDGER_MID.md` |
| Basic | Alpaca PAPER | `"basic"` | ~$2,821 | 15% | 3 | Stocks and options | `ACCOUNT_LEDGER_BASIC.md` |
| Live | Robinhood LIVE (real money) | — (single account) | ~$100 (Agentic ····3480) | **~25%** via −50% premium stop (Option C) or **~15%** via −30% stop (Option D) | **1** | **Cheap options ($0.15–$1.00 premium) on liquid $15–$150 underlyings, screened dynamically — Option C (swing) and Option D (scalp) both run every session, selected per-candidate** | `LIVE_ACCOUNT_LEDGER.md` |

---

## 🔴 ROBINHOOD LIVE — AGENTIC ACCOUNT ONLY (····3480)

> **HARD RULE: Oracle ONLY trades on Robinhood Agentic account ····3480.**
> The default margin account (····9959) has `agentic_allowed: false` and is NEVER touched for trading, ever.

| Account | Last 4 | Type | Options | `agentic_allowed` | Oracle Action |
|---|---|---|---|---|---|
| **Agentic** | **····3480** | Cash | **Level 2** | ✅ YES | **ONLY account for live trading** |
| Default | ····9959 | Margin | None set | ❌ NO | **NEVER — blocked by tool layer** |

---

## 🔧 Targeting Accounts with Alpaca Tools

All `alpaca_*` tools accept an optional `account` parameter. Always pass it explicitly when operating multi-account.

```
alpaca_get_account(account: "advanced")   → Advanced PAPER account snapshot
alpaca_get_account(account: "mid")        → Mid PAPER account snapshot
alpaca_get_account(account: "basic")      → Basic PAPER account snapshot
```

**Default behavior when `account` is omitted on an `alpaca_*` call: targets `"advanced"` (Alpaca PAPER).** This default is scoped to Alpaca only.

---

## 🌅 Standard Session Opening Flow

1. `alpaca_get_account` (advanced)
2. `alpaca_get_account` (mid)
3. `alpaca_get_account` (basic)
4. `alpaca_get_positions` for each account that has open positions
5. `robinhood_get_account` / `robinhood_get_positions` for the Robinhood LIVE Agentic account (····3480)
6. Pull SPY + QQQ quotes via Robinhood MCP (primary data source)
7. Report all four account statuses in the response header before any analysis

---

## 📋 Per-Account Strategy Details

### Advanced (~$112,224, Alpaca PAPER) — Preservation
- Stocks and options.
- Max 1 concurrent position.
- Battle plans: Directional Swing, Volatility Crush, Gamma Explosion.
- BSM edge required before every options entry.
- VIX gate: scalp only when VIX > 20; swing when VIX ≤ 20.

### Mid (~$25,365, Alpaca PAPER) — Transition
- Options preferred. Stocks permitted for clean directional setups.
- Max 2 concurrent positions.
- Risk/trade is 3% (above the $25,000 tier boundary).
- VIX gate: scalp only when VIX > 20; swing when VIX ≤ 20.

### Basic (~$2,821, Alpaca PAPER) — Growth
- Stocks and options.
- Max 3 concurrent positions.
- VIX gate: scalp only when VIX > 20; swing when VIX ≤ 20.

### Live — Robinhood LIVE Agentic Account (····3480, ~$100) — Option C (swing) + Option D (scalp), both always on
- **ONLY the Agentic account (····3480) is ever touched.**
- **Both screens run every session — no VIX or other macro precondition selects between them.** A candidate goes to **Option D (scalp)** if a real M5 trigger is firing on it; otherwise **Option C (swing)** applies. Only one is ever open at a time (1 concurrent position, either mode).
- **Option C (swing):** long calls/puts, screened dynamically for underlying $15–$150, premium $0.15–$1.00, 7–21 DTE, delta 0.20–0.40, liquidity floor volume ≥100/OI ≥500 — not a fixed watchlist, start from names like SMCI, UBER, OXY. Stop −50%/target +75% of premium. Max hold: hard exit by 3 DTE. Entry window 9:45 AM–3:45 PM ET.
- **Option D (scalp, added Aug 20, 2026):** same underlying/premium/liquidity screen, narrowed to 0–3 DTE, delta 0.30–0.50. Entry is M15-context + M5-trigger (5min level break + >1.5× volume, VWAP reclaim/rejection, ORB, flag break — reuses Alpaca's existing high-VIX scalp signals, but Robinhood's version isn't itself VIX-conditioned). Stop −30%/target +45% of premium. Max hold: exit if thesis hasn't played out within 30min, 2h hard cap. Entry window 9:45 AM–2:00 PM ET (tighter than Option C's). Full detail in `LIVE_ACCOUNT_LEDGER.md`.
- **Max deploy per trade: 50% of equity (~$50) on both. Max 1 concurrent position, 1 contract while equity < $500.**
- **Margin Individual account, Level 3 approved (upgraded from Cash Individual/Level 2, confirmed Aug 20, 2026).** Long options are still paid for in full premium regardless of account type — margin doesn't add leverage to buying calls/puts the way it does to spreads or naked positions. Level 3 permits spreads on Robinhood's side, but the tool (`robinhood.ts`) only builds single-leg orders — see LIVE_ACCOUNT_LEDGER.md's code-gap note. Option C and Option D remain single-leg long calls/puts only.
- **Daily/weekly loss limits: eliminated while total account equity is under $2,000 (added Aug 24, 2026, user directive).** At $2,000+, reverts to −20% daily / −35% weekly (scalp reaches the daily limit faster, since it can produce multiple round trips in one session where swing produces at most one). Prompt-level policy only, not code-enforced — the per-trade risk-tier cap (`tierForEquity`) is unchanged and is the only thing still bounding a single trade's loss.
- **No bracket/OTOCO** — entry placed alone, protective stop placed immediately after fill as separate order. If stop fails → close at market.
- The take-profit target is NEVER a resting broker order — reported for user to watch.
- No new entries **9:30–9:45 AM ET** (Robinhood stop-market window restriction).
- **Every entry requires a user-typed confirmation code, regardless of mode.** Closing is ungated.
- **Spread cap for this screen is 15% of premium**, not the general 5% options rule (unrealistic on a sub-$1 contract) — scoped to this account only, both modes.
- **Option E — multi-leg spreads (added Aug 24, 2026):** `robinhood_place_spread_order`/`robinhood_close_spread_order` place vertical spreads, iron condors, iron butterflies, calendars, diagonals, long straddles, and long strangles as ONE atomic combo order — structurally re-derived and risk-priced server-side (`option-spreads.ts`), never trusting the model's own claim. No protective stop (risk already bounded by construction); same confirmation-code requirement as every other Robinhood entry. Full detail in `LIVE_ACCOUNT_LEDGER.md`'s Spread Strategies section and `EXECUTION_PROTOCOL.md`'s Multi-Leg Spreads mechanics.

### Sizing Formula (Robinhood LIVE)
```
Option C (swing):
max_deploy   = equity × 0.50
contracts    = 1   (fixed while equity < $500)
cost_check   = contracts × premium × 100
IF cost_check > max_deploy → NO TRADE
stop_price   = premium × 0.50
target_price = premium × 1.75
max_risk     = contracts × premium × 100 × 0.50

Option D (scalp):
max_deploy   = equity × 0.50
contracts    = 1   (fixed while equity < $500)
cost_check   = contracts × premium × 100
IF cost_check > max_deploy → NO TRADE
stop_price   = premium × 0.70   (−30%)
target_price = premium × 1.45   (+45%)
max_risk     = contracts × premium × 100 × 0.30
```

### Growth Roadmap (Robinhood LIVE)
| Equity | Strategy |
|---|---|
| $100 (now) | Cheap-options screen, 1 contract, 50% max deploy |
| $250 | Same screen, up to 2 contracts per trade |
| $500 | Premium band widens to $0.15–$2.00; price band to $15–$300 |
| $1,000+ | Converge onto the shared tiered risk schedule + conviction-multiplier sizing |

**Option D (scalp) is available at every equity tier above — selected per-candidate, not gated by VIX or equity.**

---

## 📝 Multi-Account Trade Proposal Template

```
═══════════════════════════════════════════════════
🎯 MULTI-ACCOUNT TRADE PROPOSAL
═══════════════════════════════════════════════════

ADVANCED (~$112k, PAPER) — [SYMBOL]
  Conviction: XX/100
  Entry: [strike/expiration]  |  Stop: $X  |  Target: $X
  Qty: N contracts  |  Dollar risk: $X (2% of equity)
  Account param: "advanced"

MID (~$25k, PAPER) — [SYMBOL or PASS]
  [Proposal or "No suitable setup at current conviction"]

BASIC (~$2.8k, PAPER) — [SYMBOL or PASS]
  [Proposal or "No suitable setup at current conviction"]

LIVE — Robinhood Agentic (····3480, ~$100, REAL MONEY) — [Option C or D — SYMBOL or PASS]
  Mode: [Option C swing — no M5 trigger firing / Option D scalp — M5 trigger: <name it>]
  Max deploy: $50 (50% of ~$100) | Max risk: ~$25 (Option C, −50% stop) or ~$15 (Option D, −30% stop)
  Entry: $X premium | Stop/Target: −50%/+75% (Option C) or −30%/+45% (Option D), watched not resting
  Contracts: 1 | Hold: exit by 3 DTE (C) or 30min-no-progress/2h cap (D) | Window: 9:45 AM–3:45 PM ET (C) or 9:45 AM–2:00 PM ET (D)
  [Requires your confirmation code before placement]

═══════════════════════════════════════════════════
PAPER accounts (advanced/mid/basic): confirm to auto-execute
LIVE ticket: reply with your confirmation code to place
```

---

## 📒 Ledger Update Routing

| Account | Broker | File to update |
|---|---|---|
| Advanced | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER.md` |
| Mid | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER_MID.md` |
| Basic | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER_BASIC.md` |
| Live (Agentic ····3480) | Robinhood LIVE (real money) | `agents/options-trader/context/LIVE_ACCOUNT_LEDGER.md` |

---

## 🔑 Environment Variables

### Alpaca (three PAPER accounts)

| Variable | Account | Purpose |
|---|---|---|
| `ALPACA_API_KEY` | Advanced | Paper account API key |
| `ALPACA_SECRET_KEY` | Advanced | Paper account secret |
| `ALPACA_MID_API_KEY` | Mid | Paper account API key |
| `ALPACA_MID_SECRET_KEY` | Mid | Paper account secret |
| `ALPACA_BASIC_API_KEY` | Basic | Paper account API key |
| `ALPACA_BASIC_SECRET_KEY` | Basic | Paper account secret |
| `ALPACA_BASE_URL` | All three | Must be `https://paper-api.alpaca.markets` |

### Robinhood (single LIVE Agentic account ····3480)

| Variable | Purpose |
|---|---|
| `ROBINHOOD_TRADING_ENV` | Must be `live`. Unset = Robinhood tools omitted entirely. |
| `ROBINHOOD_REFRESH_TOKEN` | Long-lived refresh token from browser login/consent flow. |
| `ROBINHOOD_CLIENT_ID` | Client ID for that same browser-consent flow. |

---

## 🚨 Hard Rules (Apply Globally)

1. **Alpaca paper-only** — `ALPACA_BASE_URL` must be the paper endpoint.
2. **Robinhood LIVE = Agentic account (····3480) ONLY** — never route any order to ····9959.
3. **Per-account risk caps are independent** — each account's own equity tier applies separately.
4. **Platform-differentiated VIX rules:** Alpaca PAPER = VIX gate active (scalp only when VIX > 20). **Robinhood LIVE's Option C/D split is NOT VIX-gated** — both run every session; selection is per-candidate on whether a real M5 trigger is firing, same as it always was for Option C alone.
5. **Platform-differentiated risk:** Alpaca Advanced = 2%, Mid = 3%, Basic = 15%. Robinhood LIVE = ~25% of equity max loss via a −50%-of-premium stop (Option C) or ~15% via a −30%-of-premium stop (Option D), 50% max deploy either way, 1 concurrent position max.
6. **Robinhood LIVE instruments:** cheap options ($0.15–$1.00 premium) on liquid $15–$150 underlyings, screened dynamically each session — DTE/delta band depends on which strategy the candidate qualifies as (Option C: 7–21 DTE / 0.20–0.40 delta swing; Option D: 0–3 DTE / 0.30–0.50 delta scalp). See LIVE_ACCOUNT_LEDGER.md. No fixed watchlist.
7. **Confirmation required on Robinhood LIVE** — user-typed per-trade code, no exceptions, in either mode. Alpaca PAPER = session-scan blanket approval.
8. **Every Robinhood entry:** placed alone → stop placed separately immediately after fill → if stop fails, close at market. TP is watched, never a broker order. Applies to both Option C and Option D.
9. **0DTE cutoff 2:00 PM EDT** — Alpaca PAPER accounts, and also Robinhood LIVE's Option D scalp entries (same cutoff). **Robinhood LIVE additionally blocks entries 9:30–9:45 AM ET.** Option C holds are capped by a hard 3-DTE exit; Option D holds are capped by a 30min-no-progress exit with a 2h hard ceiling.
10. **Update the correct ledger** after every fill — never cross-log.
