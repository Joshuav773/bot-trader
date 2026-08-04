# 🔴🔴🔴 LIVE ACCOUNT LEDGER — REAL MONEY (Tradier) 🔴🔴🔴

> **THIS IS NOT A PAPER ACCOUNT.** Every trade below (once any exist) was placed with real dollars through the live Tradier account. This ledger is the single source of truth for the live track record — do not confuse it with, or merge it into, `ACCOUNT_LEDGER.md` / `ACCOUNT_LEDGER_MID.md` / `ACCOUNT_LEDGER_BASIC.md`, which are all Alpaca PAPER.
>
> **Every entry on this account requires a user-typed confirmation code, enforced in the tool layer.** No session-scan blanket approval, no conviction-score override, no exceptions. Closing an existing live position is the one action that stays ungated (closing reduces risk). See the CONFIRMATION FLOW section of `EXECUTION_PROTOCOL.md` for the full two-path (PAPER vs. LIVE) procedure.

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Account | Tradier LIVE (real money — single account, no `account` param) |
| Environment flag | `TRADIER_TRADING_ENV=live` (credentials: `TRADIER_LIVE_API_KEY` / `TRADIER_LIVE_ACCOUNT_ID`) |
| Approximate equity | Not yet funded/verified in this document — pull `tradier_get_account` for the current live balance before relying on any number here |
| Tier | Same tiered risk/max-concurrent schedule as the Alpaca accounts, evaluated against live Tradier equity (25%/15%/8%/3%/2% by equity bracket — see `EXECUTION_PROTOCOL.md`'s Tiered Risk Schedule) |
| Permitted instruments | Stocks and options, single OTOCO ticket per entry (entry + take-profit + stop-loss attached atomically) |
| Confirmation requirement | **Every new entry requires a user-typed confirmation code before `tradier_place_order` is called.** Closing an existing position via `tradier_close_position` does not require a code. |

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
| Directional Swing (options) | 0 | 0 | 0 | — | $0 |
| Stock long/short | 0 | 0 | 0 | — | $0 |

**Combined Total P&L: $0 (no trades placed)**

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit | Limit Hit? |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

---

## 🗒️ Lessons

- No trades placed yet — no lessons to log. Once the first live trade is proposed, render the full ticket and wait for the user's confirmation code before calling `tradier_place_order`; log the code-confirmation step itself as part of the trade's notes so the ledger shows the gate was actually used, not bypassed.
- Shared tool-layer limitation with Alpaca: `tradier_place_order` always builds a new *entry* — `side: sell` is validated as a new short, not a close. GTC stop/limit closes on an existing long cannot be placed via that tool. Use `tradier_close_position` for an immediate market exit (ungated — closing reduces risk), or output manual GTC dashboard steps if a resting close order is genuinely needed. See `EXECUTION_PROTOCOL.md`.

---

**Last Updated:** Aug 3, 2026 — ledger created for the new dual-broker architecture (Alpaca PAPER × 3 + Tradier LIVE × 1).
**Positions:** None
**Account:** Tradier LIVE — real money, not yet traded
