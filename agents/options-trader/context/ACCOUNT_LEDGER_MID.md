# 📒 ACCOUNT LEDGER — MID ACCOUNT (~$25,408)

**Account:** Mid Paper (Alpaca)
**Alpaca PAPER credentials:** `ALPACA_MID_API_KEY` / `ALPACA_MID_SECRET_KEY`
**`account` param value:** `"mid"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$24,167 (Oct 13, 2026 est.) |
| Tier | Transition (growth → preservation) |
| Risk per trade | 3% of equity |
| Max concurrent positions | 2 |
| Permitted instruments | Options preferred; stocks permitted |
| Daily loss limit | −5% of equity (~$1,208) |

---

## 📈 Trade History

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Jun 11, 2026 | NVDA260612C00202500 | BUY call | 3 | $2.57 | $1.29 | $3.86 | 85 | 🔴 Stopped | Jun 11, 2026 | ~$1.29 | **−$384 (−50%)** | NVDA bull flag 1DTE. Hit SL ~1hr after entry. |
| 2 | Jun 11, 2026 | AAPL260612C00290000 | BUY call | 6 | $2.38 | $1.19 | $3.57 | 88 | 🟢 TP Hit | Jun 11, 2026 | ~$4.00 (partial) + ~$3.85 (rest) | **+$927 (+65%)** | AAPL 1DTE ATM call. BSM underpriced 27%. Took 50% partial at ~$4.00 (+68%), closed rest at $3.85. |
| 3 | Jun 11, 2026 | AMZN260612C00237500 | BUY call | 6 | $2.15 | $1.08 | $3.23 | 82 | 🔴 Expired/Loss | Jun 12, 2026 | ~$1.93 | **−$132 (−10%)** | AMZN 1DTE ATM call. Entered late session. Position held overnight, lost value on open. |
| 4 | Jun 12, 2026 | FCX stock | BUY stock | 100 | $68.05 | $66.50 (broker) | $70.20 (broker) | 72 | 🟢 Win (est) | Jun 12, 2026 | ~$68.68 (est) | **+$363 (est)** | XLB sector leader, bull flag breakout. FCX options had >5% spread so went stock. Bracket enforced. |
| 5 | Jun 15, 2026 | AMZN260617C00242500 | BUY call | 5 | $5.10 | $2.60 | $7.79 | 75 | 🔴 Closed early | Jun 16, 2026 | ~$4.50 | **−$300 (−11.8%)** | AMZN 2DTE ITM call. Closed Jun 16 — 1DTE, no momentum. |
| 6 | Jul 1, 2026 | MSFT260701C00375000 | BUY call | 5 | $3.84 | $1.92 | $5.76 | 72 | 🔴 Expired | Jul 1, 2026 | ~$0.00 | **−$1,920 (est)** | MSFT C375 0DTE ATM call. Expired worthless. |
| 7 | Jul 1, 2026 | MSFT stock | BUY stock | 83 | ~$393.94 | — | — | — | 🔴 Closed | Jul 23, 2026 | ~$382.00 | **~−$965** | MSFT stock long. No hard stop placed. Closed manually on Jul 23. |
| 8 | Jul 23, 2026 | AAPL stock | BUY stock | 101 | ~$312.74 | — | — | — | 🟢 Closed | Jul 23, 2026 | ~$319.89 | **+$722 (+2.3%)** | AAPL long — unprotected position detected. Closed at market immediately. |
| 9 | Aug 10, 2026 | AMZN260814C00275000 | BUY call | 1 | ~$4.55 | $2.28 | $6.90 | 73 | 🟢 Closed | Aug 10, 2026 | ~$6.50 | **+$195 (+42.9%)** | AMZN C275 Aug14. User instruction to sell at market. Near original TP. |
| 10 | Aug 10, 2026 | META260814C00600000 | BUY call | 1 | ~$10.50 | $5.25 | $15.75 | TBD | 🔴 Expired (est) | Aug 14, 2026 | ~$0.00 (est) | **~−$1,050 (est)** | META C600 Aug14. Held past expiry — logged as expired worthless. |
| 11 | Aug 11, 2026 | SPY stock | BUY stock | 16 | $773.55 (limit) | $769.00 (broker) | $779.00 (broker) | 72 | 🔴 Closed (est) | — | — | — | QQQ V-bottom recovery above VWAP. Swing mode VIX ~15. Bracket enforced. Status unconfirmed. |
| 12 | Oct 13, 2026 | AAPL261023C00345000 | BUY call | 1 | $6.25 (limit GTC) | $3.13 (manual alert −50%) | $10.94 (+75%) | 76 | 🟡 OPEN — pending fill | — | — | — | AAPL strongest mega-cap +1.46% vs flat SPY. BSM underpriced +21% ($6.25 market vs $7.55 fair). Delta 0.54 ATM, IV 24.52%, 10 DTE. Spread 4.0%. Order ID: c8758d55-10f3-4c50-9bba-3f1a4571efdf |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 8 | 2 | 5 | 25% | ~−$2,664 + open |
| Stock long | 4 | 2 | 1 | 67% | +$120 (est) |

**Combined Total P&L: ~−$2,544 (est.)**
**Starting equity: $20,000 → Current: ~$24,167 est.**

---

## 🚨 OPEN POSITIONS (Oct 13, 2026)

**Position 1 — AAPL Oct23 $345 Call (Trade #12):**
- **Symbol:** AAPL261023C00345000 | Qty: 1 contract
- **Entry:** $6.25 limit GTC (pending fill) | **Order ID:** c8758d55-10f3-4c50-9bba-3f1a4571efdf
- 🔴 **Manual SL Alert:** Close if AAPL261023C00345000 drops to **$3.13** (−50%)
- 🟢 **Manual TP Alert:** Close if AAPL261023C00345000 reaches **$10.94** (+75%)
- **Expiration:** Oct 23, 2026 (10 DTE) — exit by Oct 23 EOD
- **Partial profit rule:** Take 50% off at +50% gain ($9.38)

---

## 🗒️ Lessons

- **GTC TP limit sells on options must be placed AFTER entry fills** — Alpaca rejects pre-fill sell orders.
- **0DTE theta is brutal on slow movers** — MSFT C375 expired worthless.
- **Always set broker bracket on stock entries** — MSFT stock had no hard stop. Never again.
- **Zero tolerance on unprotected positions** — close at market immediately.
- **AMZN C275 Aug10** — closed at +42.9% on user instruction. Clean win.
- **Aug 11:** SPY swing long added. VIX ~15 = swing mode confirmed.
- **Oct 13:** AAPL Oct23 $345C — BSM framework firing cleanly. Market $6.25 vs fair $7.55 = +21% edge. 10 DTE gives enough time for AAPL's +1.46% momentum to extend. Spread 4% = clean execution. Conviction 76 = 75% tier risk.

**Last Updated:** Oct 13, 2026 — 11:01 AM GMT-4 (Trade #12 AAPL call entered)
**Positions:** 1 open (AAPL261023C00345000, 1 contract, limit working $6.25)
**Account:** ~$24,167 est. (Alpaca PAPER — mid)
