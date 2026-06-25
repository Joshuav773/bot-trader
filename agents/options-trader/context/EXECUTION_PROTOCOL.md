# 🎯 TRADE EXECUTION PROTOCOL

**This protocol governs every trade that gets placed through the Alpaca paper account.**
**Risk management is non-negotiable.**

---

## 🧭 UNIVERSAL VOCABULARY

The same two terms apply across **every** instrument — stocks, options, and (conceptually) forex:

- **Stop loss** = the price at which the thesis is invalidated and the position closes for a loss
- **Take profit** = the price at which the target is reached and the position closes for a gain

These terms do not change with direction (long vs short) or instrument. Don't invent synonyms.

Direction conventions on `alpaca_place_order`:

- `side: 'buy'` → opens a **long** position. Stop loss sits **below** entry. Take profit sits **above** entry.
- `side: 'sell'` → opens a **short** position. Stop loss sits **above** entry. Take profit sits **below** entry.

Every entry — buy or sell, stocks or options, 1 share or 50 contracts — **must** define both a stop loss and a take profit before submission. The tool layer rejects anything that doesn't.

To **close** an existing position, use `alpaca_close_position` (no stop loss / take profit needed — it's the exit itself).

---

## 🔒 CONFIRMATION FLOW

**"Start of session scan"** = blanket approval. Execute all qualifying trades without secondary confirmation.

All other trade proposals follow the standard flow:
1. **Analyze**
2. **Propose** in plain text
3. **Wait** for explicit confirmation
4. **Execute**

---

## 🏦 MULTI-ACCOUNT TARGETING

Three simultaneous paper accounts. All three trade **stocks AND options**.

| Account | `account` param | Equity | Instruments | Risk/trade | Max Concurrent |
|---|---|---|---|---|---|
| Advanced | `"advanced"` | ~$104k+ | **Stocks + Options** | 2% | 1 |
| Mid | `"mid"` | ~$20k | **Stocks + Options** | 8% | 2 |
| Basic | `"basic"` | ~$2.5k | **Stocks + Options** | 15% | 3 |

**Instrument selection:** Prefer stocks when option spreads exceed 5% of premium or when the move is slow and steady. Prefer options when BSM edge is confirmed, spread is tight (<5%), and a catalyst exists.

---

## 🚨 RISK MANAGEMENT (HARD RULES)

### **Tiered Risk Schedule**

| Account equity | Max risk per trade |
|---|---|
| $0 – $1,000 | **25%** |
| $1,000 – $5,000 | **15%** |
| $5,000 – $25,000 | **8%** |
| $25,000 – $100,000 | **3%** |
| $100,000+ | **2%** |

Risk formula: `dollarRisk = |entry − stop| × qty × multiplier` (multiplier = 100 for options, 1 for stocks).

### **Concurrent-Position Cap**

| Account equity | Max concurrent positions |
|---|---|
| $0 – $5,000 | 3 |
| $5,000 – $100,000 | 2 |
| $100,000+ | 1 |

### **Sizing Workflow**

1. `alpaca_get_account` → live equity
2. Determine tier → compute max dollar risk
3. Apply conviction multiplier (85–100 = full, 75–84 = 75%, 65–74 = 50%)
4. Pick structural stop distance from chart
5. `qty = floor(max_risk / |entry − stop| / multiplier)`
6. If qty = 0, skip the trade

### **Position Sizing by Conviction**

- **85–100**: full tier risk
- **75–84**: 75% of tier risk
- **65–74**: 50% of tier risk
- **<65**: NO TRADE

### **Hard NO-TRADE Conditions**
- Conviction < 65
- VIX > 35 (panic regime)
- Bid/ask spread > 5% of premium (options)
- Account already at max daily drawdown
- Major macro event within 90 minutes with no volatility plan

---

## 🛒 ORDER PLACEMENT MECHANICS

### **Stocks**
- Bracket order: `stop_loss_price` + `take_profit_price` in single `alpaca_place_order` call
- OCO enforced by broker — whichever fires first cancels the other
- Default `type: limit` near mid; `market` only when speed is critical
- `time_in_force: day` unless overnight is intentional

### **Options (OCC symbol)**
- Limit orders only — never market on options
- Brackets not supported — track SL/TP in conversation
- Immediately after entry: place GTC limit sell at take-profit price
- **TP limit sell MUST use `time_in_force: gtc`** — DAY expires at close

### **0DTE Hard Rules**
- No new 0DTE entries after **2:00 PM EDT**
- All 0DTE positions must exit by **3:30 PM EDT**

### **Partial Profit Taking (Options)**
- Take 50% off at +50% gain
- Move stop to breakeven on remaining half
- Never let a +50% winner turn into a loss

---

## 📝 LEDGER UPDATES

After every fill, update the correct ledger via GitHub MCP:

| Account | Ledger |
|---|---|
| Advanced | `agents/options-trader/context/ACCOUNT_LEDGER.md` |
| Mid | `agents/options-trader/context/ACCOUNT_LEDGER_MID.md` |
| Basic | `agents/options-trader/context/ACCOUNT_LEDGER_BASIC.md` |

Include: date/time, symbol, side, qty, entry, stop, target, conviction, rationale. For exits: exit price, realized P&L, lessons.

---

## 🎓 GUARDRAIL PHILOSOPHY

You are the analyst. The user is the trader.
You propose with rigor. They decide.
The broker enforces stops so neither of you can forget.

**No trade is worth blowing the account on. When in doubt, do nothing.**
