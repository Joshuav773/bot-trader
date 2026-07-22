// Standalone measurement of weeklyPivots() (levels.ts) as its OWN entry signal (2026-07-21).
//
// THE BUSINESS QUESTION: weeklyPivots() has only ever been wired as pivotVote in conviction.ts —
// an informational confirmation vote layered on top of setups ALREADY detected by the BOS/
// break-retest/reversal scanners. It has never fired a trade on its own. The product owner wants
// to know whether the tool, used standalone, finds real validated opportunities, not just whether
// it agrees with something else already found. This script answers that the same way every other
// entry type in this repo was answered (BOS, break-retest, reversal, PRZ, harmonic) — a pure
// walk-forward measurement in R-multiples, no lookahead, no position sizing (deferred, per the
// task).
//
// ── DESIGN: WHICH PIVOT IDEA IS AN ENTRY TRIGGER? ─────────────────────────────────────────────
//
// 03_ADVANCED_TECHNIQUES.md §4 actually describes two different uses of pivots, and only one of
// them is a genuine, testable ENTRY signal:
//
//   (a) "Price closing above pivot = look for longs; closing below = look for shorts" — this is a
//       BIAS/CONTEXT filter, not a discrete trigger. "Above/below P" is a condition that can stay
//       true continuously for days at a time; it names no specific candle, no specific price, and
//       no specific moment to act. Turning it into a signal would require inventing a triggering
//       event the doc never states (e.g. "the FIRST candle to close above P each week") — that
//       would be this script's own invention dressed up as the doc's rule, not a faithful test of
//       what the doc actually describes.
//   (b) "As price breaks through S1/R1, remaining levels weaken... S1/R1 are primary reversal
//       targets — expect price to reverse here first" and §5's "Use Pivot Points to set target
//       after breakout" — this is a PROFIT-TARGET idea for a setup entered some other way (a
//       channel breakout, in §5's own example), not an entry rule in its own right.
//   (c) "S1/R1 are the strongest — highest probability reversal zones" (the line directly under
//       "How to Read") — THIS is the genuine entry trigger: price reaching a named level (S1 or
//       R1) and showing a rejection there is a discrete, timestamped, mechanically testable event,
//       exactly the same shape as every other entry type already measured in this repo (a zone +
//       a rejection candle). This is the idea this script tests.
//
// SIGNAL: LONG on a rejection at S1 (support), SHORT on a rejection at R1 (resistance) — the
// doc's own words, "S1 and R1 are the strongest... highest probability reversal zones," picked
// over S2/S3/R2/R3 for the same reason the doc gives them ("remaining levels weaken" once S1/R1
// is breached).
//
// "REACHED": last H1 candle's low (LONG) / high (SHORT) within TOUCH_TOLERANCE_PIPS of the level,
// or beyond it. The tolerance floor (10 pips) is not invented here — it reuses the floor half of
// continuation.ts's findRetest tolerance ("generous enough for a real pullback wick... without
// accepting a retest from clear across the chart"); the leg-fraction half of that convention has
// no analogue here (there is no "break candle" to measure a range from for a pivot level), so it
// is dropped rather than approximated.
//
// "REJECTION": checkRejectionCandle (validate-setup.ts) on the same last-H1-candle-vs-prior-candle
// pair — the exact function and exact candle pairing confluence.ts's own live scanner uses for its
// AT_ZONE rejection check (`base.atZoneNow && checkRejectionCandle(last, prior, direction)`).
// Deliberately NOT the engulfing-relaxed variant: this repo already measured that relaxation for
// the reversal entry type and rejected it (CLAUDE.md Round 2/3: "engulfing-relaxed reversal
// -0.149R over 90 ... the live gate stays wick-only"), so the standalone pivot signal follows the
// same wick-only convention rather than re-opening a question this codebase already answered.
//
// STOP: beyond the level's own wick extreme (min(candle.low, S1) for LONG / max(candle.high, R1)
// for SHORT) plus a 5-pip buffer — identical shape to continuation.ts's computeStop, and the 5-pip
// buffer is this task's own specified convention (confluence.ts's STOP_BUFFER_PIPS, not bos.ts's
// tightened 2-pip variant, which that module's own header notes was swept and confirmed for BOS
// specifically, not assumed to transfer to a different entry type).
//
// TARGET: the pivot (P) — a single target, not R2/S2. Reasoning: the doc frames "S1/R1 as primary
// target" for the OPPOSITE trade (a breakout continuation THROUGH S1/R1, targeting the next level
// out); for a REVERSAL AT S1/R1 the trade's own thesis is "price failed to break through and is
// reverting to the mean" — the pivot P *is* that mean, and it's the nearest level in the
// direction of the trade that the doc itself names as structurally significant. Projecting to the
// opposite pivot (R1 from an S1 long) would assume the reversal runs a full range-width move,
// which the doc never claims and which isn't consistent with a "failed breakout, revert to
// center" thesis. A single target also keeps this measurement comparable to the repo's other
// single-target entry types (reversal, PRZ) rather than only to the two-target ones (BOS,
// break-retest, harmonic).
//
// NO LOOKAHEAD (verified against levels.ts's own implementation before writing this): weeklyPivots
// takes `now` and computes pivots from candles strictly inside [priorMonday, currentMonday) where
// currentMonday = mostRecentMondayUTC(now) — i.e. the week `now` currently falls in is NEVER
// included, only the one immediately before it. This script passes `now` = the current H4 step's
// own close time (last known-closed candle's time + 4h, matching backtest.ts's own closeTime
// convention) — never a real wall-clock "now" and never any candle later than what walkForward has
// handed the signal function at that step. Combined with weeklyPivots' own week-exclusion, pivots
// computed at any step are provably drawn only from a week that had ALREADY FULLY CLOSED before
// that step's own close time.
//
// ── LAYERS ─────────────────────────────────────────────────────────────────────────────────────
//   raw:   detection only (reach + rejection + the geometry guard every entry type in this repo
//          applies to reject a stop/target on the wrong side of entry — not a "gate," a sanity
//          check with no threshold to tune).
//   gated: additionally rejects on checkRR's gross+net-of-spread R:R floors (validate-setup.ts,
//          the same floors the live gates enforce), isFridayCutoff, or pairSessionFitness ===
//          'AVOID' across the FULL 24-hour session-fitness matrix evaluated at the signal's own
//          close time (activeSessions can return more than one simultaneously active session —
//          e.g. London+NY+Overlap — and pairSessionFitness already takes the best-of-active
//          verdict; no session is pinned out, unlike backtest.ts's own defaultSignal which pins to
//          London only for its unrelated confluence-quality measurement).
//   SINGLE-TARGET DISCLOSURE (same one scripts/backtest-multiyear-all.mts makes for its own
//   single-target types, reversal/prz_ladder): checkRR enforces rrT1 >= 1.0 AND rrLastTarget >=
//   2.0. With only one target (P) here, rrT1 === rrLastTarget, so the gate effectively demands
//   >= 2.0R gross (and net-of-spread) on every gated trade — a stricter bar than the live
//   scanner's own single-target reversal path (confluence.ts only enforces its T1 >= 1.0 check).
//   This makes "gated" here a conservative (harder-to-pass) measurement, not a byte-for-byte replay
//   of any existing live gate. Disclosed, not corrected.
//
// ── METHODOLOGY (copied verbatim, house style, from scripts/backtest-multiyear.mts) ─────────────
//   fetchCandlesDeep: same OANDA `to`-param pagination past the 5000-candle-per-request cap.
//   H4_COUNT 6000 / H1_COUNT 20000 / PAGE 5000 -> ~3.2 H4 trading years, ~2.3-3 H1 years.
//   withH1Coverage: identical guard — an H4 step whose close time predates the pair's first H1
//   candle returns no signal (the engine's exit walk has no real H1 data to resolve it against).
//   h1Lookback: 60 passed to walkForward for live-scanner parity (inert here beyond needing >= 2
//   candles, since this signal only ever reads the trailing 2 H1 candles — kept for consistency
//   with this repo's live-parity convention rather than silently reverting to the 10-candle
//   historical default).
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-pivot-standalone.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SignalResult, type SimTrade } from '../api/_lib/backtest.js'
import { weeklyPivots } from '../api/_lib/levels.js'
import { checkRejectionCandle, checkRR } from '../api/_lib/validate-setup.js'
import { pipSize, type Direction } from '../api/_lib/trade-math.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // average month length -- display only
const MS_PER_DAY = 24 * 60 * 60 * 1000

// See header: floor half of continuation.ts's findRetest tolerance convention.
const TOUCH_TOLERANCE_PIPS = 10
// See header: this task's specified 5-pip stop-buffer convention (confluence.ts's own constant).
const STOP_BUFFER_PIPS = 5

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

function toOanda(c: OhlcCandle): OandaCandle {
  return { ...c, complete: true, volume: 0 }
}

// Identical pagination helper to scripts/backtest-multiyear.mts -- see that file's header for the
// full rationale (OANDA's 5000-candle-per-request cap, `to`-param backward pagination, de-dupe by
// timestamp map since `to` has been observed inclusive at the boundary candle).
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

// Identical guard to scripts/backtest-multiyear.mts's withH1Coverage.
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Reversal-at-level check, shared by the S1 (LONG) and R1 (SHORT) legs of pivotSignal below. See
// header for the reach/rejection/stop/target reasoning.
function reversalAtLevel(
  pair: string,
  last: OhlcCandle,
  prior: OhlcCandle,
  level: number,
  target: number,
  direction: Direction,
): SignalResult | undefined {
  const tolerance = TOUCH_TOLERANCE_PIPS * pipSize(pair)
  const reached = direction === 'LONG' ? last.low <= level + tolerance : last.high >= level - tolerance
  if (!reached) return undefined

  const confirmation = checkRejectionCandle(toOanda(last), toOanda(prior), direction)
  if (!confirmation.pass) return undefined

  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  const stop = direction === 'LONG' ? Math.min(last.low, level) - buffer : Math.max(last.high, level) + buffer
  const entry = last.close

  // Geometry guard -- same convention as bos.ts/continuation.ts: a stop/target on the wrong side
  // of entry is not a soft warning, it's a setup that shouldn't be reported at all.
  if (direction === 'LONG' && !(stop < entry && target > entry)) return undefined
  if (direction === 'SHORT' && !(stop > entry && target < entry)) return undefined

  return { direction, entry, stop, target }
}

// The standalone pivot signal. Tries LONG (S1 rejection) before SHORT (R1 rejection) -- same
// arbitrary-but-deterministic tie-break convention as bos.ts/continuation.ts, for the edge case
// where a single wide H1 candle's range spans both levels.
function pivotSignal(pair: string): SignalFn {
  return (h4Slice, h1Slice) => {
    if (h4Slice.length === 0 || h1Slice.length < 2) return undefined
    const lastH4 = h4Slice[h4Slice.length - 1]
    const closeTime = new Date(t(lastH4.time) + H4_MS)
    const pivots = weeklyPivots(h4Slice, closeTime)
    if (!pivots) return undefined

    const last = h1Slice[h1Slice.length - 1]
    const prior = h1Slice[h1Slice.length - 2]

    const long = reversalAtLevel(pair, last, prior, pivots.s1, pivots.p, 'LONG')
    if (long) return long
    return reversalAtLevel(pair, last, prior, pivots.r1, pivots.p, 'SHORT')
  }
}

// Gated layer: checkRR floors + full 24h session-fitness-not-AVOID + Friday cutoff. See header.
function withPivotGate(inner: SignalFn, pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const sig = inner(h4Slice, h1Slice, mid)
    if (!sig) return undefined
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    const { failures } = checkRR(sig.entry, sig.stop, [sig.target], sig.direction, pair)
    if (failures.length > 0) return undefined
    return sig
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

// Peak-to-trough drawdown on a cumulative-R equity curve. Reimplemented (not imported) because
// backtest.ts's own maxDrawdown is a private, unexported function -- same non-dependency rationale
// that file's own comment gives for not importing evaluation.ts's copy. Used twice here: once per
// pair (matching every other script's per-pair maxDD), and once on the POOLED, chronologically
// sorted cross-pair trade stream for a genuine portfolio-level aggregate maxDD -- a number the
// existing multi-year scripts in this repo (backtest-multiyear.mts, -audit.mts, -multiyear-all.mts)
// never compute (their "aggregate" rows report only pooled trades/winRate/expectancy). Order for
// the pooled curve is exitTime (when a trade's R actually resolves into realized equity), not
// entryTime.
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

const LAYERS = ['raw', 'gated'] as const
type Layer = (typeof LAYERS)[number]

interface Agg {
  trades: number
  wins: number
  sumR: number
}

const aggregate: Record<Layer, Agg> = {
  raw: { trades: 0, wins: 0, sumR: 0 },
  gated: { trades: 0, wins: 0, sumR: 0 },
}
const perPairRows: string[] = []
const coverageRows: string[] = []
const allTradesByLayer: Record<Layer, SimTrade[]> = { raw: [], gated: [] }

let globalWindowStartMs = Infinity
let globalWindowEndMs = -Infinity

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([fetchCandlesDeep(pair, 'H4', H4_COUNT), fetchCandlesDeep(pair, 'H1', H1_COUNT)])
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

  const signals: Record<Layer, SignalFn> = {
    raw: withH1Coverage(pivotSignal(pair), firstH1Ms),
    gated: withH1Coverage(withPivotGate(pivotSignal(pair), pair), firstH1Ms),
  }

  for (const layer of LAYERS) {
    const r = walkForward(pair, h4, h1, { signal: signals[layer], h1Lookback: 60 })
    perPairRows.push(
      `${pair.padEnd(8)} ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
        `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
        `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
    )
    const agg = aggregate[layer]
    agg.trades += r.count
    agg.wins += r.wins
    agg.sumR += r.avgR * r.count
    allTradesByLayer[layer].push(...r.trades.filter((tr) => tr.status !== 'open'))
  }
}

console.log('=== DATA COVERAGE (verify this is actually multi-year before trusting anything below) ===')
console.log(coverageRows.join('\n'))

console.log('\n=== PER-PAIR RESULTS ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all pairs pooled, per layer) ===')
for (const layer of LAYERS) {
  const a = aggregate[layer]
  const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
  const pooled = [...allTradesByLayer[layer]].sort((x, y) => t(x.exitTime as string) - t(y.exitTime as string))
  const portfolioMaxDD = maxDrawdown(pooled.map((tr) => tr.r as number))
  console.log(
    `${layer.padEnd(5)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R  ` +
      `portfolioMaxDD ${portfolioMaxDD.toFixed(2)}R (pooled, chronological-by-exit across all 11 pairs)`,
  )
}

console.log('\n=== FREQUENCY (pivot standalone signal, union across all 11 pairs) ===')
console.log(
  `Window: ${Number.isFinite(globalWindowStartMs) ? new Date(globalWindowStartMs).toISOString().slice(0, 10) : 'n/a'} -> ` +
    `${Number.isFinite(globalWindowEndMs) ? new Date(globalWindowEndMs).toISOString().slice(0, 10) : 'n/a'} ` +
    `(earliest pair's H1-coverage start -> latest pair's last candle date; individual pairs' own coverage varies, see DATA COVERAGE above).`,
)
const windowMonths = globalWindowEndMs > globalWindowStartMs ? (globalWindowEndMs - globalWindowStartMs) / MS_PER_MONTH : NaN
const windowWeekdays = Number.isFinite(windowMonths) ? weekdaysInWindow(globalWindowStartMs, globalWindowEndMs) : 0
console.log(`Window length: ${Number.isFinite(windowMonths) ? windowMonths.toFixed(1) : 'n/a'} months, ${windowWeekdays} weekdays.`)

for (const layer of LAYERS) {
  const trades = allTradesByLayer[layer].filter((tr) => tr.entryTime).sort((a, b) => t(a.entryTime) - t(b.entryTime))
  const total = trades.length
  const tradesPerMonth = Number.isFinite(windowMonths) && windowMonths > 0 ? total / windowMonths : NaN
  const distinctDays = new Set(trades.map((tr) => tr.entryTime.slice(0, 10))).size
  const pctOfWeekdays = windowWeekdays > 0 ? (distinctDays / windowWeekdays) * 100 : NaN
  const gapsDays: number[] = []
  for (let i = 1; i < trades.length; i++) gapsDays.push((t(trades[i].entryTime) - t(trades[i - 1].entryTime)) / MS_PER_DAY)
  gapsDays.sort((a, b) => a - b)
  const medianGap = quantile(gapsDays, 0.5)
  const p90Gap = quantile(gapsDays, 0.9)

  console.log(`\n-- ${layer.toUpperCase()} --`)
  console.log(`Total closed trades (all 11 pairs): ${total}`)
  console.log(`Trades/month, portfolio-wide: ${Number.isFinite(tradesPerMonth) ? tradesPerMonth.toFixed(2) : 'n/a'}`)
  console.log(
    `Distinct UTC calendar days with >=1 signal (any pair): ${distinctDays} ` +
      `(${Number.isFinite(pctOfWeekdays) ? pctOfWeekdays.toFixed(1) : 'n/a'}% of ${windowWeekdays} weekdays in window)`,
  )
  console.log(
    `Gap between consecutive entries (calendar days), portfolio-wide: median ${medianGap !== undefined ? medianGap.toFixed(2) : 'n/a'}, ` +
      `p90 ${p90Gap !== undefined ? p90Gap.toFixed(2) : 'n/a'}`,
  )
}

process.exit(0)
