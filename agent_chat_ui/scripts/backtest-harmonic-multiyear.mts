// Harmonic XABCD D-completion — dedicated multi-year re-check (2026-07-21).
//
// CONTEXT: Round 4 (2026-07-18, CLAUDE.md) reported "harmonic D +0.400R/95 gated" as "the
// promotion candidate ... decision not yet taken." That number is NOT a fresh measurement here —
// it came out of scripts/backtest-multiyear-all.mts's `harmonicCandidate` (still present,
// unmodified, in that file today), which already runs the FULL ~3.2yr multi-year window (H4_COUNT
// 6000 / H1_COUNT 20000) and already has an H1 confirmation rule inlined (wick-or-engulfing, no
// level check). This task's brief describes that +0.400R/95 as a "~1yr" measurement -- verified
// against the actual CLAUDE.md text and the actual script, that premise is WRONG: it is the
// multi-year number, not a 1-year one. This is called out at the top rather than silently
// "corrected" into the brief's framing -- see the FINAL REPORT this script's runs feed into.
//
// WHAT THIS SCRIPT DOES DIFFERENTLY (per this task's explicit instructions, not a rewrite of the
// existing harness):
//   1. Lives as its own standalone script (does not touch backtest-multiyear-all.mts or any
//      api/_lib file).
//   2. H1 confirmation is built by REUSING continuation.ts's exported `checkConfirmation` (the
//      break-retest gate's own wick-or-engulfing check) rather than reinventing the wick/body
//      arithmetic inline -- `checkConfirmation(candle, priorCandle, level, direction)` needs a
//      `level` the candle must close beyond; the natural analogue for a D-completion is the
//      pattern's own `dLevel` (the projected completion price), so a passing confirmation candle
//      must close on the post-completion side of dLevel in the trade direction -- not just be a
//      bullish/bearish candle of the right wick/engulf shape anywhere in the zone (which is all
//      the existing inline check in backtest-multiyear-all.mts requires). This is a real,
//      documented divergence from that script's own harmonicCandidate and is the most likely
//      source of any gap between this script's reproduction and the published +0.400R/95 -- see
//      the per-run report for whether that gap actually shows up.
//   3. Supports both a quick ~1yr sanity window (H4_COUNT 1500 / H1_COUNT 5000, `--quick`) and the
//      full ~3.2yr multi-year window (H4_COUNT 6000 / H1_COUNT 20000, default) from one script.
//
// METHODOLOGY copied verbatim from this repo's own multi-year scripts (backtest-multiyear.mts /
// backtest-multiyear-all.mts): fetchCandlesDeep's `to`-param pagination past OANDA's 5000-candle
// cap, the H1-coverage guard (no signal for an H4 step whose close predates the pair's first H1
// candle -- prevents resolving a trade against H1 data from months later), and withSessionGate
// (Friday-cutoff + session-fitness-AVOID rejection at step close time, same as every other L3-style
// gated layer in this repo). h1Lookback: 60 passed uniformly to walkForward for live-scanner parity
// (inert here -- this detector only ever reads the last 2 H1 candles -- but kept for the same
// "pass uniformly" reason backtest-multiyear-all.mts gives).
//
// LIVE_H4_WINDOW = 150: findXabcdPatterns re-derives swing structure from its ENTIRE input array
// (same O(n^2)-at-full-history risk backtest-multiyear-all.mts's own header documents for every
// scan-based detector) -- slicing to the live scanner's own H4 fetch depth (confluence.ts / bos.ts
// convention) keeps this tractable at multi-year scale and keeps the detector's own field of view
// identical to what the live scanner sees, not an ever-growing multi-year lookback no live run
// would ever have.
//
// LAYERS: raw = detection + confirmation only (+ H1-coverage guard, which is a data-integrity
// necessity, not a strategy filter). gated = raw AND checkRR (gross + net-of-spread floors, the
// same function every other live entry gate uses) AND the session/Friday gate.
//
// Run from agent_chat_ui/ (oanda.ts's dotenv picks up .env.local via cwd):
//   npx tsx scripts/backtest-harmonic-multiyear.mts            # full multi-year (~3.2yr)
//   npx tsx scripts/backtest-harmonic-multiyear.mts --quick    # ~1yr sanity check
//   npx tsx scripts/backtest-harmonic-multiyear.mts --quick EUR_USD GBP_JPY   # subset of pairs

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { findXabcdPatterns } from '../api/_lib/harmonics.js'
import { checkConfirmation } from '../api/_lib/continuation.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { Direction } from '../api/_lib/trade-math.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // average month length -- display only
const LIVE_H4_WINDOW = 150 // live scanner's own H4 fetch depth (confluence.ts) / backtest.ts's DEFAULT_WARMUP

// Two window presets, per this task's spec item 5.
const FULL_WINDOW = { h4: 6000, h1: 20000, label: 'FULL multi-year (~3.2yr)' }
const QUICK_WINDOW = { h4: 1500, h1: 5000, label: 'QUICK ~1yr sanity check' }

const rawArgs = process.argv.slice(2)
const quick = rawArgs.includes('--quick')
const pairArgs = rawArgs.filter((a) => !a.startsWith('--')).map((p) => p.toUpperCase())
const PAIRS = pairArgs.length > 0 ? pairArgs : DEFAULT_PAIRS
const WINDOW = quick ? QUICK_WINDOW : FULL_WINDOW

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical pagination helper to backtest-multiyear.mts / backtest-multiyear-all.mts.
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

// Identical guard to backtest-multiyear.mts / backtest-multiyear-all.mts -- see header for the
// full mechanism (no signal for an H4 step whose close predates the pair's first H1 candle).
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Identical session/Friday gate to backtest-multiyear-all.mts's withSessionGate.
function withSessionGate(inner: SignalFn, pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// A detected setup BEFORE any R:R/session filtering -- targets is harmonics.ts's own two-element
// [T1, T2] array (38.2%/61.8% of the A->D leg), the full array checkRR should see.
interface Candidate {
  direction: Direction
  entry: number
  stop: number
  targets: [number, number]
}
type CandidateFn = (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined

// harmonic_d: price (the step candle's close, `mid`) inside a projected XABCD D zone, both
// directions checked each step (LONG first -- same tie-break convention as findBreakRetest/
// findBosSetup elsewhere in this repo), confirmed by a closed H1 candle in the pattern's direction
// that closes beyond the pattern's own dLevel with a wick-or-engulfing shape -- checkConfirmation,
// reused verbatim from continuation.ts rather than reinvented (see file header for why dLevel is
// the level argument).
function harmonicCandidate(pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const slice = h4Slice.slice(-LIVE_H4_WINDOW)
    if (h1Slice.length < 2) return undefined
    const last = h1Slice[h1Slice.length - 1]
    const prior = h1Slice[h1Slice.length - 2]
    for (const direction of ['LONG', 'SHORT'] as Direction[]) {
      const pattern = findXabcdPatterns(pair, slice, direction).find((p) => mid >= p.dZone.lo && mid <= p.dZone.hi)
      if (!pattern) continue
      const confirmation = checkConfirmation(last, prior, pattern.dLevel, direction)
      if (!confirmation.pass) continue
      return { direction, entry: mid, stop: pattern.stop, targets: pattern.targets }
    }
    return undefined
  }
}

// gated layer's R:R floor -- same checkRR every live gate uses (RR_T1_MIN 1.0, RR_LAST_TARGET_MIN
// 2.0, plus net-of-spread when `pair` is passed, per validate-setup.ts).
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

const LAYERS = ['raw', 'gated'] as const
interface Agg {
  trades: number
  wins: number
  sumR: number
  grossPips: number
}
const aggregate: Record<(typeof LAYERS)[number], Agg> = {
  raw: { trades: 0, wins: 0, sumR: 0, grossPips: 0 },
  gated: { trades: 0, wins: 0, sumR: 0, grossPips: 0 },
}
const perPairAgg: Record<string, Record<(typeof LAYERS)[number], Agg>> = {}
const perPairRows: string[] = []
const coverageRows: string[] = []
const allTradesByLayer: Record<(typeof LAYERS)[number], SimTrade[]> = { raw: [], gated: [] }

console.log(`=== HARMONIC D-COMPLETION BACKTEST -- ${WINDOW.label} -- pairs: ${PAIRS.join(', ')} ===\n`)

for (const pair of PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([
      fetchCandlesDeep(pair, 'H4', WINDOW.h4),
      fetchCandlesDeep(pair, 'H1', WINDOW.h1),
    ])
  } catch (err) {
    perPairRows.push(`${pair}: FETCH FAILED -- ${err instanceof Error ? err.message : String(err)}`)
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

  const candidateFn = harmonicCandidate(pair)
  const signals: Record<(typeof LAYERS)[number], SignalFn> = {
    raw: withH1Coverage(toEngineSignal(candidateFn), firstH1Ms),
    gated: withSessionGate(withH1Coverage(toEngineSignal(withRRGate(candidateFn, pair)), firstH1Ms), pair),
  }

  const pairAgg = (perPairAgg[pair] ??= {
    raw: { trades: 0, wins: 0, sumR: 0, grossPips: 0 },
    gated: { trades: 0, wins: 0, sumR: 0, grossPips: 0 },
  })

  for (const layer of LAYERS) {
    const r = walkForward(pair, h4, h1, { signal: signals[layer], h1Lookback: 60 })
    perPairRows.push(
      `${pair.padEnd(8)} ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
        `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
        `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
    )
    aggregate[layer].trades += r.count
    aggregate[layer].wins += r.wins
    aggregate[layer].sumR += r.avgR * r.count
    aggregate[layer].grossPips += r.grossPips
    pairAgg[layer].trades += r.count
    pairAgg[layer].wins += r.wins
    pairAgg[layer].sumR += r.avgR * r.count
    pairAgg[layer].grossPips += r.grossPips
    allTradesByLayer[layer].push(...r.trades.filter((tr) => tr.status !== 'open'))
  }
}

console.log('=== DATA COVERAGE ===')
console.log(coverageRows.join('\n'))

console.log('\n=== PER-PAIR, PER-LAYER RESULTS ===')
console.log(perPairRows.join('\n'))

console.log(`\n=== AGGREGATE (${PAIRS.length} pairs, ${WINDOW.label}) ===`)
for (const layer of LAYERS) {
  const a = aggregate[layer]
  const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
  console.log(
    `${layer.padEnd(6)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R  ` +
      `grossPips ${a.grossPips.toFixed(1)}`,
  )
}

console.log('\n=== PAIR DOMINANCE CHECK (gated layer, share of total gated trades/R) ===')
const gatedTotalTrades = aggregate.gated.trades
const gatedTotalSumR = aggregate.gated.sumR
const dominanceRows = Object.entries(perPairAgg)
  .map(([pair, agg]) => ({
    pair,
    trades: agg.gated.trades,
    sumR: agg.gated.sumR,
    shareOfTrades: gatedTotalTrades ? (agg.gated.trades / gatedTotalTrades) * 100 : 0,
    shareOfR: gatedTotalSumR !== 0 ? (agg.gated.sumR / gatedTotalSumR) * 100 : 0,
  }))
  .sort((a, b) => b.trades - a.trades)
for (const d of dominanceRows) {
  console.log(
    `${d.pair.padEnd(8)} trades ${String(d.trades).padStart(4)} (${d.shareOfTrades.toFixed(1).padStart(5)}% of trades)  ` +
      `sumR ${d.sumR.toFixed(2).padStart(8)} (${d.shareOfR.toFixed(1).padStart(6)}% of total R)`,
  )
}

console.log(
  `\nBaseline for comparison (CLAUDE.md Round 4, 2026-07-18, scripts/backtest-multiyear-all.mts's own ` +
    `harmonicCandidate, ~3.2yr, 11 pairs): harmonic_d gated +0.400R over 95 trades. NOTE (verified against ` +
    `the actual CLAUDE.md text and that script): this is ALREADY a multi-year number, not a 1-year one -- ` +
    `see this script's own header. Treat any "1yr" framing of that figure as incorrect.`,
)

process.exit(0)
