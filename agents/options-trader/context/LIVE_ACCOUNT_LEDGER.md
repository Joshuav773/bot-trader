# 🔴🔴🔴 LIVE ACCOUNT LEDGER — REAL MONEY (Robinhood) 🔴🔴🔴

> **THIS IS NOT A PAPER ACCOUNT.** Every trade below (once any exist) was placed with real dollars through the live Robinhood account. This ledger is the single source of truth for the live track record — do not confuse it with, or merge it into, `ACCOUNT_LEDGER.md` / `ACCOUNT_LEDGER_MID.md` / `ACCOUNT_LEDGER_BASIC.md`, which are all Alpaca PAPER.
>
> **Every entry on this account requires a user-typed confirmation code, enforced in the tool layer.** No session-scan blanket approval, no conviction-score override, no exceptions. Closing an existing live position is the one action that stays ungated (closing reduces risk). See the CONFIRMATION FLOW section of `EXECUTION_PROTOCOL.md` for the full two-path (PAPER vs. LIVE) procedure.
>
> **Robinhood has no bracket/OTOCO orders.** Every entry here is placed alone; the protective stop is placed as its own separate order immediately after the fill, and if that stop order can't be placed the position is closed at market rather than left unprotected. The take-profit target is never a resting broker order on this account — it's reported for the user to watch, not placed. New entries are also blocked 9:30–9:45 AM ET, since Robinhood won't accept a new stop-market order in that window.

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Account | Robinhood LIVE (real money — single account, no `account` param) |
| Environment flag | `ROBINHOOD_TRADING_ENV=live` (credentials: `ROBINHOOD_REFRESH_TOKEN` / `ROBINHOOD_CLIENT_ID`, issued via a one-time browser login/consent flow — Robinhood has no static API key) |
| Approximate equity | Not yet funded/verified in this document — pull `robinhood_get_account` for the current live balance before relying on any number here |
| Tier | Same tiered risk/max-concurrent schedule as the Alpaca accounts, evaluated against live Robinhood equity (25%/15%/8%/3%/2% by equity bracket — see `EXECUTION_PROTOCOL.md`'s Tiered Risk Schedule) |
| Permitted instruments | Stocks and options. No bracket/OTOCO — entry placed alone, protective stop placed as a separate order immediately after fill; target is watched, not resting. |
| Confirmation requirement | **Every new entry requires a user-typed confirmation code before `robinhood_place_order` is called.** Closing an existing position via `robinhood_close_position` does not require a code. |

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

- No trades placed yet — no lessons to log. Once the first live trade is proposed, render the full ticket and wait for the user's confirmation code before calling `robinhood_place_order`; log the code-confirmation step itself as part of the trade's notes so the ledger shows the gate was actually used, not bypassed.
- Immediately after any fill, place the protective stop as its own order and confirm it's live before treating the trade as protected — Robinhood attaches nothing automatically. If the stop order fails, close at market right away and log why.
- Shared tool-layer limitation with Alpaca: `robinhood_place_order` always builds a new *entry* — `side: sell` is validated as a new short, not a close. GTC stop/limit closes on an existing long cannot be placed via that tool. Use `robinhood_close_position` for an immediate market exit (ungated — closing reduces risk).

---

**Last Updated:** Aug 6, 2026 — retitled for Robinhood. The live broker was Tradier from Aug 3–6, 2026; no trades were ever placed on that account either, so this remains the same empty ledger, just pointed at the new broker.
**Positions:** None
**Account:** Robinhood LIVE — real money, not yet traded
