// Standalone measurement: "N of 5 conviction votes agreeing" AS the entry trigger (2026-07-21).
//
// THE PRODUCT OWNER'S ACTUAL IDEA (verbatim): "as a person would, they would use the tools as
// standalone. then if a few of them point to the right direction, for the right pair at the right
// time, boom signal." conviction.ts's five vote functions (maVote, ichimokuVote, pivotVote,
// donchianVote, candleVote) have only ever been used as informational grading BOLTED ONTO an
// already-detected BOS setup (conviction.ts's own header: "conviction NEVER gates... it is
// presentation/priority grading only"). This script tests the untested idea directly: drop BOS
// entirely, and ask whether N-of-5 votes agreeing on a direction is itself a real, standalone
// entry signal. Same house methodology as every other "promote a confirmation tool to a standalone
// entry signal" script written this same day (backtest-donchian-standalone.mts,
// backtest-ichimoku-standalone.mts, backtest-pivot-standalone.mts — all read before writing this;
// this script follows their structure and conventions, extended to a 5-vote sweep over N).
//
// ── VOTE LOGIC: PORTED, NOT REINVENTED ────────────────────────────────────────────────────────
//
// conviction.ts's five vote functions (maVote, ichimokuVote, pivotVote, donchianVote, candleVote)
// are NOT exported — only gradeSetup/formatConviction are. Per the task, each is reimplemented
// here from the SAME underlying primitives conviction.ts itself calls (sma/donchian/candlestick
// pattern functions from indicators.ts, ichimoku/weeklyPivots from levels.ts), byte-for-byte
// faithful to conviction.ts's own logic — verified line-by-line against conviction.ts before
// writing this file. Nothing about the vote conditions, tolerances, or lookback periods was
// altered; the only change is WHERE these functions are called from (every H4 step, both
// directions, unconditionally) instead of once, post-hoc, grading an already-found BOS setup.
//
// ONE ADAPTATION forced by the new calling context: conviction.ts's votes were previously called
// ONCE per (already-detected) setup, so an "insufficient data" vote (sma/ichimoku/donchian/pivot
// returning undefined) was simply excluded from both `score` and `max` (conviction.ts: "max:
// confirmations that could be evaluated"). This script needs a FIXED denominator of 5 (the task's
// "N out of 5") so the sweep values 3/4/5 mean the same thing on every step -- an
// insufficient-data vote here counts as NOT agreeing (conservative: it cannot itself supply one of
// the N confirmations a threshold requires), rather than shrinking the denominator. This never
// happens in practice after the standard 150-candle warmup (sma-85 is the tightest requirement,
// comfortably covered) except for pivotVote in the first partial week of a series, which the
// warmup also clears.
//
// ── SIGNAL DESIGN (task-specified, not invented) ──────────────────────────────────────────────
//
//  - At each H4 step, BOTH directions are scored independently: all 5 votes evaluated for LONG,
//    all 5 re-evaluated for SHORT (a vote is not symmetric in general -- pivotVote in particular
//    can agree with BOTH directions simultaneously if two different pivot levels straddle price
//    within tolerance on each side; MA/Ichimoku/Donchian are effectively mutually exclusive by
//    construction, candlestick patterns very nearly so).
//  - ENTRY TRIGGER: the direction whose vote count is >= N (N in {3,4,5}, swept and reported
//    separately per the task -- no single N is picked as "the" answer here). TIE-BREAK: if both
//    directions independently clear the threshold on the same step (only realistically possible
//    via pivotVote straddling both sides), LONG wins -- the same "LONG checked/wins first"
//    convention continuation.ts's findBreakRetest and bos.ts's detectBos already use for their own
//    both-directions-fire edge cases.
//  - ENTRY PRICE: the signal (just-closed) candle's own close -- the `mid` parameter walkForward
//    already passes to every signal function, same fill convention as bos.ts/continuation.ts/the
//    Donchian and Ichimoku standalone scripts (no next-candle-open assumption).
//  - STOP (task-specified): the most recent H4 fractal swing extreme in the AGAINST direction --
//    findSwingLows(h4Slice) for a LONG's stop, findSwingHighs(h4Slice) for a SHORT's -- plus the
//    task's specified standard 5-pip buffer (continuation.ts's STOP_BUFFER_PIPS convention, not
//    bos.ts's tightened 2-pip figure, which that module's own header notes was swept and confirmed
//    for BOS's OWN swing-wick stop specifically, not assumed to transfer to an unrelated entry
//    type). This is the only genuinely structural level available here: none of the 5 votes name a
//    price level a stop could anchor to (MA/Ichimoku/Donchian are trend/channel reads, pivot is a
//    proximity check, candlestick pattern is a shape) -- the swing extreme is what every OTHER
//    detector in this repo (bos.ts, continuation.ts) already uses as its own structural stop
//    anchor, so this is consistent with the rest of the codebase, not a new invention.
//    findSwingHighs/Lows are called on the FULL h4Slice (not a bounded window), matching
//    bos.ts's/continuation.ts's own convention exactly -- this is a real O(n) cost paid once per
//    step, same as those already-accepted multi-year measurements, not a new performance concern
//    introduced here.
//  - TARGET: measured-move reflection of the swing extreme THROUGH entry (mirroring the distance,
//    per the task's first-offered option) -- target = 2*entry - extremePrice. This is the exact
//    reflection formula bos.ts already uses for its own first target (`2 * level - entrySwing.price`),
//    reused here rather than reinvented, and it needs no second reference leg the way
//    continuation.ts's computeTargets (which measures a DIFFERENT level-to-swing leg) does -- there
//    is no "broken level" in this signal's own construction, only the swing extreme that already
//    anchors the stop, so reflecting that same distance through entry is the more faithful
//    "measured-move from the stop's own extreme" reading, not a mix of two unrelated legs. Single
//    target (no T2) -- same as the Donchian/pivot standalone scripts, for the same reason: nothing
//    in this signal's construction offers a natural second target.
//  - NO LOOKAHEAD: every vote's underlying data (SMA, Ichimoku, Donchian, weekly pivots, candlestick
//    patterns) is computed from h4Slice/h1Slice exactly as walkForward hands them to the signal
//    function at that step -- a trailing prefix ending at the just-closed candle, never anything
//    later. The MA/Ichimoku/Donchian/pivot votes are evaluated over a BOUNDED trailing window
//    (VOTE_WINDOW = 100 candles, see below) purely as a performance optimization -- correctness is
//    unaffected because every vote's own lookback (sma 85, ichimoku 52 via its own internal
//    `candles.length < 52` + `.slice(-period)` reads, donchian 55, weeklyPivots' internal date
//    filter needing at most ~7 days ~ 42 H4 candles) is comfortably inside 100, and the window is
//    always a trailing SUFFIX of h4Slice ending at the identical last candle -- never a different
//    candle, never anything from later in the array. This is the same windowing house style
//    established by backtest-ichimoku-standalone.mts's ICHIMOKU_WINDOW, applied here because
//    (unlike conviction.ts's original single post-hoc call) this script evaluates all four
//    h4-based votes on EVERY step for BOTH directions -- an unbounded `h4.map()`/full-array
//    donchian() call per step would make the walk O(n^2) instead of O(n * VOTE_WINDOW).
//
// ── SESSION HANDLING (task requirement -- 24-hour market, not pinned to one session) ────────────
// Same as every other standalone script this day: the GATED layer evaluates fitness using the FULL
// active-session cycle at the signal's own close time (activeSessions(closeTime), which can return
// several concurrently-active sessions; pairSessionFitness takes the best-of-active verdict).
//
// ── LAYERS (per N, same contract as every other shootout in this repo) ──────────────────────────
//   raw:   signal + withH1Coverage guard only (can the H1 data even resolve the trade). No R:R, no
//          session/Friday filtering -- measures detection quality alone.
//   gated: additionally rejects any setup failing checkRR(entry, stop, [target], direction, pair)
//          (gross AND net-of-spread R:R floors, the same floors validate-setup.ts's live gates
//          enforce), plus rejects when isFridayCutoff(closeTime) or
//          pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID'.
//   SINGLE-TARGET DISCLOSURE (same as the pivot standalone script): checkRR enforces rrT1 >= 1.0
//   AND rrLastTarget >= 2.0. With one target, rrT1 === rrLastTarget, so gated effectively demands
//   >= 2.0R gross (and net-of-spread) on every trade -- a stricter bar than a live multi-target gate.
//
// ── N SWEEP -- 3, 4, 5 (out of 5), reported SEPARATELY, no single N picked as "the" answer ───────
//
// ── FREQUENCY (central to the task -- "boom signal... right pair at the right time") ─────────────
// Computed portfolio-wide across all 11 DEFAULT_PAIRS combined, per N, per layer: trades/month and
// % of weekdays in the measured window with >= 1 signal across the whole portfolio -- same
// methodology as every other standalone script's FREQUENCY section.
//
// ── METHODOLOGY (copied verbatim, house style, from scripts/backtest-multiyear.mts) ─────────────
//   fetchCandlesDeep: OANDA `to`-param pagination past the 5000-candle-per-request cap.
//   H4_COUNT 6000 / H1_COUNT 20000 / PAGE 5000 -> ~3.2 H4 trading years, ~2.3-3 H1 years.
//   withH1Coverage: an H4 step whose close time predates the pair's first H1 candle returns no
//   signal (the engine's exit walk has no real H1 data to resolve it against).
//   h1Lookback: 60 passed to walkForward for live-scanner parity.
//   Candles fetched ONCE per pair (not once per N) -- the three N thresholds and two layers are all
//   evaluated against the same h4/h1 arrays, avoiding 3x redundant network pagination.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-confluence-standalone.mts
//
// (Verify with `npx tsc -b` first -- clean typecheck expected before this runs for several minutes:
// deep pagination x 11 pairs, then 3 thresholds x 2 layers x 11 pairs of walk-forward replay.)
//
// MEASURED RESULT (2026-07-21, ~3.2yr/11 pairs -- see the run's own console output for full
// tables): the GATED layer is 0 trades at every N, on every pair, with no exceptions. Verified this
// is a real geometric property of the stop/target design above, NOT a gating bug (confirmed by
// calling checkRR directly on a synthetic mirror-distance setup: entry 1.2050, stop 1.19950 [extreme
// 1.2000 + 5-pip buffer], target 1.2100 [reflection through entry] -> rr = 0.909, FAILS both the
// rrT1 >= 1.0 and rrLastTarget >= 2.0 floors). The cause is structural, not incidental: stop and
// target are both anchored to the SAME swing extreme (per this task's own spec), so risk =
// |entry-extreme| + buffer while reward = |entry-extreme| -- reward is ALWAYS slightly LESS than
// risk, capping every setup's own R:R just under 1:1, which can never clear this codebase's 2:1
// last-target floor (the same floor validate-setup.ts enforces on every live entry gate in this
// repo). RAW-layer expectancy also moved the WRONG way as N rose: N=3 -0.016R/1381 trades (52.0%
// win), N=4 -0.027R/974 (51.3%), N=5 -0.113R/188 (46.8%) -- more votes agreeing predicted WORSE
// outcomes in this window, not better. See the task's final report for the full verdict.

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { sma, donchian, isBullishEngulfing, isBearishEngulfing, isMorningStar, isEveningStar, isTweezerBottom, isTweezerTop } from '../api/_lib/indicators.js'
import { ichimoku, weeklyPivots } from '../api/_lib/levels.js'
import { findSwingHighs, findSwingLows } from '../api/_lib/swings.js'
import { checkRR } from '../api/_lib/validate-setup.js'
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

// See header NO LOOKAHEAD note: performance-only bound, >= sma(85)'s requirement (the tightest of
// the four h4-based votes) with margin. Always a trailing suffix ending at the same last candle.
const VOTE_WINDOW = 100
// See header PIVOT vote note -- conviction.ts's own PIVOT_TOLERANCE_PIPS, ported verbatim.
const PIVOT_TOLERANCE_PIPS = 15
// See header STOP note -- the task's specified standard 5-pip buffer (continuation.ts's own
// STOP_BUFFER_PIPS convention).
const STOP_BUFFER_PIPS = 5

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// ── Ported vote functions (conviction.ts's exact logic, verified line-by-line against that file
// before writing this) -- see header for the one adaptation (undefined -> "does not agree", to
// keep the denominator fixed at 5). ──────────────────────────────────────────────────────────────

// maVote: SMA 66/85 momentum -- both MAs on the trade side of the last close.
function voteMa(h4Window: OhlcCandle[], direction: Direction): boolean {
  const closes = h4Window.map((c) => c.close)
  const s66 = sma(closes, 66)
  const s85 = sma(closes, 85)
  if (s66 === undefined || s85 === undefined) return false
  const last = closes[closes.length - 1]
  return direction === 'LONG' ? s66 < last && s85 < last : s66 > last && s85 > last
}

// ichimokuVote: price closed above/below the cloud in the trade direction (INSIDE_CLOUD agrees
// with neither, same as conviction.ts's own treatment).
function voteIchimoku(h4Window: OhlcCandle[], direction: Direction): boolean {
  const reading = ichimoku(h4Window)
  if (!reading) return false
  return direction === 'LONG' ? reading.bias === 'BULLISH' : reading.bias === 'BEARISH'
}

// pivotVote: a weekly pivot level sits within PIVOT_TOLERANCE_PIPS on the correct side of entry.
function votePivot(pair: string, h4Window: OhlcCandle[], now: Date, direction: Direction, entry: number): boolean {
  const p = weeklyPivots(h4Window, now)
  if (!p) return false
  const tol = PIVOT_TOLERANCE_PIPS * pipSize(pair)
  const levels = [p.p, p.r1, p.r2, p.r3, p.s1, p.s2, p.s3]
  return direction === 'LONG'
    ? levels.some((l) => l <= entry && entry - l <= tol)
    : levels.some((l) => l >= entry && l - entry <= tol)
}

// donchianVote: last completed close beyond the 55-candle channel computed over the candles BEFORE
// it (excluding itself -- conviction.ts's own convention, ported verbatim).
function voteDonchian(h4Window: OhlcCandle[], direction: Direction): boolean {
  if (h4Window.length < 56) return false
  const channel = donchian(h4Window.slice(0, -1), 55)
  if (!channel) return false
  const last = h4Window[h4Window.length - 1]
  return direction === 'LONG' ? last.close > channel.upper : last.close < channel.lower
}

// candleVote: any of the six documented patterns in the trade direction within the last 3 closed
// H1 candles.
function voteCandle(pair: string, h1Slice: OhlcCandle[], direction: Direction): boolean {
  if (h1Slice.length < 3) return false
  const [c1, c2, c3] = h1Slice.slice(-3)
  const size = pipSize(pair)
  return direction === 'LONG'
    ? isBullishEngulfing(c3, c2) || isMorningStar(c1, c2, c3) || isTweezerBottom(c2, c3, 5, size)
    : isBearishEngulfing(c3, c2) || isEveningStar(c1, c2, c3) || isTweezerTop(c2, c3, 5, size)
}

// A detected setup BEFORE any R:R/session filtering -- see header SIGNAL DESIGN for the
// entry/stop/target reasoning. `votes` is the winning direction's own confirming count, kept for
// per-N provenance (this script sweeps N externally, so votes isn't used to re-derive the
// direction, only carried through for a caller that wants to audit it).
interface Candidate {
  direction: Direction
  entry: number
  stop: number
  target: number
  votes: number
}

// Standalone N-of-5 confluence detector for one votesRequired threshold. Both directions are
// scored independently every step; the first direction (LONG checked first, see header TIE-BREAK)
// whose count clears votesRequired becomes the candidate.
function confluenceCandidate(
  pair: string,
  votesRequired: number,
): (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined {
  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    const h4Window = h4Slice.length > VOTE_WINDOW ? h4Slice.slice(-VOTE_WINDOW) : h4Slice
    const entry = mid

    const scoreFor = (direction: Direction): number => {
      let score = 0
      if (voteMa(h4Window, direction)) score++
      if (voteIchimoku(h4Window, direction)) score++
      if (votePivot(pair, h4Window, closeTime, direction, entry)) score++
      if (voteDonchian(h4Window, direction)) score++
      if (voteCandle(pair, h1Slice, direction)) score++
      return score
    }

    const longScore = scoreFor('LONG')
    const shortScore = scoreFor('SHORT')

    let direction: Direction
    let votes: number
    if (longScore >= votesRequired) {
      direction = 'LONG'
      votes = longScore
    } else if (shortScore >= votesRequired) {
      direction = 'SHORT'
      votes = shortScore
    } else {
      return undefined
    }

    // STOP/TARGET: see header -- most recent H4 fractal swing extreme AGAINST direction, on the
    // FULL h4Slice (not the bounded vote window; matches bos.ts's/continuation.ts's own
    // findSwingHighs/Lows(h4Candles) convention exactly).
    if (direction === 'LONG') {
      const lows = findSwingLows(h4Slice)
      if (lows.length === 0) return undefined
      const extreme = lows[lows.length - 1].price
      const stop = extreme - buffer
      const target = 2 * entry - extreme
      if (!(stop < entry && target > entry)) return undefined // geometry guard
      return { direction, entry, stop, target, votes }
    }
    const highs = findSwingHighs(h4Slice)
    if (highs.length === 0) return undefined
    const extreme = highs[highs.length - 1].price
    const stop = extreme + buffer
    const target = 2 * entry - extreme
    if (!(stop > entry && target < entry)) return undefined // geometry guard
    return { direction, entry, stop, target, votes }
  }
}

function toEngineSignal(
  candidateFn: (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined,
): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    return c ? { direction: c.direction, entry: c.entry, stop: c.stop, target: c.target } : undefined
  }
}

// GATED layer: checkRR's gross+net-of-spread R:R floors, plus session-fitness-not-AVOID and the
// Friday-18:00-UTC cutoff, evaluated at the signal candle's own close time using the FULL 24h
// active-session cycle (task requirement -- 24-hour market, not pinned to one session).
function withGate(
  candidateFn: (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined,
  pair: string,
): (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, [c.target], c.direction, pair)
    if (failures.length > 0) return undefined
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return c
  }
}

// Identical guard to every other multi-year script in this repo -- see backtest-multiyear.mts's
// header for the full mechanism (an H4 step whose close time predates the pair's first H1 candle
// has no real H1 data to resolve its exit against, and would otherwise silently corrupt both the
// trade outcome and the simulation clock).
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Identical pagination helper to every other multi-year script -- OANDA's 5000-candle-per-request
// cap, paginated backward via `to`, de-duped by timestamp (pages have been observed to overlap at
// the boundary candle).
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

const NS = [3, 4, 5] as const
type NVal = (typeof NS)[number]
const LAYERS = ['raw', 'gated'] as const
type LayerVal = (typeof LAYERS)[number]

function comboKey(n: NVal, layer: LayerVal): string {
  return `${n}:${layer}`
}

interface Agg {
  trades: number
  wins: number
  sumR: number
}
const aggregate = new Map<string, Agg>()
for (const n of NS) for (const layer of LAYERS) aggregate.set(comboKey(n, layer), { trades: 0, wins: 0, sumR: 0 })

const perPairRows: string[] = []
const coverageRows: string[] = []
const allTradesByCombo = new Map<string, SimTrade[]>()
for (const n of NS) for (const layer of LAYERS) allTradesByCombo.set(comboKey(n, layer), [])
interface PerPairReport {
  pair: string
  count: number
  wins: number
  winRate: number
  expectancyR: number
  maxDrawdownR: number
}
const perPairReports = new Map<string, PerPairReport[]>()
for (const n of NS) for (const layer of LAYERS) perPairReports.set(comboKey(n, layer), [])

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

  for (const n of NS) {
    const candidateFn = confluenceCandidate(pair, n)
    const signals: Record<LayerVal, SignalFn> = {
      raw: withH1Coverage(toEngineSignal(candidateFn), firstH1Ms),
      gated: withH1Coverage(toEngineSignal(withGate(candidateFn, pair)), firstH1Ms),
    }
    for (const layer of LAYERS) {
      const r = walkForward(pair, h4, h1, { signal: signals[layer], h1Lookback: 60 })
      const key = comboKey(n, layer)
      perPairRows.push(
        `${pair.padEnd(8)} N=${n} ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
          `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
          `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
      )
      const agg = aggregate.get(key)!
      agg.trades += r.count
      agg.wins += r.wins
      agg.sumR += r.avgR * r.count
      allTradesByCombo.get(key)!.push(...r.trades.filter((tr) => tr.status !== 'open'))
      perPairReports.get(key)!.push({ pair, count: r.count, wins: r.wins, winRate: r.winRate, expectancyR: r.expectancyR, maxDrawdownR: r.maxDrawdownR })
    }
  }
}

console.log('=== DATA COVERAGE (verify multi-year before trusting anything below) ===')
console.log(coverageRows.join('\n'))

console.log('\n=== PER-PAIR RESULTS (N-of-5 confluence-vote standalone, all thresholds) ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all 11 pairs, per N, multi-year window) ===')
for (const n of NS) {
  for (const layer of LAYERS) {
    const a = aggregate.get(comboKey(n, layer))!
    const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
    const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
    console.log(`N=${n} ${layer.padEnd(5)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R`)
  }
}

console.log('\n=== FREQUENCY (portfolio-wide, all 11 pairs combined, closed trades only, per N) ===')
console.log(
  `Window: ${new Date(globalWindowStartMs).toISOString().slice(0, 10)} -> ${new Date(globalWindowEndMs).toISOString().slice(0, 10)} ` +
    `(earliest pair's H1-coverage start -> latest pair's last candle date; individual pairs' own coverage varies, see DATA COVERAGE above).`,
)
const windowMonths = (globalWindowEndMs - globalWindowStartMs) / MS_PER_MONTH
const windowWeekdays = weekdaysInWindow(globalWindowStartMs, globalWindowEndMs)
console.log(`Window length: ${windowMonths.toFixed(1)} months, ${windowWeekdays} weekdays.`)

for (const n of NS) {
  for (const layer of LAYERS) {
    const key = comboKey(n, layer)
    const trades = allTradesByCombo
      .get(key)!
      .filter((tr) => tr.entryTime)
      .sort((a, b) => t(a.entryTime) - t(b.entryTime))
    const total = trades.length
    const tradesPerMonth = windowMonths > 0 ? total / windowMonths : NaN
    const distinctDays = new Set(trades.map((tr) => tr.entryTime.slice(0, 10))).size
    const pctOfWeekdays = windowWeekdays > 0 ? (distinctDays / windowWeekdays) * 100 : NaN
    const gapsDays: number[] = []
    for (let i = 1; i < trades.length; i++) gapsDays.push((t(trades[i].entryTime) - t(trades[i - 1].entryTime)) / MS_PER_DAY)
    gapsDays.sort((a, b) => a - b)
    const medianGap = quantile(gapsDays, 0.5)
    const p90Gap = quantile(gapsDays, 0.9)

    console.log(`\n-- N=${n} ${layer.toUpperCase()} --`)
    console.log(`Total closed trades (all 11 pairs combined): ${total}`)
    console.log(`Trades/month, portfolio-wide: ${Number.isFinite(tradesPerMonth) ? tradesPerMonth.toFixed(2) : 'n/a'}`)
    console.log(
      `Distinct UTC calendar days with >=1 signal (any pair): ${distinctDays} (${Number.isFinite(pctOfWeekdays) ? pctOfWeekdays.toFixed(1) : 'n/a'}% of ${windowWeekdays} weekdays in window)`,
    )
    console.log(
      `Gap between consecutive entries (calendar days), portfolio-wide: median ${medianGap !== undefined ? medianGap.toFixed(2) : 'n/a'}, ` +
        `p90 ${p90Gap !== undefined ? p90Gap.toFixed(2) : 'n/a'}`,
    )
  }
}

console.log('\n=== PER-PAIR maxDD (R, own trade sequence) — for reference alongside the summary table above ===')
for (const n of NS) {
  for (const layer of LAYERS) {
    console.log(`-- N=${n} ${layer.toUpperCase()} --`)
    for (const p of perPairReports.get(comboKey(n, layer))!) {
      console.log(`${p.pair.padEnd(8)} trades ${String(p.count).padStart(4)}  winRate ${(p.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${p.expectancyR.toFixed(3).padStart(7)}R  maxDD ${p.maxDrawdownR.toFixed(2).padStart(6)}R`)
    }
  }
}

process.exit(0)
