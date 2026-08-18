# 🏦 MULTI-ACCOUNT PROTOCOL

**Version:** 3.3
**Last Updated:** August 18, 2026 — Robinhood switched from Option B (QQQ proxy stock scalps) to Option C (cheap options on low-priced names)

This document governs how the Quant Oracle interacts with its four accounts across two brokers: three simultaneous **Alpaca PAPER** accounts, and one **Robinhood LIVE** real-money account.

---

## 📊 Account Overview

| Account | Broker | `account` param | Approx. Equity | Risk/Trade | Max Concurrent | Instruments | Ledger |
|---|---|---|---|---|---|---|---|
| Advanced | Alpaca PAPER | `"advanced"` | ~$112,224 | 2% | 1 | Stocks + Options | `ACCOUNT_LEDGER.md` |
| Mid | Alpaca PAPER | `"mid"` | ~$25,365 | 3% | 2 | Options preferred, stocks ok | `ACCOUNT_LEDGER_MID.md` |
| Basic | Alpaca PAPER | `"basic"` | ~$2,821 | 15% | 3 | Stocks and options | `ACCOUNT_LEDGER_BASIC.md` |
| Live | Robinhood LIVE (real money) | — (single account) | ~$100 (Agentic ····3480) | **~25%** via −50% premium stop (sub-$1k tier, Option C) | **1** | **Cheap options ($0.15–$1.00 premium) on liquid $15–$150 underlyings, screened dynamically** | `LIVE_ACCOUNT_LEDGER.md` |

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

### Live — Robinhood LIVE Agentic Account (····3480, ~$100) — Option C: Cheap Options on Low-Priced Names
- **ONLY the Agentic account (····3480) is ever touched.**
- **Strategy: long calls/puts, screened dynamically for underlying $15–$150, premium $0.15–$1.00, 7–21 DTE, delta 0.20–0.40, liquidity floor volume ≥100/OI ≥500** — not a fixed watchlist, start from names like SMCI, UBER, OXY. Replaces Option B (TQQQ/SQQQ/UVXY stock scalps) entirely as of Aug 18, 2026.
- **VIX gate:** not part of this screen (unchanged Alpaca-only concept — see per-account VIX gates above).
- **Max deploy per trade: 50% of equity (~$50). Stop bounds max loss to ~25% of equity (~$25). Max 1 concurrent position, 1 contract while equity < $500.**
- **Cash account** — full premium required upfront, no margin leverage.
- **Stop: −50% of premium. Target: +75% of premium.** Max hold: hard exit by 3 DTE regardless of P&L.
- **Entry window: 9:45 AM – 3:45 PM ET.**
- **Daily loss limit: −20% of equity. Weekly: −35%.**
- **No bracket/OTOCO** — entry placed alone, protective stop placed immediately after fill as separate order. If stop fails → close at market.
- The take-profit target is NEVER a resting broker order — reported for user to watch.
- No new entries **9:30–9:45 AM ET** (Robinhood stop-market window restriction).
- **Every entry requires a user-typed confirmation code.** Closing is ungated.
- **Spread cap for this screen is 15% of premium**, not the general 5% options rule (unrealistic on a sub-$1 contract) — scoped to this account only.

### Sizing Formula (Robinhood LIVE)
```
max_deploy   = equity × 0.50
contracts    = 1   (fixed while equity < $500)
cost_check   = contracts × premium × 100
IF cost_check > max_deploy → NO TRADE
stop_price   = premium × 0.50
target_price = premium × 1.75
max_risk     = contracts × premium × 100 × 0.50
```

### Growth Roadmap (Robinhood LIVE)
| Equity | Strategy |
|---|---|
| $100 (now) | Cheap-options screen, 1 contract, 50% max deploy |
| $250 | Same screen, up to 2 contracts per trade |
| $500 | Premium band widens to $0.15–$2.00; price band to $15–$300 |
| $1,000+ | Converge onto the shared tiered risk schedule + conviction-multiplier sizing |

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

LIVE — Robinhood Agentic (····3480, ~$100, REAL MONEY) — [SYMBOL or PASS]
  Max risk: ~$25 (via −50% premium stop) | Max deploy: $50 (50% of ~$100)
  Entry: $X premium | Stop: −50% at $X | Target: +75% at $X (watched, not resting)
  Contracts: 1 | Hold: exit by 3 DTE | Window: 9:45 AM–3:45 PM ET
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
4. **Platform-differentiated VIX rules:** Alpaca PAPER = VIX gate active (scalp only when VIX > 20). Robinhood LIVE's cheap-options screen doesn't use a VIX gate — it's a DTE/delta/premium screen, not a scalp framework.
5. **Platform-differentiated risk:** Alpaca Advanced = 2%, Mid = 3%, Basic = 15%. Robinhood LIVE = ~25% of equity max loss via a −50%-of-premium stop, 50% max deploy, 1 concurrent position max.
6. **Robinhood LIVE instruments:** cheap options ($0.15–$1.00 premium) on liquid $15–$150 underlyings, screened dynamically each session — see LIVE_ACCOUNT_LEDGER.md. No fixed watchlist.
7. **Confirmation required on Robinhood LIVE** — user-typed per-trade code, no exceptions. Alpaca PAPER = session-scan blanket approval.
8. **Every Robinhood entry:** placed alone → stop placed separately immediately after fill → if stop fails, close at market. TP is watched, never a broker order.
9. **0DTE cutoff 2:00 PM EDT** — Alpaca PAPER accounts. **Robinhood LIVE additionally blocks entries 9:30–9:45 AM ET** and holds are capped by a hard 3-DTE exit, not an intraday cutoff.
10. **Update the correct ledger** after every fill — never cross-log.
