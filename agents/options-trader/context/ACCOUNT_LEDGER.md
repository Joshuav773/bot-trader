# 💰 QUANT ORACLE - ACCOUNT LEDGER

**Live tracking of all trades and account value**

---

## 🟢 CURRENT STATUS (May 18, 2026 — 11:50 AM EDT)

**Account Equity:** $105,892.84
**Open Positions:** 1 (working limit order)
**Options Buying Power:** ~$105,682 (post-order)

**Working Orders:**
  - AMZN C267.50 May18 Limit Buy @ $0.42 DAY (Order #bfaaea2e) — PENDING FILL

**Status:** Active — AMZN bull flag breakout play, 0DTE

---

## ⚠️ PLATFORM LIMITATION — OPTIONS BRACKET ORDERS

**CRITICAL NOTE:** Alpaca does NOT support stop-loss or bracket orders on options.
Option exit levels below are tracked in conversation/ledger only — NOT enforced by broker.
**Manual exit discipline required.**

---

## 📈 COMPLETE TRADE HISTORY

### **Starting Capital (Original Account)**
**Date:** March 17, 2026 | **Amount:** $500.00

---

### **WEEK 1-3 (March 17 — April)** — See prior ledger entries
**Original account final P&L: -$8 (-1.6%)**

---

## 🆕 NEW ACCOUNT — Starting May 4, 2026
**Starting Capital: $100,000.00**

---

### **Trade #9: NVDA CALL $200 (0DTE May 4, 2026)** 🔴 EXPIRED
- Symbol: NVDA260504C00200000 | Qty: 10 contracts | Limit @ $0.77
- Status: Expired worthless — 0DTE. Cost: $770 (assumed lost)

---

### **Trade #10: AAPL CALL $292.50 → CONVERTED TO STOCK**
- **Entry Date:** May 7, 2026 ~3:11 PM EDT
- **Symbol:** AAPL260508C00292500 | 23 contracts @ $1.34
- **BSM Edge:** +9.7% underpriced | PoP: 38.8% | IV: 32.53%
- **Outcome:** Option expired ITM May 8 → **converted to 700 shares AAPL @ $293.84 avg**
- **Cost basis:** $205,688 (700 × $293.84)
- **Note:** AAPL/NVDA positions from May 11 — status unknown, presumed closed/expired

---

### **Trade #10b: AAPL STOCK LIMIT SELL (GTC)** — Status unknown post May 11
- **Placed:** May 11, 2026 3:15 PM EDT | Limit @ $297.00
- **Order ID:** 4f8f21ec-0bfc-4a58-bb82-d4d2c8d41b46

---

### **Trade #11: NVDA CALL $222.50 (0DTE May 11, 2026)** — Expired or filled
- **Entry Date:** May 11, 2026 ~3:15 PM EDT
- **Symbol:** NVDA260511C00222500 | 32 contracts | Limit @ $0.61
- **Order ID:** e56d64f7-b839-4e11-93d7-dadf03661b67
- **Status:** Was pending fill EOD May 11 — presumed expired worthless (0DTE)

---

### **Trade #12: AMZN CALL $267.50 (0DTE May 18, 2026)** 🟡 WORKING ORDER

- **Entry Date:** May 18, 2026 ~11:50 AM EDT
- **Symbol:** AMZN260518C00267500
- **Side:** BUY
- **Qty:** 5 contracts
- **Order Type:** Limit @ $0.42
- **Order ID:** bfaaea2e-9607-4f83-ba55-fd5641e94b98
- **Status:** PENDING FILL (working DAY order)
- **Total Entry Cost (if filled):** $210.00
- **Conviction:** 76/100

**Setup — Bull Flag Breakout Continuation (0DTE Gamma Play):**
- AMZN consolidated $261–$264 for 4+ hours (08:00–11:45 AM)
- 9AM EDT: EXPLOSIVE breakout $264 → $268.85 HOD (+1.8%) on 145x normal volume
- 10AM–11:35AM: Holding $265–$268 consolidation — bull flag forming
- Strongest name in scan: NVDA and TSLA both reversed from highs, AMZN holding gains
- Institutional volume confirmation: 43,352 contracts on $267.50 strike
- SPY broadly bullish on the session

**BSM Analysis:**
- S₀ = $266.33 | K = $267.50 | T = 0.003 yr | σ = 35% | r = 5%
- $d_1 = -0.183$ | $d_2 = -0.205$
- $N(d_1) = 0.427$ | $N(d_2) = 0.419$
- **Theoretical BSM Value: ~$0.42**
- **Market Premium (mid): $0.405**
- **Edge: ~Fair Value** (mild +3.7%)
- PoP $N(d_2)$: **41.9%** chance of expiring ITM
- Bid/Ask spread: $0.39/$0.42 = **7.1%** — acceptable for 0DTE

**Exit Plan (MANUAL — options brackets not supported by Alpaca):**
- **Stop loss:** Exit ALL if premium drops to $0.21 (-50%) — AMZN fails below $265.00
- **Take profit:** Exit ALL at $0.84 (+100%) — AMZN breaks $270+
- **Time stop:** MANDATORY EXIT by 3:30 PM — 0DTE theta terminal in final 30 min
- **Breakeven at expiry:** AMZN @ $267.92 (+0.60% from entry)

**Risk/Reward:**
- Dollar Risk: 5 × ($0.42 - $0.21) × 100 = **$105 (0.10% of equity ✅)**
- Max Profit: 5 × ($0.84 - $0.42) × 100 = **+$210 (+100%)**
- **R/R: 1:2**
- **EV: (0.419 × $210) - (0.581 × $105) = $88 - $61 = +$27**

---

## 📊 PERFORMANCE SUMMARY (New Account)

**Total Executed Trades:** 4 (+ 1 stock conversion)
**Account Equity:** $105,892.84 (+5.89% from $100,000)
**Open P&L:** Pending AMZN fill

**NOTE — RULE CHANGE:** Options only going forward. No stock trades.

---

## 💡 LESSONS — UPDATED

**Key Learning — Alpaca Options:**
- ❌ Options bracket orders NOT supported (stop + take profit)
- ✅ Stock bracket orders supported (stop + take profit in single order)
- ✅ GTC limit sells on stocks work for take-profit management
- ⚠️ $100k+ tier = preservation mode = max 2% risk per trade, 1 concurrent position
- **Options only rule added by user May 18, 2026**

**Sizing Discipline at $100k+ Tier:**
- Keep 0DTE options small (5–10 contracts max) — binary risk
- Prefer May 20+ expiry for directional plays — more theta buffer
- Only trade names holding gains, not names reversing from HOD
- Bull flag + volume surge = highest conviction setup
- MANDATORY time stop 3:30 PM on all 0DTE positions

---

## ⏰ ACTIVE MONITORING

**AMZN C267.50 (0DTE — expires TODAY May 18):**
- [ ] Confirm fill @ $0.42 (or better)
- [ ] Is AMZN holding above $265 flag support? If not, exit immediately
- [ ] Premium drops to $0.21 → EXIT ALL (stop loss)
- [ ] AMZN hits $270+ / premium reaches $0.84 → EXIT ALL (take profit)
- [ ] **3:30 PM MANDATORY EXIT** — close all remaining contracts regardless

---

**Last Updated:** May 18, 2026 11:50 AM EDT
**Positions:** AMZN C267.50 May18 (working 0DTE limit @ $0.42)
**Account:** $105,892.84
