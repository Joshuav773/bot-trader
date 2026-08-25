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
| Every entry MUST have a take-profit set at entry | 2026-07-02 — 2 of 3 trades had no TP |
| Size by RISK, not lots — normalize $ risk across trades | 2026-07-02 — sizing was inverted vs conviction |
| Position size must MATCH conviction (high score = larger) | 2026-07-02 — 4/5 Gold got smallest size |
| Post-news momentum has a shelf life — no entries >2hr after the spike | 2026-07-02 — 16:00 entries chased a faded 12:30 move |
| Tag T1 → scale 50% + stop to breakeven, always | 2026-07-02 — gave back +$70 peak to -$79 |
| 🚫 NO NEW ENTRIES after 2pm ET on Fridays | 2026-07-10 — corrected: entered 11:10 AM ET (15:10 UTC), not 7am as originally logged. End-of-week book-closing flow may still have contributed to the loss, but the primary, code-verifiable gate failure was R:R (1:1.1, below the 1:2 minimum), not timing alone |
| 🚫 Minimum confluence score of 2/5 required to enter — 0/5 is an absolute hard block | 2026-07-10 — corrected: confluence was 3/5 (the agent's own green-lit call), not 0/5 — the original 0/5 was a fabricated re-score written 2hr later after context was trimmed. The rule stands as a floor, but was not actually the failure mode in this trade |
| R:R gate is computed by code, not prose | Phase 2 (`docs/forex-reliability-plan.md`) — trade #6 shipped with "R:R to T1: 1:1.1 (acceptable given zone quality)," bypassing the ≥1:2 hard block in prose |
| Recommendations are logged to persistent state at green-light time, surviving history trimming | Phase 1 (`docs/forex-reliability-plan.md`) — trade #6's recommendation existed only in chat history and was erased by `MAX_HISTORY_TURNS` trimming before the agent evaluated its own outcome |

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

| 8 | 2026-08-13 → 08-17 | GBP/JPY | LONG | 215.101 | 214.478 | (none set) | — | — | ✅ **WIN — first closed win in this journal** | **+90.8** (×2 positions) | 4/8 conviction (BOS) | Bot-alerted `bos` LONG 2026-08-12 21:44 UTC (entry 214.9895, stop 214.519, T1 215.93, T2 216.278, session fitness OK). User filled 4.5h later at 215.101 in 2× 0.05 lots, exited manually 08-17 16:26 at 216.009 for **+$56.32 net combined**. Verified against OANDA H1: stop was never threatened (MAE −31.1 pips vs a −62.3 stop, closest approach 31.2 pips clear), T1 was reached, **T2 never was** — so running past T1 was correct and left nothing on the table. Realized **+1.46R**. Three things this trade got away with, all worth naming because it won: (a) **entry drift of 11.2 pips** from the alerted 214.9895 degraded R:R from 2.0 to 1.33 — and at >10 pips it exceeds `validate-bos.ts`'s `ENTRY_TOLERANCE_PIPS`, meaning **the code gate would have refused this fill**; one winning sample is not evidence the gate is wrong, but it is exactly the case worth counting; (b) **no take-profit was set**, violating the standing Active Rule — the win came from a manual exit, not a plan; (c) **one of the two positions carried no stop at all** (ticket ...205), which is worse than the missing TP. Size was margin-constrained, not chosen: 0.05 lots was the maximum affordable; the identical trade at 0.50 lots would have returned **~$570**. Held 4 days through a weekend and earned positive swap. |

| 9 | 2026-08-20 | USD/JPY | LONG | 158.628 | 158.534 | (none set) | — | — | ✅ **WIN** | **+22.0** | gate PASS (rrT1 3.70) | Bot-alerted `bos_intraday` LONG 12:49:51 UTC (entry 158.342, stop 158.1825, T1 158.9325, T2 159.115). **The alerted ticket never triggered** — price was already 158.647 when the alert landed, 30.5 pips ABOVE the alert entry, and never came back (post-alert low 158.496). User entered at market, 0.20 lots @ 158.628 with a self-chosen 9.4-pip stop, exited manually 45.7 min later at 158.848 for **+$26.32 = +2.34R**. Direction correct; ticket unusable. Three things worth naming: (a) **entry drift 28.6 pips** — nearly 3× `ENTRY_TOLERANCE_PIPS`, so the code gate would have refused this fill, the *second consecutive win* on a fill the gate rejects (see #8); (b) **T1 was never reached** — high 158.894, 3.9 pips short — so the manual exit was right, and holding for the alerted target would still be open with price back at 158.705; (c) **stop sizing was the inverse of what measurement recommends** — H1 ATR(14) was 22.1 pips, so the alert's stop was 0.72× ATR and the user's was **0.42× ATR**, against a measured best-intraday rule of a 2.0× ATR floor (≈44 pips here). It won anyway; a 0.42× ATR stop is a coin flip that landed right. No take-profit set again, violating the standing Active Rule. Same session: a NAS100 long (+46.5 pips, +$22.90, 1.3 min) — **not** a forex-agent pair and not from any alert; noted only so the session isn't misread as two system trades. |

**Session total 2026-07-02: -$78.84 (3 trades, 0 clean wins, 1 breakeven, 2 stopped/cut).**
**Running total all trades: 4 losses, 1 breakeven, 2 closed WINS (#8 +90.8 pips/+$56.32, #9 +22.0 pips/+$26.32), 1 scratched winner (process failure), 1 missed winner.**

**⚠️ Pattern across both wins (#8, #9):** the alert supplied a correct *direction* and an *unusable entry* — drift of 11.2 and 28.6 pips respectively, both beyond the 10-pip `ENTRY_TOLERANCE_PIPS`, meaning **the code gate would have refused both of the only two winning fills in this journal.** Neither win came from executing an alerted ticket; both came from taking the alerted direction and setting entry, stop and exit by hand. In #9 the alerted T1 was never reached at all. Two samples prove nothing about the gate being wrong — but this is the specific pattern to keep counting, and it is consistent with the measured finding that BOS entry prices are structurally stale (entry is pinned to `candles[length-3].close`, ≥2 bars old before any delivery lag).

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
