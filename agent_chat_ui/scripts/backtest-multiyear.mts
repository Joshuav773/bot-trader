// Multi-year validation (2026-07-18): every measurement documented so far (CLAUDE.md, docs/
// CHANGELOG_REVIEW_2026-07-15_to_17.md) covers only ~1 trading year of H4/H1 candles — a single
// market regime, flagged there as the #1 open item ("Multi-year train/validate split ... required
// before trusting any further tuning"). fetchCandles() already supports OANDA's `to` param, so
// this script paginates backward past the 5000-candle-per-request cap to assemble several years
// of H4/H1 history, then re-runs the SAME walkForward engine used everywhere else in this repo —
// no new methodology, just a longer window, so the result is directly comparable to the ~1-year
// numbers already published.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-multiyear.mts
//
// H4_COUNT 6000 / H1_COUNT 20000 -> roughly 2.5-3 trading years on each timeframe (paginated in
// 5000-candle chunks, since that's OANDA's hard per-request cap — see fetchCandles' own count
// branch in oanda.ts). Only tests the two entry types actually enabled/gate-able in the live
// scanner (BOS, break-retest) — this script exists to stress-test claims already on the landing
// page, not to re-litigate entry types already measured-and-rejected (reversal, PRZ).
//
// 2026-07-18 CORRECTIONS (a same-day audit of this script's first draft found both of these —
// results from this version are NOT directly comparable to that earlier same-day run):
//
// 1. H1-coverage guard. Unlike scripts/backtest.mts (H4 and H1 windows are close in length, so its
//    droppedBeforeH1Window trim after the fact is enough), this script's H4 window (~4 years) runs
//    ~8 months longer than its H1 window (~3.2 years) — H4 starts ~2022-09, H1 starts ~2023-05. The
//    engine's exit walk resolves every trade against `h1.filter(t > closeTime)`, so a trade entered
//    in that H4-only span was being walked against H1 candles from MONTHS after entry — bogus
//    exits — and each bogus resolution also fast-forwarded the simulation clock past however much
//    time the (fabricated) trade "lasted," silently swallowing chunks of the walk. Trimming
//    afterward (backtest.mts's approach) doesn't fix this here because the fast-forward already
//    happened during the walk, not just in the reported stats. Fixed by wrapping every signal
//    function in withH1Coverage below: any H4 step whose close time predates the pair's first H1
//    candle now returns undefined (no signal), so the walk never enters a trade it can't correctly
//    resolve. The excluded H4-only span length (in months) is printed per pair in the coverage
//    section so the exclusion stays visible rather than silently shrinking the sample.
// 2. Live-parity H1 window. walkForward's H1 lookback defaulted to 10 candles (the historical
//    baseline every prior measurement in this repo used); the live scanner fetches 60. A 10-candle
//    window can miss a failed-break invalidation the live break-retest detector would have seen,
//    letting the backtest take trades the live system would refuse. Both signal legs below now pass
//    `h1Lookback: 60` for parity (inert for BOS, which is H4-only, but passed uniformly).

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { findBreakRetest } from '../api/_lib/continuation.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // average month length -- display only, not a boundary

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// H1-coverage guard (2026-07-18, see header). Wraps a signal function so it never fires for an H4
// step whose close time predates the pair's first available H1 candle -- the exit walk in
// walkForward has no real H1 data to resolve such a trade against, and would otherwise resolve it
// against H1 candles from months later, corrupting both the trade's outcome and the simulation
// clock (see header comment for the full mechanism).
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Paginates backward past OANDA's 5000-candle-per-request cap. Page 1 gets the most recent
// `count` candles (fetchCandles' existing count-only branch); each subsequent page asks for the
// `count` candles ending at the previous page's earliest timestamp, via `to`. OANDA's `to` bound
// has been observed inclusive at the boundary candle in this codebase's usage elsewhere, so pages
// are merged through a time-keyed map (de-dupes any boundary overlap) rather than assumed disjoint.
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

function bosSignal(pair: string): SignalFn {
  return (h4Slice) => {
    const setup = findBosSetup(pair, h4Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0] }
  }
}

function breakRetestSignal(pair: string): SignalFn {
  return (h4Slice, h1Slice) => {
    const setup = findBreakRetest(pair, h4Slice, h1Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0] }
  }
}

const rows: string[] = []
const aggregate: Record<string, { trades: number; wins: number; sumR: number }> = {}
const coverage: string[] = []

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([
      fetchCandlesDeep(pair, 'H4', H4_COUNT),
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
    ])
  } catch (err) {
    rows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  const firstH1Ms = h1[0] ? t(h1[0].time) : undefined
  const h4OnlySpanMonths =
    firstH1Ms !== undefined && h4[0] ? Math.max(0, (firstH1Ms - t(h4[0].time)) / MS_PER_MONTH) : 0
  coverage.push(
    `${pair.padEnd(8)} H4 ${h4.length} candles (${h4[0]?.time?.slice(0, 10)} -> ${h4[h4.length - 1]?.time?.slice(0, 10)})  ` +
      `H1 ${h1.length} candles (${h1[0]?.time?.slice(0, 10)} -> ${h1[h1.length - 1]?.time?.slice(0, 10)})  ` +
      `H4-only span excluded from signals: ${h4OnlySpanMonths.toFixed(1)} months`,
  )
  // firstH1Ms undefined (no H1 data at all) -> guard excludes every step, matching the FETCH FAILED
  // treatment elsewhere: no H1 coverage means no trade can ever be resolved correctly.
  const coverageFloor = firstH1Ms ?? Infinity
  const signals: Record<string, SignalFn> = {
    bos: withH1Coverage(bosSignal(pair), coverageFloor),
    break_retest: withH1Coverage(breakRetestSignal(pair), coverageFloor),
  }
  for (const [name, signal] of Object.entries(signals)) {
    const r = walkForward(pair, h4, h1, { signal, h1Lookback: 60 })
    rows.push(
      `${pair.padEnd(8)} ${name.padEnd(13)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
        `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
        `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
    )
    const agg = (aggregate[name] ??= { trades: 0, wins: 0, sumR: 0 })
    agg.trades += r.count
    agg.wins += r.wins
    agg.sumR += r.avgR * r.count
  }
}

console.log('=== DATA COVERAGE (verify this is actually multi-year before trusting anything below) ===')
console.log(coverage.join('\n'))
console.log('\n=== PER-PAIR RESULTS ===')
console.log(rows.join('\n'))
console.log('\n=== AGGREGATE (all pairs, multi-year window) ===')
for (const [name, a] of Object.entries(aggregate)) {
  const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
  console.log(`${name.padEnd(13)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R`)
}
console.log('\n~1-year baseline for comparison (2026-07-17/18, cost-corrected): bos +0.219R/160 trades 66% win rate; break_retest -0.022R/177 trades.')
process.exit(0)
