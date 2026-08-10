# 📒 ACCOUNT LEDGER — MID ACCOUNT (~$25,408)

**Account:** Mid Paper (Alpaca)
**Alpaca PAPER credentials:** `ALPACA_MID_API_KEY` / `ALPACA_MID_SECRET_KEY`
**`account` param value:** `"mid"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$25,600 (est. post-AMZN close, Aug 10, 2026) |
| Tier | Transition (growth → preservation) |
| Risk per trade | 3% of equity (crossed the $25,000 tier boundary — was 8% below $25k, code now enforces 3%) |
| Max concurrent positions | 2 |
| Permitted instruments | Options preferred; stocks permitted |
| Daily loss limit | −5% of equity (~$1,280) |

---

## 📈 Trade History

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Jun 11, 2026 | NVDA260612C00202500 | BUY call | 3 | $2.57 | $1.29 | $3.86 | 85 | 🔴 Stopped | Jun 11, 2026 | ~$1.29 | **−$384 (−50%)** | NVDA bull flag 1DTE. Hit SL ~1hr after entry. |
| 2 | Jun 11, 2026 | AAPL260612C00290000 | BUY call | 6 | $2.38 | $1.19 | $3.57 | 88 | 🟢 TP Hit | Jun 11, 2026 | ~$4.00 (partial) + ~$3.85 (rest) | **+$927 (+65%)** | AAPL 1DTE ATM call. BSM underpriced 27%. Took 50% partial at ~$4.00 (+68%), closed rest at $3.85. |
| 3 | Jun 11, 2026 | AMZN260612C00237500 | BUY call | 6 | $2.15 | $1.08 | $3.23 | 82 | 🔴 Expired/Loss | Jun 12, 2026 | ~$1.93 | **−$132 (−10%)** | AMZN 1DTE ATM call. Entered late session. Position held overnight, lost value on open. |
| 4 | Jun 12, 2026 | FCX stock | BUY stock | 100 | $68.05 | $66.50 (broker) | $70.20 (broker) | 72 | 🟢 Win (est) | Jun 12, 2026 | ~$68.68 (est) | **+$363 (est)** | XLB sector leader, bull flag breakout. FCX options had >5% spread so went stock. Bracket enforced. |
| 5 | Jun 15, 2026 | AMZN260617C00242500 | BUY call | 5 | $5.10 | $2.60 | $7.79 | 75 | 🔴 Closed early | Jun 16, 2026 | ~$4.50 | **−$300 (−11.8%)** | AMZN 2DTE ITM call. AMZN moved up (+$4) but theta decay dominated. Closed Jun 16 — 1DTE, no momentum, TP too far ($250 needed). |
| 6 | Jul 1, 2026 | MSFT260701C00375000 | BUY call | 5 | $3.84 | $1.92 | $5.76 | 72 | 🔴 Expired | Jul 1, 2026 | ~$0.00 | **−$1,920 (est)** | MSFT C375 0DTE ATM call. Expired worthless — MSFT did not push through $380. |
| 7 | Jul 1, 2026 | MSFT stock | BUY stock | 83 | ~$393.94 | — | — | — | 🔴 Closed | Jul 23, 2026 | ~$382.00 | **~−$965** | MSFT stock long. No hard stop placed. Closed manually on Jul 23 amid broad tech selloff. Lesson: always set bracket on stock entries. |
| 8 | Jul 23, 2026 | AAPL stock | BUY stock | 101 | ~$312.74 | — | — | — | 🟢 Closed | Jul 23, 2026 | ~$319.89 | **+$722 (+2.3%)** | AAPL long — unprotected position detected. Closed at market immediately per zero-tolerance rule. Lesson: always bracket at entry. |
| 9 | Aug 10, 2026 | AMZN260814C00275000 | BUY call | 1 | ~$4.55 | $2.28 | $6.90 | 73 | 🟢 Closed | Aug 10, 2026 | ~$6.50 | **+$195 (+42.9%)** | AMZN C275 Aug14. User instruction to sell at market. Closed 11:25 AM GMT-4. Near original TP of $6.90. |
| 10 | Aug 10, 2026 | META260814C00600000 | BUY call | 1 | ~$10.50 | $5.25 | $15.75 | TBD | 🟡 OPEN | — | — | — | META C600 Aug14. Held per user instruction. SL $5.25 (manual alert), TP $15.75. Current ~$9.75 (−7.1%). Monitor closely — 4DTE remaining. |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 7 | 2 | 5 | 29% | −$1,614 |
| Stock long | 3 | 2 | 1 | 67% | +$120 |

**Combined Total P&L: −$1,494 (from starting equity)**
**Starting equity: $20,000 → Current: ~$25,600 est. (includes prior gains)**

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (5%) | Limit Hit? |
|---|---|---|---|---|---|
| Jun 11, 2026 | $20,000 | $20,543 | +$543 | −$1,000 | No |
| Jun 12, 2026 | $20,543 | $21,249 | +$706 | −$1,027 | No |
| Jun 15, 2026 | $21,249 | $21,447 | +$198 | −$1,062 | No |
| Jun 16, 2026 | $21,447 | ~$21,337 | −$110 | −$1,072 | No |
| Jul 1, 2026 | ~$24,207 | ~$25,612 | TBD | −$1,210 | No |
| Jul 23, 2026 | ~$25,612 | ~$24,647 | ~−$965 (MSFT) | −$1,281 | No |
| Jul 23, 2026 | ~$24,647 | ~$25,369 | +$722 (AAPL) | −$1,232 | No |
| Aug 10, 2026 | ~$25,369 | ~$25,564 | +$195 (AMZN) | −$1,268 | No |

---

## 🚨 OPEN POSITION — META C600 Aug14 (as of Aug 10, 2026)

- **Symbol:** META260814C00600000 | Qty: 1 contract
- **Entry:** ~$10.50 | **Current:** ~$9.75 | **Unrealized P&L:** −$75 (−7.1%)
- 🔴 **Manual SL Alert:** Close if META C600 drops to **$5.25**
- 🟢 **Manual TP Alert:** Close if META C600 reaches **$15.75** (+50% from entry)
- **Expiration:** Aug 14, 2026 (4DTE) — must exit by Aug 14 EOD

---

## 🗒️ Lessons

- **GTC TP limit sells on options must be placed AFTER entry fills** — Alpaca rejects pre-fill sell orders on options as uncovered shorts.
- **0DTE theta is brutal on slow movers** — MSFT C375 expired worthless; MSFT never pushed through $380.
- **Always set broker bracket on stock entries** — MSFT stock had no hard stop. Closed manually at −$965. A bracket would have enforced the exit earlier.
- **Zero tolerance on unprotected positions** — AAPL detected with no protection, closed at market immediately. Rule: act first, explain after.
- **Tool layer limitation** — GTC closing sells on existing longs are rejected as new short entries. Use `alpaca_close_position` for immediate exit.
- **Don't place GTC if tool rejects** — user preference: close at market immediately rather than manual dashboard steps.
- **AMZN C275 Aug10** — closed at +42.9% on user instruction. Original TP was $6.90 (+51.6%). Taking gains near target is always correct.
