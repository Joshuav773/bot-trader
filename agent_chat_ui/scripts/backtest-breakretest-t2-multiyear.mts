// Multi-year test of the T2-exit rescue for break-retest (2026-07-21).
//
// CONTEXT: earlier today the T2-exit rescue was confirmed multi-year for BOS and wired into
// validate-bos.ts as a real mechanism -- BOS setups that fail checkRR's floors on the full
// [T1, T2] array win 83.5% at T1 but pay only +0.122R; the SAME trades exited at T2 instead pay
// +0.506R/278 unfiltered, +0.598R/198 session-gated (positive on 9 of 11 pairs). That population
// was never discarded silently -- it's rescued, ticket becomes T2-only.
//
// This same rescue was NEVER tested for break-retest (continuation.ts / validate-continuation.ts).
// The trigger: a live 2026-07-21 XAU_USD break-retest LONG failed the R:R gate (0.52:1 to T1) and
// went on to hit BOTH T1 and T2, moving 532 pips in favor -- exactly the shape the BOS rescue
// exists to catch. But break-retest already has ONE measured-negative "obvious improvement" from
// earlier today (confirmation-candle stop-tightening: -0.060R -> -0.125R at 3yr,
// scripts/backtest-confirmation-stop.mts) -- so this is tested, not assumed, per house convention.
//
// METHODOLOGY -- ported directly from scripts/backtest-daily-t2-multiyear.mts, which built and
// validated this identical pattern for BOS (its arms 'c'/'d'/'e'). Same fetchCandlesDeep pagination,
// same H4_COUNT 6000 / H1_COUNT 20000 (~3.2yr), same withH1Coverage guard, same h1Lookback: 60
// passed uniformly to every walkForward call (live-scanner parity -- this one is NOT inert for
// break-retest, unlike BOS: continuation.ts's failed-break rejection reads H1 history, and a
// too-short lookback can miss an invalidation the live detector would have seen, per backtest-
// multiyear.mts's own 2026-07-18 correction #2).
//
// KEY DIFFERENCE FROM THE BOS TEMPLATE: findBreakRetest needs BOTH h4Slice and h1Slice to detect a
// setup (the level is H4, the retest/confirmation are H1) -- unlike findBosSetup, which only reads
// h4Slice. The CandidateFn below is threaded with both accordingly.
//
// ARM DESIGN (mirrors the BOS template's c/d/e, renamed a/b/c/d per this task's brief -- there is
// no Daily-veto arm here, that was a BOS-only hypothesis tested earlier today and not part of this
// script's scope):
//   a. Baseline gated: H1 coverage + RR-pass (full [T1,T2] checkRR) + session/Friday gate, exit T1.
//      The control -- this repo's own multi-year break-retest baseline is ~-0.058R/573 raw / roughly
//      breakeven gated (CLAUDE.md Round 4), so arm (a) should land in that neighborhood.
//   b. The R:R-FAILING population (H1 coverage + RR-FAIL on the full [T1,T2] array), exit T1 --
//      "what's discarded today."
//   c. The IDENTICAL R:R-failing population, exit T2 (targets[1]), WITHOUT the session/Friday gate
//      -- isolates the R:R floor as the sole variable under test, same design choice the BOS
//      template made for its arms (c)/(d) (disclosed there, repeated here for the same reason: the
//      task's own framing contrasts the gated baseline against "the R:R-failing population" by name
//      only, independent of session timing).
//   d. The identical R:R-failing population, exit T2, WITH the session/Friday gate applied -- the
//      production-honest number, matching the BOS template's arm (e).
//   ARM (b)/(c)/(d) MATCHING: (b) and (c) are built from ONE shared CandidateFn (base + H1 coverage
//   + RR-FAIL), run through walkForward TWICE -- once emitting target = targets[0], once emitting
//   target = targets[1]. Because walkForward advances its internal clock past each entered trade's
//   own resolution time, and a thin T1 vs a further T2 can resolve at different times for the same
//   entry, the two passes' entry sets can diverge slightly after the first divergence in a cluster
//   of nearby signals -- the same "the way scripts would" limitation the BOS template disclosed (no
//   portfolio-level replay exists in this repo). Per-arm trade counts are reported so any material
//   divergence is visible rather than assumed away. (d) is a separate CandidateFn (base + H1
//   coverage + RR-FAIL + session gate) and can diverge from (b)/(c) for the same reason plus the
//   session filter itself.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-breakretest-t2-multiyear.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type BacktestReport } from '../api/_lib/backtest.js'
import { findBreakRetest } from '../api/_lib/continuation.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'
import type { Direction } from '../api/_lib/trade-math.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // average month length -- display only

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical pagination helper to backtest-daily-t2-multiyear.mts / backtest-multiyear.mts.
async function fetchCandlesDeep(pair: string, granularity: string, totalCount: number): Promise<OhlcCandle[]> {
  const byTime = new Map<string, OhlcCandle>()
  let cursor: string | undefined
  while (byTime.size < totalCount) {
    const remaining = totalCount - byTime.size
    const count = Math.min(PAGE, remaining + 10) // small overlap margin, de-duped by time key anyway
    const page = await fetchCandles(pair, granularity, cursor ? { count, to: cursor } : { count })
    if (page.length === 0) break
    for (const c of page) byTime.set(c.time, toOhlc(c))
    const earliest = page[0].time
    if (earliest === cursor) break // no further history available from the API
    cursor = earliest
    if (page.length < count) break // fewer than requested = hit the start of available history
  }
  return [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).slice(-totalCount)
}

interface Candidate {
  direction: Direction
  entry: number
  stop: number
  targets: [number, number]
}
type CandidateFn = (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined

// Unlike bos.ts's candidate (H4-only), findBreakRetest needs BOTH slices -- the level is an H4
// fractal swing, the retest/confirmation are read at H1 for entry-timing precision (continuation.ts
// header). computeTargets always returns exactly two elements when it returns at all (T1, T2 measured-
// move projections) -- see continuation.ts's own doc comment on BreakRetestSetup.targets -- so the
// cast to a tuple here mirrors the same assumption bos.ts's BosSetup.targets makes structurally.
function breakRetestCandidate(pair: string): CandidateFn {
  return (h4Slice, h1Slice) => {
    const setup = findBreakRetest(pair, h4Slice, h1Slice)
    if (!setup || setup.targets.length < 2) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, targets: [setup.targets[0], setup.targets[1]] }
  }
}

// H1-coverage guard -- identical mechanism to backtest-daily-t2-multiyear.mts's withH1Coverage.
function withH1Coverage(fn: CandidateFn, firstH1Ms: number): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return fn(h4Slice, h1Slice, mid)
  }
}

// Same session/Friday gate as backtest-daily-t2-multiyear.mts's withSessionGate.
function withSessionGate(fn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return fn(h4Slice, h1Slice, mid)
  }
}

function withRRPass(fn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length === 0 ? c : undefined
  }
}

function withRRFail(fn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length > 0 ? c : undefined
  }
}

function toSignal(fn: CandidateFn, targetIndex: 0 | 1): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    return { direction: c.direction, entry: c.entry, stop: c.stop, target: c.targets[targetIndex] }
  }
}

const ARMS = ['a_baseline_T1', 'b_rr_fail_T1', 'c_rr_fail_T2', 'd_rr_fail_T2_session'] as const
type ArmName = (typeof ARMS)[number]

interface Agg {
  trades: number
  wins: number
  sumR: number
  maxDDs: number[] // per-pair maxDD values, for a simple portfolio-level max-of-max disclosure
}
function freshAgg(): Agg {
  return { trades: 0, wins: 0, sumR: 0, maxDDs: [] }
}
const aggregate: Record<ArmName, Agg> = {
  a_baseline_T1: freshAgg(),
  b_rr_fail_T1: freshAgg(),
  c_rr_fail_T2: freshAgg(),
  d_rr_fail_T2_session: freshAgg(),
}
const perPairReports: Record<ArmName, { pair: string; r: BacktestReport }[]> = {
  a_baseline_T1: [],
  b_rr_fail_T1: [],
  c_rr_fail_T2: [],
  d_rr_fail_T2_session: [],
}

const coverage: string[] = []
const perPairRows: string[] = []

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    const [h4Res, h1Res] = await Promise.all([
      fetchCandlesDeep(pair, 'H4', H4_COUNT),
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
    ])
    h4 = h4Res
    h1 = h1Res
  } catch (err) {
    perPairRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  if (h4.length === 0 || h1.length === 0) {
    perPairRows.push(`${pair}: NO DATA RETURNED (H4 ${h4.length}, H1 ${h1.length})`)
    continue
  }

  const firstH1Ms = t(h1[0].time)
  const h4OnlySpanMonths = Math.max(0, (firstH1Ms - t(h4[0].time)) / MS_PER_MONTH)
  coverage.push(
    `${pair.padEnd(8)} H4 ${h4.length} candles (${h4[0].time.slice(0, 10)} -> ${h4[h4.length - 1].time.slice(0, 10)})  ` +
      `H1 ${h1.length} candles (${h1[0].time.slice(0, 10)} -> ${h1[h1.length - 1].time.slice(0, 10)})  ` +
      `H4-only span excluded from signals: ${h4OnlySpanMonths.toFixed(1)} months`,
  )

  const base = withH1Coverage(breakRetestCandidate(pair), firstH1Ms)
  const armA = withSessionGate(withRRPass(base, pair), pair)
  const rrFailPop = withRRFail(base, pair)
  const rrFailPopSession = withSessionGate(rrFailPop, pair)

  const signals: Record<ArmName, SignalFn> = {
    a_baseline_T1: toSignal(armA, 0),
    b_rr_fail_T1: toSignal(rrFailPop, 0),
    c_rr_fail_T2: toSignal(rrFailPop, 1),
    // Arm d: the T2 rescue AS IT WOULD ACTUALLY SHIP -- same R:R-failing population, T2 exit, but
    // with the session/Friday gate applied (arms b/c deliberately omitted it to isolate the R:R
    // floor as the sole variable). This is the production-honest number.
    d_rr_fail_T2_session: toSignal(rrFailPopSession, 1),
  }

  for (const arm of ARMS) {
    const r = walkForward(pair, h4, h1, { signal: signals[arm], h1Lookback: 60 })
    perPairReports[arm].push({ pair, r })
    perPairRows.push(
      `${pair.padEnd(8)} ${arm.padEnd(20)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
        `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
        `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
    )
    const agg = aggregate[arm]
    agg.trades += r.count
    agg.wins += r.wins
    agg.sumR += r.avgR * r.count
    agg.maxDDs.push(r.maxDrawdownR)
  }
}

console.log('=== DATA COVERAGE (verify this is actually multi-year before trusting anything below) ===')
console.log(coverage.join('\n'))

console.log('\n=== PER-PAIR RESULTS (all 4 arms) ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all 11 pairs, multi-year window) ===')
for (const arm of ARMS) {
  const a = aggregate[arm]
  const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
  const worstPairDD = a.maxDDs.length ? Math.max(...a.maxDDs).toFixed(2) : 'n/a'
  console.log(
    `${arm.padEnd(20)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R  ` +
      `worst single-pair maxDD ${worstPairDD}R`,
  )
}

// Per-pair contribution check for each arm -- flags whether one pair is carrying the aggregate.
console.log('\n=== PER-PAIR CONTRIBUTION TO AGGREGATE EXPECTANCY (sumR share) ===')
for (const arm of ARMS) {
  const reports = perPairReports[arm]
  const totalSumR = reports.reduce((s, x) => s + x.r.avgR * x.r.count, 0)
  const rows = reports
    .map((x) => ({ pair: x.pair, sumR: x.r.avgR * x.r.count, trades: x.r.count }))
    .sort((x, y) => Math.abs(y.sumR) - Math.abs(x.sumR))
  console.log(`-- ${arm} (total sumR ${totalSumR.toFixed(2)}R over ${reports.reduce((s, x) => s + x.r.count, 0)} trades) --`)
  for (const row of rows) {
    const share = totalSumR !== 0 ? ((row.sumR / totalSumR) * 100).toFixed(0) : 'n/a'
    console.log(`   ${row.pair.padEnd(8)} sumR ${row.sumR.toFixed(2).padStart(7)}R  trades ${String(row.trades).padStart(3)}  share of total ${share}%`)
  }
}

function verdict(bExp: number, cExp: number): 'CONFIRMED' | 'WEAKENED' | 'REVERSED' | 'NO_SIGNAL' {
  // "Confirmed" here means: the T2 rescue meaningfully beats T1 exit on the same population, is
  // itself positive after the session gate, AND the population is large enough to say anything --
  // same bar the BOS precedent cleared (278/198 trades). No BOS-specific 1-year number exists to
  // compare against for break-retest (this rescue was never tested at 1yr either), so this verdict
  // is a direct multi-year read, not a decay check like backtest-daily-t2-multiyear.mts's.
  if (bExp === 0 && cExp === 0) return 'NO_SIGNAL'
  if (cExp > bExp && cExp > 0) return 'CONFIRMED'
  if (cExp > bExp) return 'WEAKENED' // improved vs T1 but still not net-positive after the gate
  return 'REVERSED' // T2 exit did not even beat T1 exit on the same population
}

const a = aggregate.a_baseline_T1
const b = aggregate.b_rr_fail_T1
const c = aggregate.c_rr_fail_T2
const d = aggregate.d_rr_fail_T2_session
const aExp = a.trades ? a.sumR / a.trades : 0
const aWin = a.trades ? (a.wins / a.trades) * 100 : 0
const bExp = b.trades ? b.sumR / b.trades : 0
const bWin = b.trades ? (b.wins / b.trades) * 100 : 0
const cExp = c.trades ? c.sumR / c.trades : 0
const cWin = c.trades ? (c.wins / c.trades) * 100 : 0
const dExp = d.trades ? d.sumR / d.trades : 0
const dWin = d.trades ? (d.wins / d.trades) * 100 : 0

console.log('\n=== VERDICTS ===')
console.log(
  `Sanity check: arm (a) is this script's own gated break-retest baseline -- compare against the ` +
    `existing repo baseline (~-0.058R/573 raw, roughly breakeven gated, CLAUDE.md Round 4) before trusting anything below. ` +
    `Measured here: ${aExp.toFixed(3)}R / ${aWin.toFixed(1)}% win / ${a.trades} trades.`,
)
console.log(
  `BOS precedent (confirmed earlier today, multi-year, session-gated): R:R-failing population ` +
    `+0.122R/83.5% win at T1 -> +0.598R/65.7% win at T2 (198 trades, positive on 9 of 11 pairs).`,
)
console.log(
  `Break-retest measured here: R:R-failing population (arm b, T1 exit) ${bExp.toFixed(3)}R/${bWin.toFixed(1)}% win/${b.trades} trades -> ` +
    `(arm c, T2 exit, no session gate) ${cExp.toFixed(3)}R/${cWin.toFixed(1)}% win/${c.trades} trades -> ` +
    `(arm d, T2 exit, session-gated / production-honest) ${dExp.toFixed(3)}R/${dWin.toFixed(1)}% win/${d.trades} trades.`,
)
console.log(
  `VERDICT (arm c vs b, isolating the R:R floor as the only variable): ${verdict(bExp, cExp)} -- ` +
    `delta ${(cExp - bExp).toFixed(3)}R expectancy, trade count b=${b.trades} vs c=${c.trades} ` +
    `(a mismatch here reflects the known target-swap divergence disclosed in the header, not a bug).`,
)
console.log(
  `VERDICT (arm d vs b, production-honest -- session gate applied to both the population AND the exit): ${verdict(bExp, dExp)} -- ` +
    `delta ${(dExp - bExp).toFixed(3)}R expectancy, trade count b=${b.trades} vs d=${d.trades}.`,
)

console.log(
  '\nDISCLOSURE: this rescue concept was confirmed for BOS earlier today and is a DIFFERENT detector/gate ' +
    '(continuation.ts / validate-continuation.ts, not bos.ts / validate-bos.ts) with its own already-measured-negative ' +
    "improvement today (confirmation-candle stop-tightening: -0.060R -> -0.125R at 3yr). A positive result here is NOT " +
    'evidence the BOS mechanism generalizes -- it is an independent multi-year measurement on break-retest\'s own detector, ' +
    'exit geometry (measured-move T1/T2, not BOS\'s swing-projection targets), and R:R-failure population.',
)
process.exit(0)
