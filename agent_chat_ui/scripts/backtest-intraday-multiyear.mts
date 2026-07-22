// Multi-year intraday validation (2026-07-20/21) — the follow-up backtest-intraday.mts's own
// header flagged: "a multi-year intraday re-run is the follow-up IF this one is positive, not a
// prerequisite for a negative verdict." The ~1yr run WAS positive (BOS gated +0.826R/220 trades,
// 16.6/month) so this re-runs the same measurement over ~3 years to check it isn't a single-regime
// artifact — the same question Round 4 (backtest-multiyear.mts) already answered for the H4 system.
//
// THE BUSINESS QUESTION (unchanged from backtest-intraday.mts): does the one post-cost H4 edge
// (BOS) survive one timeframe down, at a frequency that could support daily activity, across
// multiple market regimes rather than just the last year?
//
// METHODOLOGY: identical detectors, gates, and engine to backtest-intraday.mts -- only the window
// length changes, plus this script drops the gated_htf layer (already measured NEGATIVE for the H4
// -> H1 direction on 2026-07-21 in backtest-intraday.mts's own header; re-testing it here would
// just burn time confirming a result already on record). This means H4 candles are not fetched at
// all -- they were only ever used to build that filter.
//
//   - fetchCandlesDeep: identical `to`-param pagination past OANDA's 5000-candle cap, identical
//     de-dupe-by-timestamp merge (copied from backtest-multiyear.mts).
//   - Window: H1_COUNT 20000 (~3y) / M15_COUNT 78000 (~3y) -- matching the task's multi-year sizing
//     for this pair of granularities (M15 has ~4x the H1 candle rate over the same wall-clock span).
//   - stepMs: 1h (this script's step candles are H1, exits are M15) -- without it the engine's
//     H4-shaped close-time math (4h) would leak 3 extra hours of future M15 candles into the
//     signal at every step (lookahead).
//   - LIVE_STEP_WINDOW slice (150) before every detector call: same perf+fidelity convention as
//     backtest-intraday.mts and the multiyear H4 scripts -- detectors re-derive swings from their
//     whole input, so they get the live scanner's own fetch depth, not an ever-growing slice.
//   - withLtfCoverage: same guard as backtest-intraday.mts's own -- no signal for a step whose
//     close predates the first M15 candle, so no trade is ever resolved against exit data the
//     dataset doesn't actually have.
//   - Gating layers: raw = detection only; gated = checkRR (gross + net-of-spread floors) +
//     Friday-cutoff + session-fitness-AVOID rejection at step close time. gated_htf intentionally
//     OMITTED (see above).
//   - h1Lookback 60: the LTF confirm window for break_retest (inert for BOS, passed uniformly).
//
// PERF NOTE: this run is only tractable because api/_lib/backtest.ts's walkForward was rewritten
// (2026-07-20) to replace per-step/per-trade `Array.filter` + repeated `Date.parse` with a single
// monotonically-advancing index pointer over pre-parsed numeric timestamps -- see that file's
// comments for the invariant. Proven byte-identical to the old implementation via a throwaway
// determinism script (fetch-once, run-both, compare JSON) before this run; the old approach at
// this scale (tens of thousands of H1 steps x tens of thousands of M15 exit candles, x11 pairs x2
// entry types x2 layers) would not have finished in any reasonable time.
//
// Run from agent_chat_ui/ (oanda.ts's dotenv picks up .env.local via cwd):
//   npx tsx scripts/backtest-intraday-multiyear.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { findBreakRetest } from '../api/_lib/continuation.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { pipSize, typicalSpreadPips, type Direction } from '../api/_lib/trade-math.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H1_COUNT = 20000 // ~3 trading years of H1 candles
const M15_COUNT = 78000 // ~3 trading years of M15 candles (4x the H1 candle rate)
const PAGE = 5000
const STEP_MS = 60 * 60 * 1000 // H1 step candles — MUST match the step array's true granularity
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // display only
const MS_PER_DAY = 24 * 60 * 60 * 1000
const LIVE_STEP_WINDOW = 150

// Which pairs to run — override via CLI args for a partial run, e.g.:
//   npx tsx scripts/backtest-intraday-multiyear.mts GBP_JPY XAU_USD EUR_USD
const argPairs = process.argv.slice(2).map((p) => p.toUpperCase())
const PAIRS = argPairs.length > 0 ? argPairs : DEFAULT_PAIRS

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical pagination helper to backtest-multiyear.mts / backtest-intraday.mts.
async function fetchCandlesDeep(pair: string, granularity: string, totalCount: number): Promise<OhlcCandle[]> {
  const byTime = new Map<string, OhlcCandle>()
  let cursor: string | undefined
  while (byTime.size < totalCount) {
    const remaining = totalCount - byTime.size
    const count = Math.min(PAGE, remaining + 10)
    const page = await fetchCandles(pair, granularity, cursor ? { count, to: cursor } : { count })
    if (page.length === 0) break
    for (const c of page) byTime.set(c.time, toOhlc(c))
    const earliest = page[0].time
    if (earliest === cursor) break
    cursor = earliest
    if (page.length < count) break
  }
  return [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).slice(-totalCount)
}

interface Candidate {
  direction: Direction
  entry: number
  stop: number
  targets: number[]
}
type CandidateFn = (stepSlice: OhlcCandle[], ltfSlice: OhlcCandle[], mid: number) => Candidate | undefined

function bosCandidate(pair: string): CandidateFn {
  return (stepSlice) => {
    const setup = findBosSetup(pair, stepSlice.slice(-LIVE_STEP_WINDOW))
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, targets: setup.targets }
  }
}

function breakRetestCandidate(pair: string): CandidateFn {
  return (stepSlice, ltfSlice) => {
    const setup = findBreakRetest(pair, stepSlice.slice(-LIVE_STEP_WINDOW), ltfSlice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, targets: setup.targets }
  }
}

// Same coverage guard mechanism as backtest-intraday.mts's withLtfCoverage / the multiyear
// scripts' withH1Coverage, at STEP_MS.
function withLtfCoverage(inner: SignalFn, firstLtfMs: number): SignalFn {
  return (stepSlice, ltfSlice, mid) => {
    const closeTime = t(stepSlice[stepSlice.length - 1].time) + STEP_MS
    if (closeTime < firstLtfMs) return undefined
    return inner(stepSlice, ltfSlice, mid)
  }
}

function withRRGate(candidateFn: CandidateFn, pair: string): CandidateFn {
  return (stepSlice, ltfSlice, mid) => {
    const c = candidateFn(stepSlice, ltfSlice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length > 0 ? undefined : c
  }
}

function withSessionGate(inner: SignalFn, pair: string): SignalFn {
  return (stepSlice, ltfSlice, mid) => {
    const closeTime = new Date(t(stepSlice[stepSlice.length - 1].time) + STEP_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return inner(stepSlice, ltfSlice, mid)
  }
}

function toEngineSignal(candidateFn: CandidateFn): SignalFn {
  return (stepSlice, ltfSlice, mid) => {
    const c = candidateFn(stepSlice, ltfSlice, mid)
    return c ? { direction: c.direction, entry: c.entry, stop: c.stop, target: c.targets[0] } : undefined
  }
}

function quantile(sortedAsc: number[], q: number): number | undefined {
  if (sortedAsc.length === 0) return undefined
  const pos = (sortedAsc.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sortedAsc[lo]
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo)
}

function weekdaysInWindow(startMs: number, endMs: number): number {
  let count = 0
  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    const day = new Date(ms).getUTCDay()
    if (day !== 0 && day !== 6) count++
  }
  return count
}

// Mean risk (stop distance) in pips across closed trades, plus spread as % of that risk.
function riskStats(pair: string, trades: SimTrade[]): { meanRiskPips: number; spreadPctOfRisk: number } {
  const closed = trades.filter((tr) => tr.status !== 'open')
  if (closed.length === 0) return { meanRiskPips: 0, spreadPctOfRisk: 0 }
  const ps = pipSize(pair)
  const mean = closed.reduce((sum, tr) => sum + Math.abs(tr.entryPrice - tr.stopPrice) / ps, 0) / closed.length
  return { meanRiskPips: mean, spreadPctOfRisk: mean > 0 ? (typicalSpreadPips(pair) / mean) * 100 : 0 }
}

const ENTRY_TYPES: { name: string; build: (pair: string) => CandidateFn }[] = [
  { name: 'bos', build: bosCandidate },
  { name: 'break_retest', build: breakRetestCandidate },
]
const LAYERS = ['raw', 'gated'] as const // gated_htf intentionally omitted — see header

interface Agg { trades: number; wins: number; sumR: number; sumRiskPips: number; sumSpreadPips: number }
const aggregate: Record<string, Record<(typeof LAYERS)[number], Agg>> = {}
const perPairRows: string[] = []
const coverageRows: string[] = []
const tradesByTypeLayer: Record<string, Record<(typeof LAYERS)[number], SimTrade[]>> = {}

let globalWindowStartMs = Infinity
let globalWindowEndMs = -Infinity

const runStart = Date.now()
for (const pair of PAIRS) {
  const pairStart = Date.now()
  let h1: OhlcCandle[], m15: OhlcCandle[]
  try {
    ;[h1, m15] = await Promise.all([
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
      fetchCandlesDeep(pair, 'M15', M15_COUNT),
    ])
  } catch (err) {
    perPairRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    console.error(`${pair}: fetch failed`, err)
    continue
  }
  if (h1.length === 0 || m15.length === 0) {
    perPairRows.push(`${pair}: NO DATA RETURNED`)
    continue
  }

  const firstLtfMs = t(m15[0].time)
  const h1OnlySpanMonths = Math.max(0, (firstLtfMs - t(h1[0].time)) / MS_PER_MONTH)
  coverageRows.push(
    `${pair.padEnd(8)} H1 ${h1.length} candles (${h1[0].time.slice(0, 10)} -> ${h1[h1.length - 1].time.slice(0, 10)})  ` +
      `M15 ${m15.length} candles (${m15[0].time.slice(0, 10)} -> ${m15[m15.length - 1].time.slice(0, 10)})  ` +
      `H1-only span excluded from signals: ${h1OnlySpanMonths.toFixed(1)} months`,
  )
  globalWindowStartMs = Math.min(globalWindowStartMs, firstLtfMs)
  globalWindowEndMs = Math.max(globalWindowEndMs, t(m15[m15.length - 1].time), t(h1[h1.length - 1].time))

  for (const type of ENTRY_TYPES) {
    const candidateFn = type.build(pair)
    const gatedSignal = withSessionGate(withLtfCoverage(toEngineSignal(withRRGate(candidateFn, pair)), firstLtfMs), pair)
    const signals: Record<(typeof LAYERS)[number], SignalFn> = {
      raw: withLtfCoverage(toEngineSignal(candidateFn), firstLtfMs),
      gated: gatedSignal,
    }
    for (const layer of LAYERS) {
      const r = walkForward(pair, h1, m15, { signal: signals[layer], h1Lookback: 60, stepMs: STEP_MS })
      const { meanRiskPips, spreadPctOfRisk } = riskStats(pair, r.trades)
      perPairRows.push(
        `${pair.padEnd(8)} ${type.name.padEnd(13)} ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
          `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
          `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(8)}  ` +
          `meanRisk ${meanRiskPips.toFixed(1).padStart(5)}p  spread/risk ${spreadPctOfRisk.toFixed(0).padStart(3)}%`,
      )
      const typeAgg = (aggregate[type.name] ??= {
        raw: { trades: 0, wins: 0, sumR: 0, sumRiskPips: 0, sumSpreadPips: 0 },
        gated: { trades: 0, wins: 0, sumR: 0, sumRiskPips: 0, sumSpreadPips: 0 },
      })
      typeAgg[layer].trades += r.count
      typeAgg[layer].wins += r.wins
      typeAgg[layer].sumR += r.avgR * r.count
      typeAgg[layer].sumRiskPips += meanRiskPips * r.count
      typeAgg[layer].sumSpreadPips += typicalSpreadPips(pair) * r.count
      const bucket = (tradesByTypeLayer[type.name] ??= { raw: [], gated: [] })
      bucket[layer].push(...r.trades.filter((tr) => tr.status !== 'open'))
    }
  }
  console.error(`${pair}: done in ${((Date.now() - pairStart) / 1000).toFixed(1)}s (elapsed ${((Date.now() - runStart) / 1000 / 60).toFixed(1)}m)`)
}

console.log('=== DATA COVERAGE (verify the window before trusting anything below) ===')
console.log(coverageRows.join('\n'))
console.log('\n=== PER-PAIR, PER-TYPE, PER-LAYER RESULTS (H1 step / M15 exits, cost-corrected, multi-year) ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all pairs, per entry type) ===')
for (const type of ENTRY_TYPES) {
  const agg = aggregate[type.name]
  if (!agg) continue
  for (const layer of LAYERS) {
    const a = agg[layer]
    const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
    const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
    const meanRisk = a.trades ? (a.sumRiskPips / a.trades).toFixed(1) : 'n/a'
    const meanSpreadPct =
      a.trades && a.sumRiskPips > 0 ? ((a.sumSpreadPips / a.sumRiskPips) * 100).toFixed(0) : 'n/a'
    console.log(
      `${type.name.padEnd(13)} ${layer.padEnd(5)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  ` +
        `expectancy ${expectancy}R  meanRisk ${meanRisk}p  spread/risk ${meanSpreadPct}%`,
    )
  }
}

console.log('\n=== FREQUENCY (the business question: does intraday BOS supply daily, PAID-FOR activity — multi-year) ===')
const windowMonths = (globalWindowEndMs - globalWindowStartMs) / MS_PER_MONTH
const windowWeekdays = weekdaysInWindow(globalWindowStartMs, globalWindowEndMs)
console.log(
  `Window: ${new Date(globalWindowStartMs).toISOString().slice(0, 10)} -> ${new Date(globalWindowEndMs).toISOString().slice(0, 10)} ` +
    `(${windowMonths.toFixed(1)} months, ${windowWeekdays} weekdays).`,
)
console.log(
  'NOTE: per-type runs are independent walks — the same pair can hold "simultaneous" trades across the two ' +
    'entry types; per-type rows below are clean, cross-type sums would overstate (same disclosure as Round 4).',
)
for (const type of ENTRY_TYPES) {
  const bucket = tradesByTypeLayer[type.name]
  if (!bucket) continue
  for (const layer of LAYERS) {
    const trades = bucket[layer].filter((tr) => tr.entryTime).sort((a, b) => t(a.entryTime) - t(b.entryTime))
    const total = trades.length
    const tradesPerMonth = windowMonths > 0 ? total / windowMonths : NaN
    const distinctDays = new Set(trades.map((tr) => tr.entryTime.slice(0, 10))).size
    const pctOfWeekdays = windowWeekdays > 0 ? (distinctDays / windowWeekdays) * 100 : NaN
    const gapsDays: number[] = []
    for (let i = 1; i < trades.length; i++) gapsDays.push((t(trades[i].entryTime) - t(trades[i - 1].entryTime)) / MS_PER_DAY)
    gapsDays.sort((a, b) => a - b)
    const medianGap = quantile(gapsDays, 0.5)
    const p90Gap = quantile(gapsDays, 0.9)
    console.log(
      `${type.name.padEnd(13)} ${layer.padEnd(5)} trades ${String(total).padStart(4)}  ` +
        `${Number.isFinite(tradesPerMonth) ? tradesPerMonth.toFixed(1).padStart(5) : '  n/a'}/month  ` +
        `entry days ${String(distinctDays).padStart(3)} (${Number.isFinite(pctOfWeekdays) ? pctOfWeekdays.toFixed(0) : 'n/a'}% of weekdays)  ` +
        `gap median ${medianGap !== undefined ? medianGap.toFixed(2) : 'n/a'}d p90 ${p90Gap !== undefined ? p90Gap.toFixed(2) : 'n/a'}d`,
    )
  }
}

console.log(
  '\n1-year baselines for comparison (backtest-intraday.mts, 2026-07-20/21, cost-corrected, gated layer): ' +
    'bos gated +0.826R/220 trades (16.6/month); break_retest gated -0.348R.',
)
console.log(`\nTotal wall time: ${((Date.now() - runStart) / 1000 / 60).toFixed(1)} minutes.`)
process.exit(0)
