# 💰 QUANT ORACLE - ACCOUNT LEDGER

**Live tracking of all trades and account value**

---

## 🟢 CURRENT STATUS (Aug 3, 2026 — verified balance)

**Account Equity (Alpaca PAPER — advanced, `PA349ZCHNAAR`):** $111,536.11 (verified)
**Open Positions:** None
**Cash:** ~$111,536.11
**Working Orders:** None

---

## ⚠️ PLATFORM LIMITATION — CLOSING GTC ORDERS ON EXISTING LONGS

**Applies to this Alpaca PAPER account.** (The Robinhood LIVE account has its own ledger, `LIVE_ACCOUNT_LEDGER.md`, and its own confirmation-gated execution rules — see `EXECUTION_PROTOCOL.md`.)

**CRITICAL NOTE:** `alpaca_place_order` with `side: sell` is validated as a new short entry by the tool layer.
GTC stop/limit closes on existing long stock positions **cannot** be placed programmatically.
**Workaround:** Use `alpaca_close_position` for immediate market exit (user preference — do NOT ask, just close — this PAPER account only; closing a Robinhood LIVE position is also ungated, since closing reduces risk, but see `EXECUTION_PROTOCOL.md` for the LIVE-specific workaround).
**STOCK bracket orders at entry ARE supported (stop + take profit OCO) ✅ — always use brackets on new entries.**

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
- **Lesson:** Position entered without bracket. All future entries must include stop_loss_price + take_profit_price at order time. If unprotected found: close at market immediately, no asking.

---

## 📊 PERFORMANCE SUMMARY (New Account)

**Starting Capital:** $100,000.00
**Current Equity:** $111,536.11 (verified Aug 3, 2026)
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

---

## 💡 LESSONS — UPDATED (Jul 23, 2026)

- ✅ Stock bracket orders are cleanest for directional swing at $100k+ tier
- ✅ **Zero tolerance on unprotected positions** — close at market immediately, no asking, no GTC attempts
- ✅ Tool layer limitation: GTC closing sells on existing longs are rejected as new shorts — use `alpaca_close_position` instantly
- ⚠️ GTC limit sells on options must be placed AFTER entry fills (Alpaca treats pre-fill sells as uncovered shorts)
- ✅ Advanced account = 1 max concurrent position, preservation mode

---

**Last Updated:** Aug 3, 2026 (balance verified)
**Positions:** None
**Account:** $111,536.11 (Alpaca PAPER — advanced)
