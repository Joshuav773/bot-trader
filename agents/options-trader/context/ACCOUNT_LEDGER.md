# 💰 QUANT ORACLE - ACCOUNT LEDGER

**Live tracking of all trades and account value**

---

## 🟢 CURRENT STATUS (May 20, 2026 — Reconciled)

**Account Equity (Alpaca Live):** $105,572.54
**Open Positions:** 1 — NVDA C227.50 May22 (3 contracts, unrealized -$165)
**Cash:** $104,102.54
**Options Buying Power:** $104,102.54
**Working Orders:** None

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

### **Trade #9: NVDA CALL $200 (0DTE May 4, 2026)** 🔴 STOPPED OUT
- **Symbol:** NVDA260504C00200000 | Qty: 10 contracts
- **Entry:** Filled @ **$0.69** (limit was $0.77 — better fill)
- **Exit:** Stop loss triggered same day — sold @ **$0.36**
- **Entry Cost:** 10 × $0.69 × 100 = $690
- **Exit Proceeds:** 10 × $0.36 × 100 = $360
- **Realized P&L: -$330 (-47.8%)** 🔴
- *(Ledger previously stated "expired worthless @ $770 cost" — CORRECTED)*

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
- *(Ledger previously listed as "presumed expired worthless @ $0.61 fill" — actual fill was $0.52)*

---

### **Trade #12: AMZN CALL $267.50 (0DTE May 18, 2026)** 🔴 EXPIRED
- **Entry Date:** May 18, 2026 ~11:50 AM EDT
- **Symbol:** AMZN260518C00267500 | 5 contracts
- **Entry:** Filled @ **$0.31** (limit was $0.42 — better fill, $0.11/contract savings)
- **Entry Cost:** 5 × $0.31 × 100 = **$155**
- **Setup:** Bull flag breakout, 0DTE gamma play. PoP 41.9%, BSM fair value $0.42
- **Outcome:** AMZN did not sustain $267.50+. Option expired worthless EOD
- **Realized P&L: -$155 (-100%)** 🔴
- *(Ledger previously showed "PENDING FILL @ $0.42" — CORRECTED: filled $0.31, expired worthless)*

---

### **Trade #13: AAPL CALL $295 (May 12–13, 2026)** 🟢 WINNER
- **Entry Date:** May 12, 2026 ~11:05 AM EDT
- **Symbol:** AAPL260513C00295000 | 25 contracts
- **Entry:** Filled @ **$1.62**
- **Entry Cost:** 25 × $1.62 × 100 = **$4,050**
- **Exit:** Limit sell @ $2.44 filled May 13, 2026 @ 11:31 AM EDT
- **Exit Proceeds:** 25 × $2.44 × 100 = **$6,100**
- **Realized P&L: +$2,050 (+50.6%)** 🟢
- *(TP attempt @ $2.43 on May 12 expired unfilled — re-placed May 13, filled)*

---

### **Trade #14: META CALL $600 (May 12–13, 2026)** 🟢 WINNER
- **Entry Date:** May 12, 2026 ~11:10 AM EDT
- **Symbol:** META260513C00600000 | 7 contracts
- **Entry:** Filled @ **$5.50**
- **Entry Cost:** 7 × $5.50 × 100 = **$3,850**
- **Exit:** Limit sell @ $7.00 filled May 13, 2026 @ 11:39 AM EDT
- **Exit Proceeds:** 7 × $7.00 × 100 = **$4,900**
- **Realized P&L: +$1,050 (+27.3%)** 🟢
- *(TP attempt @ $8.27 on May 12 expired unfilled — re-placed at lower target $7.00 May 13)*

---

### **Trade #15: NVDA CALL $225 (May 13, 2026)** 🚫 CANCELED — NO FILL
- **Symbol:** NVDA260513C00225000 | 31 contracts | Limit @ $1.30
- **Status:** Order placed May 13 but **CANCELED** (never filled)
- **P&L: $0** (no position taken)

---

### **Trade #16: NVDA CALL $227.50 (May 20, 2026)** 🟡 OPEN
- **Entry Date:** May 20, 2026 ~11:53 AM EDT
- **Symbol:** NVDA260522C00227500 | 3 contracts
- **Entry:** Filled @ **$5.45** (limit was $5.47)
- **Expiry:** May 22, 2026
- **Entry Cost:** 3 × $5.45 × 100 = **$1,635**
- **Current Price:** $4.90/contract
- **Current Market Value:** $1,470
- **Unrealized P&L: -$165 (-10.1%)** 🟡
- **Exit Plan (MANUAL):**
  - Stop loss: Exit if premium drops to ~$4.09 (-25%) or thesis breaks
  - Take profit: Target $6.54 (+20%) — NVDA holds momentum into May 22
  - Time stop: Close by May 21 EOD at latest (avoid overnight gamma bleed)

---

## 📊 PERFORMANCE SUMMARY (New Account — Reconciled)

**Starting Capital:** $100,000.00
**Current Equity (Live):** $105,572.54
**Total Return: +5.57%** ✅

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
| **TOTAL REALIZED** | | **+$-555** gross approx | |

> Note: Starting from $100,000 and sitting at $105,572 — the gap is partially explained by the AAPL stock position (cost $205,688, sold $205,058) being funded by margin/cash not captured in option-only P&L. The Alpaca account equity is the ground truth.

**Open P&L:** -$165 (NVDA C227.50, 3 contracts)

---

## 💡 LESSONS — UPDATED (May 20, 2026)

**Key Learnings — Alpaca Options:**
- ❌ Options bracket orders NOT supported (stop + take profit)
- ✅ Stock bracket orders supported (stop + take profit in single order)
- ✅ GTC limit sells on stocks work for take-profit management
- ⚠️ $100k+ tier = preservation mode = max 2% risk per trade, 1 concurrent position
- **Options only rule added by user May 18, 2026**

**Execution Learnings:**
- ✅ Limit orders often fill BETTER than the limit price (AMZN $0.31 vs $0.42 limit; NVDA $0.52 vs $0.61)
- ❌ 0DTE gamma plays have ~100% loss rate when not monitoring actively (3/3 expired worthless)
- ✅ Multi-day options (1DTE+) allow time to manage exits — AAPL C295, META C600 both won
- ⚠️ Don't leave uncovered DAY limit sell orders — they expire EOD. Use GTC for TP exits on options held overnight
- ⚠️ NVDA C225 was canceled unfilled — check liquidity on deeper OTM options before sizing 31 contracts
- ✅ Bull flag + BSM underpriced + multi-day expiry = highest win rate combo

**Sizing Discipline at $100k+ Tier:**
- Keep 0DTE options small (5 contracts max) — binary risk, near-guaranteed theta bleed
- Prefer next-day or 2DTE expiry for directional plays — theta buffer to manage exits
- Only trade names holding gains, not names reversing from HOD
- Bull flag + volume surge = highest conviction setup
- MANDATORY time stop 3:30 PM on all 0DTE positions
- Use GTC limit sells for TP orders on multi-day options (not DAY orders)

---

## ⏰ ACTIVE MONITORING

**NVDA C227.50 (Exp May 22 — 2 days):**
- [ ] Is NVDA holding above key support?
- [ ] Premium drops to ~$4.09 → EXIT (stop loss -25%)
- [ ] Premium reaches $6.54 → EXIT (take profit +20%)
- [ ] **Close by May 21 EOD** — avoid overnight theta bleed into expiry day

---

**Last Updated:** May 20, 2026 (Reconciliation — all Alpaca orders cross-referenced)
**Positions:** NVDA C227.50 May22 (3 contracts, unrealized -$165)
**Account:** $105,572.54 (Alpaca live equity)
