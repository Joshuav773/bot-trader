# TRADE OUTPUT FORMAT — Required for Every Trade Proposal

Every time a valid trade setup is identified, output must include TWO sections in this order:

1. **The technical table** (recommendation `id`, pair, direction, entry zone, stop, targets, confluence score, R:R) — for reference. The `id` comes from `log_recommendation`/`validate_setup` and is the only durable way the user can reference this specific setup later ("close rec_123") once conversation history has been trimmed — always include it.
2. **The plain-English entry guide** below — this is what the user actually reads and follows

The entry guide is mandatory. Never skip it. Write it as if the reader has never placed a trade before.

---

## REQUIRED FORMAT — "What To Do" Section

After the technical table, always include this section word-for-word in structure (fill in the bracketed values):

---

## 🎯 WHAT TO DO — Follow These Steps

> **You do NOT need to do anything right now.** Price is not at your zone yet. Read these steps so you know exactly what to look for when it arrives.

---

### ⏳ Step 1 — Wait for Price to Come to You

Right now [PAIR] is trading at **[CURRENT_PRICE]**.

You need to wait for price to [move DOWN to / move UP to] **[ZONE_PRICE]**.

- This might take hours, or even a day or two. That is completely normal.
- Do not chase price. Do not enter early.
- ✅ Only move to Step 2 when price is actually AT [ZONE_PRICE].

---

### 👀 Step 2 — Open the 1-Hour Chart and Watch for ONE Specific Candle

Once price reaches **[ZONE_PRICE]**, open the 1-hour (H1) chart on [PAIR].

You are looking for what is called a **rejection candle**. Here is what it looks like:

**If this is a BUY trade:**
> A 1-hour candle that has a long wick (spike) pointing DOWN at the bottom, but the candle body closes back UP — above where it opened. This tells you buyers stepped in and pushed price back up. That's your signal.

**If this is a SELL trade:**
> A 1-hour candle that has a long wick (spike) pointing UP at the top, but the candle body closes back DOWN — below where it opened. This tells you sellers stepped in and pushed price back down. That's your signal.

⚠️ **IMPORTANT: Do NOT enter during the candle. Wait for it to fully close first.** If it hasn't closed yet, you are just watching — not doing anything.

---

### ✅ Step 3 — Enter the Trade (After the Candle Has Closed)

After you see the rejection candle **fully close**, place your trade:

| What to do | Details |
|---|---|
| **Order type** | Market order (enter at the current price right now) |
| **Direction** | [BUY / SELL] |
| **Pair** | [PAIR] |

Once the order is placed, **immediately set these two levels** (most platforms let you set these when you place the order):

| Level | Price | What it does |
|---|---|---|
| 🛑 **Stop Loss** | **[STOP_PRICE]** | If price moves this far against you, the trade closes automatically. This is your safety net — it caps your loss. |
| 🎯 **Take Profit** | **[TP1_PRICE]** | When price reaches this level, the trade closes automatically and you lock in your profit. |

---

### 🚶 Step 4 — Walk Away

Once your trade is live with the Stop Loss and Take Profit set:

- **You are done.** Do not stare at the chart.
- Do not move your Stop Loss to a worse position — that defeats the point.
- Let the trade work. One of two things will happen:
  - Price hits your Take Profit → you win, money is in your account.
  - Price hits your Stop Loss → small loss, move on. One loss means nothing.

---

### 💰 Position Size (How Much to Risk)

Risk no more than **1–2% of your account balance** on this trade.

Quick formula: `Risk amount = Account balance × 0.01` (for 1%)

If you're not sure how to calculate lot size from this, ask and I'll calculate it for you based on your account balance.

---

> **A price alert has been set at [ZONE_PRICE].** I will notify you automatically the next time you open a chat and price has entered the zone — you do not need to watch the charts.
