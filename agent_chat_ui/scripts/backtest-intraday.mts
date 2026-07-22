// Intraday frequency shootout (2026-07-20).
//
// THE BUSINESS QUESTION: the product owner wants daily profitability ("make money daily and sell
// that as well"). Round 4 (scripts/backtest-multiyear.mts / backtest-multiyear-all.mts) settled
// that the H4 system cannot supply it: all types combined, gated, ~10 trades/month portfolio-wide,
// entries on ~21% of weekdays. The open reframe-or-build-intraday decision needs a measurement,
// not an opinion: does the ONE post-cost edge this repo has (BOS, +0.583R raw / +1.109R gated
// multi-year on H4) survive when run intraday, where trade frequency could actually support daily
// activity? This script measures exactly that — same engine, same detectors, same gates, one
// timeframe down: H1 step candles for detection, M15 candles for exit resolution.
//
// WHY THIS IS THE HONEST TEST AND NOT A TUNING GAME: bos.ts and continuation.ts are pure fractal/
// close-rule logic with all constants expressed in BARS (staleness 30 bars, freshness 3 bars,
// 5-pip stop buffer) — nothing in them knows about hours. Running them on H1 arrays applies the
// identical rules at 4x the decision rate with proportionally smaller stops. The known intraday
// killer is COST: typicalSpreadPips (the same per-pair table the live gates use) is deducted from
// every simulated trade exactly as in Round 3+, and intraday stops are smaller, so spread as a
// fraction of risk grows — the mean risk-pips and spread/risk ratio are reported per row so a
// negative result names its cause instead of just being a number.
//
// METHODOLOGY (house conventions, copied from backtest-multiyear-all.mts, read before writing):
//   - fetchCandlesDeep: identical `to`-param pagination past OANDA's 5000-candle cap, identical
//     de-dupe-by-timestamp merge.
//   - Window: ~1 trading year (H1_COUNT 6500 ≈ 1.05y, M15_COUNT 26000 to cover the same span).
//     A single-regime window, same limitation as Rounds 1-3 — deliberately sized so the engine's
//     O(steps × ltf-candles) exit filtering stays tractable; a multi-year intraday re-run is the
//     follow-up IF this one is positive, not a prerequisite for a negative verdict.
//   - stepMs: 1h passed to walkForward (the 2026-07-20 engine option added for this script) —
//     without it the engine's H4 close-time math would hand the signal three hours of future M15
//     candles (lookahead) and corrupt the result in the strategy's favor.
//   - LIVE_STEP_WINDOW slice (150) before every detector call: same perf+fidelity convention as
//     backtest-multiyear-all.mts — detectors re-derive swings from their whole input, so they get
//     the live scanner's own fetch depth, not an ever-growing slice.
//   - withLtfCoverage: same guard as the multiyear scripts' withH1Coverage — no signal for a step
//     whose close predates the first M15 candle, so no trade is ever resolved against exit data
//     from months after entry.
//   - Gating layers: raw = detection only; gated = checkRR(entry, stop, targets, direction, pair)
//     (gross + net-of-spread floors, the live gates' own function) + Friday-cutoff + session-
//     fitness-AVOID rejection at step close time. Same layer contract as backtest-multiyear-all.
//   - h1Lookback 60: the LTF confirm window for break_retest (inert for BOS, passed uniformly).
//
// TIMEFRAME-RELATIVE SEMANTICS, DISCLOSED: on H1 arrays, bos.ts's 30-bar staleness bound means 30
// hours (vs 5 days on H4) and continuation.ts's two-consecutive-closes break rule means two H1
// closes (vs two H4 closes). That is the natural reading of bar-count rules one timeframe down —
// this script measures that system, it does not claim H4-identical semantics.
//
// HIGHER-TIMEFRAME STRUCTURE FILTER (2026-07-21, added for cohesion with the H4 fix): the same day
// this script's ~1yr numbers were first published, a live H4 BOS trade fired directly against
// Daily structure (confirmed after the fact: AUD_USD Daily was a clean HH/HL uptrend, the trade
// was a BOS SHORT) — a direct violation of the strategy docs' explicit, repeated rule ("NEVER call
// a direction opposing H4/Daily structure"), unenforced anywhere in code. A backtested Daily veto
// on H4 BOS (11 pairs/~1yr) measured +0.242R/65.5% win -> +0.367R/71.0% win — real improvement,
// wired into validate-bos.ts. The doc's own cascade is Daily -> H4 -> H1, so for THIS script (H1
// entries) the analogous "one timeframe up" filter is H4, not Daily — tested below via the same
// swings.ts structureDirection() function (shared, not reimplemented) rather than assumed to
// transfer. The 'gated_htf' layer adds this on top of 'gated'; results printed alongside 'gated'
// so the delta is visible, not asserted.
//
// RESULT (2026-07-21, ~1yr/11 pairs): the filter does NOT transfer. BOS aggregate: gated
// +0.826R/220 trades/58.2% win -> gated_htf +0.713R/164/56.7% -- win rate, expectancy, AND
// frequency all move the wrong way (12.4 vs 16.6 trades/month). Per-pair is genuinely mixed
// (USD_JPY, AUD_JPY, XAU_USD improve; GBP_USD, GBP_JPY, USD_CAD, NZD_USD get worse -- NZD_USD
// flips +0.395R -> -0.153R), but the net is negative. Kept wired and measured rather than
// deleted, same convention as PRZ/reversal elsewhere in this repo -- "check one timeframe up"
// is not a universal law: it helped Daily->H4 and does not help H4->H1. Do not re-propose this
// filter for the intraday path without new evidence.
//
// Run from agent_chat_ui/ (oanda.ts's dotenv picks up .env.local via cwd):
//   npx tsx scripts/backtest-intraday.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { findBreakRetest } from '../api/_lib/continuation.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { pipSize, typicalSpreadPips, type Direction } from '../api/_lib/trade-math.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import { structureDirection, type OhlcCandle } from '../api/_lib/swings.js'

const H1_COUNT = 6500
const M15_COUNT = 26000
const H4_COUNT = 3000 // generous: ~2yr of H4 candles, covers the ~1.05yr H1/M15 window plus warmup
const PAGE = 5000
const STEP_MS = 60 * 60 * 1000 // H1 step candles — MUST match the step array's true granularity
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // display only
const MS_PER_DAY = 24 * 60 * 60 * 1000
const LIVE_STEP_WINDOW = 150

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical pagination helper to backtest-multiyear*.mts.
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

// Same coverage guard mechanism as the multiyear scripts' withH1Coverage, at STEP_MS.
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

// Vetoes only on a CLEAR opposing higher-timeframe bias -- matches validate-bos.ts's Daily veto
// and the doc's literal wording ("never call a direction OPPOSING ... structure"); a neutral/
// unclear higher-timeframe read doesn't block. No-lookahead: only htfCandles closed strictly
// before the step's own close time are used.
function withHtfStructureFilter(inner: SignalFn, htfCandles: OhlcCandle[], htfMs: number): SignalFn {
  return (stepSlice, ltfSlice, mid) => {
    const sig = inner(stepSlice, ltfSlice, mid)
    if (!sig) return undefined
    const closeTime = t(stepSlice[stepSlice.length - 1].time) + STEP_MS
    const closedHtf = htfCandles.filter((c) => t(c.time) + htfMs <= closeTime)
    const bias = structureDirection(closedHtf)
    if (bias && bias !== sig.direction) return undefined
    return sig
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

// Mean risk (stop distance) in pips across closed trades, plus spread as % of that risk — the
// cost mechanics this experiment exists to expose (see header).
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
const LAYERS = ['raw', 'gated', 'gated_htf'] as const

interface Agg { trades: number; wins: number; sumR: number; sumRiskPips: number; sumSpreadPips: number }
const aggregate: Record<string, Record<(typeof LAYERS)[number], Agg>> = {}
const perPairRows: string[] = []
const coverageRows: string[] = []
const tradesByTypeLayer: Record<string, Record<(typeof LAYERS)[number], SimTrade[]>> = {}

let globalWindowStartMs = Infinity
let globalWindowEndMs = -Infinity

for (const pair of DEFAULT_PAIRS) {
  let h1: OhlcCandle[], m15: OhlcCandle[], h4: OhlcCandle[]
  try {
    ;[h1, m15, h4] = await Promise.all([
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
      fetchCandlesDeep(pair, 'M15', M15_COUNT),
      fetchCandlesDeep(pair, 'H4', H4_COUNT),
    ])
  } catch (err) {
    perPairRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  if (h1.length === 0 || m15.length === 0 || h4.length === 0) {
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
      gated_htf: withHtfStructureFilter(gatedSignal, h4, H4_MS),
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
        gated_htf: { trades: 0, wins: 0, sumR: 0, sumRiskPips: 0, sumSpreadPips: 0 },
      })
      typeAgg[layer].trades += r.count
      typeAgg[layer].wins += r.wins
      typeAgg[layer].sumR += r.avgR * r.count
      typeAgg[layer].sumRiskPips += meanRiskPips * r.count
      typeAgg[layer].sumSpreadPips += typicalSpreadPips(pair) * r.count
      const bucket = (tradesByTypeLayer[type.name] ??= { raw: [], gated: [], gated_htf: [] })
      bucket[layer].push(...r.trades.filter((tr) => tr.status !== 'open'))
    }
  }
}

console.log('=== DATA COVERAGE (verify the window before trusting anything below) ===')
console.log(coverageRows.join('\n'))
console.log('\n=== PER-PAIR, PER-TYPE, PER-LAYER RESULTS (H1 step / M15 exits, cost-corrected) ===')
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

console.log('\n=== FREQUENCY (the business question: does intraday BOS supply daily, PAID-FOR activity?) ===')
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
  '\nH4 baselines for comparison (Round 4, multi-year, cost-corrected): bos raw +0.583R/589 (72.3% win), ' +
    'bos gated +1.109R/187 (~5 trades/month); break_retest raw -0.058R/573. This run is ~1 year, single regime.',
)
process.exit(0)
