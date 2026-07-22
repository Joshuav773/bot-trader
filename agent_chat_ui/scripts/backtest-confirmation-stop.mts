// Confirmation-candle stop-tightening experiment (2026-07-21).
//
// CONTEXT: a live XAU_USD break-retest on 2026-07-21 was gate-rejected for a bad R:R (0.52:1,
// though the trade happened to win anyway). Root cause, dug into by hand: entry is the
// CONFIRMATION candle's close (continuation.ts's findBreakRetestForDirection: `entry =
// confirmed.candle.close`), but the stop is anchored to the RETEST candle's own extreme / the
// broken level (continuation.ts's computeStop: `Math.min(retestCandle.low, level) - buffer` for
// LONG) -- NOT to the confirmation candle. When the confirmation candle is a large, already-
// extended bar (an "engulfing" confirmation is by definition a big body), entry drifts far from
// the retest zone before the stop's own anchor point, producing an artificially wide risk
// distance the confirmation candle's own range didn't need. Concrete live numbers: entry 4068.64,
// stop 4040.34 (283 pips risk) -- a real trader would tighten the stop to just under the
// confirmation candle's own low, not leave it anchored 283 pips back at the old level/retest.
//
// bos.ts's findFirstEntryAfterBos uses the SAME candle for both entry and stop
// (`entry = swingCandle.close`, `stop = entrySwing.price +/- buffer` where `entrySwing.price` IS
// that same candle's own high/low, per swings.ts's SwingPoint contract) -- so by construction
// there should be no room to tighten a BOS stop this way. Tested anyway rather than assumed, since
// this repo has been burned before by "should be a non-event" assumptions that didn't hold up
// empirically (see CLAUDE.md's SMA 66/85 BOS veto: measured, not assumed, and it turned out to
// eat winners).
//
// HYPOTHESIS: re-anchor the stop to the CONFIRMATION candle's own wick extreme (plus the existing
// 5-pip buffer) instead of the level/retest extreme (break-retest) or the entry-swing's own
// extreme (BOS) -- but ONLY when that still respects the geometry guard (stop stays on the
// correct side of entry) and ONLY when it actually TIGHTENS the stop (moves it closer to entry;
// never widens it -- if the alternate anchor is farther out than the original, keep the
// original). This is a stop-tightening refinement only: same entry, same targets, same detection
// logic, only the stop's arithmetic changes.
//
// METHOD: this script does NOT modify continuation.ts or bos.ts. It imports their already-
// exported pure building blocks directly (findBreakLevel, findBreakCandle, findRetest,
// findConfirmation, computeTargets, and continuation.ts's own computeStop for the ORIGINAL stop;
// detectBos and findFirstEntryAfterBos for BOS) and only reimplements the ALTERNATE stop
// computation locally. For each detected setup, BOTH stops are simulated against the exact same
// forward H1 candle path (same entry, same direction, same targets -- only the stop differs), so
// the two variants are directly comparable trade-for-trade, not just aggregate-vs-aggregate.
// Outer-loop advancement (when the next signal search resumes) follows the ORIGINAL strategy's
// exit time -- the currently-live system -- so both variants see identically-timed entries.
//
// UNIVERSE: DEFAULT_PAIRS (11 pairs, confluence.ts), ~1yr window (H4_COUNT 1500 / H1_COUNT 5000,
// plain fetchCandles, no deep pagination) for a fast first read -- see CLAUDE.md's Round 4 for why
// multi-year confirmation matters before trusting a 1yr number, extended only if this 1yr read
// shows a non-trivial, non-negligible effect.
//
// 2026-07-21 1yr read: BOS never fired the tightening at all (0/142 signals) -- confirms the
// header's "same candle" prediction, so BOS is skipped in the --multiyear run below (no point
// re-measuring a confirmed non-event). Break-retest tightened 145/170 signals (85%) with a clear
// NEGATIVE effect (expectancy -0.034R -> -0.232R), so --multiyear re-runs break-retest only, using
// the fetchCandlesDeep pagination pattern from scripts/backtest-multiyear.mts, to rule out a 1yr
// artifact per this repo's own prior burn on that exact mistake.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-confirmation-stop.mts               # ~1yr, both entry types
//   npx tsx scripts/backtest-confirmation-stop.mts --multiyear   # ~3yr, break-retest only

import { fetchCandles } from '../api/_lib/oanda.js'
import { typicalSpreadPips } from '../api/_lib/backtest.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import type { OhlcCandle } from '../api/_lib/swings.js'
import { pips, pipSize, type Direction } from '../api/_lib/trade-math.js'
import {
  findBreakLevel,
  findBreakCandle,
  findRetest,
  findConfirmation,
  computeTargets,
  computeStop as computeOriginalBreakRetestStop,
} from '../api/_lib/continuation.js'
import { detectBos, findFirstEntryAfterBos } from '../api/_lib/bos.js'

const H4_COUNT = 1500
const H1_COUNT = 5000
const H4_COUNT_DEEP = 6000
const H1_COUNT_DEEP = 20000
const PAGE = 5000
const WARMUP = 150
const H1_LOOKBACK = 60 // live-scanner parity, same convention as backtest-multiyear.mts
const H4_MS = 4 * 60 * 60 * 1000
const STOP_BUFFER_PIPS = 5 // mirrors continuation.ts's/bos.ts's own STOP_BUFFER_PIPS constant

// Mirrors continuation.ts's own (unexported) gating constants exactly -- needed here only because
// this script re-chains the exported pure building blocks itself to reach the confirmation
// candle's OWN object (which findBreakRetestForDirection's return shape doesn't expose), not
// because the detection RULES are being changed.
const BREAK_STALENESS_H4_CANDLES = 30
const FRESHNESS_WINDOW = 3

function t(iso: string): number {
  return new Date(iso).getTime()
}

// Paginates backward past OANDA's 5000-candle-per-request cap -- identical logic to
// scripts/backtest-multiyear.mts's fetchCandlesDeep, duplicated here rather than imported since
// that script keeps its own pagination local too and this file otherwise has zero dependency on
// it (only --multiyear needs this; the default ~1yr read uses plain fetchCandles).
async function fetchCandlesDeep(pair: string, granularity: string, totalCount: number): Promise<OhlcCandle[]> {
  const byTime = new Map<string, OhlcCandle>()
  let cursor: string | undefined
  while (byTime.size < totalCount) {
    const remaining = totalCount - byTime.size
    const count = Math.min(PAGE, remaining + 10) // small overlap margin, de-duped by time key anyway
    const page = await fetchCandles(pair, granularity, cursor ? { count, to: cursor } : { count })
    if (page.length === 0) break
    for (const c of page) byTime.set(c.time, { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })
    const earliest = page[0].time
    if (earliest === cursor) break // no further history available from the API
    cursor = earliest
    if (page.length < count) break // fewer than requested = hit the start of available history
  }
  return [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).slice(-totalCount)
}

interface StopCompareSetup {
  direction: Direction
  entry: number
  target: number
  originalStop: number
  tightStop: number
  tightened: boolean
  tighteningPips: number
}

// ── Break-retest: re-chain continuation.ts's own exported pure functions, then compute an
// alternate stop anchored to the confirmation candle's own wick extreme. ──────────────────────
function computeBreakRetestSetup(
  pair: string,
  h4Slice: OhlcCandle[],
  h1Slice: OhlcCandle[],
  direction: Direction,
): StopCompareSetup | undefined {
  const level = findBreakLevel(h4Slice, direction)
  if (!level) return undefined

  const brk = findBreakCandle(h4Slice, level.price, level.time, direction)
  if (!brk) return undefined
  if (h4Slice.length - brk.index > BREAK_STALENESS_H4_CANDLES) return undefined

  const retest = findRetest(h1Slice, brk.candle.time, brk.candle, level.price, direction, pair)
  if (!retest) return undefined

  const confirmed = findConfirmation(h1Slice, retest.index, level.price, direction)
  if (!confirmed) return undefined

  const freshCutoff = h1Slice.length - FRESHNESS_WINDOW
  if (confirmed.index < freshCutoff) return undefined

  const targets = computeTargets(h4Slice, level.price, direction)
  if (!targets) return undefined

  const entry = confirmed.candle.close
  const originalStop = computeOriginalBreakRetestStop(retest.candle, level.price, direction, pair)

  // Same geometry guard findBreakRetestForDirection applies to the ORIGINAL stop -- a setup that
  // wouldn't pass live shouldn't be counted here either.
  if (direction === 'LONG' && !(originalStop < entry && targets.every((tg) => tg > entry))) return undefined
  if (direction === 'SHORT' && !(originalStop > entry && targets.every((tg) => tg < entry))) return undefined

  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  let tightStop = originalStop
  if (direction === 'LONG') {
    const candidate = confirmed.candle.low - buffer
    // Tighten only if the confirmation candle's own extreme is CLOSER to entry than the original
    // anchor, and still on the correct (losing) side of entry -- never widen, never flip sides.
    if (candidate > originalStop && candidate < entry) tightStop = candidate
  } else {
    const candidate = confirmed.candle.high + buffer
    if (candidate < originalStop && candidate > entry) tightStop = candidate
  }

  const tightened = tightStop !== originalStop
  return {
    direction,
    entry,
    target: targets[0],
    originalStop,
    tightStop,
    tightened,
    tighteningPips: tightened ? Math.abs(tightStop - originalStop) / pipSize(pair) : 0,
  }
}

function detectBreakRetestBothStops(pair: string, h4Slice: OhlcCandle[], h1Slice: OhlcCandle[]): StopCompareSetup | undefined {
  return computeBreakRetestSetup(pair, h4Slice, h1Slice, 'LONG') ?? computeBreakRetestSetup(pair, h4Slice, h1Slice, 'SHORT')
}

// ── BOS: same idea, but per the header comment, entry and the original stop already share ONE
// candle (the entry swing's own candle) -- so the alternate anchor is expected to equal the
// original almost always. Computed explicitly, not assumed, so the "non-event" claim is measured.
function detectBosBothStops(pair: string, h4Slice: OhlcCandle[]): StopCompareSetup | undefined {
  const bos = detectBos(h4Slice)
  if (!bos) return undefined
  const setup = findFirstEntryAfterBos(h4Slice, bos, pair)
  if (!setup) return undefined

  const swingCandle = h4Slice[setup.entrySwing.index]
  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  let tightStop = setup.stop
  if (setup.direction === 'LONG') {
    const candidate = swingCandle.low - buffer
    if (candidate > setup.stop && candidate < setup.entry) tightStop = candidate
  } else {
    const candidate = swingCandle.high + buffer
    if (candidate < setup.stop && candidate > setup.entry) tightStop = candidate
  }

  const tightened = tightStop !== setup.stop
  return {
    direction: setup.direction,
    entry: setup.entry,
    target: setup.targets[0],
    originalStop: setup.stop,
    tightStop,
    tightened,
    tighteningPips: tightened ? Math.abs(tightStop - setup.stop) / pipSize(pair) : 0,
  }
}

// ── Shared dual-stop replay engine ──────────────────────────────────────────────────────────
// Modeled on backtest.ts's walkForward (same first-touch-wins convention, same spread-cost model,
// same peak-to-trough maxDD), but simulates TWO stops per detected setup against the identical
// forward H1 path instead of one, and advances the outer loop on the ORIGINAL strategy's exit
// time so entries stay identically-timed between the two variants being compared.

interface CompareTrade {
  status: 'win' | 'loss' | 'open'
  r: number | null
  pips: number | null
}

interface CompareReport {
  count: number
  wins: number
  winRate: number
  avgR: number
  expectancyR: number
  maxDrawdownR: number
  grossPips: number
}

function round(n: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

function maxDrawdown(rValues: number[]): number {
  let cumulative = 0
  let peak = 0
  let worst = 0
  for (const r of rValues) {
    cumulative += r
    if (cumulative > peak) peak = cumulative
    const drawdown = peak - cumulative
    if (drawdown > worst) worst = drawdown
  }
  return worst
}

function summarize(trades: CompareTrade[]): CompareReport {
  const closed = trades.filter((tr) => tr.status !== 'open')
  const count = closed.length
  const wins = closed.filter((tr) => tr.status === 'win').length
  const winRate = count ? wins / count : 0
  const rValues = closed.map((tr) => tr.r as number)
  const avgR = count ? rValues.reduce((a, b) => a + b, 0) / count : 0
  const grossPips = closed.reduce((sum, tr) => sum + (tr.pips ?? 0), 0)
  return {
    count,
    wins,
    winRate: round(winRate, 4),
    avgR: round(avgR, 4),
    expectancyR: round(avgR, 4),
    maxDrawdownR: round(maxDrawdown(rValues), 4),
    grossPips: round(grossPips, 1),
  }
}

function resolveExit(
  h1: OhlcCandle[],
  fromIdx: number,
  direction: Direction,
  stop: number,
  target: number,
): { idx: number; price: number; status: 'win' | 'loss' } | undefined {
  for (let j = fromIdx; j < h1.length; j++) {
    const c = h1[j]
    const hitStop = direction === 'LONG' ? c.low <= stop : c.high >= stop
    const hitTarget = direction === 'LONG' ? c.high >= target : c.low <= target
    // Stop checked first -- same conservative convention as backtest.ts/evaluation.ts for a
    // single candle whose range spans both.
    if (hitStop) return { idx: j, price: stop, status: 'loss' }
    if (hitTarget) return { idx: j, price: target, status: 'win' }
  }
  return undefined
}

function toCompareTrade(
  pair: string,
  direction: Direction,
  entry: number,
  stop: number,
  exit: { price: number; status: 'win' | 'loss' } | undefined,
  spread: number,
): CompareTrade {
  if (!exit) return { status: 'open', r: null, pips: null }
  const riskPips = Math.abs(pips(pair, entry, stop))
  const grossPips = direction === 'LONG' ? pips(pair, entry, exit.price) : pips(pair, exit.price, entry)
  const netPips = grossPips - spread
  return { status: exit.status, r: riskPips > 0 ? netPips / riskPips : 0, pips: netPips }
}

interface ComparisonResult {
  original: CompareReport
  tightened: CompareReport
  tightenedCount: number
  totalSignals: number
  tighteningPipsSum: number
}

// `detect` sees only h4Slice/h1Slice truncated to what was known at that simulated H4 step --
// same lookahead-bias guard as backtest.ts's walkForward.
function runComparison(
  pair: string,
  h4: OhlcCandle[],
  h1: OhlcCandle[],
  firstH1Ms: number | undefined,
  detect: (pair: string, h4Slice: OhlcCandle[], h1Slice: OhlcCandle[]) => StopCompareSetup | undefined,
): ComparisonResult {
  const h4Times = h4.map((c) => t(c.time))
  const h1Times = h1.map((c) => t(c.time))
  const spread = typicalSpreadPips(pair)
  let h1Ptr = 0

  const origTrades: CompareTrade[] = []
  const tightTrades: CompareTrade[] = []
  let tightenedCount = 0
  let totalSignals = 0
  let tighteningPipsSum = 0

  let i = WARMUP
  while (i < h4.length) {
    const closeTime = h4Times[i] + H4_MS
    const h4Slice = h4.slice(0, i + 1)
    while (h1Ptr < h1.length && h1Times[h1Ptr] <= closeTime) h1Ptr++
    const h1Slice = h1.slice(Math.max(0, h1Ptr - H1_LOOKBACK), h1Ptr)

    // H1-coverage guard (same rationale as backtest-multiyear.mts's withH1Coverage): a step whose
    // close predates the pair's first available H1 candle can't be resolved against real H1 data.
    if (firstH1Ms !== undefined && closeTime < firstH1Ms) {
      i++
      continue
    }

    const setup = detect(pair, h4Slice, h1Slice)
    if (!setup) {
      i++
      continue
    }

    totalSignals++
    if (setup.tightened) {
      tightenedCount++
      tighteningPipsSum += setup.tighteningPips
    }

    const origExit = resolveExit(h1, h1Ptr, setup.direction, setup.originalStop, setup.target)
    const tightExit = resolveExit(h1, h1Ptr, setup.direction, setup.tightStop, setup.target)

    origTrades.push(toCompareTrade(pair, setup.direction, setup.entry, setup.originalStop, origExit, spread))
    tightTrades.push(toCompareTrade(pair, setup.direction, setup.entry, setup.tightStop, tightExit, spread))

    // Advance on the ORIGINAL (currently-live) strategy's exit time so both variants see
    // identically-timed subsequent entries. Fall back to the tightened variant's exit only if the
    // original never resolves within available data but the tightened one did (tighter stops
    // resolve no later than wider ones on the same monotonic price path); if NEITHER resolves,
    // there's no more data to correctly simulate anything further -- stop, matching backtest.ts.
    const advanceIdx = origExit?.idx ?? tightExit?.idx
    if (advanceIdx === undefined) break
    const advanceTime = h1Times[advanceIdx]
    while (i < h4.length && h4Times[i] + H4_MS <= advanceTime) i++
  }

  return {
    original: summarize(origTrades),
    tightened: summarize(tightTrades),
    tightenedCount,
    totalSignals,
    tighteningPipsSum: round(tighteningPipsSum, 1),
  }
}

function fmtReport(label: string, r: CompareReport): string {
  return (
    `${label.padEnd(10)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
    `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
    `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`
  )
}

const MULTIYEAR = process.argv.includes('--multiyear')

async function main(): Promise<void> {
  const rows: string[] = []
  const entryTypesToRun: [string, (pair: string, h4Slice: OhlcCandle[], h1Slice: OhlcCandle[]) => StopCompareSetup | undefined][] = MULTIYEAR
    ? [['break_retest', detectBreakRetestBothStops]] // BOS confirmed a 0/142-signal non-event in the 1yr read -- skipped here
    : [
        ['break_retest', detectBreakRetestBothStops],
        ['bos', (p, h4s) => detectBosBothStops(p, h4s)],
      ]
  const aggregate: Record<string, { orig: CompareReport[]; tight: CompareReport[]; tightenedCount: number; totalSignals: number; tighteningPipsSum: number }> = {}
  for (const [name] of entryTypesToRun) aggregate[name] = { orig: [], tight: [], tightenedCount: 0, totalSignals: 0, tighteningPipsSum: 0 }

  for (const pair of DEFAULT_PAIRS) {
    console.log(`Fetching + backtesting ${pair}...`)
    let h4: OhlcCandle[], h1: OhlcCandle[]
    try {
      if (MULTIYEAR) {
        ;[h4, h1] = await Promise.all([
          fetchCandlesDeep(pair, 'H4', H4_COUNT_DEEP),
          fetchCandlesDeep(pair, 'H1', H1_COUNT_DEEP),
        ])
      } else {
        ;[h4, h1] = await Promise.all([
          fetchCandles(pair, 'H4', { count: H4_COUNT }),
          fetchCandles(pair, 'H1', { count: H1_COUNT }),
        ])
      }
    } catch (err) {
      rows.push(`${pair}: FETCH FAILED -- ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    const firstH1Ms = h1[0] ? t(h1[0].time) : undefined
    if (MULTIYEAR) {
      rows.push(
        `${pair.padEnd(8)} coverage: H4 ${h4.length} (${h4[0]?.time?.slice(0, 10)} -> ${h4[h4.length - 1]?.time?.slice(0, 10)})  ` +
          `H1 ${h1.length} (${h1[0]?.time?.slice(0, 10)} -> ${h1[h1.length - 1]?.time?.slice(0, 10)})`,
      )
    }

    for (const [name, detect] of entryTypesToRun) {
      const result = runComparison(pair, h4, h1, firstH1Ms, detect)
      rows.push(`${pair.padEnd(8)} ${name}`)
      rows.push(`  ${fmtReport('ORIGINAL', result.original)}`)
      rows.push(`  ${fmtReport('TIGHTENED', result.tightened)}`)
      rows.push(
        `  tightened ${result.tightenedCount}/${result.totalSignals} signals` +
          (result.tightenedCount > 0 ? `  avg tightening ${(result.tighteningPipsSum / result.tightenedCount).toFixed(1)} pips` : ''),
      )
      const agg = aggregate[name]
      agg.orig.push(result.original)
      agg.tight.push(result.tightened)
      agg.tightenedCount += result.tightenedCount
      agg.totalSignals += result.totalSignals
      agg.tighteningPipsSum += result.tighteningPipsSum
    }
  }

  console.log('\n=== PER-PAIR RESULTS ===')
  console.log(rows.join('\n'))

  console.log(`\n=== AGGREGATE (all pairs, ${MULTIYEAR ? '~3yr' : '~1yr'} window) ===`)
  for (const [name, agg] of Object.entries(aggregate)) {
    const combine = (reports: CompareReport[]): CompareReport => {
      const trades = reports.reduce((sum, r) => sum + r.count, 0)
      const wins = reports.reduce((sum, r) => sum + r.wins, 0)
      const sumR = reports.reduce((sum, r) => sum + r.avgR * r.count, 0)
      const grossPips = reports.reduce((sum, r) => sum + r.grossPips, 0)
      const maxDD = reports.length ? Math.max(...reports.map((r) => r.maxDrawdownR)) : 0
      const winRate = trades ? wins / trades : 0
      const avgR = trades ? sumR / trades : 0
      return { count: trades, wins, winRate: round(winRate, 4), avgR: round(avgR, 4), expectancyR: round(avgR, 4), maxDrawdownR: round(maxDD, 4), grossPips: round(grossPips, 1) }
    }
    console.log(`\n-- ${name} --`)
    console.log(fmtReport('ORIGINAL', combine(agg.orig)))
    console.log(fmtReport('TIGHTENED', combine(agg.tight)))
    console.log(
      `tightened ${agg.tightenedCount}/${agg.totalSignals} signals across all pairs` +
        (agg.tightenedCount > 0 ? `  avg tightening ${(agg.tighteningPipsSum / agg.tightenedCount).toFixed(1)} pips` : ''),
    )
  }
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
