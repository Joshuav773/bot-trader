# 📒 ACCOUNT LEDGER — MID ACCOUNT (~$20,000)

**Account:** Mid Paper  
**Alpaca credentials:** `ALPACA_MID_API_KEY` / `ALPACA_MID_SECRET_KEY`  
**`account` param value:** `"mid"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$20,000 |
| Tier | Transition (growth → preservation) |
| Risk per trade | 8% of equity |
| Max concurrent positions | 2 |
| Permitted instruments | Options preferred; stocks permitted |
| Daily loss limit | −5% of equity (~$1,000) |

**Notes:** Options are preferred on this account. BSM edge required before any options entry. Stocks permitted when a cleaner directional setup exists without an options chain.

---

## 📊 Sizing Example

```
Equity: $20,000  →  Tier cap = 8% = $1,600 max risk
Conviction: 78/100  →  75% of tier risk = $1,200
AAPL entry $185, structural stop $178  →  Risk per share = $7
Max qty = floor(1,200 / 7) = 171 shares
Notional = 171 × $185 = $31,635
```

**Options example:**
```
Equity: $20,000  →  Tier cap = 8% = $1,600 max risk
AAPL C200 entry $2.50, stop $1.25  →  Risk per contract = $125
Max qty = floor(1,600 / 125) = 12 contracts
Notional = 12 × $2.50 × 100 = $3,000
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
| Volatility Crush (spread) | 0 | 0 | 0 | — | — |
| Stock long | 0 | 0 | 0 | — | — |

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (5%) | Limit Hit? |
|---|---|---|---|---|---|
| — | $20,000 | — | — | −$1,000 | — |

---

## 🗒️ Lessons

*(Populated after first trades)*
