# 💰 QUANT ORACLE - ACCOUNT LEDGER

**Live tracking of all trades and account value**

---

## 🟢 CURRENT STATUS (May 27, 2026)

**Account Equity (Alpaca Live):** $104,300.29
**Open Positions:** 1 — GOOGL stock long (200 shares, bracket order active)
**Cash:** $104,300.29 (pre-fill)
**Options Buying Power:** $104,300.29
**Working Orders:** GOOGL limit buy 200 @ $391.50 | SL $385.00 | TP $398.06

---

## ⚠️ PLATFORM LIMITATION — OPTIONS BRACKET ORDERS

**CRITICAL NOTE:** Alpaca does NOT support stop-loss or bracket orders on options.
Option exit levels below are tracked in conversation/ledger only — NOT enforced by broker.
**Manual exit discipline required.**
**STOCK bracket orders ARE supported (stop + take profit OCO) ✅**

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

### **Trade #9: NVDA CALL $200 (0DTE May 4, 2026)** 🔴 STOPPED OUT
- **Symbol:** NVDA260504C00200000 | Qty: 10 contracts
- **Entry:** Filled @ **$0.69** (limit was $0.77 — better fill)
- **Exit:** Stop loss triggered same day — sold @ **$0.36**
- **Entry Cost:** 10 × $0.69 × 100 = $690
- **Exit Proceeds:** 10 × $0.36 × 100 = $360
- **Realized P&L: -$330 (-47.8%)** 🔴

---

### **Trade #9b: NVDA CALL $205 (0DTE May 5, 2026)** 🔴 EXPIRED
- **Symbol:** NVDA260506C00205000 | Qty: 9 contracts
- **Entry:** Filled @ **$0.21** (limit was $0.23)
- **Exit:** No exit order placed — expired worthless EOD
- **Entry Cost:** 9 × $0.21 × 100 = **$189**
- **Realized P&L: -$189 (-100%)** 🔴

---

### **Trade #10: AAPL CALL $292.50 (May 7–8, 2026)** 🔴 COMPLEX
- **Entry Date:** May 7, 2026 ~3:11 PM EDT
- **Symbol:** AAPL260508C00292500 | 23 contracts @ **$1.34**
- **Entry Cost:** 23 × $1.34 × 100 = $3,082
- **BSM Edge:** +9.7% underpriced | PoP: 38.8% | IV: 32.53%
- **Partial auto-liquidation (May 8):** 16 contracts auto-liquidated by Alpaca @ **$0.91**
  - Proceeds: 16 × $0.91 × 100 = $1,456
- **Remaining 7 contracts:** Converted to 700 AAPL shares (ITM expiry)
  - Effective cost basis: 700 × $293.84 = **$205,688**
- **Options net P&L (partial):** $1,456 − (16/23 × $3,082) = $1,456 − $2,143 = **-$687**

---

### **Trade #10b: AAPL STOCK — Sell May 11, 2026** 🔴 SMALL LOSS
- **Position:** 700 shares AAPL (cost basis $205,688 from option assignment)
- **GTC Limit @ $297** placed May 11 → **CANCELED** (never reached target)
- **Market Sell:** May 11 @ 3:55 PM EDT — 700 shares @ **$292.94**
- **Proceeds:** 700 × $292.94 = $205,058
- **Realized P&L: -$630 (-0.3%)** 🔴

---

### **Trade #11: NVDA CALL $222.50 (0DTE May 11, 2026)** 🔴 EXPIRED
- **Entry Date:** May 11, 2026 ~3:14 PM EDT
- **Symbol:** NVDA260511C00222500 | 32 contracts
- **Entry:** Filled @ **$0.52** (limit was $0.61 — better fill)
- **Entry Cost:** 32 × $0.52 × 100 = **$1,664**
- **Exit attempts:** Two limit sells placed (16 @ $1.22, 16 @ $1.83) — both EXPIRED unfilled EOD
- **Outcome:** 0DTE expired worthless
- **Realized P&L: -$1,664 (-100%)** 🔴

---

### **Trade #12: AMZN CALL $267.50 (0DTE May 18, 2026)** 🔴 EXPIRED
- **Entry Date:** May 18, 2026 ~11:50 AM EDT
- **Symbol:** AMZN260518C00267500 | 5 contracts
- **Entry:** Filled @ **$0.31** (limit was $0.42 — better fill)
- **Entry Cost:** 5 × $0.31 × 100 = **$155**
- **Outcome:** AMZN did not sustain $267.50+. Option expired worthless EOD
- **Realized P&L: -$155 (-100%)** 🔴

---

### **Trade #13: AAPL CALL $295 (May 12–13, 2026)** 🟢 WINNER
- **Entry Date:** May 12, 2026 ~11:05 AM EDT
- **Symbol:** AAPL260513C00295000 | 25 contracts
- **Entry:** Filled @ **$1.62**
- **Entry Cost:** 25 × $1.62 × 100 = **$4,050**
- **Exit:** Limit sell @ $2.44 filled May 13, 2026 @ 11:31 AM EDT
- **Exit Proceeds:** 25 × $2.44 × 100 = **$6,100**
- **Realized P&L: +$2,050 (+50.6%)** 🟢

---

### **Trade #14: META CALL $600 (May 12–13, 2026)** 🟢 WINNER
- **Entry Date:** May 12, 2026 ~11:10 AM EDT
- **Symbol:** META260513C00600000 | 7 contracts
- **Entry:** Filled @ **$5.50**
- **Entry Cost:** 7 × $5.50 × 100 = **$3,850**
- **Exit:** Limit sell @ $7.00 filled May 13, 2026 @ 11:39 AM EDT
- **Exit Proceeds:** 7 × $7.00 × 100 = **$4,900**
- **Realized P&L: +$1,050 (+27.3%)** 🟢

---

### **Trade #15: NVDA CALL $225 (May 13, 2026)** 🚫 CANCELED — NO FILL
- **Symbol:** NVDA260513C00225000 | 31 contracts | Limit @ $1.30
- **Status:** Order placed May 13 but **CANCELED** (never filled)
- **P&L: $0** (no position taken)

---

### **Trade #16: NVDA CALL $227.50 (May 20, 2026)** 🔴 PRESUMED CLOSED
- **Entry Date:** May 20, 2026 ~11:53 AM EDT
- **Symbol:** NVDA260522C00227500 | 3 contracts @ **$5.45**
- **Entry Cost:** 3 × $5.45 × 100 = **$1,635**
- **Status:** Expired May 22, 2026 — outcome TBD at next reconciliation
- **Note:** Position cleared from Alpaca (0 open positions as of May 27)

---

### **Trade #17: GOOGL STOCK LONG (May 27, 2026)** 🟡 OPEN / WORKING
- **Entry Date:** May 27, 2026 ~10:15 AM EDT
- **Symbol:** GOOGL | Qty: **200 shares**
- **Order Type:** Limit Buy @ **$391.50** (bracket order)
- **Entry Cost (est):** 200 × $391.50 = **$78,300**
- **Conviction:** 82/100 | Risk tier: 75% of 2% ($1,565 max risk)
- **Stop Loss (broker-enforced):** **$385.00** (-$6.50/share = -1.66%)
- **Take Profit (broker-enforced):** **$398.06** (+$6.56/share = +1.68%)
- **Dollar risk at stop:** 200 × $6.50 = **$1,300** (1.25% of equity ✅)
- **Dollar gain at TP:** 200 × $6.56 = **$1,312**
- **R/R Ratio:** 1.01:1 (tight — pure momentum play)
- **Break Even:** $391.50 (entry price)
- **% Move to BEP:** 0% (limit entry = breakeven)

**Thesis:**
- XLC Communications sector leadership confirmed
- 80x institutional volume surge in 13:00 hour (2.98M vs 18k avg)
- GOOGL consolidating at session high into close
- BSM fair value ~$6.82 on ATM options → no IV edge but directional momentum
- SPY $750.59 holding near highs, post-Memorial Day
- Bracket order fully automated — no manual intervention needed

**Exit Plan:**
- ✅ Broker-enforced stop @ $385.00 (invalidation = gap below breakout zone)
- ✅ Broker-enforced TP @ $398.06 (target = clean $398 resistance)
- ⏰ Time stop: If not triggered by EOD, will expire (DAY order)
- ⚠️ Monitor for: GOOGL reversal below $388 = thesis weakening

**Alpaca Order ID:** 3a02dc8a-99d1-494a-a761-7ab4dfcf961b

---

## 📊 PERFORMANCE SUMMARY (New Account)

**Starting Capital:** $100,000.00
**Current Equity (Live):** $104,300.29
**Total Return: +4.30%** ✅ *(reflects NVDA #16 close + account drawdown)*

### Realized P&L Breakdown:

| Trade | Symbol | P&L | Result |
|---|---|---|---|
| #9 | NVDA C200 (May 4) | -$330 | 🔴 Stop loss |
| #9b | NVDA C205 (May 5) | -$189 | 🔴 Expired |
| #10 | AAPL C292.50 options (partial) | -$687 | 🔴 Auto-liq |
| #10b | AAPL 700 shares | -$630 | 🔴 Market exit |
| #11 | NVDA C222.50 (May 11) | -$1,664 | 🔴 Expired 0DTE |
| #12 | AMZN C267.50 (May 18) | -$155 | 🔴 Expired 0DTE |
| #13 | AAPL C295 (May 12–13) | **+$2,050** | 🟢 TP hit |
| #14 | META C600 (May 12–13) | **+$1,050** | 🟢 TP hit |
| #15 | NVDA C225 (May 13) | $0 | ⚪ No fill |
| #16 | NVDA C227.50 (May 20–22) | TBD | 🟡 Expired |
| #17 | GOOGL 200 shares (May 27) | **OPEN** | 🟡 Working |

**Open P&L:** GOOGL bracket order working (unfilled as of entry)

---

## 💡 LESSONS — UPDATED (May 27, 2026)

**Key Learnings — Alpaca Options:**
- ❌ Options bracket orders NOT supported (stop + take profit)
- ✅ Stock bracket orders supported (stop + take profit in single order)
- ✅ GTC limit sells on stocks work for take-profit management
- ⚠️ $100k+ tier = preservation mode = max 2% risk per trade, 1 concurrent position

**Execution Learnings:**
- ✅ Limit orders often fill BETTER than the limit price
- ❌ 0DTE gamma plays have ~100% loss rate when not monitoring actively (3/3 expired worthless)
- ✅ Multi-day options (1DTE+) allow time to manage exits — AAPL C295, META C600 both won
- ⚠️ GOOGL May 27 options were 0DTE despite looking multi-day → always verify expiry date vs today
- ✅ Stock bracket orders preferred for directional momentum when only same-day options available

**New Learnings (May 27):**
- ⚠️ APLD: High-volume reversal at HOD = distribution signal → REJECT (20x volume on reversal)
- ✅ Sector alignment filter critical: XLC + institutional volume surge = highest conviction
- ✅ GOOGL intraday: 80x volume in single hour = institutional accumulation confirmation
- ✅ When 0DTE is the only option: pivot to stock bracket order (broker-enforced, cleaner risk)

**Sizing Discipline at $100k+ Tier:**
- Keep 0DTE options small (5 contracts max) — binary risk, near-guaranteed theta bleed
- Prefer next-day or 2DTE expiry for directional plays — theta buffer to manage exits
- Only trade names holding gains, not names reversing from HOD
- Bull flag + volume surge + sector leadership = highest conviction combo
- MANDATORY time stop 3:30 PM on all 0DTE positions
- Use GTC limit sells for TP orders on multi-day options (not DAY orders)

---

## ⏰ ACTIVE MONITORING

**GOOGL 200 shares (Day order — expires EOD May 27):**
- [ ] Did limit @ $391.50 fill?
- [ ] If filled: monitor $385 stop (auto) and $398.06 TP (auto)
- [ ] If not filled by 3:30 PM → order expires, no action needed
- [ ] Key level to watch: GOOGL holding above $388 = thesis intact

---

**Last Updated:** May 27, 2026
**Positions:** GOOGL 200 shares (bracket order working)
**Account:** $104,300.29 (Alpaca live equity)
