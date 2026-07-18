// Multi-year frequency shootout for the NON-BOS entry types (2026-07-18).
//
// THE BUSINESS QUESTION: the product owner wants daily trading frequency ("we aim to make money
// daily -- 6 trades a month won't cut it"). The only multiyear-validated entry type (BOS,
// scripts/backtest-multiyear.mts, run concurrently by another agent) yields ~5 gated trades/month
// across the whole 11-pair portfolio -- nowhere near daily. This script measures whether the
// OTHER entry types already built in this codebase (reversal -- the original scanner default,
// reversal_engulf -- the doc-faithful engulfing relaxation, prz_ladder, harmonic_d) add
// PROFITABLE frequency over the same multi-year window. bos and break_retest are NOT
// re-measured here -- that's the other concurrent script's job; duplicating it would waste the
// run. The honest answer may be "no non-BOS type adds profitable frequency" -- this script
// measures, it does not advocate.
//
// METHODOLOGY -- copied verbatim (house style) from scripts/backtest-multiyear.mts and
// scripts/backtest-audit.mts, both read before writing this:
//   - fetchCandlesDeep: same OANDA `to`-param pagination past the 5000-candle-per-request cap,
//     same de-dupe-by-timestamp-map approach.
//   - H4_COUNT 6000 / H1_COUNT 20000 / PAGE 5000: same constants, same ~2.5-3 H4 trading years /
//     ~2.3 H1 years this implies (H4 window runs longer than H1 -- see withH1Coverage below).
//   - withH1Coverage: identical guard -- an H4 step whose close time predates the pair's first H1
//     candle returns no signal, since the engine's exit walk has no real H1 data to resolve that
//     trade against and would otherwise silently corrupt both the trade outcome and the sim clock
//     (see backtest-multiyear.mts's header for the full mechanism this was fixed for).
//   - h1Lookback: 60 passed to every walkForward call, for live parity (the live scanner fetches
//     60 H1 candles; the engine's own default of 10 is a historical baseline, not the live shape).
//
// CRITICAL PERFORMANCE + FIDELITY FIX (new to this script, not present in prior ones because none
// of them ran scan-based detectors over a multi-year h4Slice): scanPairFromCandles, findPrzZones,
// and findXabcdPatterns all re-derive swing structure from their ENTIRE input array. Handing them
// the full, ever-growing h4Slice (up to 6000 candles late in the walk) is O(n^2) over the whole
// walk AND diverges from live behavior, where the scanner only ever sees its own live fetch depth.
// Every scan-based signal below therefore slices to h4Slice.slice(-LIVE_H4_WINDOW) (150 candles --
// the live scanner's own H4 fetch count and this repo's backtest.ts DEFAULT_WARMUP) before calling
// any detector. This is simultaneously the fidelity-correct choice (matches what the live scanner
// actually sees) and the only tractable one at this data depth -- stated once here, not re-argued
// at each signal definition below.
//
// GATING LAYERS per entry type (mirrors backtest-audit.mts's layered style):
//   raw:   signal + withH1Coverage guard only. No R:R, no session/Friday filtering.
//   gated: additionally rejects any setup failing checkRR(entry, stop, targets, direction, pair)
//          (the same gross+net-of-spread R:R floors validate-setup.ts's live gates enforce), and
//          rejects when isFridayCutoff(closeTime) or pairSessionFitness(pair, activeSessions
//          (closeTime)) === 'AVOID', where closeTime = last H4 candle time + 4h (same convention
//          as backtest-audit.mts's withSessionGate).
//   TARGETS ARRAY DISCLOSURE: harmonic_d is the only type here with a genuine two-target array
//   (pattern.targets, [T1, T2] from harmonics.ts) -- checkRR's floors (T1 >= 1.0R, last target >=
//   2.0R) apply to it exactly as the live gate would. reversal, reversal_engulf, and prz_ladder
//   each compute only a single target; for those three, a one-element targets array is passed, so
//   checkRR's "last target >= 2.0R" floor ends up binding on T1 itself -- stricter than the live
//   reversal gate (which only hard-blocks T1 >= 1.0R). This makes the "gated" numbers for those
//   three types a conservative (harder-to-pass) measurement, not an apples-to-apples replay of the
//   live gate. Disclosed, not corrected.
//
// FREQUENCY SECTION (the actual point of this script): computed over the UNION of all closed
// trades from all four entry types x all 11 pairs, separately for raw and gated. Entries are
// independent per-type, per-pair walks -- the union can include overlapping/simultaneous "trades"
// on the same pair from two different entry types that a real single-position-per-pair portfolio
// could not have taken at once. This overstates true simultaneously-tradeable frequency somewhat;
// disclosed here, not corrected (correcting it would require a portfolio-level walk this engine
// doesn't do).
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-multiyear-all.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { scanPairFromCandles, DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { findPrzZones } from '../api/_lib/prz.js'
import { findXabcdPatterns } from '../api/_lib/harmonics.js'
import { findSwingHighs, findSwingLows } from '../api/_lib/swings.js'
import { checkRejectionCandle, checkRR } from '../api/_lib/validate-setup.js'
import { isBullishEngulfing, isBearishEngulfing } from '../api/_lib/indicators.js'
import { pipSize, type Direction } from '../api/_lib/trade-math.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // average month length -- display only
const MS_PER_DAY = 24 * 60 * 60 * 1000
const LIVE_H4_WINDOW = 150 // live scanner's own H4 fetch depth / backtest.ts's DEFAULT_WARMUP

// Hardcoded from today's (2026-07-18) concurrent BOS multiyear audit run, per task instructions --
// NOT re-measured here. Only the trade count is imported (day-distribution/gap data for bos isn't
// available in this run), so the "+bos" frequency row below is trades/month arithmetic only.
const BOS_GATED_TRADES_BASELINE = 187

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

function toOanda(c: OhlcCandle): OandaCandle {
  return { ...c, complete: true, volume: 0 }
}

// Identical guard to backtest-multiyear.mts -- see header for the full mechanism.
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// L3-equivalent session/Friday gate, identical convention to backtest-audit.mts's withSessionGate.
function withSessionGate(inner: SignalFn, pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Identical pagination helper to backtest-multiyear.mts / backtest-audit.mts.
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

// Structure read identical to backtest-compare.mts's structureDirection (last two fractal swings
// each side) -- reused here for the PRZ ladder signal.
function structureDirection(h4: OhlcCandle[]): Direction | undefined {
  const highs = findSwingHighs(h4)
  const lows = findSwingLows(h4)
  if (highs.length < 2 || lows.length < 2) return undefined
  const [h1f, h2f] = highs.slice(-2)
  const [l1f, l2f] = lows.slice(-2)
  if (h2f.price > h1f.price && l2f.price > l1f.price) return 'LONG'
  if (h2f.price < h1f.price && l2f.price < l1f.price) return 'SHORT'
  return undefined
}

// A detected setup BEFORE any R:R/session filtering -- `targets` is the full array checkRR should
// see (see header's TARGETS ARRAY DISCLOSURE).
interface Candidate {
  direction: Direction
  entry: number
  stop: number
  targets: number[]
}
type CandidateFn = (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined

// reversal: the strict-wick scanner default, reimplemented explicitly (rather than passing no
// signal to walkForward) because the engine's defaultSignal doesn't slice h4Slice -- see header's
// CRITICAL PERFORMANCE + FIDELITY FIX.
function reversalCandidate(pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const slice = h4Slice.slice(-LIVE_H4_WINDOW)
    const scan = scanPairFromCandles(pair, slice.map(toOanda), h1Slice.map(toOanda), mid, 'BEST', ['london'], undefined)
    if (scan.verdict !== 'AT_ZONE' || !scan.rejectionCandle?.pass || !scan.computed || !scan.direction) return undefined
    return { direction: scan.direction, entry: scan.computed.entry, stop: scan.computed.stop, targets: [scan.computed.t1] }
  }
}

// reversal_engulf: identical to reversal except a body-engulfing H1 candle in the trade direction
// also confirms when the strict wick-rejection candle fails (02_CONFLUENCE_STRATEGY's own STEP 3
// wording, "engulfing or long lower wick") -- measures the relaxation's delta over strict reversal.
function reversalEngulfCandidate(pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const slice = h4Slice.slice(-LIVE_H4_WINDOW)
    const scan = scanPairFromCandles(pair, slice.map(toOanda), h1Slice.map(toOanda), mid, 'BEST', ['london'], undefined)
    if (scan.verdict !== 'AT_ZONE' || !scan.computed || !scan.direction) return undefined
    let confirmed = scan.rejectionCandle?.pass === true
    if (!confirmed && h1Slice.length >= 2) {
      const last = h1Slice[h1Slice.length - 1]
      const prior = h1Slice[h1Slice.length - 2]
      confirmed = scan.direction === 'LONG' ? isBullishEngulfing(last, prior) : isBearishEngulfing(last, prior)
    }
    if (!confirmed) return undefined
    return { direction: scan.direction, entry: scan.computed.entry, stop: scan.computed.stop, targets: [scan.computed.t1] }
  }
}

// prz_ladder: structure direction -> price inside a confluence-gated PRZ zone -> H1 wick-rejection
// confirmation -> entry at zone edge, stop 5 pips beyond the band, target = return to the leg end.
// The R:R floor previously inlined in backtest-compare.mts's przSignal is deliberately NOT applied
// here -- that filtering now belongs entirely to the "gated" layer via checkRR, so "raw" measures
// detection only, per this script's layer contract.
function przCandidate(pair: string): CandidateFn {
  const ps = pipSize(pair)
  return (h4Slice, h1Slice, mid) => {
    const slice = h4Slice.slice(-LIVE_H4_WINDOW)
    const direction = structureDirection(slice)
    if (!direction) return undefined
    const zone = findPrzZones(pair, slice, direction).find((z) => mid >= z.lo && mid <= z.hi)
    if (!zone || h1Slice.length < 2) return undefined
    const last = toOanda(h1Slice[h1Slice.length - 1])
    const prior = toOanda(h1Slice[h1Slice.length - 2])
    if (!checkRejectionCandle(last, prior, direction).pass) return undefined
    const entry = direction === 'LONG' ? zone.hi : zone.lo
    const stop = direction === 'LONG' ? zone.lo - 5 * ps : zone.hi + 5 * ps
    const target = direction === 'LONG' ? zone.legHi : zone.legLo
    return { direction, entry, stop, targets: [target] }
  }
}

// harmonic_d: price inside a projected XABCD D zone + a closed H1 candle confirming in the
// pattern's direction (wick-or-engulfing, same forms the break-retest gate accepts). The only type
// here with a genuine two-element targets array (pattern.targets = [T1, T2]).
function harmonicCandidate(pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const slice = h4Slice.slice(-LIVE_H4_WINDOW)
    if (h1Slice.length < 2) return undefined
    const last = h1Slice[h1Slice.length - 1]
    const prior = h1Slice[h1Slice.length - 2]
    for (const direction of ['LONG', 'SHORT'] as Direction[]) {
      const pattern = findXabcdPatterns(pair, slice, direction).find((p) => mid >= p.dZone.lo && mid <= p.dZone.hi)
      if (!pattern) continue
      const body = Math.abs(last.close - last.open)
      const confirmed =
        direction === 'LONG'
          ? last.close > last.open && (Math.min(last.open, last.close) - last.low >= body || isBullishEngulfing(last, prior))
          : last.close < last.open && (last.high - Math.max(last.open, last.close) >= body || isBearishEngulfing(last, prior))
      if (!confirmed) continue
      return { direction, entry: mid, stop: pattern.stop, targets: pattern.targets }
    }
    return undefined
  }
}

function withRRGate(candidateFn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length > 0 ? undefined : c
  }
}

function toEngineSignal(candidateFn: CandidateFn): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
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

const ENTRY_TYPES: { name: string; build: (pair: string) => CandidateFn }[] = [
  { name: 'reversal', build: reversalCandidate },
  { name: 'reversal_engulf', build: reversalEngulfCandidate },
  { name: 'prz_ladder', build: przCandidate },
  { name: 'harmonic_d', build: harmonicCandidate },
]
const LAYERS = ['raw', 'gated'] as const

interface Agg { trades: number; wins: number; sumR: number }
const aggregate: Record<string, Record<(typeof LAYERS)[number], Agg>> = {}
const perPairRows: string[] = []
const coverageRows: string[] = []
const allTradesByLayer: Record<(typeof LAYERS)[number], SimTrade[]> = { raw: [], gated: [] }

let globalWindowStartMs = Infinity
let globalWindowEndMs = -Infinity

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([
      fetchCandlesDeep(pair, 'H4', H4_COUNT),
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
    ])
  } catch (err) {
    perPairRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  if (h4.length === 0 || h1.length === 0) {
    perPairRows.push(`${pair}: NO DATA RETURNED`)
    continue
  }

  const firstH1Ms = t(h1[0].time)
  const h4OnlySpanMonths = Math.max(0, (firstH1Ms - t(h4[0].time)) / MS_PER_MONTH)
  coverageRows.push(
    `${pair.padEnd(8)} H4 ${h4.length} candles (${h4[0].time.slice(0, 10)} -> ${h4[h4.length - 1].time.slice(0, 10)})  ` +
      `H1 ${h1.length} candles (${h1[0].time.slice(0, 10)} -> ${h1[h1.length - 1].time.slice(0, 10)})  ` +
      `H4-only span excluded from signals: ${h4OnlySpanMonths.toFixed(1)} months`,
  )
  globalWindowStartMs = Math.min(globalWindowStartMs, firstH1Ms)
  globalWindowEndMs = Math.max(globalWindowEndMs, t(h1[h1.length - 1].time), t(h4[h4.length - 1].time))

  for (const type of ENTRY_TYPES) {
    const candidateFn = type.build(pair)
    const signals: Record<(typeof LAYERS)[number], SignalFn> = {
      raw: withH1Coverage(toEngineSignal(candidateFn), firstH1Ms),
      gated: withSessionGate(withH1Coverage(toEngineSignal(withRRGate(candidateFn, pair)), firstH1Ms), pair),
    }
    for (const layer of LAYERS) {
      const r = walkForward(pair, h4, h1, { signal: signals[layer], h1Lookback: 60 })
      perPairRows.push(
        `${pair.padEnd(8)} ${type.name.padEnd(16)} ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
          `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
          `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
      )
      const typeAgg = (aggregate[type.name] ??= { raw: { trades: 0, wins: 0, sumR: 0 }, gated: { trades: 0, wins: 0, sumR: 0 } })
      typeAgg[layer].trades += r.count
      typeAgg[layer].wins += r.wins
      typeAgg[layer].sumR += r.avgR * r.count
      allTradesByLayer[layer].push(...r.trades.filter((tr) => tr.status !== 'open'))
    }
  }
}

console.log('=== DATA COVERAGE (verify multi-year before trusting anything below) ===')
console.log(coverageRows.join('\n'))
console.log('\n=== PER-PAIR, PER-TYPE, PER-LAYER RESULTS ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all 11 pairs, per entry type, multi-year window) ===')
const combinedGated: Agg = { trades: 0, wins: 0, sumR: 0 }
for (const type of ENTRY_TYPES) {
  const agg = aggregate[type.name]
  if (!agg) continue
  for (const layer of LAYERS) {
    const a = agg[layer]
    const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
    const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
    console.log(`${type.name.padEnd(16)} ${layer.padEnd(5)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R`)
  }
  combinedGated.trades += agg.gated.trades
  combinedGated.wins += agg.gated.wins
  combinedGated.sumR += agg.gated.sumR
}
{
  const winRate = combinedGated.trades ? ((combinedGated.wins / combinedGated.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = combinedGated.trades ? (combinedGated.sumR / combinedGated.trades).toFixed(3) : 'n/a'
  console.log(`\nALL_FOUR_TYPES   gated trades ${String(combinedGated.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R  ` +
    `(combined across reversal + reversal_engulf + prz_ladder + harmonic_d — the number that answers "is the added frequency paid for")`)
}

console.log('\n=== FREQUENCY (the point of this script — union of all 4 types x 11 pairs, closed trades only) ===')
console.log(
  `Window: ${new Date(globalWindowStartMs).toISOString().slice(0, 10)} -> ${new Date(globalWindowEndMs).toISOString().slice(0, 10)} ` +
    `(earliest pair's H1-coverage start -> latest pair's last candle date; individual pairs' own coverage varies, see DATA COVERAGE above).`,
)
const windowMonths = (globalWindowEndMs - globalWindowStartMs) / MS_PER_MONTH
const windowWeekdays = weekdaysInWindow(globalWindowStartMs, globalWindowEndMs)
console.log(`Window length: ${windowMonths.toFixed(1)} months, ${windowWeekdays} weekdays.`)
console.log(
  'NOTE: per-type runs are independent walks — the same pair can hold "simultaneous" trades across ' +
    'different entry types that a real single-position-per-pair portfolio could never have taken at once. ' +
    'The union below therefore overstates true simultaneously-tradeable frequency somewhat — disclosed, not corrected.',
)

for (const layer of LAYERS) {
  const trades = allTradesByLayer[layer].filter((tr) => tr.entryTime).sort((a, b) => t(a.entryTime) - t(b.entryTime))
  const total = trades.length
  const tradesPerMonth = windowMonths > 0 ? total / windowMonths : NaN
  const distinctDays = new Set(trades.map((tr) => tr.entryTime.slice(0, 10))).size
  const pctOfWeekdays = windowWeekdays > 0 ? (distinctDays / windowWeekdays) * 100 : NaN
  const gapsDays: number[] = []
  for (let i = 1; i < trades.length; i++) gapsDays.push((t(trades[i].entryTime) - t(trades[i - 1].entryTime)) / MS_PER_DAY)
  gapsDays.sort((a, b) => a - b)
  const medianGap = quantile(gapsDays, 0.5)
  const p90Gap = quantile(gapsDays, 0.9)

  console.log(`\n-- ${layer.toUpperCase()} --`)
  console.log(`Total closed trades (union, all 4 types, all 11 pairs): ${total}`)
  console.log(`Trades/month: ${Number.isFinite(tradesPerMonth) ? tradesPerMonth.toFixed(2) : 'n/a'}`)
  console.log(
    `Distinct UTC calendar days with >=1 entry: ${distinctDays} (${Number.isFinite(pctOfWeekdays) ? pctOfWeekdays.toFixed(1) : 'n/a'}% of ${windowWeekdays} weekdays in window)`,
  )
  console.log(
    `Gap between consecutive entries (calendar days), portfolio-wide: median ${medianGap !== undefined ? medianGap.toFixed(2) : 'n/a'}, ` +
      `p90 ${p90Gap !== undefined ? p90Gap.toFixed(2) : 'n/a'}`,
  )

  if (layer === 'gated') {
    const totalWithBos = total + BOS_GATED_TRADES_BASELINE
    const tradesPerMonthWithBos = windowMonths > 0 ? totalWithBos / windowMonths : NaN
    console.log(
      `\n+BOS BASELINE (hardcoded from today's concurrent audit, bos gated = ${BOS_GATED_TRADES_BASELINE} trades over ` +
        `approximately the same window — arithmetic only, day-distribution/gap stats for bos are NOT available in this run):`,
    )
    console.log(
      `All 5 types combined, gated: ${totalWithBos} trades, ${Number.isFinite(tradesPerMonthWithBos) ? tradesPerMonthWithBos.toFixed(2) : 'n/a'} trades/month ` +
        '(trades/month arithmetic only — see note above; distinct-day/gap stats for this combined row are not computed).',
    )
  }
}

process.exit(0)
