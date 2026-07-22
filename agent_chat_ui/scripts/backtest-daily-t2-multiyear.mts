// Multi-year re-measurement of two BOS improvements that were only measured over ~1 year
// (2026-07-21) — this repo has been burned before by a 1-year number flipping sign at multi-year
// (break-retest: +0.151R at 1y -> -0.058R at 3y, CLAUDE.md Round 3/4), so neither of these ships
// as "confirmed" off a single trading-year sample.
//
// HYPOTHESIS 1 -- DAILY-STRUCTURE VETO: skip a BOS setup whose direction opposes a clear
// Daily-timeframe swing structure (structureDirection() in swings.ts, already wired for this
// exact purpose per that function's own doc comment -- "A backtested Daily-agreement veto on H4
// BOS across 11 pairs/~1yr (2026-07-21) measured +0.242R/65.5% win (148 trades, no filter) ->
// +0.367R/71.0% win (100 trades, Daily-filtered)"). Veto fires ONLY when structureDirection
// returns a defined bias that is the OPPOSITE of the setup's direction -- undefined/neutral never
// blocks.
//
// HYPOTHESIS 2 -- T2-EXIT RESCUE: BOS setups that FAIL checkRR's R:R floor are currently discarded
// entirely by the live gate (validate-bos.ts). The 1-year measurement found that population wins
// 82% of the time at T1 but only pays +0.106R (thin targets are exactly what the floor exists to
// catch) -- yet exiting the SAME trades at T2 (targets[1]) instead made +0.340R over 74 trades.
// This script re-simulates both exits (T1 and T2) over the identical R:R-failing population to see
// whether that rescue survives 3 years instead of 1.
//
// METHODOLOGY -- copied verbatim (house convention) from scripts/backtest-multiyear.mts (the
// template for this task) and scripts/backtest-audit.mts (layering conventions for
// withRRFloors/withSessionGate):
//   - fetchCandlesDeep: same OANDA `to`-param pagination past the 5000-candle-per-request cap,
//     same de-dupe-by-timestamp-map approach, same H4_COUNT 6000 / H1_COUNT 20000 constants.
//   - Daily candles are NOT paginated -- a single fetchCandles(pair, 'D', { count: DAILY_COUNT })
//     call (DAILY_COUNT 1200, well under OANDA's 5000-per-request cap) comfortably covers the H4
//     window (6000 H4 candles ~= 6000*4h/24h ~= 1000 calendar days) plus warmup.
//   - withH1Coverage: identical guard -- an H4 step whose close time predates the pair's first H1
//     candle produces no signal in ANY arm below, since the engine's exit walk has no real H1 data
//     to resolve that trade against (see backtest-multiyear.mts's header for the full mechanism).
//   - h1Lookback: 60 passed to every walkForward call (live-scanner parity; inert for BOS, which is
//     H4-only, but passed uniformly per house convention).
//   - spreadPips: left unset on every call -- "cost-corrected (engine default spread)" means
//     walkForward's own typicalSpreadPips(pair) default, the same cost model the live gates use.
//
// KNOWN BOS.TS CHANGE SINCE THE 1-YEAR MEASUREMENT: bos.ts was bug-fixed 2026-07-20/21 (a
// real-time freshness bound guarding against a weekend-suppressed candle count silently keeping a
// stale Friday swing "fresh" on Monday -- see ENTRY_FRESHNESS_HOURS in bos.ts). This script's BOS
// counts will therefore differ slightly from the pre-fix Round 4 baseline (+1.109R/187 trades) and
// from the 1-year daily/T2 numbers quoted above -- expected, disclosed here and again in the
// output, not a bug in this script.
//
// ARM DESIGN (each arm is an independent CandidateFn composition over the same base BOS detector):
//   a. Gated baseline: H1 coverage + RR-pass + session/Friday gate, exit T1. The control.
//   b. Same as (a) PLUS the Daily veto (composed by wrapping the base detector, before the RR/
//      session gates -- order does not affect the final set since all three are independent
//      pass/fail filters on the same candidate).
//   c. The R:R-FAILING population (H1 coverage + RR-FAIL, i.e. checkRR's failures.length > 0),
//      exit T1 -- "what we discard" today.
//   d. The identical R:R-FAILING population, exit T2 (targets[1]) -- the rescue.
//   DESIGN CHOICE (disclosed): arms (c)/(d) do NOT apply the session/Friday gate. The task's own
//   framing contrasts arm (a) ("RR gate + session gate") against "the R:R-failing population" by
//   name only -- i.e. the population is everything the RR floor alone would reject, independent of
//   session timing, which isolates the R:R floor as the single variable under test rather than
//   conflating it with session fitness.
//   ARM (c)/(d) MATCHING: built from ONE shared CandidateFn (base + H1 coverage + RR-FAIL), run
//   through walkForward TWICE -- once emitting target = targets[0], once emitting target =
//   targets[1] -- "the way scripts would" per the task brief. Because walkForward advances its
//   internal clock past each entered trade's own resolution time, and (c)/(d) can resolve at
//   different times for the same entry (a thin T1 vs a further T2), the two passes' entryTime sets
//   can diverge slightly after the first divergence in a cluster of nearby signals (a later signal
//   that arm (c) would have taken might fall inside arm (d)'s still-open trade, or vice versa).
//   This is the same "the way scripts would" limitation this repo has always accepted for target-
//   swap comparisons (no portfolio-level replay exists) -- disclosed, not corrected. Per-arm trade
//   counts are reported so any material divergence is visible rather than assumed away.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-daily-t2-multiyear.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type BacktestReport } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import { structureDirection, type OhlcCandle } from '../api/_lib/swings.js'
import type { Direction } from '../api/_lib/trade-math.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const DAILY_COUNT = 1200
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // average month length -- display only

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical pagination helper to backtest-multiyear.mts / backtest-audit.mts.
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

function bosCandidate(pair: string): CandidateFn {
  return (h4Slice) => {
    const setup = findBosSetup(pair, h4Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, targets: setup.targets }
  }
}

// H1-coverage guard (identical mechanism to backtest-multiyear.mts's withH1Coverage, adapted to
// operate on a CandidateFn instead of a SignalFn since every arm here composes on top of it).
function withH1Coverage(fn: CandidateFn, firstH1Ms: number): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return fn(h4Slice, h1Slice, mid)
  }
}

// Same session/Friday gate as backtest-audit.mts's withSessionGate / backtest-multiyear-all.mts's
// withSessionGate.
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

// HYPOTHESIS 1's veto. `dailyAll` is the pair's full daily series; at each simulated step we filter
// to candles whose OWN close (time + 24h, since OANDA daily candle `time` is the candle's OPEN)
// closed no later than the H4 step's own close time -- NO LOOKAHEAD, exactly the convention
// specified in the task brief. structureDirection needs >= 2 swing highs AND >= 2 swing lows to
// return a bias at all (swings.ts), so early in the window (thin daily history) this is a no-op,
// same as any other "not enough data yet" case elsewhere in this codebase.
function withDailyVeto(fn: CandidateFn, dailyAll: OhlcCandle[]): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    const dailySlice = dailyAll.filter((d) => t(d.time) + DAY_MS <= closeTime)
    const bias = structureDirection(dailySlice)
    if (bias !== undefined && bias !== c.direction) return undefined // clear opposing structure -> veto
    return c
  }
}

function toSignal(fn: CandidateFn, targetIndex: 0 | 1): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    return { direction: c.direction, entry: c.entry, stop: c.stop, target: c.targets[targetIndex] }
  }
}

const ARMS = ['a_baseline_T1', 'b_daily_veto_T1', 'c_rr_fail_T1', 'd_rr_fail_T2', 'e_rr_fail_T2_session'] as const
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
  b_daily_veto_T1: freshAgg(),
  c_rr_fail_T1: freshAgg(),
  d_rr_fail_T2: freshAgg(),
  e_rr_fail_T2_session: freshAgg(),
}
const perPairReports: Record<ArmName, { pair: string; r: BacktestReport }[]> = {
  a_baseline_T1: [],
  b_daily_veto_T1: [],
  c_rr_fail_T1: [],
  d_rr_fail_T2: [],
  e_rr_fail_T2_session: [],
}

const coverage: string[] = []
const perPairRows: string[] = []

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[], daily: OhlcCandle[]
  try {
    const [h4Res, h1Res, dailyRes] = await Promise.all([
      fetchCandlesDeep(pair, 'H4', H4_COUNT),
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
      fetchCandles(pair, 'D', { count: DAILY_COUNT }),
    ])
    h4 = h4Res
    h1 = h1Res
    daily = dailyRes.map(toOhlc)
  } catch (err) {
    perPairRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  if (h4.length === 0 || h1.length === 0 || daily.length === 0) {
    perPairRows.push(`${pair}: NO DATA RETURNED (H4 ${h4.length}, H1 ${h1.length}, D ${daily.length})`)
    continue
  }

  const firstH1Ms = t(h1[0].time)
  const h4OnlySpanMonths = Math.max(0, (firstH1Ms - t(h4[0].time)) / MS_PER_MONTH)
  coverage.push(
    `${pair.padEnd(8)} H4 ${h4.length} candles (${h4[0].time.slice(0, 10)} -> ${h4[h4.length - 1].time.slice(0, 10)})  ` +
      `H1 ${h1.length} candles (${h1[0].time.slice(0, 10)} -> ${h1[h1.length - 1].time.slice(0, 10)})  ` +
      `D ${daily.length} candles (${daily[0].time.slice(0, 10)} -> ${daily[daily.length - 1].time.slice(0, 10)})  ` +
      `H4-only span excluded from signals: ${h4OnlySpanMonths.toFixed(1)} months`,
  )

  const base = withH1Coverage(bosCandidate(pair), firstH1Ms)
  const armA = withSessionGate(withRRPass(base, pair), pair)
  const armB = withSessionGate(withRRPass(withDailyVeto(base, daily), pair), pair)
  const rrFailPop = withRRFail(base, pair)
  const rrFailPopSession = withSessionGate(rrFailPop, pair)

  const signals: Record<ArmName, SignalFn> = {
    a_baseline_T1: toSignal(armA, 0),
    b_daily_veto_T1: toSignal(armB, 0),
    c_rr_fail_T1: toSignal(rrFailPop, 0),
    d_rr_fail_T2: toSignal(rrFailPop, 1),
    // Arm e: the T2 rescue AS IT WOULD ACTUALLY SHIP -- same R:R-failing population, T2 exit,
    // but with the session/Friday gate applied (arms c/d deliberately omitted it to isolate the
    // R:R floor as the sole variable). This is the production-honest number.
    e_rr_fail_T2_session: toSignal(rrFailPopSession, 1),
  }

  for (const arm of ARMS) {
    const r = walkForward(pair, h4, h1, { signal: signals[arm], h1Lookback: 60 })
    perPairReports[arm].push({ pair, r })
    perPairRows.push(
      `${pair.padEnd(8)} ${arm.padEnd(16)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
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
    `${arm.padEnd(16)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R  ` +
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

function verdict(oneYear: { expectancy: number; winRate: number }, multiYear: { expectancy: number; winRate: number }): string {
  const sameSignExpectancy = Math.sign(oneYear.expectancy) === Math.sign(multiYear.expectancy) || multiYear.expectancy === 0
  if (!sameSignExpectancy && oneYear.expectancy > 0) return 'REVERSED'
  if (multiYear.expectancy >= oneYear.expectancy * 0.7 && multiYear.winRate >= oneYear.winRate - 5) return 'CONFIRMED'
  if (multiYear.expectancy > 0) return 'WEAKENED'
  return 'REVERSED'
}

const a = aggregate.a_baseline_T1
const b = aggregate.b_daily_veto_T1
const c = aggregate.c_rr_fail_T1
const d = aggregate.d_rr_fail_T2
const aExp = a.trades ? a.sumR / a.trades : 0
const aWin = a.trades ? (a.wins / a.trades) * 100 : 0
const bExp = b.trades ? b.sumR / b.trades : 0
const bWin = b.trades ? (b.wins / b.trades) * 100 : 0
const cExp = c.trades ? c.sumR / c.trades : 0
const dExp = d.trades ? d.sumR / d.trades : 0
const dWin = d.trades ? (d.wins / d.trades) * 100 : 0

console.log('\n=== VERDICTS ===')
console.log(
  `1-year baseline quoted in task brief: BOS gated +0.242R/65.5% win/148 trades -> Daily-filtered +0.367R/71.0% win/100 trades.`,
)
console.log(
  `Multi-year measured here: baseline (arm a) ${aExp.toFixed(3)}R/${aWin.toFixed(1)}% win/${a.trades} trades -> ` +
    `Daily-filtered (arm b) ${bExp.toFixed(3)}R/${bWin.toFixed(1)}% win/${b.trades} trades.`,
)
console.log(
  `HYPOTHESIS 1 (Daily-structure veto): ${verdict({ expectancy: aExp * 0 + 0.367 - 0.242, winRate: 71.0 - 65.5 }, { expectancy: bExp - aExp, winRate: bWin - aWin })} ` +
    `— multi-year delta vs baseline: ${(bExp - aExp).toFixed(3)}R expectancy, ${(bWin - aWin).toFixed(1)}pp win rate, trade count ${a.trades} -> ${b.trades}.`,
)
console.log(
  `1-year baseline quoted in task brief: RR-failing population +0.106R/82% win at T1 (n unspecified in brief) -> +0.340R at T2/74 trades.`,
)
console.log(
  `Multi-year measured here: RR-failing population (arm c, T1 exit) ${cExp.toFixed(3)}R/${(c.trades ? (c.wins / c.trades) * 100 : 0).toFixed(1)}% win/${c.trades} trades -> ` +
    `(arm d, T2 exit) ${dExp.toFixed(3)}R/${dWin.toFixed(1)}% win/${d.trades} trades.`,
)
console.log(
  `HYPOTHESIS 2 (T2-exit rescue): ${verdict({ expectancy: 0.34 - 0.106, winRate: 0 }, { expectancy: dExp - cExp, winRate: 0 })} ` +
    `— multi-year delta vs T1 exit on the same population: ${(dExp - cExp).toFixed(3)}R expectancy, trade count c=${c.trades} vs d=${d.trades} ` +
    `(a mismatch here reflects the known target-swap divergence disclosed in the header, not a bug).`,
)

console.log(
  '\nDISCLOSURE: bos.ts was bug-fixed 2026-07-20/21 (weekend real-time freshness bound) after the 1-year ' +
    'measurements above were taken -- all numbers in this run reflect the fixed detector and are not a byte-for-byte ' +
    'replay of the same code that produced the 1-year figures. Sanity check arm (a) against Round 4\'s multi-year BOS ' +
    'gated baseline (+1.109R/187 trades, CLAUDE.md) -- expect it to be in the same neighborhood, not wildly off.',
)
process.exit(0)
