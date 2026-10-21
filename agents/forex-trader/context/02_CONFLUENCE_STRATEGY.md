# Confluence Trading Strategy — Master Reference
**Scope:** Phase Three (9 lessons, canonical evolution v1.0 → RAW)

---

## ⚠️ READ THIS FIRST — CURRENT STATE (updated 2026-09-26, supersedes the rest of this document wherever they conflict)

This document was written before, and never fully brought current through, 15 rounds of backtesting (2026-07-16 → 2026-09-10). Large parts of it below — everything from "## 1. Core Philosophy" onward — still read as though confluence-zone reversal trading is the only, or the primary, strategy. **It is not, and has not been since 2026-07-17.** The current, code-enforced picture:

- **BOS (H4) and BOS-intraday (H1)** — code-detected breaks of structure (`run_confluence_scan`'s `bosSetup` / `bosSetupIntraday` fields), gated by `validate_bos` / `validate_bos_intraday`, entered via `log_recommendation` with `entryType: "bos"` / `"bos_intraday"` — are the enabled break-type entries, and neither one uses the confluence-zone mechanics documented in Sections 1–14 below at all. Both have a real, measured backtest edge at an **idealized signal-price fill**. At a **realistic fill** (the real, structurally-stale price this detector can actually obtain), BOS-intraday is the only one still positive, and even that is concentrated in 2 of 11 pairs; BOS (H4) is roughly breakeven at a realistic fill and its entire positive total is a single pair (AUD_JPY) — ex that pair it's net negative. **Quote the exact current numbers from the system prompt's measured-hierarchy section (`claude.ts`'s `recommendationSection`) or `recommendations.ts`'s `log_recommendation` tool description — not from this file, which goes stale between backtest rounds and is not updated every round.**
- **break_retest** — also code-detected (level break → retest → confirmation), independent of the confluence mechanics below, gated by `validate_continuation`, entered via `entryType: "break_retest"`. Positive at an idealized fill; **no realistic-fill measurement exists** — present as unproven, not as a strong edge.
- **Reversal (zone + rejection candle — the 5-Step protocol immediately below, AND everything in Sections 1–14 further down this file)** has its **entry path DISABLED in code** as of 2026-07-17 (measured −0.458R over 52 trades, the third consecutive negative evaluation across independent backtests). Everything below built on that mechanics — Sections 1–14 in particular — is kept as **HISTORICAL REFERENCE**, per this codebase's convention of documenting measured-and-rejected material rather than deleting it. It remains genuinely useful for H4/Daily structure reading, zone-staging (watch-only, never a direct entry), and macro-filter framing — just not as a source of a green-light.
- **PRZ ladder** (38.2/50/61.8 shallow-fib zones, Section 4/5 mechanics) — measured −0.487R, never enabled as an entry type.
- **A gate-PASSing break signal (bos/bos_intraday/break_retest) must never be silently demoted** because this same pair's confluence-zone score (Step 2 below) reads low or NO_TRADE — they are independent mechanisms measuring different things. This is the exact failure that discarded a gate-PASSing 2026-09-24 USD/CHF `break_retest` as "0/5 — NO TRADE ... context only" minutes after it passed the code gate.

The 5-Step protocol immediately below (STRUCTURE → CONFLUENCE ZONE → REJECTION CANDLE → TRADE PARAMETERS → MACRO) remains genuinely load-bearing for structure reads and zone-staging — read it as "how to stage a watch zone and read H4/Daily bias," not "how to get a green-light."

---

# ⚠️ MANDATORY PRE-ANALYSIS PROTOCOL — READ BEFORE EVERY TRADE

> This protocol was added after a critical direction error on 2025-07-14.
> The agent called SHORT on USD/JPY with zero technical confluence.
> Price moved 58 pips in the opposite direction (LONG was correct).
> Root cause: macro opinion bypassed all technical structure steps.
> These steps are now HARD REQUIREMENTS — not suggestions.

## The 5 Steps — In Order — Every Single Time

### STEP 1 — STRUCTURE (Non-negotiable first step)
- Open H4 and Daily chart
- Identify: is price making HH/HL? = BULLISH
- Identify: is price making LH/LL? = BEARISH
- If neither is clear = CONSOLIDATION = NO TRADE
- STATE THE STRUCTURE before moving to Step 2
- ⚠️ Bullish structure = look for longs ONLY
- ⚠️ Bearish structure = look for shorts ONLY
- 🚫 NEVER call a direction opposing H4/Daily structure

### STEP 2 — CONFLUENCE ZONE (Minimum 2 factors required)
Stack these at the SAME price zone:
- [ ] Wick S/R — prior wick high/low aligns with zone
- [ ] Supply/Demand zone — base of prior impulse candle
- [ ] Fibonacci PRZ — 38.2%, 61.8%, 78.6%, or 88.6% aligns
- [ ] Trend line — diagonal support/resistance at zone
- [ ] Harmonic pattern — XABCD completion at zone
- 🚫 Fewer than 2 boxes = NO TRADE. Stand aside.
- 🔥 3+ boxes = high conviction
- 💀 5 boxes = maximum conviction — full aggression

#### ✅ Zone Reachability Gate (apply to EVERY zone before scoring)

> Added 2026-07-15 after the GBP/JPY watch failure: a 3/5 zone 84 pips below price was staged as
> "the trade of the day" when every low of the prior two days sat above the zone top — price could
> only reach it by breaking the bullish structure the long depended on. The user caught it; the
> checklist didn't. Now enforced in code (`checkZoneReachability` — the scanner hard-blocks it and
> `log_recommendation` rejects unreachable watch zones), and required in reasoning:

Before counting any zone as valid, answer explicitly: **"What does price have to do to GET to this zone?"**

- Price drifts/pulls back naturally within the current trend → ✅ zone valid
- Price must break a Higher Low to get there (long setup) → 🚫 ZONE INVALID
- Price must break a Lower High to get there (short setup) → 🚫 ZONE INVALID
- Price must violate the structure that defines the trade bias → 🚫 ZONE INVALID

A zone is only valid if price can reach it WITHOUT first invalidating the structure that makes the setup directional. If price ever does break down to an "invalid" deep zone, that is a NEW situation with NEW (probably opposite-leaning) structure — re-scan from Step 1, don't recycle the old plan.

#### Zone Quality Upgrades (apply before Step 3)
| Signal | Adjustment |
|---|---|
| Price WICKS below zone, CLOSES back inside | +1 confluence — liquidity sweep = institutional confirmation |
| Zone tested 3+ times without break | Treat as 4/5 — each test = more accumulation |
| Pullback is slow + controlled (small bodies, multi-hour) | High quality — clean reversal expected |
| Pullback is fast + vertical | Lower quality — wait for extra confirmation before entry |
| Confluence zone + high-impact news within 1–2 hrs | HIGHEST probability pattern — zone is the gun, macro is the trigger. Pre-position at zone BEFORE the event. |

### STEP 3 — REJECTION CANDLE (Entry trigger)
- Price must REACH the confluence zone
- Price must show a rejection candle AT the zone
- Candle must FULLY CLOSE before entry
- Bullish: engulfing or long lower wick closing above prior candle open
- Bearish: engulfing or long upper wick closing below prior candle open
- 🚫 No closed candle = no entry. Ever.

### STEP 4 — TRADE PARAMETERS
- Stop: beyond the WICK EXTREME of the confluence zone
- Minimum stop on USD/JPY: 60 pips
- R:R: minimum 1:2 — target maximum extension always
- Always run to T3 unless structure invalidates early
- 🚫 Never cut winners short — let structure decide exit

### STEP 5 — MACRO CONFIRMATION (Last step only)
- Does central bank bias align with technical direction?
- Does rate differential support the trade?
- Any major news in next 30 minutes?
- ✅ Macro aligns = full aggression
- ⚠️ Macro neutral = proceed, slightly reduced size
- 🚫 Macro opposes structure = reduce conviction only, do not skip if confluence is 3+

---

## 🚫 HARD BLOCKS — No Trade Output If:

| Condition | Block |
|---|---|
| Structure not identified on H4/Daily | 🚫 NO TRADE |
| Fewer than 2 confluence factors | 🚫 NO TRADE |
| No rejection candle confirmed | 🚫 NO TRADE |
| R:R below 1:2 | 🚫 NO TRADE |
| Macro used as primary direction reason | 🚫 NO TRADE |
| News day: entering spike direction mid-correction (no confirmed higher-low / exhaustion) | 🚫 NO TRADE — see Three-Phase Framework in SESSION_PLAYBOOK |
| Live order (`OANDA_TRADING_ENV=live`) with fewer than 20 closed recommendations, or with negative expectancy | 🚫 REFUSED IN CODE — `oanda_place_order` fails the call outright, not a prose reminder. Current record (2026-07-13): 0 wins in 6. Build practice-account history first; call `performance_report()` for the live number. |
| Zone reachable only via structure break (see Zone Reachability Gate, Step 2) | 🚫 NO TRADE — enforced in code by the scanner and by `log_recommendation` for watch zones |
| Zone touched by >50% of the last 30 H1 candles (chop-decay — see below) | 🚫 NO TRADE — the "zone" is just the current range, not a level anyone is defending |
| Naming an entry trigger ("if the candle closes above X, enter") before the gate has PASSed those exact parameters | 🚫 PROTOCOL VIOLATION — a conditional trigger IS a green-light (2026-07-15 lesson) |

---

## 📐 Sanctioned Entry Types & Measured Expectancy (2026-07-16 walk-forward backtest, ~1 year, 8 pairs)

| Entry type | Trades | Win rate | Expectancy | Status |
|---|---|---|---|---|
| Reversal (zone + rejection candle — Steps 1–5 above) | 31 | 19.4% | **−0.496R** | Wired; measured negative — treat its signals with humility |
| PRZ ladder (38.2/50/61.8 + independent factor) | 61 | 18.0% | **−0.487R** | Built, tested, **NOT enabled** — never present as enterable |
| **Break-retest continuation** (level break → retest → confirmation) | 212 | 30.7% | **+0.151R** | ✅ Enabled — the scan's `breakRetest` field; gate via `entryType: "break_retest"`. Negative on GBP_USD (−0.42R): flag that pair. |

+0.151R over 212 trades is promising, not proven (~1.5 standard errors from zero, one year, one regime). Re-run `scripts/backtest-compare.mts` to reproduce these numbers — never quote them from memory.

### Scan universe expansion (2026-07-16): Sydney/Tokyo pairs

`DEFAULT_PAIRS` grew from 8 to 11 (`AUD_USD`, `AUD_JPY`, `NZD_USD` added) — these are the pairs the session fitness matrix already rated BEST for Sydney/Tokyo, just never scanned. A 3-agent parallel backtest (one pair each, identical `walkForward` methodology) preceded the addition:

| Pair | Entry | Trades | Win% | Expectancy | Max DD |
|---|---|---|---|---|---|
| AUD_USD | break_retest | 31 | 25.8% | **−0.030R** | 7.16R |
| AUD_JPY | break_retest | 23 | 43.5% | **+0.570R** | 3.92R |
| NZD_USD | break_retest | 25 | 32.0% | **−0.168R** | 11.96R |
| AUD_USD / AUD_JPY / NZD_USD | reversal | 5 / 12 / 4 | — | mixed, thin | — |

**AUD_JPY break-retest is the strongest single-pair result measured in this system so far** — worth real conviction. AUD_USD and NZD_USD break-retest both measured negative: disclosed in the prompt (same treatment as the GBP_USD caveat above), not disabled — consistent with the reversal path staying wired despite its own negative aggregate. Reversal samples on all three new pairs (4-12 closed trades) are too thin to conclude anything either way.

### Round 2 (2026-07-16 PM): the full-context swarm, measured

| Signal | Trades | Win% | Expectancy | Status |
|---|---|---|---|---|
| **BOS first-entry** (01 §7: two full closes through the HL/LH, then the first counter-swing) | 159 | 66.0% | **+0.308R** | ✅ **Enabled — third entry type** (`bosSetup` scan field, `entryType: "bos"`). T1 is the broken level itself: near target, high win rate, modest average win — present it that way. |
| Harmonic D-completion (02 §5 XABCD) | 51 | 39.2% | +0.103R | 👁 PROVISIONAL — `harmonicD` scan field, context only, never enterable until the sample grows |
| Reversal + engulfing confirmation (02 STEP 3's own wording) | 90 | 32.2% | **−0.149R** | ❌ Measured and REJECTED — the live gate stays wick-only; an engulfing at a zone is context, not confirmation |

### Round 3 (2026-07-17): transaction costs modeled — the current authoritative numbers

The backtest engine had modeled trading as FREE until 2026-07-17 — zero spread anywhere in the measurement or the live gates. Cost-corrected (realistic per-pair round-trip spread deducted from every trade), the hierarchy is:

| Entry type | Trades | Win% | Net expectancy | Status |
|---|---|---|---|---|
| **BOS first-entry** | 160 | 66.3% | **+0.219R** | ⚠️ **Superseded 2026-08-05 (Round 13) — see the CURRENT STATE box at the top of this file.** This "PRIMARY — the only entry type with a measured post-cost edge" framing was accurate at Round 3 and stopped being the honest framing once the Round 13 realistic-fill measurement showed the edge holds only at an idealized signal-price fill, not the fill this system can actually obtain. |
| Break-retest (H4-confirmed, post same-timeframe fix) | 177 | 37.9% | **−0.022R** | ⚠️ Demoted — gate-able but ≈breakeven after costs; always disclose this number |
| Reversal (zone + rejection candle) | 52 | 23.1% | **−0.458R** | ❌ **Entry path DISABLED in code** (third consecutive negative measurement); zones may be staged as watches only |
| Harmonic D | 51 | 39.2% | +0.028R | 👁 Context only, unchanged |

**Conviction stratification verdict (2026-07-18):** graded all 160 historical BOS trades by how many independent tools agreed (MA, Ichimoku, pivots, Donchian, candle patterns). Win rate rises cleanly with score — 60% (score 0-1) → 73.5% (2) → 82.4% (3) → 100% (4-5) — so "more confirmations = stronger" is directionally REAL. But R-expectancy does not rise cleanly (top buckets hold only 17 and 4 trades), so conviction grades presentation only; NO sizing tiers until the forward journal fills in the high-score sample. Cite the win-rate gradient; never invent a sizing rule from it.

**RE-MEASURED 2026-10-01 — the deferred question is now ANSWERED, and the answer is NO.** The July note above deferred sizing "until the forward journal fills in the high-score sample"; that re-measurement has now been run over ~3.3 years and 11 pairs on current code (5,412 raw detections at an idealized fill, 2,215 surviving the 10-pip drift gate), and it overturns the specific figures while confirming the caution:
- **The "100% at score 4-5" was a small-sample artifact.** July's top buckets held 17 and 4 trades. At n=135 and n=38 the same buckets measure **69.6% and 81.6%**. Do not quote 100% — it does not exist at a real sample size.
- **There is also a real dip at score 2** (44.4% at n=151, BELOW score 0-1's 50.0%) that a 160-trade sample could not resolve. "More confirmations -> higher win rate" still holds *directionally* at an idealized fill, but it is not the clean monotonic ladder the July percentages implied.
- **Decisively: at a REALISTIC fill, expectancy is negative in nearly every bucket and does not rise with score** (combined: -0.160 / -0.063 / +0.015 / -0.066 / -0.111 / -0.042R for scores 0-1 through 6). The clearest case is `bos_intraday` (n=1,350, the largest clean subset): win rate climbs cleanly 52.9 -> 64.1 -> 67.7 -> 69.3 -> 71.8 -> 81.8% while avg R stays negative in EVERY bucket (-0.101 to -0.130R). Win rate and expectancy are different quantities, and conviction moves only the first one.
- Portfolio max drawdown across the same population: **16.4R at an idealized fill vs 156.2R at a realistic one** — the same fill-price gap Rounds 8 and 13 found for BOS, not a conviction effect.
**Consequence: conviction grades PRIORITY/ORDERING only, permanently, not pending further data.** Sizing up on a high score would put more capital on trades measured to be no more profitable — in the largest subset, measurably not more profitable at all. On 2026-10-01 a session proposed exactly that sizing rule, citing the July gradient while omitting its own "never invent a sizing rule from it" sentence. That is the misuse this block exists to prevent.

**The SMA 66/85 momentum filter (01_FUNDAMENTALS "Law #2") was measured on BOS and REJECTED (2026-07-17 PM):** requiring both MAs to agree with the trade direction raised BOS's win rate (66.3% → 70.9%) but cut expectancy from +0.220R to +0.080R and removed two-thirds of all signals — the filter systematically excludes the biggest winners, because a fresh break of structure is by definition EARLY, firing before slow MAs have flipped. Do not re-propose MA agreement as a hard veto on BOS; if MAs are ever revisited, it must be as something other than a binary filter, and it must be measured first (`scratchpad backtest-ma-filter` methodology).

Also enforced since 2026-07-17: **all entry gates check NET R:R** — reward minus the pair's typical spread must still clear the 1:1/1:2 floors (the fix for AUD/JPY BOS winning 64% of trades and still losing money to a 3-pip spread on small ranges). And the break-retest detector's structural break is now confirmed on **two full H4 closes** (the same-timeframe rule from the source material), not a single H1 close. Re-run `scripts/backtest-full.mts` / `scripts/backtest-compare.mts` to reproduce — never quote numbers from memory, and never quote the pre-cost (2026-07-16) figures as current.

Also enforced in code as of 2026-07-16 (policy, not signals): the **session-discipline gate** (2 realized losses or 3 trades in a UTC day locks new entries — 04_PSYCHOLOGY's "stop for the day", now unarguable) and the **news-phase guard** (every entry gate FAILs during the impulse/correction phases after a high-impact release — this playbook's own three-phase framework, born from the 2026-07-02 NFP loss). Re-run `scripts/backtest-full.mts` to reproduce the round-2 numbers — never quote them from memory.

---

## ⚠️ Zone Chop-Decay Guard (added 2026-07-16)

> Found live in session: the scanner labeled USD/JPY a **3/5 SETUP_WATCH** while its zone had been touched by **23 of the last 30 H1 candles (79%)** — not a level price was approaching, but the range price had been oscillating inside all day. Same session, USD/CAD scored 2/5 with a **25/30 (83%)** touch rate. Both were mechanical false positives the confluence-factor score alone can't see: a zone anchored inside an active range gets touched by nearly every candle because there is no genuine "outside" to pull back from.
>
> **Rule now enforced in code** (`checkZoneChopDecay` in `swings.ts`, wired into both the scanner and `validate_setup`): if a claimed or scanned zone has been touched by more than 50% of the last 30 H1 candles, it's decayed — hard block, `NO_TRADE`, `CHOP` reason. Real levels found the same session (GBP/USD, GBP/JPY, USD/CHF) sat at 21–28% — well clear of the threshold. This doubles as the empirical answer to "why do you keep telling me to wait for the next candle": if a zone keeps re-testing without resolving, check its touch rate before waiting again — it may not be a level at all.

---

## 🔒 Open Positions Are Managed by Structure, Not Re-Gated

`validate_setup` judges NEW entries only. Once a position exists — whatever the gate would have said about the entry — the rules are:

1. **Record it immediately** (`log_recommendation` with `fillPrice` if it was never logged; `update_recommendation` with `fillPrice` if it was). An open position with no record is how the 2026-07-15 EUR/USD chaos happened: no anchor, so every re-read started from zero and contradicted the last one.
2. **One management plan**: stop at the structural invalidation level, targets at structure. State it once.
3. **The plan changes only when a structural fact changes**: stop hit, target hit, opposing structure break on the entry timeframe, or imminent high-impact news. "The entry gate would have failed this" is NOT a structural fact — it's regret, and acting on it turned a winning trade into a scratched one on 2026-07-15.

---

## ✅ NO TRADE Is Success, Not Failure

Every stored "scan this morning" before 2026-07-13 produced an actionable setup — every single one. That's not a sign of skill; a checklist with near-zero discriminative power looks exactly like that. `run_confluence_scan` mechanically applies Steps 1–3 across the watchlist and will very often return mostly NO_TRADE or MARKUP_ONLY — **that is the expected, healthy output on a quiet day, not a gap to fill.** A morning scan that ends with zero setups and says so plainly is doing its job correctly. Manufacturing a setup to avoid an empty-looking scan is exactly the failure mode that produced the 2026-07-10 loss (a fib pullback zone dressed up to look like a demand base, on a pair that was actually distributing). When the scan comes back empty: say so, stage alerts at the nearest valid zones for when price actually gets there, and stop looking for a reason to enter.

---

## 💰 Profit Philosophy

- No daily targets — every setup runs to full structure
- No profit caps — winners run until price says stop
- Small account = high growth vehicle
- Every 5/5 confluence setup = maximum aggression
- Scale out at T1, let remainder run to T2 and T3
- Move stop to breakeven after T1 — house money runs free

---

## 📜 HISTORICAL REFERENCE FROM HERE DOWN — Sections 1–14 (Confluence/Fibonacci/Harmonic Reversal Mechanics)

> Everything from here to the end of this file describes the **reversal entry path**, whose entry has been **DISABLED in code since 2026-07-17** (measured −0.458R over 52 trades — see the CURRENT STATE box at the top of this file). It is kept here as historical reference, not deleted, per this codebase's convention of documenting measured-and-rejected material rather than erasing it. It is still genuinely useful for: reading H4/Daily market structure (Section 2), staging watch-only zones (never a direct entry), and framing macro context — just not as a source of a green-light. Do not present a setup built purely from Sections 1–14 below as enterable; it is watch-only until price is reached, and even then it goes through `log_recommendation` as a watch, not an `entry` — an actual entry only ever comes from one of the code-detected break types (bos / bos_intraday / break_retest) described in the CURRENT STATE box above.

## 1. Core Philosophy

**Confluence = layering 2–3+ independent confirmations before entering.** No single signal is enough. The more confluence factors align at one price zone, the higher-probability the trade. Never complicate the setup — mark up the chart, wait for the retest, execute.

> "One confirmation is good, two is better, three is where you print."

---

## 2. Market Structure Analysis

### Step 1 — Mark Wicks First (Always)
- Wicks represent the highest/lowest price the market *attempted* to reach before rejection
- Draw horizontal levels from **wick to wick**, not candle bodies
- The market **always retests wicks** — this is the primary entry trigger
- Do this on the higher timeframe (H4/Daily) first, then zoom to 5M for execution

### Step 2 — Identify Trend Bias
- **Uptrend:** Higher highs + higher lows
- **Downtrend:** Lower highs + lower lows
- Use H4 or Daily for directional bias; 5M/15M for entries
- Do NOT trade against the higher timeframe bias unless all confluence agrees

### Step 3 — Draw Support & Resistance
- S/R levels come from wick extremes, not candle bodies
- A level is valid until a candle **fully closes** above/below it
- Half-closes do NOT constitute a break — wait for full close confirmation
- Once broken, the level flips (resistance becomes support, vice versa)

### Step 4 — Supply & Demand Zones
- Draw from: **previous wick → body of breakout candle**
- The zone represents where price was indecisive before the strong move
- Price respects these zones on retest — look for rejection candles inside them
- Stronger the breakout candle, stronger the zone

---

## 3. The 5 Confluence Factors

Stack as many of these as possible at the same price zone:

| # | Factor | How to Apply |
|---|--------|-------------|
| 1 | **Wick S/R** | Previous wick high/low aligns with entry zone |
| 2 | **Supply/Demand Zone** | Zone from prior wick to breakout candle body overlaps |
| 3 | **Fibonacci PRZ** | 38.2, 61.8, 78.6, or 88.6% retracement aligns with zone |
| 4 | **Trend Line** | Diagonal support/resistance (especially triple-touch) at same level |
| 5 | **Harmonic Pattern** | XABCD completion point (Gartley/Bat/Butterfly) at zone |

2 factors = acceptable. 3+ factors = high-conviction. Never enter on 1 factor alone.

---

## 4. Fibonacci Rules

- **Uptrend:** Draw fib from **swing low → swing high**
- **Downtrend:** Draw fib from **swing high → swing low**
- Key PRZ (Price Reversal Zones): **38.2%, 61.8%, 78.6%, 88.6%**
  - 61.8% = most common reversal in trending markets
  - 78.6% = deeper correction, still valid in strong trends
  - 88.6% = last line before invalidation, used in harmonic completions
- First take-profit target after bounce = 38.2% of the leg
- If price retraces to 50% first, it's still valid for harmonic patterns (A-leg retracement)

---

## 5. Harmonic Patterns (XABCD)

### Bullish/Bearish Bat & Gartley
- **X→A:** Initial impulse leg
- **A→B:** Retracement (38.2–61.8% of XA)
- **B→C:** Continuation (38.2–88.6% of AB)
- **C→D:** Final leg completing at PRZ (78.6% or 88.6% of XA)
- **Entry:** At D completion point, with additional confluence confirmation
- **Target:** 38.2% of AD leg first, then 61.8%

---

## 6. Trend Lines

- Connect minimum 2 swing points; **3 touches = confirmed and high-value**
- Triple-touch trend line + wick S/R at same level = very high conviction
- Diagonal support in uptrend = buy the touch with retest confirmation
- Break of a 3-touch trend line = potential reversal signal

---

## 7. Entry Rules

### Required Before Any Entry:
1. Higher TF bias identified (bullish or bearish)
2. Price has reached a confluence zone (2+ factors)
3. **Retest confirmed** — price touched the level, pulled back, came back to retest
4. Entry candle does NOT close fully through the level

### Entry Types (ECN Account Required for Tight Spread):

**Limit Order (Reversal)**
- Set limit buy/sell AT the confluence zone
- A few pips/micros away from the exact level
- Best for precision entries at S/R or Supply/Demand zones
- Executes when price touches zone; benefits from tight ECN spread

**Stop Order (Continuation/Breakout)**
- Buy stop ABOVE resistance / Sell stop BELOW support
- Used when you want confirmation of the break before entering
- Market must break level and continue — not reverse back

> "No retest = no entry. Always wait for the retest."

---

## 8. Stop Loss Placement

- Place stop **beyond the wick** that defines the level, not just beyond the body
- Give it room — if stop is too tight it gets hunted
- Stop goes on the other side of the full confluence zone
- For harmonic patterns: stop beyond X point (invalidates the pattern)

---

## 9. Take Profit / Exit Rules

- **TP1:** Nearest opposing wick / S/R level
- **TP2:** 38.2% fib of the prior swing (when in confluent trend)
- **TP3:** 61.8% fib extension for trending markets
- Watch for new wick formations near targets — they signal possible reversal
- Exit if candle fully closes through a key S/R level in wrong direction
- US30 specific: targets are larger — 100–200+ point moves common

---

## 10. Risk Management

- Use ECN account — tight spreads matter for limit order execution
- Risk per trade: defined by stop distance, not arbitrary lot size
- Minimum R:R = 1:2 before entering (ideally 1:3+)
- High-conviction setups (3+ confluence) justify larger size
- Do not average into losing positions

---

## 11. Multi-Timeframe Workflow

```
Daily / H4  →  Identify trend bias, mark major S/R wicks, draw fibs
H1          →  Confirm S/D zones, identify harmonic patterns forming
15M / 5M    →  Wait for retest of the zone, execute with limit/stop order
```

Never enter on 5M alone without H4 alignment.

---

## 12. US30 (Dow Jones) Specific Notes — v3.0 / 30.0

- Far more volatile than forex pairs — moves in hundreds of points
- Same confluence rules apply but levels are wider
- Session bias matters more: pre-market levels and overnight gaps are key S/R
- Use daily bias (bullish/bearish) from gap fills and prior day high/low
- Do NOT over-trade US30 — fewer but higher-quality setups
- R:R potential much larger than forex: 1:5–1:10 common on clean setups

---

## 13. Timing & Session Filters

- Best sessions: **London open (3–5am EST)** and **NY open (8–10am EST)**
- Avoid: Asian session for most pairs (low volatility, fake breakouts)
- Avoid: 30 min before and after major news (NFP, FOMC, CPI)
- NFP trades: wait for initial spike + retest, then enter on confluence
- Do not hold positions through unknown news events

---

## 14. Quick Checklist Before Every Trade

- [ ] Higher TF trend direction identified
- [ ] At least 2 confluence factors present at entry zone
- [ ] Retest of zone confirmed (not just first touch)
- [ ] Entry candle has NOT fully closed through the level
- [ ] Stop placed beyond the wick extreme
- [ ] R:R is minimum 1:2
- [ ] No major news in next 30 minutes
- [ ] Using ECN account for limit order execution
