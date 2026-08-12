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
| **Approximate equity** | **~$200.00** (as of Aug 11, 2026) |
| **Risk tier** | **$0–$1,000 → max 40% per trade = ~$80 max dollar risk** |
| Max concurrent positions | **1** (one trade at a time) |
| Permitted instruments | **TQQQ, SQQQ, UVXY stocks (primary). Cheap options ≤30% of equity as account grows.** |
| Confirmation requirement | **Every new entry requires a user-typed confirmation code before `robinhood_place_order` is called.** Closing via `robinhood_close_position` does not require a code. |

---

## 🎯 ROBINHOOD SCALP STRATEGY — Option B: QQQ Proxy Stock Scalps (Approved Aug 11, 2026)

### Philosophy
Trade TQQQ (3× long QQQ) when QQQ is bullish. Trade SQQQ (3× short QQQ) when QQQ is bearish. UVXY for confirmed VIX spike days only. Stock scalps — no options until equity grows to $500+.

### Instrument Universe
| Priority | Symbol | Direction | When |
|---|---|---|---|
| 🥇 Primary | **TQQQ** | Long (buy) | QQQ bullish bias, uptrend day |
| 🥇 Primary | **SQQQ** | Long (buy) | QQQ bearish bias, downtrend day |
| 🥈 Secondary | **UVXY** | Long (buy) | VIX spiking, fear event confirmed |
| ❌ Avoid | SPXL, SPXS, VIXY | — | Lower vol / lower liquidity |

> ⚠️ Always BUY the directional ETF — never short leveraged ETFs in a cash account.

### Risk Rules (New — Aug 11, 2026)
| Parameter | Value |
|---|---|
| Risk per trade | **40% of equity** (~$80 at $200) |
| Max deploy per trade | **80% of equity** (~$160 at $200) |
| Max concurrent positions | **1** — one trade at a time |
| Stop loss | **−1.0% from entry** (broker stop-market order, placed immediately after fill) |
| Take profit | **+2.0% from entry** (watched manually — never a resting broker order) |
| Min hold | Immediate if thesis fails |
| Max hold | **90 minutes** — exit at market if no move |
| VIX gate | **REMOVED** — scalp runs regardless of VIX level |
| Entry window | **9:45 AM – 1:30 PM GMT-4** |
| No entries after | **1:30 PM GMT-4** (leveraged ETFs decay late session) |
| Daily loss limit | **−20% of equity** (~$40) — stop all trading that day |
| Weekly loss limit | **−35% of equity** (~$70) — paper trade only until next Monday |

### Sizing Formula
```
max_deploy  = equity × 0.80
max_risk    = equity × 0.40
stop_dist   = entry_price × 0.01
shares      = floor(max_risk / stop_dist)
cost_check  = shares × entry_price
IF cost_check > max_deploy:
    shares  = floor(max_deploy / entry_price)
MINIMUM: 2 shares. If floor < 2 → NO TRADE.
```

### Scalp Signal Rules (QQQ-based)
```
All three required before entry:
  ✅ QQQ 5-min candle closes above/below key level
  ✅ Volume on that candle > 1.5× prior 5-candle avg
  ✅ VWAP direction confirms (above = bull, below = bear)

TQQQ → QQQ breaks UP with volume
SQQQ → QQQ breaks DOWN with volume
UVXY → VIX rising AND SPY breaking down
```

### Growth Roadmap
| Equity | Strategy |
|---|---|
| $200 (now) | TQQQ/SQQQ stock scalps, 2–4 shares |
| $300 | Same + UVXY calls on vol events |
| $500 | Begin QQQ 0DTE options (cheapest strikes) |
| $1,000 | SPY/QQQ 0DTE scalps unlock |
| $2,000+ | Full scalp framework matches Alpaca PAPER |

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
| QQQ Proxy Stock Scalp (TQQQ/SQQQ) | 0 | 0 | 0 | — | $0 |
| UVXY Volatility Scalp | 0 | 0 | 0 | — | $0 |

**Combined Total P&L: $0 (no trades placed)**
**Starting equity: ~$200.00 (Agentic account ····3480, Aug 11, 2026 — Option B rules active)**

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (20%) | Limit Hit? |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

---

## 🗒️ Lessons

- **AGENTIC ACCOUNT ONLY (Aug 10, 2026):** Oracle exclusively trades on Robinhood Agentic account ····3480. The default margin account ····9959 is completely off-limits.
- **Option B approved (Aug 11, 2026):** Strategy changed to QQQ proxy stock scalps using TQQQ/SQQQ/UVXY. No SPY/QQQ options until equity reaches $500+. Risk raised to 40% per trade, max deploy 80%, max 1 concurrent position.
- **VIX gate removed for Robinhood:** Scalp runs regardless of VIX level. VIX gate only applies to Alpaca PAPER accounts.
- **$200 starting equity → 2 shares TQQQ or 4 shares SQQQ max** per sizing formula.
- **Stop is −1% from entry, target is +2% (1:2 R/R).** Max hold 90 minutes.
- **Confirmation code required on every entry** — non-negotiable. Closing is ungated.
- Immediately after any fill, place the protective stop as its own separate order and confirm it's live. If it fails, close at market right away.

---

**Last Updated:** Aug 11, 2026 — Option B QQQ Proxy Scalp rules approved and active.
**Positions:** None
**Account:** Robinhood LIVE — Agentic (····3480), Cash, Level 2 options, ~$200
