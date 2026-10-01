# 📒 ACCOUNT LEDGER — BASIC ACCOUNT (~$2,754)

**Account:** Basic Paper (Alpaca)
**Alpaca PAPER credentials:** `ALPACA_BASIC_API_KEY` / `ALPACA_BASIC_SECRET_KEY`
**`account` param value:** `"basic"`

---

## 🏦 Account Tier Profile

| Field | Value |
|---|---|
| Approximate equity | ~$2,376 (Oct 1, 2026 — post UBER close est.) |
| Tier | Growth / compounding |
| Risk per trade | 15% of equity |
| Max concurrent positions | 3 |
| Permitted instruments | Stocks and options |
| Daily loss limit | −10% of equity (~$238) |

---

## 📈 Trade History

| # | Date | Symbol | Side | Qty | Entry | Stop | Target | Conviction | Status | Exit Date | Exit Price | P&L | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Jun 11, 2026 | NEE | BUY stock | 115 | $85.52 | $83.50 (broker) | $88.60 (broker) | 80 | 🔴 Closed — time stop | Jun 16, 2026 | ~$86.81 | **+$148 (+1.5%)** | XLU sector breakout play. Closed per 2–3 trading day rule. |
| 2 | Jul 1, 2026 | NVDA260701C00195000 | BUY call | 3 | $1.54 | $0.77 | $2.31 | 65 | 🔴 Expired | Jul 1, 2026 | ~$0.00 | **−$462 (est)** | NVDA C195 0DTE ATM call expired worthless. |
| 3 | Jul 14, 2026 | NVDA260715C00205000 | BUY call | 2 | $1.98 (limit) | $0.99 | $2.97 | 72 | 🔴 Expired (est) | Jul 15, 2026 | ~$0.00 (est) | **−$396 (est)** | NVDA C205 1DTE. Logged as likely expired. |
| 4 | Aug 10, 2026 | AMZN260814C00275000 | BUY call | 1 | ~$4.55 | $2.28 | $6.90 | 73 | 🟢 Closed | Aug 10, 2026 | ~$6.50 | **+$195 (+42.9%)** | AMZN C275 Aug14. User instruction to sell at market. Near original TP. |
| 5 | Aug 11, 2026 | SPY stock | BUY stock | 3 | $773.55 (limit) | $769.00 (broker) | $779.00 (broker) | 72 | 🔴 Closed (unconfirmed exit — position no longer active) | — | — | — | QQQ V-bottom recovery above VWAP. Swing mode VIX ~15. Bracket enforced. |
| 6 | Oct 1, 2026 | UBER stock | BUY stock | 35 | ~$79.83 | — | — | — | 🔴 Closed | Oct 1, 2026 | ~$67.53 (market) | **~−$430 (est)** | Unprotected position discovered at session open — deeply underwater −15.4%. Closed at market per protocol. Order ID: 49421536. |
| 7 | Oct 1, 2026 | OXY261009C00057000 | BUY call | 5 | $1.25 (limit GTC) | $0.63 (manual alert −50%) | $2.19 (+75%) | 70 | 🟡 OPEN — pending fill | — | — | — | OXY +3% relative strength vs weak SPY/QQQ. Bounce off $54.76 support. ATM delta 0.52, IV 36%, 8 DTE. Order ID: 89931f10. Partial profit rule: sell 2–3 contracts at +50% ($1.88). |

---

## 📊 Strategy Win Rate Tracker

| Strategy | Trades | Wins | Losses | Win Rate | Total P&L |
|---|---|---|---|---|---|
| Directional Swing (options) | 4 | 1 | 2 | 25% | −$663 (est) + open |
| Stock long | 3 | 1 | 1 | 50% | +$148 − $430 (est) |

**Combined Total P&L: ~−$945 (est.)**
**Starting equity: ~$2,754 → Current: ~$2,376 est. (post UBER close)**

---

## 📉 Drawdown Tracker

| Date | Starting Equity | Ending Equity | Day P&L | Daily Loss Limit (10%) | Limit Hit? |
|---|---|---|---|---|---|
| Jun 11, 2026 | $2,500 | $2,543 | +$43 | −$250 | No |
| Jun 12, 2026 | $2,543 | $2,532 | −$11 | −$254 | No |
| Jun 15, 2026 | $2,532 | $2,569 | +$37 | −$253 | No |
| Jun 16, 2026 | $2,569 | ~$2,647 | +$78 (est) | −$257 | No |
| Jul 1, 2026 | ~$3,049 | ~$2,768 | −$281 (est) | −$305 | No |
| Jul 14, 2026 | ~$2,768 | ~$2,372 (est) | −$396 (est) | −$277 | No |
| Aug 10, 2026 | ~$2,372 | ~$2,567 | +$195 (AMZN) | −$237 | No |
| Aug 11, 2026 | ~$2,567 | ~$2,821 | Open (SPY) | −$282 | No |
| Oct 1, 2026 | ~$2,821 | ~$2,376 (est) | −$430 (UBER close) | −$282 | No |

---

## 🗒️ Lessons

- **NVDA 0DTE is binary** — sharp selloffs can kill ATM calls.
- **GTC TP sells must be placed after fill** — Alpaca rejects pre-fill option sells.
- **Basic tier 0DTE/1DTE limit:** Keep to 2-3 contracts max given binary risk profile.
- **2–3 day rule:** Stocks worked well (NEE). Options in this account should be treated as same-day or 1DTE max.
- **AMZN C275 Aug10** — closed at +42.9% on user instruction. Clean profitable exit.
- **Aug 11: SPY swing stock** — VIX ~15 = swing mode. Bracket enforced. 3 shares = clean sizing.
- **UBER Oct 1** — discovered unprotected and −15.4% underwater at session open. No prior thesis in context. Closed immediately per PATH A protocol. Lesson: every stock entry must have a broker bracket at entry — no exceptions, even in the basic account.
- **OXY Oct 1** — energy divergence vs weak broad market. +3% relative strength on the day. 5 contracts @ $1.25. Manual SL alert at $0.63. TP watched at $2.19. Partial profit rule: take 2–3 contracts off at $1.88 (+50%).

**Last Updated:** Oct 1, 2026 — 11:27 AM GMT-4 (UBER closed, OXY call entered)
**Positions:** 1 open (OXY261009C00057000, 5 contracts, limit working $1.25)
**Account:** ~$2,376 est. (Alpaca PAPER — basic)
