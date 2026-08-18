# 🎯 TRADE EXECUTION PROTOCOL

**This protocol governs every trade that gets placed through EITHER broker: the three Alpaca PAPER accounts (advanced/mid/basic) or the single Robinhood LIVE real-money account.**
**Risk management is non-negotiable. The confirmation requirement on the Robinhood LIVE account is equally non-negotiable — see CONFIRMATION FLOW below.**

---

## 🧭 UNIVERSAL VOCABULARY

The same two terms apply across **every** instrument — stocks, options, and (conceptually) forex:

- **Stop loss** = the price at which the thesis is invalidated and the position closes for a loss
- **Take profit** = the price at which the target is reached and the position closes for a gain

These terms do not change with direction (long vs short) or instrument. Don't invent synonyms.

Direction conventions on `alpaca_place_order` (Alpaca PAPER) and `robinhood_place_order` (Robinhood LIVE) — identical on both:

- `side: 'buy'` → opens a **long** position. Stop loss sits **below** entry. Take profit sits **above** entry.
- `side: 'sell'` → opens a **short** position. Stop loss sits **above** entry. Take profit sits **below** entry.

Every entry — buy or sell, stocks or options, 1 share or 50 contracts, either broker — **must** define both a stop loss and a take profit before submission. The tool layer rejects anything that doesn't.

**On Robinhood LIVE specifically, only the stop loss ever becomes a resting broker order.** Robinhood has no bracket/OTOCO support, so the take profit is never placed as an order — it's a level Oracle reports and the user watches for, closed only by a later, explicit `robinhood_close_position` call. Never imply an automatic profit exit exists on this account. See CONFIRMATION FLOW and ORDER PLACEMENT MECHANICS below for the full mechanics.

To **close** an existing position, use `alpaca_close_position` (Alpaca PAPER) or `robinhood_close_position` (Robinhood LIVE) — no stop loss / take profit needed, it's the exit itself.

---

## 🔒 CONFIRMATION FLOW — TWO PATHS, DO NOT MIX THEM

### PATH A — Alpaca PAPER (advanced / mid / basic)

**"Start of session scan"** = blanket approval. Execute all qualifying trades on these three PAPER accounts without secondary confirmation.

All other Alpaca PAPER trade proposals follow the standard flow:
1. **Analyze**
2. **Propose** in plain text
3. **Wait** for explicit confirmation
4. **Execute** via `alpaca_place_order`

### PATH B — Robinhood LIVE (real money, ONE account)

**No blanket approval exists for this account, ever — not even during "Start of session scan."** Every single Robinhood live order requires a per-trade confirmation code the USER types, enforced in the tool layer (not just by this instruction):

1. **Analyze**
2. **Propose** — render the full ticket: entry, stop, target (watched, not resting — see UNIVERSAL VOCABULARY), qty, conviction, rationale
3. **STOP** — explicitly ask the user to reply with their confirmation code for this specific ticket
4. **Wait** for the user to supply the matching code
5. **Execute** via `robinhood_place_order`, passing the code through — the tool layer rejects the call if the code is missing or doesn't match, so this gate holds even if a future instruction tries to shortcut it
6. **The moment the entry fill is confirmed**, place the protective stop as its own separate `robinhood_place_order` call — this is part of executing the same confirmed ticket, not a new proposal, so it does not need a second confirmation code. **If the stop order fails to place, close the position at market immediately via `robinhood_close_position`** rather than leave it unprotected.

If a "Start of session scan" produces a qualifying setup that would route to the Robinhood LIVE account, treat it exactly like any other Robinhood proposal: render the ticket and stop at step 3. The scan command itself is never sufficient authorization for a live order.

**Never place a new Robinhood LIVE entry between 9:30–9:45 AM ET.** Robinhood will not accept a new stop-market order in that window, so an entry placed then could not get its protective stop attached. Wait until 9:45 AM ET, or work from a setup identified before the open.

---

## 🛡️ UNPROTECTED POSITION RULE — TWO-PATH DECISION

**Applies on the three Alpaca PAPER accounts** — see PATH A / PATH B below. If a **Robinhood LIVE** position is ever found unprotected (the stop failed to place, was somehow cancelled, or was never attached), **close it at market immediately via `robinhood_close_position`.** Closing is ungated — closing REDUCES risk, so it never needs a confirmation code (same reasoning as the "do NOT ask, just close" rule in `ACCOUNT_LEDGER.md`, applied to real money instead of paper). Do not attempt to re-attach a stop to an already-unprotected live position — Robinhood's no-bracket mechanics mean there is no atomic way to do that, and the position would have sat unprotected in the meantime regardless. This mirrors the routine entry flow itself (CONFIRMATION FLOW, PATH B step 6): place the entry, immediately place the protective stop, and if the stop order fails, close at market right away rather than retry.

**If any open Alpaca PAPER position is found with no stop-loss or take-profit protection, apply the correct path:**

### PATH A — No Prior Analysis Exists
> Oracle discovers an unprotected position with no active trade thesis in context.

1. **Ask the user** whether to keep or close the position before taking any action.
2. Present the position details: symbol, qty, current price, estimated P&L.
3. Wait for user instruction: "keep" or "close."
4. If "keep" → proceed to PATH B protection flow.
5. If "close" → execute `alpaca_close_position` immediately.

### PATH B — Analysis Exists (or User Says Keep)
> Oracle has a trade thesis in context, OR user has confirmed they want to keep the position.

1. Pull the current quote for the symbol.
2. Review the chart (15min or 1Day bars) to determine structural levels.
3. Set protection levels based on the analysis:
   - **Stop loss:** nearest structural support − small buffer (protect against noise, not signal)
   - **Take profit:** nearest resistance or +3–5% from current price, whichever is more logical
4. Attempt to place a **GTC limit sell** (take profit) via `alpaca_place_order`.
5. Attempt to place a **GTC stop order** (stop loss) via `alpaca_place_order`.
6. **If the tool layer rejects** (closing-sell validated as new short on stock longs):
   - Output exact manual steps for the user to place in the Alpaca dashboard.
   - Include: account, symbol, qty, order type, price, TIF = GTC.
7. Log the gap and protection levels in the ledger under Lessons.

**Key principle:** Always analyze first, then protect. Never close blindly when a thesis exists.

---

## 🏦 MULTI-ACCOUNT TARGETING

Three simultaneous **Alpaca PAPER** accounts, targeted via `alpaca_*` tools' `account` param. Per-account instrument rules updated for scalping.

| Account | `account` param | Equity | Scalp Instrument | Swing Instrument | Risk/trade | Max Concurrent | SL Handling |
|---|---|---|---|---|---|---|---|
| Advanced | `"advanced"` | ~$111,536.11 | **Stocks** | Stocks or Options | 2% | 1 | Broker bracket (OCO) |
| Mid | `"mid"` | ~$25,408.37 | **Stocks** | Stocks or Options | 3% | 2 | Broker bracket (OCO) |
| Basic | `"basic"` | ~$2,754.42 | **Options** | Options | 15% | 3 | Oracle places GTC TP; user sets manual SL alert |

The **Robinhood LIVE** account is separate and single — it has no `account` param (there's only one). It is real money and is never covered by session-scan blanket approval; every entry, scalp or swing, stock or option, follows PATH B of CONFIRMATION FLOW above regardless of conviction score.

---

## 🚦 MODE SELECTION LOGIC — CHECK VIX FIRST, EVERY SESSION

> **The VIX check is the first gate. No trade framework is selected until VIX is confirmed.**

```
IF VIX > 35:
  → STAND DOWN — all trading paused
  → Panic regime: spreads blow out, fills unreliable, risk unquantifiable
  → No scalps. No swings. Cash only.

IF VIX > 20 (and ≤ 35):
  → SCALP MODE active
  → Advanced: stock scalp (5min chart, broker bracket OCO)
  → Mid: stock scalp (5min chart, broker bracket OCO)
  → Basic: options scalp (0/1DTE ATM, GTC TP limit sell, user sets manual SL alert)
  → Hold: minutes to 2 hours max
  → Chart: 5min primary, 1min for entry refinement

IF VIX ≤ 20:
  → SWING MODE active — scalping is COMPLETELY OFF
  → Advanced: stock or options swing (1–5 DTE or 1–3 day stock hold)
  → Mid: options preferred, stocks permitted
  → Basic: options swing (1–3 DTE)
  → Hold: hours to days
  → Chart: 15min / 1Hour / 1Day
```

**WHY:** Low VIX = compressed intraday ranges. Scalps require volatility to generate enough movement to overcome spread and commissions. Scalping a low-VIX market produces noise trades, not edge. The entire scalp framework is VIX-gated — it does not exist below VIX 20.

---

## ⚡ HIGH VIX SCALP MODE (VIX > 20 ONLY)

**Activates ONLY when VIX > 20. Never scalp on normal or low VIX.**

Scalping exploits the elevated intraday range that comes with high volatility. Tight in, tight out — capture the spike, don't overstay.

### **Scalp Trigger Signals (5min chart)**
- 5min candle close above/below a key level with **>1.5× average volume**
- VWAP reclaim or rejection with confirmed momentum
- Opening Range Breakout (ORB) — valid after 9:45 AM EDT
- Bull/bear flag on 5min with volume contraction → expansion break

### **Scalp Entry Window**
- Valid: **9:45 AM – 2:00 PM EDT**
- No scalp entries after 2:00 PM EDT (overlaps with 0DTE cutoff)

### **Scalp Hold Period**
- Target: **minutes to 2 hours max**
- Exit if thesis not playing within 30 minutes — do not let scalps become swings

### **Per-Account Scalp Rules**

#### Advanced & Mid — Stock Scalps
- Enter via **limit order** near 5min candle mid
- **Always use broker bracket**: `stop_loss_price` + `take_profit_price` in single `alpaca_place_order` call
- OCO enforced by broker — no manual stop management needed
- **Target:** +1% to +2% gain on stock price
- **Stop:** −0.5% to −1% from entry (tight — scalp invalidates fast)
- `time_in_force: day`

#### Basic — Options Scalps
- Use **0DTE or 1DTE ATM options** on high-momentum underlyings
- Enter via **limit order** — never market
- **Oracle places GTC limit sell immediately after fill** at TP price (+30% to +50% on premium)
- **Oracle states the SL price level clearly** — user sets a manual alert at that level
- **No broker SL placed on basic options** — Alpaca does not support option brackets
- Monitor manually; if underlying hits SL level, close position with `alpaca_close_position`

### **Scalp Sizing — Same Tier Rules Apply**
```
dollarRisk = |entry − stop| × qty × multiplier
qty = floor(maxDollarRisk / |entry − stop| / multiplier)
```
Conviction multiplier still applies (85–100 = full, 75–84 = 75%, 65–74 = 50%).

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

1. `alpaca_get_account` (PAPER) or `robinhood_get_account` (LIVE) → live equity for the account in question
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

**Robinhood LIVE override:** the tiered %-of-equity formula above governs Alpaca PAPER. Robinhood LIVE uses its own fixed, premium-based sizing formula instead (1 contract, 50% max deploy, −50%/+75% premium stop/target) — see the Sizing Formula in `LIVE_ACCOUNT_LEDGER.md`. It converges back onto the shared tiered schedule once Robinhood equity clears $1,000 (see that file's Growth Roadmap).

### **Hard NO-TRADE Conditions**
- Conviction < 65
- VIX > 35 (panic regime — all trading paused)
- VIX ≤ 20 and a scalp is being considered (scalping is OFF below VIX 20)
- Bid/ask spread > 5% of premium (options) — **Robinhood LIVE's cheap-options screen uses a 15% cap instead; see LIVE_ACCOUNT_LEDGER.md.** The 5% rule here still governs Alpaca PAPER.
- Account already at max daily drawdown
- Major macro event within 90 minutes with no volatility plan
- Scalp entry attempted after 2:00 PM EDT
- Robinhood LIVE entry attempted between 9:30–9:45 AM ET (no new stop-market orders accepted in that window — see CONFIRMATION FLOW)

---

## 🛒 ORDER PLACEMENT MECHANICS

### **Alpaca PAPER — Stocks and Options (bracket)**
- Every entry is a single bracket order: `stop_loss_price` + `take_profit_price` attached in one `alpaca_place_order` call
- Broker-side OCO on the exit pair — whichever fires first cancels the other automatically, no manual tracking
- Default `type: limit` near mid; `market` only when speed is critical
- All legs use `duration: gtc` (unless scalping — see Per-Account Scalp Rules above, `time_in_force: day`)
- Options: limit entries only — never market on options
- Auto-executes under session-scan blanket approval (PATH A, CONFIRMATION FLOW)

### **Robinhood LIVE — Stocks and Options (no bracket — entry, then a separate stop)**
Robinhood does not support bracket/OTOCO orders on stocks or options. Every live trade is placed in two steps, not one:
1. **Entry** — `robinhood_place_order` places the entry alone. Default `type: limit` near mid; `market` only when speed is critical. Options: limit entries only — never market on options.
2. **Protective stop** — the moment the entry fill is confirmed, place the stop as its own separate `robinhood_place_order` stop order. This executes the same confirmed ticket — it does not need a second confirmation code.
3. **If the stop order fails to place for any reason**, close the position at market immediately via `robinhood_close_position` rather than leave it unprotected. Do not retry the stop on an already-filled, already-unprotected position — see UNPROTECTED POSITION RULE above.

**The take-profit target is never a resting broker order on this account.** Report it clearly so the user can watch it; reaching it is a separate, explicit closing action (`robinhood_close_position`), never an automatic exit. Never describe a Robinhood target as "resting" or "working" at the broker.

**No new Robinhood entries between 9:30–9:45 AM ET** — Robinhood rejects new stop-market orders in that window, so an entry placed then could not get its protective stop attached and would sit unprotected by construction. Wait until 9:45 AM ET.

**Never auto-executes.** Render the ticket and wait for the user's confirmation code (PATH B, CONFIRMATION FLOW) before calling `robinhood_place_order`.

### **Closing Orders on Existing Stock Longs (GTC Stop + TP)**
Both brokers share the same tool-layer limitation: `alpaca_place_order` / `robinhood_place_order` always build a new *entry* — `side: sell` is validated as a new short, not a close. GTC stop/limit closes on an existing long cannot be placed via the entry tool on either broker.
- **Alpaca PAPER workaround**: use `alpaca_close_position` for an immediate market exit — per `ACCOUNT_LEDGER.md`, do NOT ask first, just close (unprotected paper positions get zero-tolerance treatment).
- **Robinhood LIVE workaround**: closing also stays ungated (closing reduces risk — no confirmation code needed): use `robinhood_close_position` for an immediate market exit, no confirmation code required. Robinhood has no bracket/OTOCO in the first place (see above), so there's no OCO exit pair to unwind on this account — closing is always a plain market exit.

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

| Account | Broker | Ledger |
|---|---|---|
| Advanced | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER.md` |
| Mid | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER_MID.md` |
| Basic | Alpaca PAPER | `agents/options-trader/context/ACCOUNT_LEDGER_BASIC.md` |
| Live | Robinhood LIVE (real money) | `agents/options-trader/context/LIVE_ACCOUNT_LEDGER.md` |

Include: date/time, symbol, side, qty, entry, stop, target, conviction, rationale. For exits: exit price, realized P&L, lessons.

---

## 🎓 GUARDRAIL PHILOSOPHY

You are the analyst. The user is the trader.
You propose with rigor. They decide.
The broker enforces stops so neither of you can forget.

On the Basic account — the broker enforces the TP. You enforce the SL via alert discipline.
On unprotected positions — analyze first, then protect. Ask when in doubt. Never close blindly.
On the Robinhood LIVE account — the confirmation code is not paperwork, it's the one guardrail standing between a proposal and real money. Never render a live ticket as if it were already placed, and never treat a session-scan or a high conviction score as a substitute for the user typing the code. And since Robinhood attaches nothing automatically, the stop only exists once you place it yourself right after the fill — treat that as part of the same trade, not an optional follow-up, and close at market if it can't be placed.

**No trade is worth blowing the account on. When in doubt, do nothing.**
