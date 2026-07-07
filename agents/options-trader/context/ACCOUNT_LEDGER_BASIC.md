# 📒 ACCOUNT LEDGER — BASIC ACCOUNT (~$2,500)

**Account:** Basic Paper  
**Alpaca credentials:** `ALPACA_BASIC_API_KEY` / `ALPACA_BASIC_SECRET_KEY`  
**`account` param value:** `"basic"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$3,049 (Jul 1 open) |
| Tier | Growth / compounding |
| Risk per trade | 15% of equity |
| Max concurrent positions | 3 |
| Permitted instruments | Stocks and options |
| Daily loss limit | −10% of equity (~$305) |

---

## 📈 Trade History

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Jun 11, 2026 | NEE | BUY stock | 115 | $85.52 | $83.50 (broker) | $88.60 (broker) | 80 | 🔴 Closed — time stop | Jun 16, 2026 | ~$86.81 | **+$148 (+1.5%)** | XLU sector breakout play. Closed per 2–3 trading day rule. |
| 2 | Jul 1, 2026 | NVDA260701C00195000 | BUY call | 3 | $1.54 | $0.77 | $2.31 | 65 | 🟡 Open | — | — | — | NVDA C195 0DTE ATM call. Post-selloff bounce play. NVDA sold off sharply ($198→$194) on massive volume at 12:30, now at ~$195.95. SL/TP tracked manually. GTC TP limit sell to be placed after fill confirms. 50% conviction sizing (3 contracts, ~$225 max risk). |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 1 | 0 | 0 | — | Open |
| Stock long | 1 | 1 | 0 | 100% | +$148 |

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (10%) | Limit Hit? |
|---|---|---|---|---|---|
| Jun 11, 2026 | $2,500 | $2,543 | +$43 | −$250 | No |
| Jun 12, 2026 | $2,543 | $2,532 | −$11 | −$254 | No |
| Jun 15, 2026 | $2,532 | $2,569 | +$37 | −$253 | No |
| Jun 16, 2026 | $2,569 | ~$2,647 | +$78 (est) | −$257 | No |
| Jul 1, 2026 | ~$3,049 | TBD | TBD | −$305 | TBD |

---

## 🗒️ Lessons

- **NVDA 0DTE is binary** — the sharp $4 selloff at 12:30 on 2M+ shares was a clear catalyst. Bounce play at ATM is speculative but sized conservatively (3 contracts).
- **GTC TP sells must be placed after fill** — same lesson as mid account. Alpaca rejects pre-fill option sells.
- **Basic tier 0DTE limit:** Keep to 3-5 contracts max given binary risk profile.
- **2–3 day rule:** Stocks worked well (NEE). Options in this account should be treated as same-day only.
