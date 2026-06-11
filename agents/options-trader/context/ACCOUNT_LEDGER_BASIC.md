# 📒 ACCOUNT LEDGER — BASIC ACCOUNT (~$2,500)

**Account:** Basic Paper  
**Alpaca credentials:** `ALPACA_BASIC_API_KEY` / `ALPACA_BASIC_SECRET_KEY`  
**`account` param value:** `"basic"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$2,500 |
| Tier | Growth / compounding |
| Risk per trade | 15% of equity |
| Max concurrent positions | 3 |
| Permitted instruments | Stocks and options |
| Daily loss limit | −10% of equity (~$250) |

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

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| — | — | — | — | — | — | — | — | — | Account not yet live | — | — | — |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 0 | 0 | 0 | — | — |
| Stock long | 0 | 0 | 0 | — | — |
| Stock short | 0 | 0 | 0 | — | — |

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (10%) | Limit Hit? |
|---|---|---|---|---|---|
| — | $2,500 | — | — | −$250 | — |

---

## 🗒️ Lessons

*(Populated after first trades)*
