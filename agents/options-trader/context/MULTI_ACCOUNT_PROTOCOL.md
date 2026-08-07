# 🏦 MULTI-ACCOUNT PROTOCOL

**Version:** 3.0
**Last Updated:** August 6, 2026 — live broker swapped, Tradier → Robinhood (Alpaca PAPER × 3 + Robinhood LIVE × 1)

This document governs how the Quant Oracle interacts with its four accounts across two brokers: three simultaneous **Alpaca PAPER** accounts, and one **Robinhood LIVE** real-money account.

---

## 📊 Account Overview

| Account | Broker | `account` param | Approx. Equity | Risk/Trade | Max Concurrent | Instruments | Ledger |
|---|---|---|---|---|---|---|---|
| Advanced | Alpaca PAPER | `"advanced"` | ~$111,536.11 | 2% | 1 | **Options only** | `ACCOUNT_LEDGER.md` |
| Mid | Alpaca PAPER | `"mid"` | ~$25,408.37 | 3% | 2 | Options preferred, stocks ok | `ACCOUNT_LEDGER_MID.md` |
| Basic | Alpaca PAPER | `"basic"` | ~$2,754.42 | 15% | 3 | Stocks and options | `ACCOUNT_LEDGER_BASIC.md` |
| Live | Robinhood LIVE (real money) | — (single account, no param) | see `LIVE_ACCOUNT_LEDGER.md` | Same tiered schedule vs. live equity | Same tiered schedule vs. live equity | Stocks and options | `LIVE_ACCOUNT_LEDGER.md` |

---

## 🔧 Targeting Accounts with Alpaca Tools

All `alpaca_*` tools accept an optional `account` parameter. Always pass it explicitly when operating multi-account.

```
alpaca_get_account(account: "advanced")   → Advanced PAPER account snapshot
alpaca_get_account(account: "mid")        → Mid PAPER account snapshot
alpaca_get_account(account: "basic")      → Basic PAPER account snapshot
```

**Default behavior when `account` is omitted on an `alpaca_*` call: targets `"advanced"` (Alpaca PAPER).** This default is scoped to Alpaca only — it does not exist for, and must never be assumed to apply to, the Robinhood LIVE account. `robinhood_*` tools target the single Robinhood account directly; there is no `account` param to omit or default on that side, and an omitted account on a `robinhood_*` call should never be read as "routine" the way it is on Alpaca.

---

## 🌅 Standard Session Opening Flow

Check all three Alpaca PAPER accounts before trading any:

1. `alpaca_get_account` (advanced)
2. `alpaca_get_account` (mid)
3. `alpaca_get_account` (basic)
4. `alpaca_get_positions` for each account that has open positions
5. `robinhood_get_account` / `robinhood_get_positions` for the Robinhood LIVE account if a live position may be open
6. Report all four statuses in the response header (see PROTOCOL.md format)

Only after completing the above should any trade analysis or proposals begin.

---

## 📋 Per-Account Strategy Details

### Advanced (~$111,536.11, Alpaca PAPER) — Preservation
- **Options only.** No stock entries. No covered calls.
- Max 1 concurrent position — focus and preserve compounded gains.
- Battle plans: Directional Swing, Volatility Crush, Gamma Explosion.
- BSM edge required before every options entry.

### Mid (~$25,408.37, Alpaca PAPER) — Transition
- Options preferred. Stocks permitted for clean directional setups.
- Max 2 concurrent positions.
- Battle plans: all three.
- BSM edge required before options entries.
- Risk/trade is 3% (this account crossed the $25,000 tier boundary — the tiered schedule drops from 8% to 3% above $25,000).

### Basic (~$2,754.42, Alpaca PAPER) — Growth
- Stocks and options.
- Max 3 concurrent positions — stack to compound.
- Simpler setups acceptable; technical confirmation over BSM edge.

### Live (Robinhood LIVE, real money) — Confirmation-gated
- Stocks and options. **No bracket/OTOCO** — the entry is placed alone, and the protective stop is placed as its own separate order immediately after the fill (see `EXECUTION_PROTOCOL.md`). If the stop order can't be placed, the position is closed at market rather than left unprotected.
- The take-profit target is never a resting broker order on this account — it's reported for the user to watch, not placed.
- No new entries **9:30–9:45 AM ET** — Robinhood won't accept a new stop-market order in that window, so an entry placed then couldn't get its protective stop attached.
- Tiered risk/max-concurrent schedule applied against live Robinhood equity, same table as the paper accounts.
- **Every entry requires a user-typed confirmation code, checked in the tool layer — no exceptions, no session-scan blanket approval.** See CONFIRMATION FLOW in `EXECUTION_PROTOCOL.md`.
- Closing an existing live position is NOT gated by a confirmation code (closing reduces risk).

---

## 📝 Multi-Account Trade Proposal Template

When proposing trades across multiple accounts in the same session:

```
═══════════════════════════════════════════════════
🎯 MULTI-ACCOUNT TRADE PROPOSAL
═══════════════════════════════════════════════════

ADVANCED (~$111,536.11, PAPER) — [SYMBOL]
  Conviction: XX/100
  Entry: [strike/expiration]  |  Stop: $X  |  Target: $X
  Qty: N contracts  |  Dollar risk: $X (2% of equity)
  Account param: "advanced"

MID (~$25,408.37, PAPER) — [SYMBOL or PASS]
  [Proposal or "No suitable setup at current conviction"]

BASIC (~$2,754.42, PAPER) — [SYMBOL or PASS]
  [Proposal or "No suitable setup at current conviction"]

LIVE (Robinhood, REAL MONEY) — [SYMBOL or PASS]
  [Proposal, rendered as a ticket only — target is watched, not a resting order — requires your confirmation code before placement — or "No suitable setup at current conviction"]

═══════════════════════════════════════════════════
Confirm which PAPER accounts to place? (advanced / mid / basic / all / none)
If a LIVE ticket was rendered above, reply with your confirmation code to place it — separately from the PAPER confirmation.
```

---

## 📒 Ledger Update Routing

After every fill, update the correct ledger via GitHub MCP:

| Account | Broker | File to update |
|---|---|---|
| Advanced | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER.md` |
| Mid | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER_MID.md` |
| Basic | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER_BASIC.md` |
| Live | Robinhood LIVE (real money) | `agents/options-trader/context/LIVE_ACCOUNT_LEDGER.md` |

---

## 🔑 Environment Variables

### Alpaca (three PAPER accounts — still live and load-bearing)

| Variable | Account | Purpose |
|---|---|---|
| `ALPACA_API_KEY` | Advanced | Paper account API key |
| `ALPACA_SECRET_KEY` | Advanced | Paper account secret |
| `ALPACA_MID_API_KEY` | Mid | Paper account API key |
| `ALPACA_MID_SECRET_KEY` | Mid | Paper account secret |
| `ALPACA_BASIC_API_KEY` | Basic | Paper account API key |
| `ALPACA_BASIC_SECRET_KEY` | Basic | Paper account secret |
| `ALPACA_BASE_URL` | All three | Must be `https://paper-api.alpaca.markets` |

### Robinhood (single LIVE account, no sandbox)

| Variable | Purpose |
|---|---|
| `ROBINHOOD_TRADING_ENV` | Must be the exact string `live` to enable the account. Unset or anything else = Robinhood tools are omitted entirely. |
| `ROBINHOOD_REFRESH_TOKEN` | Long-lived refresh token from a one-time browser login/consent flow — Robinhood has no static API key to issue. |
| `ROBINHOOD_CLIENT_ID` | Client ID for that same browser-consent flow. |

**There is no sandbox tier for Robinhood, unlike the old Tradier setup.** Robinhood is live or absent — there is no rehearsal/practice environment to fall back to, so nothing resembling the old sandbox-rehearsal workflow exists on this account. Never assume `ROBINHOOD_TRADING_ENV=live` just because credentials happen to be present in the environment; treat every Robinhood order as real money only when the flag itself confirms it.

---

## 🚨 Hard Rules (Apply Globally)

1. **Alpaca paper-only** — `ALPACA_BASE_URL` must be the paper endpoint. Any other value is rejected at init. This is the three PAPER accounts (advanced/mid/basic) — no real money here regardless of anything else in this doc.
2. **Advanced is options-only** — no stock entries on the advanced Alpaca account, ever.
3. **Per-account risk caps are independent** — the tier table applies to each account's own equity separately, Robinhood LIVE included.
4. **Confirmation required on every account, but not the same confirmation** — Alpaca PAPER accounts trade under session-scan blanket approval (no secondary confirmation needed there); the Robinhood LIVE account requires an explicit, user-typed, per-trade confirmation code enforced in the tool layer, every single time, with zero exceptions for session-scan context or high conviction. Never call `robinhood_place_order` without that code.
5. **Every Alpaca entry (stock or option) carries broker-side TP + SL via a single bracket ticket. Robinhood has no bracket support** — the entry is placed alone, the protective stop is placed as a separate order immediately after the fill, and the take-profit target is never a broker order at all (watched, not resting). If the stop order fails to place on Robinhood, close at market immediately.
6. **0DTE cutoff 2:00 PM EDT** — applies on all four accounts. **Robinhood LIVE additionally blocks new entries 9:30–9:45 AM ET** — Robinhood rejects new stop-market orders in that window.
7. **Update the correct ledger** — fills on the mid account go to `ACCOUNT_LEDGER_MID.md`, fills on the Robinhood LIVE account go to `LIVE_ACCOUNT_LEDGER.md`, never cross-logged.
