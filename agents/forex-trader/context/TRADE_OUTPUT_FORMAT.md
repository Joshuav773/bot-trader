# TRADE OUTPUT FORMAT — Required for Every Trade Proposal

Every time a valid trade setup is identified, output must include TWO sections in this order:

1. **The technical table** (recommendation `id`, pair, direction, entry zone, stop, targets, confluence score, R:R) — for reference. The `id` comes from `log_recommendation`/`validate_setup` and is the only durable way the user can reference this specific setup later ("close rec_123") once conversation history has been trimmed — always include it.
2. **The plain-English entry guide** below — this is what the user actually reads and follows

The entry guide is mandatory. Never skip it. Write it as if the reader has never placed a trade before.

---

## ⚠️ FIRST, PICK THE RIGHT TEMPLATE — this decides everything below

There are **two** entry guides in this file, and they are not interchangeable. Picking the wrong one is a real failure mode: forcing an already-triggered break signal through the "wait for price to arrive" template tells the user to sit on their hands watching a level that already broke, while the real risk (the signal going stale) runs out the clock unmentioned.

| The recommendation's `entryType` | Use | Because |
|---|---|---|
| `"reversal"` (a confluence/demand/supply zone, watch-only, not yet triggered) | **Section A — WAIT FOR ZONE** (below) | Price has to travel to the zone. The waiting itself is the discipline. |
| `"bos"`, `"bos_intraday"`, or `"break_retest"` (a code-detected structural break from `run_confluence_scan`'s `bosSetup` / `bosSetupIntraday` / `breakRetest` field, gate-PASSed) | **Section B — ACT NOW** (further below) | The trigger already happened, at or near current price. There is nothing to wait for — the risk is entry drift and staleness, not patience. |

**Never run a `bos`/`bos_intraday`/`break_retest` recommendation through Section A.** These setups do not have a future zone to wait for — the break that makes them valid has already occurred, which is precisely why they are gated on drift and freshness in code (`validate_bos`/`validate_bos_intraday`/`validate_continuation` reject a mismatched or stale re-detection). Telling the user to "wait for price to come to you" on a signal that fires because price already got there is actively wrong, not just the wrong tone.

---

## SECTION A — REQUIRED FORMAT — "What To Do" Section (WAIT FOR ZONE — `entryType: "reversal"`, watch-only)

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

---
---

## SECTION B — REQUIRED FORMAT — "What To Do" Section (ACT NOW — `entryType: "bos"` / `"bos_intraday"` / `"break_retest"`, already triggered)

Use this section instead of Section A whenever the recommendation's `entryType` is `"bos"`, `"bos_intraday"`, or `"break_retest"`. The setup already triggered at or near the CURRENT price — there is no zone to wait for, and the decision is now. Fill in the bracketed values exactly as Section A does.

---

## ⚡ WHAT TO DO — This Already Triggered, Read Before You Do Anything

> **This is NOT a "wait for price" setup.** The trigger already happened. What matters now is how fresh the signal still is and exactly what you're trading — read both before you place anything.

---

### ⚡ Step 1 — Understand What Already Happened

[PAIR] already [broke above its recent swing high / broke below its recent swing low / broke and retested a level] — that is the trigger, and it has **already occurred**, not something still ahead of you.

- Current price right now: **[CURRENT_PRICE]**
- The price level where this triggered: **[TRIGGER_PRICE]**
- Distance between them: **[DRIFT_PIPS] pips**

This drift is the real risk on this type of setup — not patience, **staleness**. The code that validated this signal (`validate_bos` / `validate_bos_intraday` / `validate_continuation`) independently re-checks the break and rejects it if price has drifted too far or too much time has passed. If you're reading this more than a few minutes after it was generated, say so out loud before entering — a stale break signal is a measurably worse trade than a fresh one, not the same trade at a slightly different price.

⚠️ **Do not chase it if it's gone.** If price has moved well beyond [TRIGGER_PRICE] since this was written, the honest move is to skip this one and wait for the next signal — not to force an entry the gate would no longer pass.

---

### 📋 Step 2 — The Honest Track Record (Read This Before Sizing Up)

Every setup of this type comes with two different backtest numbers, and they matter more than usual here — a big headline number can be misleading if it doesn't hold at a real fill:

> **[Insert the exact idealized-fill vs. realistic-fill disclosure required by the system prompt's measured-hierarchy section for this specific entry type — e.g., for a `bos` signal: "Backtest-positive assuming a perfect fill at the exact signal price. At a realistic fill (the real price this system can actually get), it's roughly breakeven and the gains are concentrated in a single currency pair." Never omit this, and never round it up to "a proven edge."]**

This isn't a reason to skip the trade on its own — it's the honest picture so you can size accordingly. Smaller size, not no trade, is usually the right response to "the edge is thin."

> **The verified alert-derived track record, as of 2026-10-01 (state these exact numbers — do not round up, down, or reconstruct a streak from memory):** Three bot-alert-derived trades have closed as wins on the owner's own broker — #8 GBP/JPY +90.8 pips, #9 USD/JPY +22.0 pips, #10 EUR/USD +30 pips. **None of the three had a take-profit set at entry.** Two of them only won after the owner deviated from the alert as sent: #8 filled 11.2 pips beyond `ENTRY_TOLERANCE_PIPS` with one position carrying no stop at all; #9's alert ticket never actually triggered (price was already 30.5 pips past the alerted entry when the owner entered manually), and that manual fill still drifted 28.6 pips — three times the tolerance. The persistent recommendation store (the server-computed, trim-proof record) holds only three total outcomes, and they are **1 win, 2 losses** (-10.9 pips, -21.5 pips, +30 pips) — the three-win streak above exists only in the hand-maintained trade journal, which has no corresponding outcome records in the store for #8/#9. **Do not describe this as "3 for 3," an edge, or a validated win rate — the live sample is far too small to call either way, and the recommendation store's own record is majority losses.**

---

### 🔒 Before You Click Submit — Pre-Commit to Holding This to T1

Answer this honestly, to yourself, before you place the order — not after you're already in the trade and it's moving:

> **"Will I hold this to [TP1_PRICE] unless the Stop Loss hits or the structure breaks — yes or no?"**

If the honest answer is no, the size is wrong, not the plan — reduce size until "yes" is true, or skip the trade.

There are only **three** legitimate reasons to close before Take Profit is hit:

1. **Structure breaks against you** on the entry timeframe — the move this trade was based on is now invalidated, not just paused.
2. **High-impact news is imminent** on a currency in this pair, and you'd rather not hold through the release.
3. **You wrote down a partial-exit plan BEFORE entering** (e.g. "scale out half at +20 pips") — decided in advance, not a feeling that shows up mid-trade.

"It felt like enough" and "I wanted to lock in the win" are not on this list. Closing early for a reason not on this list is a discretionary call you're making with eyes open — not something the system recommended.

**A position too large to sit through to Take Profit is too large to enter in the first place.** Size down before the order, not out of the trade after it's live.

---

### ✅ Step 3 — Enter the Trade (Now, Not Later)

| What to do | Details |
|---|---|
| **Order type** | Market order (enter at the current price right now) |
| **Direction** | [BUY / SELL] |
| **Pair** | [PAIR] |

Once the order is placed, **immediately set these two levels**:

| Level | Price | What it does |
|---|---|---|
| 🛑 **Stop Loss** | **[STOP_PRICE]** | If the break fails and price reverses this far, the trade closes automatically. This is your safety net. |
| 🎯 **Take Profit** | **[TP1_PRICE]** | When price reaches this level, the trade closes automatically and you lock in your profit. |

---

### 🚶 Step 4 — Walk Away

Same as any other trade once your Stop Loss and Take Profit are set:

- **You are done.** Do not stare at the chart.
- Do not move your Stop Loss to a worse position.
- If you missed the window and price has already run away from [TRIGGER_PRICE] — do not chase it in now. Wait for the next signal instead of entering late, outside the parameters this was actually tested on.

---

### 💰 Position Size (How Much to Risk)

Risk no more than **1–2% of your account balance** on this trade — if anything, size DOWN rather than up given the honest track record above.

Quick formula: `Risk amount = Account balance × 0.01` (for 1%)

If you're not sure how to calculate lot size from this, ask and I'll calculate it for you based on your account balance.

---

> **No price alert is needed for this one — the trigger already fired.** There is no future zone to notify you about. If you don't act within a few minutes of reading this, treat the signal as stale and wait for the next one rather than entering late.
