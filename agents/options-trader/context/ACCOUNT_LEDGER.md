# 💰 QUANT ORACLE - ACCOUNT LEDGER

**Live tracking of all trades and account value**

---

## 🟢 CURRENT STATUS (May 11, 2026 — 3:15 PM EDT)

**Account Equity:** $104,554.07  
**Long Market Value:** $205,152.50 (AAPL 700 shares)  
**Open Positions:** 2  
  - AAPL: 700 shares @ $293.84 avg | Current $293.08 | Unrealized: -$535  
  - NVDA C222.50 May 11: 32 contracts | Working limit @ $0.61 (0DTE)  
**Options Buying Power:** ~$26 (post-order)

**Working Orders:**
  - AAPL Limit Sell @ $297.00 GTC (take profit — Order #4f8f21ec)
  - NVDA C222.50 Limit Buy @ $0.61 DAY (Order #e56d64f7)

**Status:** Active — bull market, NVDA explosive breakout day, AAPL flat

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
- **Current:** $293.08 × 700 = $205,156 | Unrealized: **-$535**

---

### **Trade #10b: AAPL STOCK LIMIT SELL (GTC)** 🟡 WORKING
- **Placed:** May 11, 2026 3:15 PM EDT
- **Symbol:** AAPL (stock)
- **Side:** SELL 700 shares
- **Type:** Limit @ $297.00
- **Order ID:** 4f8f21ec-0bfc-4a58-bb82-d4d2c8d41b46
- **Time in Force:** GTC (good till canceled)
- **Profit if filled:** ($297 - $293.84) × 700 = **+$2,212 (+1.1%)**
- **Note:** Shares held for this order — no separate stop possible (shares fully reserved)

**⚠️ STOP LOSS WORKAROUND:** Cannot place separate stop order while 700 shares are reserved for the limit sell. If AAPL breaks below $288.50, must CANCEL limit sell order first, then close at market.
- **Manual stop level:** $288.50 (structural support / -1.8% from avg entry)
- **Dollar risk if stop triggered:** ($293.84 - $288.50) × 700 = **-$3,738 (-3.6% of equity)**

---

### **Trade #11: NVDA CALL $222.50 (0DTE May 11, 2026)** 🟡 WORKING ORDER

- **Entry Date:** May 11, 2026 ~3:15 PM EDT
- **Symbol:** NVDA260511C00222500
- **Side:** BUY
- **Qty:** 32 contracts
- **Order Type:** Limit @ $0.61
- **Order ID:** e56d64f7-b839-4e11-93d7-dadf03661b67
- **Status:** PENDING FILL (working order, expires EOD today)
- **Total Entry Cost (if filled):** $1,952.00
- **Conviction:** 88/100

**Setup — Gamma Explosion Pattern:**
- NVDA consolidated $213-214 ALL morning (4 straight tight hourly bars)
- 1:00 PM: EXPLOSIVE break — $213 → $220.90 in ONE hour on 32M volume
- 2:00 PM: Continuation — $217 → $222.19 HIGH on another 32M volume candle
- Market regime: QQQ +1.8%, SPY +0.5%, NVDA +3.4% — maximum bull tape
- Highest option volume strike on entire chain: 144,422 contracts = **institutional flow confirmed**

**BSM Analysis:**
- S₀ = $221.15 | K = $222.50 | T = 0.001 yr | IV = 55%
- $d_1 = -0.339$ | $d_2 = -0.356$
- $N(d_1) = 0.367$ | $N(d_2) = 0.361$
- **Theoretical BSM Value: $0.87**
- **Market Premium (mid): $0.60**
- **Edge: +31% UNDERPRICED** → STRONG BUY (exceeds 15% threshold)
- PoP $N(d_2)$: **36.1%** chance of expiring ITM
- Bid/Ask spread: $0.02 / $0.60 = **3.3% ✅ LIQUID**

**Exit Plan (MANUAL — options brackets not supported by Alpaca):**
- **Stop loss:** Exit ALL if premium drops to $0.31 (NVDA fails below $220.50)
- **Target #1 (50%):** Exit 16 contracts at $1.22 (+100%) — NVDA ~$223.50
- **Target #2 (remaining 50%):** Exit 16 contracts at $1.83 (+200%) — NVDA ~$225+
- **Time stop:** MANDATORY EXIT by 3:45 PM — 0DTE theta terminal in final 15 min

**Risk/Reward:**
- Dollar Risk: 32 × ($0.61 - $0.31) × 100 = **$960 (0.92% of equity ✅)**
- Target #1 Profit: 16 × ($1.22 - $0.61) × 100 = **+$976**
- Target #2 Profit: 16 × ($1.83 - $0.61) × 100 = **+$1,952**
- **Total max profit if both targets hit: +$2,928 (+2.8% account)**
- Breakeven: NVDA @ $223.11 at expiration (+0.88% from $221.15)
- R/R at Target #1: 1:1 | R/R at full target: 1:3

---

## 📊 PERFORMANCE SUMMARY (New Account)

**Total Executed Trades:** 3 (+ 1 conversion)
**Account Equity:** $104,554.07 (+4.55% from $100,000)
**Open P&L:** -$535 (AAPL stock) + pending NVDA option fill

---

## 💡 LESSONS — STOP LOSS PLATFORM CONSTRAINT

**Key Learning — Alpaca Options:**
- ❌ Options bracket orders NOT supported (stop + take profit)
- ✅ Stock bracket orders supported (stop + take profit in single order)
- ✅ GTC limit sell on stocks works for take-profit management
- ⚠️ When all shares are held for a GTC limit sell, no separate stop order can be placed
- **Workaround:** Cancel limit sell → place stop market order if stop level breached

**Aggressive Trading Rules Added:**
- Set GTC limit sells on all stock positions immediately upon entry
- For options: track stop and target levels in ledger, exit manually
- When near 0DTE: reduce size to allow buffer for time decay risk
- Explosive breakout setups (consolidation + volume surge) = highest conviction trades

---

## ⏰ ACTIVE MONITORING

**NVDA C222.50 (0DTE — expires TODAY May 11):**
- [ ] Is NVDA holding above $221? If not, close immediately
- [ ] NVDA hits $223.50 → SELL 16 contracts (Target #1 @ $1.22)
- [ ] NVDA hits $225+ → SELL remaining 16 (Target #2 @ $1.83)
- [ ] **3:45 PM MANDATORY EXIT** — close all remaining contracts regardless

**AAPL 700 Shares (GTC Limit @ $297):**
- [ ] Monitor for AAPL push toward $297 (take profit auto-fires)
- [ ] MANUAL STOP: If AAPL breaks $288.50 → cancel limit sell, close at market
- [ ] Do NOT hold through earnings without reassessment

---

**Last Updated:** May 11, 2026 3:15 PM EDT  
**Positions:** AAPL 700sh (long, GTC sell @ $297) + NVDA C222.50 May11 (working 0DTE)  
**Account:** $104,554.07
