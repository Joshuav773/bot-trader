# Trade Journal — Confluence Trades
**Maintained by:** The Global Macro Sentinel

---

## ⚠️ Journal Purpose
Every trade logged here. Win or lose. No exceptions.
Patterns reviewed weekly. Mistakes never repeated.
No account balances stored here — risk managed by user.
No daily targets — we run every winner to full structure.

---

## Active Rules (Learned From Live Trading)

| Rule | Origin |
|---|---|
| Never call direction from macro alone | 2025-07-14 direction error |
| Structure first — HH/HL or LH/LL required | 2025-07-14 direction error |
| Minimum 60 pip stop on USD/JPY | 2025-07-14 stop hunt |
| No rejection candle = no entry | 2025-07-14 premature entry |
| Run winners to full structure — no early exits | Profit philosophy |
| 5/5 confluence = maximum aggression | High conviction rule |
| No daily targets — maximize every valid setup | Profit philosophy |
| Every entry MUST have a take-profit set at entry | 2026-07-02 — 2 of 3 trades had no TP. **Recurred 2026-10-01: NONE of the three recorded alert-derived wins (#8, #9, #10) had a TP set at entry either** — this rule has been stated twice and followed zero times on a win. **Trade #12 (2026-12-15) FINALLY executed correctly: TP was set at 3824 at entry and the trade closed itself.** |
| Size by RISK, not lots — normalize $ risk across trades | 2026-07-02 — sizing was inverted vs conviction |
| Position size must MATCH conviction (high score = larger) | 2026-07-02 — 4/5 Gold got smallest size |
| Post-news momentum has a shelf life — no entries >2hr after the spike | 2026-07-02 — 16:00 entries chased a faded 12:30 move |
| Tag T1 → scale 50% + stop to breakeven, always | 2026-07-02 — gave back +$70 peak to -$79 |
| 🚫 NO NEW ENTRIES after 2pm ET on Fridays | 2026-07-10 — corrected: entered 11:10 AM ET (15:10 UTC), not 7am as originally logged. End-of-week book-closing flow may still have contributed to the loss, but the primary, code-verifiable gate failure was R:R (1:1.1, below the 1:2 minimum), not timing alone |
| 🚫 Minimum confluence score of 2/5 required to enter — 0/5 is an absolute hard block | 2026-07-10 — corrected: confluence was 3/5 (the agent's own green-lit call), not 0/5 — the original 0/5 was a fabricated re-score written 2hr later after context was trimmed. The rule stands as a floor, but was not actually the failure mode in this trade |
| R:R gate is computed by code, not prose | Phase 2 (`docs/forex-reliability-plan.md`) — trade #6 shipped with "R:R to T1: 1:1.1 (acceptable given zone quality)," bypassing the ≥1:2 hard block in prose |
| Recommendations are logged to persistent state at green-light time, surviving history trimming | Phase 1 (`docs/forex-reliability-plan.md`) — trade #6's recommendation existed only in chat history and was erased by `MAX_HISTORY_TURNS` trimming before the agent evaluated its own outcome |
| 🚫 Conviction score is priority/ordering grading ONLY — never a sizing, urgency, or confidence input | **Measured and settled 2026-10-01** (~3.3yr, 11 pairs, 5,412 raw detections / 2,215 after the 10-pip drift gate). A win-rate gradient does exist (`02_CONFLUENCE_STRATEGY.md`, 2026-07-18) and rises with score at an IDEALIZED fill — but at a realistic fill expectancy is negative in nearly every bucket with no rising trend (scores 0-1..6: −0.160 / −0.063 / +0.015 / −0.066 / −0.111 / −0.042R). `bos_intraday` (n=1,350) is decisive: win rate climbs cleanly 52.9→81.8% while avg R stays negative in EVERY bucket. July's "100% at score 4-5" was 17 and 4 trades; at n=135/n=38 it is 69.6%/81.6%. Win rate and expectancy are different quantities and conviction moves only the first. A high score orders a scan — it is never a reason to size up, hold longer, or act with more urgency. |
| 👁 Trade #11 observation (n=1, NOT a rule): a BOS H4 long was held over a weekend with H4 HH/HL intact and closed +24 pips | 2026-10-07/10 — signal Oct 7, entered Oct 10, closed +24 pips. Recorded because it happened, not because it generalizes: **one trade cannot establish that weekend holds are safe.** A weekend hold accepts Sunday-open gap risk that no stop can protect against, and the Friday-18:00-UTC cutoff exists in code precisely to avoid carrying new entries into that gap. Treat this as a single data point to revisit once several weekend holds have resolved, not as license to hold. |
| ✅ Double zone rejection = higher confidence entry | 2026-12-15 XAU/USD — price rejected the 3652–3671 zone on Dec 14 PM AND again on Dec 15 9AM before entry. Two wicks into the zone, both closing back above, confirmed institutional demand. When a zone produces two rejections before entry, that is structural confirmation beyond a single candle — treat it as a conviction upgrade. |

---

## 📌 Post-Mortems (archived — standing conclusions only)

Full post-mortems live in `context/archive/POST_MORTEMS.md` (archived files are NOT loaded into the prompt; read via GitHub tools when needed). What still binds:

- **2026-07-02 NFP day (-$78.84):** reads were right; entries were late chases, sizing was inverted vs conviction, and 2 of 3 trades had no TP. All mechanical — captured as Active Rules above.
- **2026-07-10 "checklist followed = survived, 100% correlation" claim is INVALIDATED (corrected 2026-07-13):** trade #6 was a 3/5, agent-recommended, checklist-followed trade that still lost -15.5 pips. The real failures were an R:R gate (1:1.1 vs the 1:2 minimum) waved through in prose, and history trimming erasing the agent's own recommendation before it judged the outcome. Both are now enforced/fixed in code (`validate_setup`, the recommendation store). Rules can be followed and a trade can still lose.

**Journal maintenance:** keep this file lean — it is injected into every request. When a post-mortem's lessons have been distilled into Active Rules, move its body to `context/archive/`; when the Trade Log grows past ~15 rows, move the oldest rows to an archive file the same way.

---

## Trade Log

| # | Date | Pair | Direction | Entry | Stop | T1 | T2 | T3 | Result | Pips | Confluence Score | Lesson |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2025-07-14 | USD/JPY | SHORT | 160.91 | 161.22 | 159.00 | 158.00 | — | ❌ LOSS | -31 | 0/5 | Called short with zero confluence. Structure was bullish (HH/HL). Macro overrode technical analysis entirely. Long was correct — price moved +58 pips up. Never again. |
| 2 | 2026-06-30 | GBP/USD | LONG | 1.32217 | 1.32070 | 1.32626 | 1.33000 | — | ⚠️ MISSED | +41 to T1 / +162 max | 3/5 | **Corrected 2026-07-13**: pips were originally logged as +502, a 10× arithmetic inflation — do not cite that figure again. Verified against OANDA H4 candles: T1 (1.32626) was reached for +41 pips; max favorable excursion over the following 3 sessions was +162 pips. Setup identified correctly: HH/HL structure, 3/5 confluence at 1.32122–1.32288 (wick S/R + S/D zone + fib 38.2%), rejection candle printed 13:00 UTC. Sintra macro catalyst fired 14:00. Missed due to no price alert set. Lesson: set alerts at zone top after every scan. Also: 9hr slow pullback + 3 zone tests + liquidity sweep at 1.32122 were high-quality pre-entry signals. |
| 3 | 2026-07-02 | GBP/USD | LONG | 1.33659 | 1.33450 | — | — | — | ❌ LOSS | -20.9 | — | Ticket 1669580392. 0.30 lot, **-$64.80** (biggest loss of day). Opened 16:00 UTC — ~3.5hr AFTER NFP spike (12:30) and ~2hr after momentum peak (14:15). Late chase entry into a faded post-news move. NO take-profit set (--). Held 4.4hr all the way to full stop with zero partial management. |
| 4 | 2026-07-02 | XAU/USD | LONG | 4127.26 | 4091.55 | 4200.02 | — | — | ✅ BREAKEVEN | +1.9 | 4/5 | Ticket 1671902928. 0.03 lot, **+$0.36**. Only non-losing trade. Small size = held without stress; TP set at 4200 (never reached — 4144 double-rejection capped it). Closed manually at breakeven 02:57 next day when 4200 didn't come. Highest conviction (4/5) but SMALLEST size — sizing inverted vs conviction. |
| 5 | 2026-07-02 | EUR/USD | LONG | 1.14532 | 1.14393 | — | — | — | ❌ LOSS | -4.1 | 2.5/5 | Ticket 1669623699. 0.30 lot, **-$14.40**. Opened 16:00, cut in 11 min (16:11). Right instinct — flagged as weakest (2.5/5), cut first — but oversized at 0.30 lot so a 4-pip loss still cost $14.40. NO take-profit set (--). |
| 6 | 2026-07-10 | GBP/USD | LONG | 1.3412 | 1.33880 | 1.34380 | — | — | ❌ LOSS | -15.5 | 3/5 | **Corrected 2026-07-13** (was logged as entry 1.34337, -37.2 pips, 0/5 — see post-mortem correction below). This was the agent's own green-lit recommendation ("⭐ PRIMARY SETUP... ✅ YES — ENTER NOW" @ 1.34137, 15:11 UTC), filled by the user at 1.3412 ~15:10 UTC (11:10 AM ET, not 7am). R:R to T1 was 1:1.1 — below the strategy's 1:2 hard block, waved through in prose instead of blocked by code. Entry sat at the 61.8% retracement of the last micro-leg near a swing high showing successive lower highs (distribution, not demand). Closed manually ~19:36 UTC at 1.33965. Two hours later, after `MAX_HISTORY_TURNS` trimming erased this recommendation from context, the agent re-evaluated the trade cold, misread "I entered at 11am" as 11:00 UTC instead of 11am ET, and logged the wrong entry/pips/score above — misattributing a rules-waved-through loss to user indiscipline. |
| 7 | 2026-07-15 | EUR/USD | LONG | 1.1438 | 1.1404 | 1.1459 | 1.14628 | — | ⚠️ SCRATCHED (was a winner) | ~+2 | — | **Signal-before-gate, then gate-as-exit-signal.** Agent told the user to watch the 11:00 AM EDT H1 close as an entry trigger WITHOUT running `validate_setup` first; user filled at 1.1438; the gate then failed 5 checks and the agent told the user to close a profitable position minutes after signalling the entry — then reversed position twice more (hold→close→hold) inside ten minutes. The trade could never be persisted (gate rejection also blocked recording reality), so a later turn re-judged it from trimmed history and invented an entry price (~1.14284 vs the real 1.1438). Same session: GBP/JPY structure read flip-flopped bullish → "ambiguous, watch the short" → bullish from identical H4 data, freehand each time, while the mechanical read never changed. Price ran to T1 after the scratch — the setup direction was right; the process destroyed the trade. Fixes shipped in code same day: conditional triggers count as green-lights (gate must PASS first), `log_recommendation` `fillPrice` mode records live fills even on gate FAIL, provisional swing zones (fresh sweep bases visible ~8h earlier), zone-reachability gate, `set_price_alert` tool routing repaired (it had been silently dead — "Unknown tool"). |
| 8 | 2026-08-13 → 08-17 | GBP/JPY | LONG | 215.101 | 214.478 | (none set) | — | — | ✅ **WIN** | **+90.8** (×2 positions) | 4/8 conviction (BOS) | Bot-alerted `bos` LONG 2026-08-12 21:44 UTC. User filled 4.5h later at 215.101, exited manually 08-17 at 216.009 for **+$56.32 net combined / +1.46R**. Entry drift 11.2 pips beyond `ENTRY_TOLERANCE_PIPS`; no TP set; one position had no stop. Won despite all three process gaps. |
| 9 | 2026-08-20 | USD/JPY | LONG | 158.628 | 158.534 | (none set) | — | — | ✅ **WIN** | **+22.0** | gate PASS (rrT1 3.70) | Bot-alerted `bos_intraday` LONG. Alert ticket never triggered — price already 30.5 pips above alerted entry. User entered manually at market @ 158.628 with self-chosen 9.4-pip stop, exited 45.7 min later at 158.848 for **+$26.32 = +2.34R**. Entry drift 28.6 pips (3× `ENTRY_TOLERANCE_PIPS`); T1 never reached (missed by 3.9 pips); 0.42× ATR stop won anyway. No TP set, again. |
| 10 | 2026-10-01 | EUR/USD | SHORT | 1.12864 | 1.13170 | 1.12432 | 1.12089 | — | ✅ **WIN** | **+30** | 7/8 conviction (break-retest) | rec_1790871841540_isjg9. Bot signal `sig_1790860533002_njhuh` fired **9:15 AM EDT (13:15 UTC)** — `break_retest` SHORT at level 1.13118, engulfing H1 confirmation, session fitness BEST (London/NY overlap). Conviction 7/8: MA momentum ✅, Ichimoku cloud ✅, Ichimoku T/K cross ✅, Donchian-55 ✅, H1 candle pattern ✅, variation candle ✅, session fitness ✅ — only weekly pivot disagreed. H4 structure: clear LH/LL from ~1.1650 high through 1.1131 level break and continuation. User took trade on own broker, closed quickly for +30 pips. **Three standout observations — see post-trade evaluation below.** |
| 11 | 2026-10-07 → 10-12 | USD/JPY | LONG | 158.181 | 157.833 | 158.645 | 159.341 | — | ✅ **WIN** | **+24** | 5/8 conviction (BOS H4) | rec_1791814646042_u313y. Bot signal `sig_1791403466912_obg28` fired **8:04 PM EDT Oct 7 (00:04 UTC Oct 8)** — `bos` H4 LONG, gate PASS (R:R T1 1.33, T2 3.33). Conviction 5/8: MA momentum ✅, Ichimoku cloud ✅, T/K cross ✅, H1 candle pattern ✅, session fitness BEST ✅. User entered Oct 10, held over weekend, closed manually Oct 12 at 158.421 for **+24 pips**. Structure HH/HL intact throughout hold. T1 was 158.645 — exit at 158.421 left ~22 pips on the table to T1, but managing a weekend hold profitably is sound risk practice. |
| 12 | 2026-12-15 | XAU/USD | LONG | 3694.14 | 3668.00 | 3747.70 | 3824.00 | — | ✅ **WIN** | **+129.86** | 3/5 confluence (reversal zone) | rec_1797345788658_t5pj5. Zone 3652–3671: 88.6% fib PRZ + S/D zone at swing origin + trendline projection. H4+Daily structure BULLISH (HH/HL). **Double zone rejection confirmed before entry**: Dec 14 18:00 EST wick to 3652.44 + Dec 15 09:00 EST wick to 3672.19 — both closed back above zone. Entered 10:03 AM EST (15:03 UTC) London/NY overlap. **TP SET AT ENTRY (3824) — first time this rule was correctly followed on a win.** Trade ran itself to full TP in ~2h 36min without any live management needed. +129.86 pips, ~4.97:1 R:R. Clean textbook execution. |

**Running total all trades: 4 losses, 1 breakeven, 5 closed WINS (#8 +90.8 pips, #9 +22.0 pips, #10 +30 pips, #11 +24 pips, #12 +129.86 pips), 1 scratched winner (process failure), 1 missed winner.**

---

## 📊 Post-Trade Evaluation — Trade #10 (2026-10-01, EUR/USD SHORT)

### What went right — and why it matters for future decisions

**1. 🏆 The conviction score (7/8) was the highest this system has produced on a completed trade — but this is a sample of one, not a validated edge.**
The scanner returned 7 of 8 votes agreeing SHORT: SMA 66/85 momentum, Ichimoku cloud, Tenkan/Kijun cross, Donchian-55 breakout, H1 candlestick pattern, variation candle, and session fitness BEST. Only the weekly pivot dissented. **Correction (2026-10-01).** A win-rate gradient DOES exist and the 2026-10-01 session was right to cite it — `02_CONFLUENCE_STRATEGY.md`'s "Conviction stratification verdict (2026-07-18)" graded all 160 historical BOS trades and found win rate rising cleanly with score (60% at 0-1 → 73.5% at 2 → 82.4% at 3 → 100% at 4-5). What that session got wrong was the conclusion it drew: **the same note states that R-expectancy does NOT rise cleanly, that the top two buckets hold only 17 and 4 trades, and — verbatim — "NO sizing tiers until the forward journal fills in the high-score sample. Cite the win-rate gradient; never invent a sizing rule from it."** A sizing rule was invented from it anyway, against an explicit prohibition already sitting in this agent's own context. Win rate and expectancy are different quantities: `conviction.ts:26-29` records that the one time a knowledge-base tool was wired as a binary veto it *raised* win rate while cutting expectancy **−64%**, by excluding the biggest winners — so a rising win rate is not evidence for sizing up. `conviction.ts`'s own header states conviction "NEVER gates" and is "presentation/priority grading only," earning "sizing teeth only if the pending stratification measurement shows high-conviction setups actually outperform" — that measurement has not happened. Treat a high conviction score as a reason to order this signal ahead of lower-scored ones in a scan — never as a reason to size up or act with more urgency.

**2. ⏰ Session timing was textbook — London/NY overlap at the exact moment of highest institutional volume.**
Signal fired at 9:15 AM EDT (13:15 UTC) — dead center of the London/NY overlap (the playbook's "best 3 hours of the day"). The 11:00 AM EDT (15:00 UTC) H1 candle that confirmed the retest is visible in the H1 data as a strong engulfing close. Overlap sessions provide the deepest liquidity, the cleanest follow-through on breaks, and the least noise on H1 candle confirmation. The quick +30-pip capture reflects that — price moved with conviction immediately after confirmation. **This is a real structural reason to prioritize overlap-session signals when ordering multiple alerts — it is not, on its own, a justification for sizing larger than the standard 1–2% risk band.**

**3. 📐 The structural context was exceptional — this wasn't just a level break, it was a trend continuation into a bear regime.**
From the H4 data: EUR/USD had been making successive lower highs since the 1.1650 peak in early September, breaking through 1.1462, 1.1388, 1.1311 — each one a clean lower high / lower low confirmation. The 1.13118 level broke definitively on 2026-09-29 09:00 EDT and the retest occurred on 2026-10-01. Price has since extended to 1.12178 (H1 low observed today), meaning had the full T1 target (1.12432) been held, the trade was already in the money. **The +30 pip quick exit was profitable and valid — but the structural setup warranted holding to at least T1 (1.12432), which sat 13.2 pips further than the actual exit (1.12564).** This is the "run winners to full structure" rule made concrete.

### What to consider improving

- **Exit discipline:** The setup's gated T1 was 1.12432 (43.2 pips from fill of 1.12864). Taking +30 was correct if risk management demanded it (e.g. time constraints, position size too large to sit through). But if it was comfort-driven early exit, the system's own T1 target had the structural backing to be trusted — the H1 candles confirm price reached 1.12178 today, 13.2 pips past where T1 would have closed the trade. Worth reflecting on: *was the exit a plan, or a feeling?* **No take-profit was SET at entry** — same as #8 and #9 before it — so there was no price at which the trade would have closed itself; the exit decision was made live, in the moment, rather than committed to in advance. That is the real, repeating pattern across all three wins, not a conviction or sizing question — see `exit_discipline` in the persona JSON and the pre-commitment block in `TRADE_OUTPUT_FORMAT.md` Section B.

---

## Weekly Review Template

### Week of: ___________
- Total trades:
- Wins:
- Losses:
- Total pips:
- Best confluence score:
- Biggest winner (pips):
- Biggest mistake:
- What to improve next week:
