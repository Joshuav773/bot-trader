# 💰 QUANT ORACLE - ACCOUNT LEDGER

**Live tracking of all trades and account value**

---

## 🟢 CURRENT STATUS (Aug 10, 2026 — session open)

**Account Equity (Alpaca PAPER — advanced, `PA349ZCHNAAR`):** $111,464.05 (verified)
**Open Positions:** 1 (AMZN C275 Aug 14 — limit order pending fill)
**Cash:** ~$111,464.05
**Working Orders:** 1

---

## ⚠️ PLATFORM LIMITATION — CLOSING GTC ORDERS ON EXISTING LONGS

**Applies to this Alpaca PAPER account.** (The Robinhood LIVE account has its own ledger, `LIVE_ACCOUNT_LEDGER.md`, and its own confirmation-gated execution rules — see `EXECUTION_PROTOCOL.md`.)

**CRITICAL NOTE:** `alpaca_place_order` with `side: sell` is validated as a new short entry by the tool layer.
GTC stop/limit closes on existing long stock positions **cannot** be placed programmatically.
**Workaround:** Use `alpaca_close_position` for immediate market exit (user preference — do NOT ask, just close — this PAPER account only; closing a Robinhood LIVE position is also ungated, since closing reduces risk, but see `EXECUTION_PROTOCOL.md` for the LIVE-specific workaround).
**STOCK bracket orders at entry ARE supported (stop + take profit OCO) ✅ — always use brackets on new entries.**
**OPTIONS: Alpaca does NOT support bracket orders on options. Stop-loss and take-profit are tracked in conversation only — user must set manual alerts.**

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

### **Trade #9–#16** — See prior ledger (May 4–22, 2026)

---

### **Trade #17: GOOGL STOCK LONG (May 27, 2026)** 🟢 CLOSED
- **Realized P&L (est): +$196.36 (+0.25%)** 🟢

---

### **Trade #18: MSFT STOCK LONG (Jul 1, 2026)** — Likely expired unfilled
- **Symbol:** MSFT | Qty: **200 shares**
- **Entry Limit:** $381.00 | **Stop:** $376.00 | **Target:** $390.00
- **Status:** Likely expired unfilled — no fill confirmation received

---

### **Trade #19: AAPL STOCK LONG (Jul 23, 2026)** 🟢 CLOSED
- **Symbol:** AAPL | Qty: **93 shares**
- **Entry:** ~$312.74 (est) | **Exit:** ~$319.89 (market close Jul 23 ~2:42 PM GMT-4)
- **Realized P&L (est): +$664 (+2.3%)** 🟢
- **Exit Reason:** Unprotected position detected — closed at market immediately per zero-tolerance rule

---

### **Trade #20: AMZN C275 Aug 14 CALL (Aug 10, 2026)** 🟡 OPEN (pending fill)
- **Symbol:** AMZN260814C00275000 | Qty: **4 contracts**
- **Entry Limit:** $4.60 | **Stop (manual alert):** $2.30 | **Target (manual alert):** $6.90
- **Conviction:** 73/100
- **BSM Edge:** Theoretical $4.48 vs market $4.58 (2.2% near-fair-value) | Δ=0.544, Γ=0.039, Θ=-$0.49/day
- **Rationale:** AMZN relative strength +0.39% vs SPY -0.09%; VIX 15.28 (swing mode); ATM 4DTE directional call; highest liquidity of all candidates (13,388 OI, 764 vol)
- **Max Dollar Risk:** ~$920 (stop at $2.30, 4 contracts × $230 each)
- **Order ID:** 5a4c3364-645d-4481-8e81-6ded0c60bf43
- **⚠️ SL/TP are NOT broker-enforced on options — tracked in conversation. User must set manual price alerts.**
  - 🔴 Manual SL Alert: Close position if AMZN C275 drops to **$2.30**
  - 🟢 Manual TP Alert: Close position if AMZN C275 reaches **$6.90** (take 50% at +50% = $6.90, move stop to BE)

---

## 📊 PERFORMANCE SUMMARY (New Account)

**Starting Capital:** $100,000.00
**Current Equity:** $111,464.05 (verified Aug 10, 2026)
**Total Return: ~+11.5%** ✅

### Realized P&L Breakdown:

| Trade | Symbol | P&L | Result |
|---|---|---|---|
| #9 | NVDA C200 (May 4) | −$330 | 🔴 Stop loss |
| #9b | NVDA C205 (May 5) | −$189 | 🔴 Expired |
| #10 | AAPL C292.50 options | −$687 | 🔴 Auto-liq |
| #10b | AAPL 700 shares | −$630 | 🔴 Market exit |
| #11 | NVDA C222.50 (May 11) | −$1,664 | 🔴 Expired 0DTE |
| #12 | AMZN C267.50 (May 18) | −$155 | 🔴 Expired 0DTE |
| #13 | AAPL C295 (May 12–13) | **+$2,050** | 🟢 TP hit |
| #14 | META C600 (May 12–13) | **+$1,050** | 🟢 TP hit |
| #15 | NVDA C225 (May 13) | $0 | ⚪ No fill |
| #16 | NVDA C227.50 (May 20–22) | TBD | 🟡 Expired |
| #17 | GOOGL 200 shares (May 27) | **+$196** | 🟢 Manual close |
| #18 | MSFT 200 shares (Jul 1) | TBD | Likely expired unfilled |
| #19 | AAPL 93 shares (Jul 23) | **+$664** | 🟢 Market close — unprotected exit |
| #20 | AMZN C275 Aug14 (Aug 10) | 🟡 Open | Pending fill |

---

## 💡 LESSONS — UPDATED (Aug 10, 2026)

- ✅ Stock bracket orders are cleanest for directional swing at $100k+ tier
- ✅ **Zero tolerance on unprotected positions** — close at market immediately, no asking
- ✅ Tool layer limitation: GTC closing sells on existing longs are rejected as new shorts — use `alpaca_close_position` instantly
- ⚠️ Options on Alpaca: NO bracket support — SL/TP are conversation-tracked only, user sets manual price alerts
- ✅ VIX ≤ 20 → SWING MODE (no scalping). VIX 15.28 on Aug 10 — confirmed swing framework active
- ✅ Best options candidates: near-fair-value BSM (AMZN 2.2% edge), tight spreads, high OI/volume

---

**Last Updated:** Aug 10, 2026 (session open — Trade #20 order placed)
**Positions:** 1 open (AMZN C275 Aug14 — pending fill)
**Account:** $111,464.05 (Alpaca PAPER — advanced)
