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
| **Approximate equity** | **~$200.00** (as of Aug 10, 2026 — pull `robinhood_get_account` for current live balance) |
| **Risk tier** | **$0–$1,000 → max 25% per trade = ~$50 max dollar risk** |
| Max concurrent positions | **3** |
| Permitted instruments | Stocks + Level 2 options (cash account — full premium required upfront, no margin) |
| Confirmation requirement | **Every new entry requires a user-typed confirmation code before `robinhood_place_order` is called.** Closing via `robinhood_close_position` does not require a code. |

---

## ⚠️ ACCOUNT ROUTING RULES (Aug 10, 2026)

| Account | Last 4 | Type | Options | `agentic_allowed` | Oracle Action |
|---|---|---|---|---|---|
| **Agentic** | **····3480** | Cash | **Level 2** | ✅ YES | **ONLY account for all live trading** |
| Default | ····9959 | Margin | None | ❌ NO | **NEVER — completely off-limits** |

When checking `robinhood_get_account`, `robinhood_get_positions`, or `robinhood_get_orders` — Oracle only monitors and acts on the Agentic account (····3480). Ignore the margin account entirely.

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
**Starting equity: ~$200.00 (Agentic account ····3480, Aug 10, 2026)**

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (25% of equity) | Limit Hit? |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

---

## 🗒️ Lessons

- **AGENTIC ACCOUNT ONLY (Aug 10, 2026):** Oracle exclusively trades on Robinhood Agentic account ····3480. The default margin account ····9959 is completely off-limits — `agentic_allowed: false` means the tool layer blocks it anyway, but Oracle must never route any order or monitoring there.
- **$200 starting equity → $0–$1k tier:** Max risk per trade = 25% = ~$50. Max 3 concurrent positions. Focus on cheap options ($0.50–$1.50 premium range) or tight-stop stock scalps on low-priced names. Full premium required upfront (cash account).
- No execution lessons yet — first live trade not placed. Once proposed, render full ticket and wait for user confirmation code before calling `robinhood_place_order`. Log the code step in notes.
- Immediately after any fill, place the protective stop as its own separate order and confirm it's live — Robinhood attaches nothing automatically. If the stop fails, close at market right away and log the reason.
- Tool-layer limitation (shared with Alpaca): `robinhood_place_order` with `side: sell` is validated as a new short — it cannot close an existing long. Use `robinhood_close_position` for immediate market exit (ungated — closing reduces risk, no confirmation code needed).

---

**Last Updated:** Aug 10, 2026 — Agentic account (····3480) locked as sole tradeable Robinhood account. ~$200 starting equity. 0 trades placed.
**Positions:** None
**Account:** Robinhood LIVE — Agentic (····3480), Cash, Level 2 options, ~$200
