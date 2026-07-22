// Standalone Ichimoku Kinko Hyo measurement (2026-07-21).
//
// THE QUESTION: ichimoku() (levels.ts) has only ever been used as ONE confirmation VOTE inside
// conviction.ts's ichimokuVote (informational only, layered on top of an already-detected BOS
// setup — never gates a decision on its own, see conviction.ts's ichimokuVote / the `agrees`
// boolean it returns). Nobody has measured what the cloud does when it IS the entry signal, on its
// own, the way BOS/break-retest/harmonic/PRZ/Donchian were each measured before any of them got a
// verdict. This script closes that gap: same engine (walkForward), same multi-year window, same
// layered raw/gated methodology as every other entry-type shootout in this repo
// (backtest-multiyear.mts, backtest-multiyear-all.mts, backtest-audit.mts,
// backtest-donchian-standalone.mts — all read before writing this; this file follows
// backtest-donchian-standalone.mts's structure most closely since it is the same kind of task,
// "promote an existing confirmation-only indicator to a standalone entry signal, then measure it
// honestly").
//
// SIGNAL DESIGN (own design — the doc gives a two-part entry rule but no stop/target beyond "ride
// the trend"; agents/forex-trader/context/advanced-spanish/ichimoku-kinko-hyo.md and
// 03_ADVANCED_TECHNIQUES.md §1 read before writing this):
//
//  - ENTRY TRIGGER, the doc's own two-part rule, BOTH required ("Do not enter until both
//    confirmations are in place"):
//      Confirmation 1 — price CLOSES outside the cloud ("Never place a trade immediately after
//      price exits the cloud; wait for the close" — satisfied for free here since walkForward only
//      ever hands the signal fn fully-closed H4 candles; ichimoku()'s own `bias` field IS this
//      read: BULLISH = closed above cloudTop, BEARISH = closed below cloudBottom).
//      Confirmation 2 — the conversion (Tenkan) and base (Kijun) lines cross in the matching
//      direction, "on this candle or very recently" (this script's own operationalization of the
//      task's phrasing, using ichimoku()'s `conversionAboveBase` boolean transitioning). NOTE ON
//      THE DOC'S WORDING: the doc's own prose is internally inverted — it labels "blue baseline
//      crosses above red conversion line" as the BULLISH cross, which is backwards from every
//      standard Ichimoku reference (the textbook bullish TK cross is the FAST line, Tenkan/
//      conversion, crossing above the SLOW line, Kijun/base — exactly mirroring a fast-MA-over-
//      slow-MA bullish crossover) and, more importantly, backwards from internal consistency with
//      the doc's OWN Confirmation 1: pairing the doc's literal "baseline above conversion" reading
//      with a BULLISH price-above-cloud bias would have the two confirmations disagree on every
//      single genuine trend (a fast line lagging the slow line during a strong up-move is not
//      normally how a momentum cross reads as "confirming" bullish). This script uses the standard,
//      internally-consistent reading instead: BULLISH requires `conversionAboveBase` to transition
//      false -> true (conversion crosses above base); BEARISH requires true -> false. This is also
//      exactly the reading the task's own brief pointed at ("check conversionAboveBase
//      transitioning"). Documented here rather than silently resolved so the doc's own wording
//      issue stays visible to whoever revisits this.
//    "Very recently" = within the last ICHIMOKU_CROSS_LOOKBACK (3) completed H4 candles — this
//    repo's existing freshness convention for a live-entry trigger (bos.ts's
//    ENTRY_FRESHNESS_WINDOW, continuation.ts's FRESHNESS_WINDOW, both 3), not a new number invented
//    for this script. A cross older than that is a trend that's already been running, not the
//    doc's "begin looking for [entry] on the next candle" discrete event.
//
//  - STOP: the doc's own baseline framing — "The blue baseline (Kijoon) also functions as a
//    standalone dynamic support and resistance reference... watch for price to bounce off or
//    reject the baseline." A stop just beyond the CURRENT base (Kijun) line, with the task's
//    specified "standard 5-pip buffer convention" (continuation.ts's STOP_BUFFER_PIPS = 5, this
//    repo's untested/default buffer where no pair-specific sweep exists — bos.ts's 2-pip figure is
//    a MEASURED optimum specific to a swing-wick stop, not assumed to transfer to a slower,
//    trend-following Kijun-line stop). Geometry-guarded: if the base line has already been left so
//    far behind that it sits on the WRONG side of entry (can happen when price ran hard before this
//    exact candle), the setup is discarded rather than reported broken — same convention as
//    bos.ts/continuation.ts/the Donchian script's own guards.
//
//  - TARGET: the doc gives no natural forward level for Ichimoku beyond "ride the trend" — no
//    measured leg the way a broken structure level (bos.ts, continuation.ts) or a channel width
//    (the Donchian script) provides. Per the task's own second suggested option, this uses a fixed
//    multiple of the entry-to-stop risk distance: ICHIMOKU_TARGET_R = 2.5R. Picked deliberately
//    ABOVE (not exactly on) validate-setup.ts's RR_LAST_TARGET_MIN (2.0) floor boundary to avoid a
//    result that lives or dies on floating-point rounding at exactly the gate threshold, and above
//    1R to reflect the doc's own "ride the trend"/momentum framing (a pure mean-reversion 1:1 would
//    contradict a trend-continuation tool). A cloud-thickness measured-move (project the cloud's
//    own spanA/spanB width from entry) was considered and rejected: cloud thickness reflects
//    trailing volatility over three DIFFERENT lookback periods (8/21/52), not a leg this specific
//    trade broke or is measured against, so tying the target to it would be inventing a second
//    unstated doc rule on top of the first. A fixed R-multiple is the more honest "we don't have a
//    real target rule, here is a transparent placeholder" choice, and it keeps the result trivially
//    auditable (expectancy = winRate * 2.5 - (1 - winRate), before spread).
//
//  - NO LOOKAHEAD: `ichimoku()` is called only on trailing windows ending at or before the
//    decision candle (the current step or an earlier one, for the cross-freshness check) — never a
//    window including any later candle. See ichimokuAt() below.
//
// SESSION HANDLING (task requirement — do NOT pin to one session, this is a 24-hour market): same
// as backtest-donchian-standalone.mts — the GATED layer evaluates fitness using the FULL
// active-session cycle at the signal's own close time (activeSessions(closeTime), which can return
// several concurrently-active sessions, e.g. London+NY+Overlap 13:00-16:00 UTC; pairSessionFitness
// takes the best-of-active verdict), never pinned to a single session.
//
// LAYERS (same contract as every other shootout in this repo):
//   raw:   signal + withH1Coverage guard only (can the H1 data even resolve the trade). No R:R, no
//          session/Friday filtering — measures detection quality alone.
//   gated: additionally rejects any setup failing checkRR(entry, stop, [target], direction, pair)
//          (gross AND net-of-spread R:R floors, same ones validate-setup.ts's live gates enforce),
//          plus rejects when isFridayCutoff(closeTime) or
//          pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID'.
//
// FREQUENCY: computed portfolio-wide across all 11 DEFAULT_PAIRS combined, both layers — trades/
// month and % of weekdays in the measured window with >= 1 signal across the whole portfolio, same
// methodology as backtest-multiyear-all.mts / backtest-donchian-standalone.mts's FREQUENCY section.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-ichimoku-standalone.mts
//
// (Verify with `npx tsc -b` first — clean typecheck expected before this runs for several minutes:
// deep pagination x 11 pairs x 2 timeframes x 2 layers.)

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { ichimoku, type IchimokuReading } from '../api/_lib/levels.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { pipSize, type Direction } from '../api/_lib/trade-math.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // average month length -- display only
const MS_PER_DAY = 24 * 60 * 60 * 1000

// ichimoku() (levels.ts) internally reads only the trailing ICHIMOKU_SPAN_B_PERIOD (52) candles
// of whatever array it's given (via midpointOfRange's own `.slice(-period)`), so any window >= 52
// ending at the same candle produces an identical reading to passing the full prefix. 60 is a small
// buffer above 52, not a second period choice. This keeps every ichimokuAt() call O(60) regardless
// of how many candles have accumulated in the walk-forward replay.
const ICHIMOKU_WINDOW = 60
// See header CONFIRMATION 2 comment: this repo's existing freshness convention (bos.ts's
// ENTRY_FRESHNESS_WINDOW, continuation.ts's FRESHNESS_WINDOW), not a new number.
const ICHIMOKU_CROSS_LOOKBACK = 3
// See header STOP comment: the task's specified "standard 5-pip buffer", matching
// continuation.ts's STOP_BUFFER_PIPS.
const STOP_BUFFER_PIPS = 5
// See header TARGET comment.
const ICHIMOKU_TARGET_R = 2.5

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical guard to backtest-multiyear.mts / backtest-multiyear-all.mts / backtest-audit.mts /
// backtest-donchian-standalone.mts -- see backtest-multiyear.mts's header for the full mechanism
// this fixes (an H4 step whose close time predates the pair's first H1 candle has no real H1 data
// to resolve its exit against, and would otherwise silently corrupt both the trade outcome and the
// simulation clock).
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Identical pagination helper to backtest-multiyear.mts / backtest-multiyear-all.mts /
// backtest-audit.mts / backtest-donchian-standalone.mts -- OANDA's 5000-candle-per-request cap,
// paginated backward via `to`, de-duped by timestamp (pages have been observed to overlap at the
// boundary candle).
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

// A detected setup BEFORE any R:R/session filtering -- see header SIGNAL DESIGN for the
// entry/stop/target reasoning.
interface Candidate {
  direction: Direction
  entry: number
  stop: number
  target: number
}

// ichimoku() reading for the window ending `offsetFromEnd` candles before the LAST candle of
// h4Slice (0 = the current/last candle itself, 1 = one candle back, etc). Always a small
// (<= ICHIMOKU_WINDOW) tail slice of h4Slice, never a window including anything after the target
// candle -- this is the no-lookahead guard for the cross-freshness check below, which otherwise
// would need to look "backward in time" without ever peeking forward.
function ichimokuAt(h4Slice: OhlcCandle[], offsetFromEnd: number): IchimokuReading | undefined {
  const end = h4Slice.length - offsetFromEnd
  const start = Math.max(0, end - ICHIMOKU_WINDOW)
  if (end <= 0) return undefined
  return ichimoku(h4Slice.slice(start, end))
}

// Confirmation 1 (bias) + Confirmation 2 (fresh TK cross in the matching direction) -- see header
// SIGNAL DESIGN. Returns the current base (Kijun) reading alongside direction so the caller can
// build the stop without a second ichimoku() call.
function detectIchimokuSignal(h4Slice: OhlcCandle[]): { direction: Direction; base: number } | undefined {
  const cur = ichimokuAt(h4Slice, 0)
  if (!cur || cur.bias === 'INSIDE_CLOUD') return undefined // Confirmation 1 not met
  const direction: Direction = cur.bias === 'BULLISH' ? 'LONG' : 'SHORT'
  const wantsConversionAboveBase = direction === 'LONG'
  if (cur.conversionAboveBase !== wantsConversionAboveBase) return undefined // Confirmation 2's current state doesn't (yet) agree with Confirmation 1

  // Freshness: the TK state must have FLIPPED into agreement within the last
  // ICHIMOKU_CROSS_LOOKBACK candles, not just have been sitting there indefinitely (see header).
  for (let offset = 1; offset <= ICHIMOKU_CROSS_LOOKBACK; offset++) {
    const prior = ichimokuAt(h4Slice, offset)
    if (!prior) return undefined // not enough history yet to check freshness -- no signal
    if (prior.conversionAboveBase !== wantsConversionAboveBase) {
      return { direction, base: cur.base } // found the crossing candle within the lookback window
    }
  }
  return undefined // TK lines have already agreed with bias for longer than the lookback -- stale, not a fresh cross
}

// Standalone Ichimoku candidate: detection + entry/stop/target geometry, no R:R/session filtering.
function ichimokuCandidate(pair: string): (h4Slice: OhlcCandle[], mid: number) => Candidate | undefined {
  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  return (h4Slice, mid) => {
    const sig = detectIchimokuSignal(h4Slice)
    if (!sig) return undefined
    const { direction, base } = sig
    const entry = mid // the signal candle's own close -- same "confirming candle's own close" fill convention as bos.ts/continuation.ts/the Donchian script, no next-candle-open assumption
    const stop = direction === 'LONG' ? base - buffer : base + buffer
    const riskDistance = direction === 'LONG' ? entry - stop : stop - entry
    if (riskDistance <= 0) return undefined // geometry guard: base line sits on the wrong side of entry
    const target = direction === 'LONG' ? entry + ICHIMOKU_TARGET_R * riskDistance : entry - ICHIMOKU_TARGET_R * riskDistance
    return { direction, entry, stop, target }
  }
}

function toEngineSignal(candidateFn: (h4Slice: OhlcCandle[], mid: number) => Candidate | undefined): SignalFn {
  return (h4Slice, _h1Slice, mid) => {
    const c = candidateFn(h4Slice, mid)
    return c ? { direction: c.direction, entry: c.entry, stop: c.stop, target: c.target } : undefined
  }
}

// GATED layer: checkRR's gross+net-of-spread R:R floors (same floors validate-setup.ts's live
// gates enforce), plus session-fitness-not-AVOID and the Friday-18:00-UTC cutoff, evaluated at the
// signal candle's own close time using the FULL 24h active-session cycle (task requirement -- this
// is a 24-hour market, not pinned to one session).
function withGate(
  candidateFn: (h4Slice: OhlcCandle[], mid: number) => Candidate | undefined,
  pair: string,
): (h4Slice: OhlcCandle[], mid: number) => Candidate | undefined {
  return (h4Slice, mid) => {
    const c = candidateFn(h4Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, [c.target], c.direction, pair)
    if (failures.length > 0) return undefined
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return c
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

const LAYERS = ['raw', 'gated'] as const
interface Agg { trades: number; wins: number; sumR: number }
const aggregate: Record<(typeof LAYERS)[number], Agg> = {
  raw: { trades: 0, wins: 0, sumR: 0 },
  gated: { trades: 0, wins: 0, sumR: 0 },
}
const perPairRows: string[] = []
const coverageRows: string[] = []
const allTradesByLayer: Record<(typeof LAYERS)[number], SimTrade[]> = { raw: [], gated: [] }
// Per-pair maxDD needs the pair's own trade sequence -- tracked separately from the flat
// allTradesByLayer union (which is only used for portfolio-wide frequency stats).
const perPairReports: Record<(typeof LAYERS)[number], { pair: string; count: number; wins: number; winRate: number; expectancyR: number; maxDrawdownR: number }[]> = { raw: [], gated: [] }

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

  const candidateFn = ichimokuCandidate(pair)
  const signals: Record<(typeof LAYERS)[number], SignalFn> = {
    raw: withH1Coverage(toEngineSignal(candidateFn), firstH1Ms),
    gated: withH1Coverage(toEngineSignal(withGate(candidateFn, pair)), firstH1Ms),
  }

  for (const layer of LAYERS) {
    const r = walkForward(pair, h4, h1, { signal: signals[layer], h1Lookback: 60 })
    perPairRows.push(
      `${pair.padEnd(8)} ichimoku ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
        `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
        `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
    )
    aggregate[layer].trades += r.count
    aggregate[layer].wins += r.wins
    aggregate[layer].sumR += r.avgR * r.count
    allTradesByLayer[layer].push(...r.trades.filter((tr) => tr.status !== 'open'))
    perPairReports[layer].push({ pair, count: r.count, wins: r.wins, winRate: r.winRate, expectancyR: r.expectancyR, maxDrawdownR: r.maxDrawdownR })
  }
}

console.log('=== DATA COVERAGE (verify multi-year before trusting anything below) ===')
console.log(coverageRows.join('\n'))
console.log('\n=== PER-PAIR RESULTS (Ichimoku standalone: cloud-exit close + fresh TK cross) ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all 11 pairs, Ichimoku standalone, multi-year window) ===')
for (const layer of LAYERS) {
  const a = aggregate[layer]
  const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
  console.log(`${layer.padEnd(5)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R`)
}

console.log('\n=== FREQUENCY (portfolio-wide, all 11 pairs combined, closed trades only) ===')
console.log(
  `Window: ${new Date(globalWindowStartMs).toISOString().slice(0, 10)} -> ${new Date(globalWindowEndMs).toISOString().slice(0, 10)} ` +
    `(earliest pair's H1-coverage start -> latest pair's last candle date; individual pairs' own coverage varies, see DATA COVERAGE above).`,
)
const windowMonths = (globalWindowEndMs - globalWindowStartMs) / MS_PER_MONTH
const windowWeekdays = weekdaysInWindow(globalWindowStartMs, globalWindowEndMs)
console.log(`Window length: ${windowMonths.toFixed(1)} months, ${windowWeekdays} weekdays.`)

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

console.log('\n=== PER-PAIR maxDD (R, own trade sequence) — for reference alongside the summary table above ===')
for (const layer of LAYERS) {
  console.log(`-- ${layer.toUpperCase()} --`)
  for (const p of perPairReports[layer]) {
    console.log(`${p.pair.padEnd(8)} trades ${String(p.count).padStart(4)}  winRate ${(p.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${p.expectancyR.toFixed(3).padStart(7)}R  maxDD ${p.maxDrawdownR.toFixed(2).padStart(6)}R`)
  }
}

process.exit(0)
