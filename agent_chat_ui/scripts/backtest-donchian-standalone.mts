// Standalone Donchian-55 breakout measurement (2026-07-21).
//
// THE QUESTION: donchian() (indicators.ts) has only ever been used as ONE confirmation VOTE
// inside conviction.ts's donchianVote (informational only, layered on top of already-detected BOS
// setups — never gates a decision on its own). Nobody has measured what the channel does when it
// IS the entry signal, on its own, the way BOS/break-retest/harmonic/PRZ were each measured before
// any of them got a verdict. This script closes that gap: same engine (walkForward), same
// multi-year window, same layered raw/gated methodology as every other entry-type shootout in this
// repo (backtest-multiyear.mts, backtest-multiyear-all.mts, backtest-audit.mts — all read before
// writing this).
//
// SIGNAL DESIGN (own design — Donchian has no scanner/gate precedent to copy, only the
// confirmation-vote read in conviction.ts's donchianVote and the doc rule in
// agents/forex-trader/context/03_ADVANCED_TECHNIQUES.md §2):
//
//  - ENTRY TRIGGER: doc's own rule, verbatim — "Price closes above upper channel = Buy / cover
//    shorts"; "Price closes below lower channel = Sell short / exit longs" — and "Do not enter on
//    the touch — wait for the close confirmation." The channel itself is computed over the 55
//    candles STRICTLY BEFORE the decision candle (donchian(h4Slice.slice(0, -1), 55)), matching
//    donchianVote's own convention exactly (conviction.ts: "computed over the candles BEFORE it,
//    excluding itself, so the close is measured against the prior range, not a range it already
//    stretched") — this is the no-lookahead guard the task requires, and it is not a new
//    invention, it is the existing convention this repo already uses for the vote, just promoted
//    to drive entry/stop/target instead of a yes/no confirmation.
//
//  - STOP: 5-pip-beyond-extreme, this repo's default convention where no pair-specific sweep has
//    been run yet (continuation.ts's STOP_BUFFER_PIPS = 5, "untested by [the bos.ts] sweep" per
//    that file's own comment; bos.ts's 2-pip figure is a MEASURED optimum for BOS specifically, not
//    a general default). Applied to the breakout candle's OWN opposite wick, not the channel's
//    lower/upper line — the breakout candle's low (LONG) / high (SHORT) is the closest real
//    invalidation point: if price re-enters and takes out the very candle that produced the
//    breakout, the breakout has failed. Using the channel's middle line instead was considered (the
//    task offers it as an alternative) and rejected: the middle line can sit hundreds of pips from
//    entry on a wide 55-candle channel, producing a stop so loose the position would rarely be
//    stopped out cleanly and R would be dominated by noise rather than by the breakout's own
//    validity.
//
//  - TARGET: measured-move projection — the channel's own width (upper - lower, over the same
//    pre-breakout window) projected from the breakout close. This is the standard Donchian/turtle
//    convention (project the range you just broke out of) and is explicitly suggested by the task
//    brief and consistent with the doc's own framing ("Clean breakouts yield 100-300 pip moves");
//    it is a single point target since Donchian has no natural multi-target structure the way a
//    fib/harmonic pattern does.
//
//  - NO LOOKAHEAD: exactly one target, one stop, both derived from data available at the close of
//    the signal candle itself (its own OHLC) or from the pre-candle channel. Nothing later is read.
//
// SESSION HANDLING (task requirement — do NOT pin to one session, this is a 24-hour market): unlike
// backtest.ts's own defaultSignal (which pins session fitness to 'BEST'/['london'] purely to keep
// the confluence-scanner-quality measurement uncontaminated by session filtering), this script
// evaluates session fitness using the FULL active-session cycle at the signal's own close time —
// activeSessions(closeTime) can return multiple concurrently-active sessions (e.g. London+NY+
// Overlap 13:00-16:00 UTC), and pairSessionFitness takes the best-of-active verdict across all of
// them, exactly as sessionFavoredPairs()/the live scanner do. This is the RAW layer's universe (no
// session filtering at all — detection only) vs the GATED layer (drops AVOID-fitness signals and
// the Friday-18:00-UTC cutoff window), so a reader can see how much of any edge depends on session
// awareness rather than assume it.
//
// LAYERS (same contract as backtest-multiyear-all.mts):
//   raw:   signal + withH1Coverage guard only (can the H1 data even resolve the trade). No R:R, no
//          session/Friday filtering — measures detection quality alone.
//   gated: additionally rejects any setup failing checkRR(entry, stop, [target], direction, pair)
//          (same gross+net-of-spread R:R floors validate-setup.ts's live gates enforce — T1 >= 1.0R
//          gross AND net, since a single-target signal binds "last target" and "T1" on the same
//          check), and rejects when isFridayCutoff(closeTime) or
//          pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID'.
//
// FREQUENCY (the other half of the question — "can this produce something close to daily
// activity"): computed portfolio-wide across all 11 DEFAULT_PAIRS combined, both layers — trades/
// month and % of weekdays in the measured window with >= 1 signal across the whole portfolio, same
// methodology as backtest-multiyear-all.mts's FREQUENCY section.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-donchian-standalone.mts
//
// (Verify with `npx tsc -b` first — clean typecheck expected before this runs for several minutes:
// deep pagination x 11 pairs x 2 timeframes.)

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { donchian } from '../api/_lib/indicators.js'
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

const DONCHIAN_PERIOD = 55
// See header STOP comment: this repo's untested/default buffer (continuation.ts's own value),
// applied to the breakout candle's own opposite wick, not the channel line.
const STOP_BUFFER_PIPS = 5

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical guard to backtest-multiyear.mts / backtest-multiyear-all.mts / backtest-audit.mts --
// see backtest-multiyear.mts's header for the full mechanism this fixes (an H4 step whose close
// time predates the pair's first H1 candle has no real H1 data to resolve its exit against, and
// would otherwise silently corrupt both the trade outcome and the simulation clock).
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Identical pagination helper to backtest-multiyear.mts / backtest-multiyear-all.mts /
// backtest-audit.mts -- OANDA's 5000-candle-per-request cap, paginated backward via `to`, de-duped
// by timestamp (pages have been observed to overlap at the boundary candle).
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

// Standalone Donchian-55 breakout detector. No lookahead: the channel is computed over
// h4Slice.slice(0, -1) (everything strictly before the decision candle), matching donchianVote's
// own convention verbatim -- only promoted here from a confirmation vote to the entry driver.
function donchianCandidate(pair: string): (h4Slice: OhlcCandle[]) => Candidate | undefined {
  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  return (h4Slice) => {
    if (h4Slice.length < DONCHIAN_PERIOD + 1) return undefined
    const channel = donchian(h4Slice.slice(0, -1), DONCHIAN_PERIOD)
    if (!channel) return undefined
    const width = channel.upper - channel.lower
    if (width <= 0) return undefined // degenerate/flat channel -- nothing to project a target from
    const last = h4Slice[h4Slice.length - 1]

    if (last.close > channel.upper) {
      const entry = last.close
      const stop = last.low - buffer
      const target = entry + width
      if (!(stop < entry && target > entry)) return undefined // geometry guard
      return { direction: 'LONG', entry, stop, target }
    }
    if (last.close < channel.lower) {
      const entry = last.close
      const stop = last.high + buffer
      const target = entry - width
      if (!(stop > entry && target < entry)) return undefined // geometry guard
      return { direction: 'SHORT', entry, stop, target }
    }
    return undefined
  }
}

function toEngineSignal(candidateFn: (h4Slice: OhlcCandle[]) => Candidate | undefined): SignalFn {
  return (h4Slice) => {
    const c = candidateFn(h4Slice)
    return c ? { direction: c.direction, entry: c.entry, stop: c.stop, target: c.target } : undefined
  }
}

// GATED layer: checkRR's gross+net-of-spread R:R floors (same floors validate-setup.ts's live
// gates enforce), plus session-fitness-not-AVOID and the Friday-18:00-UTC cutoff, evaluated at the
// signal candle's own close time using the FULL 24h active-session cycle (task requirement -- this
// is a 24-hour market, not pinned to one session).
function withGate(candidateFn: (h4Slice: OhlcCandle[]) => Candidate | undefined, pair: string): (h4Slice: OhlcCandle[]) => Candidate | undefined {
  return (h4Slice) => {
    const c = candidateFn(h4Slice)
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

  const candidateFn = donchianCandidate(pair)
  const signals: Record<(typeof LAYERS)[number], SignalFn> = {
    raw: withH1Coverage(toEngineSignal(candidateFn), firstH1Ms),
    gated: withH1Coverage(toEngineSignal(withGate(candidateFn, pair)), firstH1Ms),
  }

  for (const layer of LAYERS) {
    const r = walkForward(pair, h4, h1, { signal: signals[layer], h1Lookback: 60 })
    perPairRows.push(
      `${pair.padEnd(8)} donchian55 ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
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
console.log('\n=== PER-PAIR RESULTS (donchian-55 breakout, standalone) ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all 11 pairs, donchian-55 standalone, multi-year window) ===')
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
