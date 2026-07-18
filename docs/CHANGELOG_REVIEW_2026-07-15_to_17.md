# Review Document — Forex System Overhaul, 2026-07-15 → 2026-07-17

**Purpose:** one place to review everything that changed across the three-day overhaul — what was built, what was measured, what the measurements decided, and what remains open. Written 2026-07-17. Every number here is reproducible via the scripts named next to it; per the zero-trust convention, re-run rather than re-quote when acting on them later.

---

## 1. The verdicts that now govern the system (cost-corrected, 2026-07-17)

Backtests before 2026-07-17 modeled trading as **free** (no spread anywhere). All numbers below include realistic per-pair round-trip spread (`typicalSpreadPips`, `trade-math.ts`). Reproduce with `scripts/backtest-full.mts` / `scripts/backtest-compare.mts`.

| Component | Verdict | Measurement | Status in code |
|---|---|---|---|
| **BOS first-entry** | ✅ PRIMARY | **+0.219R / 160 trades / 66.3% win** | `bos.ts` → scan `bosSetup` → `validate-bos.ts` → `entryType: "bos"` |
| Break-retest continuation | ⚠️ Demoted | −0.022R / 177 (≈breakeven; EUR_USD & XAU_USD positive per-pair) | Gate-able, must be disclosed as marginal |
| Reversal (zone + rejection) | ❌ Entries DISABLED | −0.458R / 52 / 23% win (3rd consecutive negative) | `log_recommendation` rejects `entryType: "reversal"` with entry; watch-staging & fillPrice unaffected |
| PRZ ladder | ❌ Rejected | −0.487R / 61 | `prz.ts` built, dormant |
| Engulfing-relaxed rejection | ❌ Rejected | −0.149R / 90 | Gate stays wick-only |
| MA hard-veto on BOS | ❌ Rejected | +0.220R → +0.080R, 66% of signals lost | Never wired as veto; **is** a conviction vote (see §4) |
| Harmonic D-completion | 👁 Context | +0.028R / 51 (noise) | Scan `harmonicD` field, never enterable |

## 2. Live-incident fixes (each traced to a real loss)

| Incident | Root cause found | Fix | Where |
|---|---|---|---|
| 2026-07-15 EUR/USD scratch-of-a-winner | Signal before gate; entry gate used as exit signal; unrecordable live fill | Conditional-trigger-is-a-green-light rule; `fillPrice` advisory recording; one-management-plan rule | prompt, `recommendations.ts` |
| 2026-07-16 USD/JPY fake zone (3/5 on pure chop, 79% touch rate) | Zone score blind to range-chop | Chop-decay guard (>50% of last 30 H1 touching = hard block), in scanner AND gate | `swings.ts`, `confluence.ts`, `validate-setup.ts` |
| 2026-07-16 GBP/JPY unreachable "trade of the day" | No reachability concept | Reachability guard (zone below/above recent range = block) | `swings.ts`, `confluence.ts`, `recommendations.ts` |
| 2026-07-17 EUR/USD −10.9 pips stop-out | Break-retest confirmed an H4 level's break with a single H1 close — violates the source material's same-timeframe rule (`market-structure-20.md`) | Break now requires **two consecutive H4 closes**, matching `bos.ts` | `continuation.ts` |
| "Backtest positive, live losing" | Trading modeled as free | Spread cost in engine AND **NET R:R floors** in all three gates (reward − spread must still clear 1:1/1:2) | `backtest.ts`, `trade-math.ts`, `checkRR` |

## 3. Infrastructure delivered

- **Scheduled session-aware scan** (`scheduled-scan.ts`): fitness-matrix-targeted universe (11 pairs; AUD/NZD pairs added after per-pair backtests), every 30 min via GitHub Actions (`.github/workflows/scheduled-scan.yml` — Vercel Hobby rejects sub-daily crons; a daily 13:00 UTC Vercel cron remains as backup), `maxDuration: 60` on the endpoint.
- **Signal journal** (`signals.ts`, Redis `bot-trader:signals`, rolling 500): every detection recorded with full setup + conviction; `get_recent_signals` chat tool; the forward-validation dataset.
- **Email alerts** (`notify.ts`, Resend): styled HTML cards, per-kind step-by-step guidance, 6h/15-pip dedupe. Live-proven 2026-07-17: production autonomously detected, journaled, and emailed a real XAU/USD break-retest.
- **ForexFactory 15-min TTL cache** (was 8 pulls/scan and permanently 429'd; now ~30/day, stale-on-error).
- **Gates as code, not prose**: session-discipline (2 losses or 3 trades/UTC-day locks new entries), news three-phase guard (impulse/correction after high-impact release = FAIL), Friday cutoff, live-account expectancy gate (unchanged: 20 closed + positive expectancy before real money).
- **api/ typecheck gap closed** (`tsconfig.api.json` — `tsc -b` never covered serverless functions before; caught 3 real bugs immediately).
- **Zero-trust prompt section** (forex only; options-trader prompt frozen per user directive, verified byte-identical).

## 4. The conviction layer (this branch — the "cohesive system" piece)

`conviction.ts`: every detected setup (BOS / break-retest) is graded by how many independent knowledge-base tools agree with its direction — **MA momentum (SMA 66/85), Ichimoku cloud bias, weekly pivot backing the entry, Donchian-55 breakout, H1 candlestick patterns (engulfing/stars/tweezers), session fitness, harmonic D-zones**. This finally wires the previously-orphaned `indicators.ts` and `levels.ts` libraries, as a human trader uses them: one proven trigger produces the trade, everything else grades it.

**Design rule:** conviction GRADES, never GATES — the one measured hard-veto (MA on BOS) raised win rate and cut expectancy 64% by excluding the biggest winners. Surfaced as `bosConviction`/`breakRetestConviction` on scans, in signal summaries and emails ("conviction 5/7 (…)"), and in the prompt's presentation rules. **Sizing tiers only if the pending stratification measurement (§6) shows high-conviction setups outperform.** Cost: all server-side compute; one compact line of tokens per setup.

## 5. Doc/knowledge corrections found during the audit

- The two summarized strategy docs **contradict each other** on zone touches (02: "3+ tests = 4/5 conviction" vs 01: "each touch weakens"); live measurement (fake-zone incident) sided with 01. Chop-decay guard encodes the answer.
- The full timeframe cascade (Monthly→M5), MOHLTTR partial-profit management, and M15 execution refinement remain **documented but unimplemented** — see §6.

## 6. Open items (known, deliberate, in priority order)

1. ~~Stratification measurement~~ **RESOLVED 2026-07-18**: across all 160 historical BOS trades, win rate rises monotonically with conviction score (60% → 73.5% → 82.4% → 100%), validating the more-confirmations principle directionally — but R-expectancy is non-monotonic with thin top buckets (n=17, n=4), so **sizing tiers are NOT enabled**; conviction stays grading-only until the forward journal provides more high-score samples. Join validated 160/160; aggregate sanity-check matched the +0.219R baseline.
2. **Managed-exit simulation**: the backtest exits naively (stop/T1 first-touch); the docs prescribe partial-at-T1 + breakeven-stop + run-to-T2/T3 (MOHLTTR). Highest-ceiling honest improvement; not yet measured.
3. **Multi-year train/validate split**: all measurements are ~1 year, one regime. Required before trusting any further tuning.
4. **M15 exit-walk precision** in the simulator (current H1 both-touched-→-loss convention slightly understates results).
5. **Monthly/Weekly bias cascade** — documented in source material, not coded; no measured hypothesis yet.
6. **Forward proof**: the practice-account record (signal journal + `performance_report`) is the only un-overfittable test. 20 closed trades with positive expectancy remains the hard gate before live sizing.

## 7. PR trail (all merged)

#35 reliability fixes → #36/#37 strategy expansion + backtest harness + chop fix + delivery pipeline → #38 GitHub Actions cron → #39 HTML emails → #40 api typecheck → #41 Asia pairs → #42 full-strategy integration (BOS, discipline, news-phase) → #43 cost-corrected doctrine → #44 MA-veto verdict → **this branch: conviction layer + this document.**
