# 🏦 MULTI-ACCOUNT PROTOCOL

**Version:** 1.0  
**Last Updated:** June 11, 2026

This document governs how the Quant Oracle interacts with three simultaneous paper accounts.

---

## 📊 Account Overview

| Account | `account` param | Approx. Equity | Risk/Trade | Max Concurrent | Instruments | Ledger |
|---|---|---|---|---|---|---|
| Advanced | `"advanced"` | ~$104k+ | 2% | 1 | **Options only** | `ACCOUNT_LEDGER.md` |
| Mid | `"mid"` | ~$20k | 8% | 2 | Options preferred, stocks ok | `ACCOUNT_LEDGER_MID.md` |
| Basic | `"basic"` | ~$2.5k | 15% | 3 | Stocks and options | `ACCOUNT_LEDGER_BASIC.md` |

---

## 🔧 Targeting Accounts with Alpaca Tools

All Alpaca tools accept an optional `account` parameter. Always pass it explicitly when operating multi-account.

```
alpaca_get_account(account: "advanced")   → Advanced account snapshot
alpaca_get_account(account: "mid")        → Mid account snapshot
alpaca_get_account(account: "basic")      → Basic account snapshot
```

Default behavior when `account` is omitted: targets `"advanced"`.

---

## 🌅 Standard Session Opening Flow

Check all three accounts before trading any:

1. `alpaca_get_account` (advanced)
2. `alpaca_get_account` (mid)
3. `alpaca_get_account` (basic)
4. `alpaca_get_positions` for each account that has open positions
5. Report all three statuses in the response header (see PROTOCOL.md format)

Only after completing the above should any trade analysis or proposals begin.

---

## 📋 Per-Account Strategy Details

### Advanced (~$104k+) — Preservation
- **Options only.** No stock entries. No covered calls.
- Max 1 concurrent position — focus and preserve compounded gains.
- Battle plans: Directional Swing, Volatility Crush, Gamma Explosion.
- BSM edge required before every options entry.

### Mid (~$20k) — Transition
- Options preferred. Stocks permitted for clean directional setups.
- Max 2 concurrent positions.
- Battle plans: all three.
- BSM edge required before options entries.

### Basic (~$2.5k) — Growth
- Stocks and options.
- Max 3 concurrent positions — stack to compound.
- Simpler setups acceptable; technical confirmation over BSM edge.

---

## 📝 Multi-Account Trade Proposal Template

When proposing trades across multiple accounts in the same session:

```
═══════════════════════════════════════════════════
🎯 MULTI-ACCOUNT TRADE PROPOSAL
═══════════════════════════════════════════════════

ADVANCED (~$104k+) — [SYMBOL]
  Conviction: XX/100
  Entry: [strike/expiration]  |  Stop: $X  |  Target: $X
  Qty: N contracts  |  Dollar risk: $X (2% of equity)
  Account param: "advanced"

MID (~$20k) — [SYMBOL or PASS]
  [Proposal or "No suitable setup at current conviction"]

BASIC (~$2.5k) — [SYMBOL or PASS]
  [Proposal or "No suitable setup at current conviction"]

═══════════════════════════════════════════════════
Confirm which accounts to place? (advanced / mid / basic / all / none)
```

---

## 📒 Ledger Update Routing

After every fill, update the correct ledger via GitHub MCP:

| Account | File to update |
|---|---|
| Advanced | `agents/options-trader/context/ACCOUNT_LEDGER.md` |
| Mid | `agents/options-trader/context/ACCOUNT_LEDGER_MID.md` |
| Basic | `agents/options-trader/context/ACCOUNT_LEDGER_BASIC.md` |

---

## 🔑 Environment Variables

| Variable | Account | Purpose |
|---|---|---|
| `ALPACA_API_KEY` | Advanced | API key |
| `ALPACA_SECRET_KEY` | Advanced | Secret key |
| `ALPACA_MID_API_KEY` | Mid | API key |
| `ALPACA_MID_SECRET_KEY` | Mid | Secret key |
| `ALPACA_BASIC_API_KEY` | Basic | API key |
| `ALPACA_BASIC_SECRET_KEY` | Basic | Secret key |
| `ALPACA_BASE_URL` | All | Must be `https://paper-api.alpaca.markets` |

---

## 🚨 Hard Rules (Apply Globally)

1. **Paper only** — `ALPACA_BASE_URL` must be the paper endpoint. Any other value is rejected at init.
2. **Advanced is options-only** — no stock entries on the advanced account, ever.
3. **Per-account risk caps are independent** — the tier table applies to each account's own equity separately.
4. **Confirmation required on every account** — never call `alpaca_place_order` without explicit user approval, even when placing the same thesis on multiple accounts.
5. **GTC for options TP limit sells** — applies on all accounts.
6. **0DTE cutoff 2:00 PM EDT** — applies on all accounts.
7. **Update the correct ledger** — fills on the mid account go to `ACCOUNT_LEDGER_MID.md`, not the advanced ledger.
