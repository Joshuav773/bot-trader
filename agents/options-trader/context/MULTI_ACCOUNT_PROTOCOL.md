# 🏦 MULTI-ACCOUNT PROTOCOL

**Version:** 3.2
**Last Updated:** August 11, 2026 — Robinhood Option B QQQ Proxy Scalp rules approved; platform-differentiated risk rules active

This document governs how the Quant Oracle interacts with its four accounts across two brokers: three simultaneous **Alpaca PAPER** accounts, and one **Robinhood LIVE** real-money account.

---

## 📊 Account Overview

| Account | Broker | `account` param | Approx. Equity | Risk/Trade | Max Concurrent | Instruments | Ledger |
|---|---|---|---|---|---|---|---|
| Advanced | Alpaca PAPER | `"advanced"` | ~$112,224 | 2% | 1 | Stocks + Options | `ACCOUNT_LEDGER.md` |
| Mid | Alpaca PAPER | `"mid"` | ~$25,365 | 3% | 2 | Options preferred, stocks ok | `ACCOUNT_LEDGER_MID.md` |
| Basic | Alpaca PAPER | `"basic"` | ~$2,821 | 15% | 3 | Stocks and options | `ACCOUNT_LEDGER_BASIC.md` |
| Live | Robinhood LIVE (real money) | — (single account) | ~$200 (Agentic ····3480) | **40%** (sub-$1k tier, Option B) | **1** | **TQQQ, SQQQ, UVXY stocks (primary)** | `LIVE_ACCOUNT_LEDGER.md` |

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

### Live — Robinhood LIVE Agentic Account (····3480, ~$200) — Option B QQQ Proxy Scalp
- **ONLY the Agentic account (····3480) is ever touched.**
- **Strategy: QQQ proxy stock scalps using TQQQ, SQQQ, UVXY.**
- **VIX gate: REMOVED** — Robinhood scalp runs regardless of VIX level.
- **Risk per trade: 40% of equity (~$80). Max deploy: 80% (~$160). Max 1 concurrent position.**
- **Cash account** — full premium required upfront for options, no margin leverage.
- **Stop: −1% from entry. Target: +2% from entry (1:2 R/R). Max hold: 90 minutes.**
- **Entry window: 9:45 AM – 1:30 PM GMT-4.** No entries after 1:30 PM.
- **Daily loss limit: −20% of equity. Weekly: −35%.**
- **No bracket/OTOCO** — entry placed alone, protective stop placed immediately after fill as separate order. If stop fails → close at market.
- The take-profit target is NEVER a resting broker order — reported for user to watch.
- No new entries **9:30–9:45 AM ET** (Robinhood stop-market window restriction).
- **Every entry requires a user-typed confirmation code.** Closing is ungated.

### Sizing Formula (Robinhood LIVE)
```
max_deploy  = equity × 0.80
max_risk    = equity × 0.40
stop_dist   = entry_price × 0.01   (1% stop)
shares      = floor(max_risk / stop_dist)
cost_check  = shares × entry_price
IF cost_check > max_deploy:
    shares  = floor(max_deploy / entry_price)
MINIMUM: 2 shares. If floor < 2 → NO TRADE.
```

### Growth Roadmap (Robinhood LIVE)
| Equity | Strategy |
|---|---|
| $200 (now) | TQQQ/SQQQ stock scalps |
| $300 | Same + UVXY calls on vol events |
| $500 | QQQ 0DTE options (cheapest strikes) |
| $1,000 | SPY/QQQ 0DTE scalps |
| $2,000+ | Full scalp framework |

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

LIVE — Robinhood Agentic (····3480, ~$200, REAL MONEY) — [TQQQ/SQQQ/UVXY or PASS]
  Max risk: $80 (40% of ~$200) | Max deploy: $160 (80%)
  Entry: $X | Stop: −1% at $X | Target: +2% at $X (watched, not resting)
  Shares: N | Hold: max 90 min | Window: 9:45–1:30 PM GMT-4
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
4. **Platform-differentiated VIX rules:** Alpaca PAPER = VIX gate active (scalp only when VIX > 20). Robinhood LIVE = VIX gate removed (scalp regardless of VIX).
5. **Platform-differentiated risk:** Alpaca Advanced = 2%, Mid = 3%, Basic = 15%. Robinhood LIVE = 40% (max deploy 80%), 1 concurrent position max.
6. **Robinhood LIVE instruments:** TQQQ, SQQQ, UVXY stocks until equity reaches $500. No options until $500+.
7. **Confirmation required on Robinhood LIVE** — user-typed per-trade code, no exceptions. Alpaca PAPER = session-scan blanket approval.
8. **Every Robinhood entry:** placed alone → stop placed separately immediately after fill → if stop fails, close at market. TP is watched, never a broker order.
9. **0DTE cutoff 2:00 PM EDT** — all four accounts. **Robinhood LIVE additionally blocks entries 9:30–9:45 AM ET** and 1:30 PM GMT-4 (leveraged ETF decay).
10. **Update the correct ledger** after every fill — never cross-log.
