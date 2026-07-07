# 📒 ACCOUNT LEDGER — MID ACCOUNT (~$20,000)

**Account:** Mid Paper  
**Alpaca credentials:** `ALPACA_MID_API_KEY` / `ALPACA_MID_SECRET_KEY`  
**`account` param value:** `"mid"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$24,207 (Jul 1 open) |
| Tier | Transition (growth → preservation) |
| Risk per trade | 8% of equity |
| Max concurrent positions | 2 |
| Permitted instruments | Options preferred; stocks permitted |
| Daily loss limit | −5% of equity (~$1,210) |

---

## 📈 Trade History

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Jun 11, 2026 | NVDA260612C00202500 | BUY call | 3 | $2.57 | $1.29 | $3.86 | 85 | 🔴 Stopped | Jun 11, 2026 | ~$1.29 | **−$384 (−50%)** | NVDA bull flag 1DTE. Hit SL ~1hr after entry. |
| 2 | Jun 11, 2026 | AAPL260612C00290000 | BUY call | 6 | $2.38 | $1.19 | $3.57 | 88 | 🟢 TP Hit | Jun 11, 2026 | ~$4.00 (partial) + ~$3.85 (rest) | **+$927 (+65%)** | AAPL 1DTE ATM call. BSM underpriced 27%. Took 50% partial at ~$4.00 (+68%), closed rest at $3.85. |
| 3 | Jun 11, 2026 | AMZN260612C00237500 | BUY call | 6 | $2.15 | $1.08 | $3.23 | 82 | 🔴 Expired/Loss | Jun 12, 2026 | ~$1.93 | **−$132 (−10%)** | AMZN 1DTE ATM call. Entered late session. Position held overnight, lost value on open. |
| 4 | Jun 12, 2026 | FCX stock | BUY stock | 100 | $68.05 | $66.50 (broker) | $70.20 (broker) | 72 | 🟢 Win (est) | Jun 12, 2026 | ~$68.68 (est) | **+$363 (est)** | XLB sector leader, bull flag breakout. FCX options had >5% spread so went stock. Bracket enforced. |
| 5 | Jun 15, 2026 | AMZN260617C00242500 | BUY call | 5 | $5.10 | $2.60 | $7.79 | 75 | 🔴 Closed early | Jun 16, 2026 | ~$4.50 | **−$300 (−11.8%)** | AMZN 2DTE ITM call. AMZN moved up (+$4) but theta decay dominated. Closed Jun 16 — 1DTE, no momentum, TP too far ($250 needed). |
| 6 | Jul 1, 2026 | MSFT260701C00375000 | BUY call | 5 | $3.84 | $1.92 | $5.76 | 72 | 🟡 Open | — | — | — | MSFT C375 0DTE ATM call. Tight 1.8% spread. MSFT grinding intraday bull trend. SL/TP tracked manually (options bracket not supported). GTC TP limit sell to be placed after fill confirms. |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 5 | 1 | 4 | 20% | +$111 |
| Stock long | 1 | 1 | 0 | 100% | +$363 |

**Combined Total P&L: +$474**
**Starting equity: $20,000 → Current: ~$24,207 (+21.0%)**

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (5%) | Limit Hit? |
|---|---|---|---|---|---|
| Jun 11, 2026 | $20,000 | $20,543 | +$543 | −$1,000 | No |
| Jun 12, 2026 | $20,543 | $21,249 | +$706 | −$1,027 | No |
| Jun 15, 2026 | $21,249 | $21,447 | +$198 | −$1,062 | No |
| Jun 16, 2026 | $21,447 | ~$21,337 | −$110 | −$1,072 | No |
| Jul 1, 2026 | ~$24,207 | TBD | TBD | −$1,210 | TBD |

---

## 🗒️ Lessons

- **GTC TP limit sells on options must be placed AFTER entry fills** — Alpaca rejects pre-fill sell orders on options as uncovered shorts.
- **0DTE theta is brutal on slow movers** — MSFT C375 requires MSFT to push through $380+ today to profit.
- **1.8% spread = excellent liquidity** — MSFT options are tightly priced, minimizing slippage.
- **Conviction 72 → 50% tier risk** — $968 max risk, 5 contracts at $3.84 = $1,920 notional, $960 stop-risk.
