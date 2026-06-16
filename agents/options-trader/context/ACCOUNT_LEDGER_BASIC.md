# 📒 ACCOUNT LEDGER — BASIC ACCOUNT (~$2,500)

**Account:** Basic Paper  
**Alpaca credentials:** `ALPACA_BASIC_API_KEY` / `ALPACA_BASIC_SECRET_KEY`  
**`account` param value:** `"basic"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$2,647 |
| Tier | Growth / compounding |
| Risk per trade | 15% of equity |
| Max concurrent positions | 3 |
| Permitted instruments | Stocks and options |
| Daily loss limit | −10% of equity (~$265) |

**Notes:** Growth phase — higher risk per trade to compound meaningfully. Small absolute losses are recoverable in one good trade.

---

## 📊 Sizing Example

```
Equity: $2,500  →  Tier cap = 15% = $375 max risk
Conviction: 80/100  →  75% of tier risk = $281
AAPL entry $185, structural stop $178  →  Risk per share = $7
Max qty = floor(281 / 7) = 40 shares
Notional = 40 × $185 = $7,400  (within paper buying power)
Target TP +20% = $222
```

---

## 📈 Trade History

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Jun 11, 2026 | NEE | BUY stock | 115 | $85.52 | $83.50 (broker) | $88.60 (broker) | 80 | 🔴 Closed — time stop | Jun 16, 2026 | ~$86.81 | **+$148 (+1.5%)** | XLU sector breakout play. Entered on institutional volume surge. Broker bracket active throughout. Closed per 2–3 trading day rule (Thu→Tue = 3 days, target not reached). |
| 2 | Jun 12, 2026 | NEE | — | — | — | — | — | — | ⚠️ Note | — | — | — | The "May 27" NEE reference in earlier session notes was a PRIOR account trade. Basic account NEE was entered **June 11** (Thu) and closed **June 16** (Tue). |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 0 | 0 | 0 | — | — |
| Stock long | 1 | 1 | 0 | 100% | +$148 |
| Stock short | 0 | 0 | 0 | — | — |

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (10%) | Limit Hit? |
|---|---|---|---|---|---|
| Jun 11, 2026 | $2,500 | $2,543 | +$43 | −$250 | No |
| Jun 12, 2026 | $2,543 | $2,532 | −$11 | −$254 | No |
| Jun 15, 2026 | $2,532 | $2,569 | +$37 | −$253 | No |
| Jun 16, 2026 | $2,569 | ~$2,647 | +$78 (est) | −$257 | No |

---

## 🗒️ Lessons

- **2–3 day rule works:** NEE entered Thu Jun 11, position held through Monday, closed Tuesday with a small gain. Did not reach TP ($88.60) in the window. Exiting with +$148 vs holding for a $345 TP was the correct discipline.
- **Broker brackets are essential:** The stop ($83.50) and TP ($88.60) were broker-enforced OCO throughout. No manual intervention needed for exits.
- **XLU sector rotation play:** Utilities + Industrials leadership day (Jun 11) was the correct macro read. Trade was directionally correct, just didn't have the velocity to hit target in 3 days.
- **Basic account needs buying power awareness:** 115 shares of NEE at $85.52 = $9,834 notional on a $2,500 equity account — this used full 4x margin. No new trades possible while position was open. Size more conservatively next time to preserve optionality.
