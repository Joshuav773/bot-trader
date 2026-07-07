# 💰 QUANT ORACLE - ACCOUNT LEDGER

**Live tracking of all trades and account value**

---

## 🟢 CURRENT STATUS (Jul 1, 2026 — Session Open)

**Account Equity (Alpaca Live):** ~$107,323
**Open Positions:** MSFT stock (pending fill)
**Cash:** ~$107,323
**Working Orders:** MSFT 200 shares limit $381, SL $376, TP $390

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

### **Trade #9–#16** — See prior ledger (May 4–22, 2026)

---

### **Trade #17: GOOGL STOCK LONG (May 27, 2026)** 🟢 CLOSED
- **Realized P&L (est): +$196.36 (+0.25%)** 🟢

---

### **Trade #18: MSFT STOCK LONG (Jul 1, 2026)** 🟡 OPEN
- **Symbol:** MSFT | Qty: **200 shares**
- **Entry Limit:** $381.00 | **Stop:** $376.00 (broker bracket) | **Target:** $390.00 (broker bracket)
- **Max Dollar Risk:** ~$916 (0.85% of equity)
- **Conviction:** 70/100
- **Entry Date:** Jul 1, 2026 ~10:21 AM EDT
- **Status:** Pending fill
- **Rationale:** MSFT steady bull grind from $375 → $380, intraday higher-lows pattern. Clean directional swing with broker-enforced OCO bracket.
- **BSM Notes:** Stock play — no BSM required. Spread irrelevant for stock.
- **TP Notes:** Broker bracket OCO active. If TP $390 hits, stop auto-cancels. If SL $376 hits, TP auto-cancels.

---

## 📊 PERFORMANCE SUMMARY (New Account)

**Starting Capital:** $100,000.00
**Current Equity:** ~$107,323
**Total Return: ~+7.32%** ✅

### Realized P&L Breakdown:

| Trade | Symbol | P&L | Result |
|---|---|---|---|
| #9 | NVDA C200 (May 4) | -$330 | 🔴 Stop loss |
| #9b | NVDA C205 (May 5) | -$189 | 🔴 Expired |
| #10 | AAPL C292.50 options | -$687 | 🔴 Auto-liq |
| #10b | AAPL 700 shares | -$630 | 🔴 Market exit |
| #11 | NVDA C222.50 (May 11) | -$1,664 | 🔴 Expired 0DTE |
| #12 | AMZN C267.50 (May 18) | -$155 | 🔴 Expired 0DTE |
| #13 | AAPL C295 (May 12–13) | **+$2,050** | 🟢 TP hit |
| #14 | META C600 (May 12–13) | **+$1,050** | 🟢 TP hit |
| #15 | NVDA C225 (May 13) | $0 | ⚪ No fill |
| #16 | NVDA C227.50 (May 20–22) | TBD | 🟡 Expired |
| #17 | GOOGL 200 shares (May 27) | **+$196** | 🟢 Manual close |
| #18 | MSFT 200 shares (Jul 1) | 🟡 Open | Pending |

---

## 💡 LESSONS — UPDATED (Jul 1, 2026)

- ✅ Stock bracket orders are cleanest for directional swing at $100k+ tier
- ✅ MSFT steady grind setup: enter on intraday bull flag, bracket enforced
- ⚠️ GTC limit sells on options must be placed AFTER entry fills (Alpaca treats pre-fill sells as uncovered shorts)
- ✅ Advanced account = 1 max concurrent position, preservation mode

---

**Last Updated:** Jul 1, 2026 — 10:21 AM EDT
**Positions:** MSFT 200 shares (pending)
**Account:** ~$107,323
