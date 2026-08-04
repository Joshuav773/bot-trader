# 📒 ACCOUNT LEDGER — BASIC ACCOUNT (~$2,754)

**Account:** Basic Paper (Alpaca)
**Alpaca PAPER credentials:** `ALPACA_BASIC_API_KEY` / `ALPACA_BASIC_SECRET_KEY`
**`account` param value:** `"basic"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | $2,754.42 (verified Aug 3, 2026) |
| Tier | Growth / compounding |
| Risk per trade | 15% of equity |
| Max concurrent positions | 3 |
| Permitted instruments | Stocks and options |
| Daily loss limit | −10% of equity (~$275) |

---

## 📈 Trade History

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Jun 11, 2026 | NEE | BUY stock | 115 | $85.52 | $83.50 (broker) | $88.60 (broker) | 80 | 🔴 Closed — time stop | Jun 16, 2026 | ~$86.81 | **+$148 (+1.5%)** | XLU sector breakout play. Closed per 2–3 trading day rule. |
| 2 | Jul 1, 2026 | NVDA260701C00195000 | BUY call | 3 | $1.54 | $0.77 | $2.31 | 65 | 🔴 Expired | Jul 1, 2026 | ~$0.00 | **−$462 (est)** | NVDA C195 0DTE ATM call expired worthless (prior session). |
| 3 | Jul 14, 2026 | NVDA260715C00205000 | BUY call | 2 | $1.98 (limit) | $0.99 | $2.97 | 72 | 🟡 Open (pending fill) | — | — | — | NVDA gap-down bounce: Stock surged from $204.35 → $207.35 on massive volume at 11AM. ATM C205 1DTE. BSM Δ=0.489, σ=48.5%, spread 1% ($0.02). PoP N(d₂)~49%. 50% conviction sizing (2 contracts, ~$198 max risk). GTC TP limit sell to be placed after fill. |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 2 | 0 | 1 | 0% | −$462 (est) |
| Stock long | 1 | 1 | 0 | 100% | +$148 |

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (10%) | Limit Hit? |
|---|---|---|---|---|---|
| Jun 11, 2026 | $2,500 | $2,543 | +$43 | −$250 | No |
| Jun 12, 2026 | $2,543 | $2,532 | −$11 | −$254 | No |
| Jun 15, 2026 | $2,532 | $2,569 | +$37 | −$253 | No |
| Jun 16, 2026 | $2,569 | ~$2,647 | +$78 (est) | −$257 | No |
| Jul 1, 2026 | ~$3,049 | ~$2,768 | −$281 (est) | −$305 | No |
| Jul 14, 2026 | ~$2,768 | TBD | TBD | −$277 | TBD |

---

## 🗒️ Lessons

- **NVDA 0DTE is binary** — the sharp $4 selloff at 12:30 on 2M+ shares was a clear catalyst. Bounce play at ATM is speculative but sized conservatively.
- **GTC TP sells must be placed after fill** — Alpaca rejects pre-fill option sells.
- **Basic tier 0DTE/1DTE limit:** Keep to 2-3 contracts max given binary risk profile.
- **2–3 day rule:** Stocks worked well (NEE). Options in this account should be treated as same-day or 1DTE max.
- **Jul 14 note:** Tech sector under pressure (QQQ gapped down, MSFT fell $8 intraday). NVDA bounce play off gap-fill support with volume confirmation. 1DTE expires Jul 15 — must monitor and exit by EOD if not profitable.
