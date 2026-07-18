// Audit of the multi-year backtest (2026-07-18) — answers two questions the raw run can't:
//
//  1. DATA INTEGRITY: is the paginated H4/H1 history actually contiguous (no silent holes at
//     page boundaries), and how much of the H4 window has NO H1 coverage at all? The multiyear
//     script's H1 window starts ~8 months after its H4 window (20000 H1 < 6000 H4 in time
//     span); any trade entered before H1 coverage gets its exit walked against candles from
//     months later — scripts/backtest.mts guards this explicitly, backtest-multiyear.mts (first
//     draft) did not. This script quantifies that contamination trade-by-trade.
//
//  2. STRATEGY FIDELITY: the raw backtest measures BOS *detection*. The alerts we actually act
//     on go through more: validate-bos re-detects AND enforces checkRR's gross+net R:R floors,
//     session AVOID, and the Friday-18:00-UTC cutoff before any entry is placeable. Layering
//     those same gates into the replay (L0 raw → L1 clean-data → L2 +RR floors → L3 +session/
//     Friday) yields the number for the strategy as gated, not as detected. What still can't be
//     replayed historically, and stays disclosed rather than simulated: news windows/phases (no
//     historical calendar archive), the cross-pair daily discipline gate (portfolio-level; this
//     engine is per-pair), and partial-exit management (engine exits full size at T1).
//
// Run from agent_chat_ui/:  npx tsx scripts/backtest-audit.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const H1_MS = 60 * 60 * 1000

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

function t(iso: string): number {
  return new Date(iso).getTime()
}

// Same pagination as backtest-multiyear.mts — dedupe by candle timestamp, walk `to` backward.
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

// A gap is "expected" when it spans an FX weekend close (ends Sunday or Monday UTC) or is the
// step size itself. Anything else larger than 2x the step is suspicious — a page-boundary hole
// would show up as a ~weeks-long gap nowhere near a weekend.
function auditGaps(candles: OhlcCandle[], stepMs: number): { weekend: number; holidayish: number; suspicious: string[] } {
  let weekend = 0
  let holidayish = 0
  const suspicious: string[] = []
  for (let i = 1; i < candles.length; i++) {
    const delta = t(candles[i].time) - t(candles[i - 1].time)
    if (delta <= stepMs) continue
    const endDay = new Date(candles[i].time).getUTCDay() // 0 Sun, 1 Mon
    if (endDay === 0 || endDay === 1) {
      weekend++
      // a weekend gap is ~48-72h; anything over 4 days even across a weekend is a hole
      if (delta > 4 * 24 * 60 * 60 * 1000) suspicious.push(`${candles[i - 1].time} -> ${candles[i].time} (${(delta / 36e5).toFixed(0)}h, weekend-adjacent but oversized)`)
    } else if (delta <= 3 * 24 * 60 * 60 * 1000) {
      holidayish++ // midweek holiday closures (Christmas, New Year) — normal in FX history
    } else {
      suspicious.push(`${candles[i - 1].time} -> ${candles[i].time} (${(delta / 36e5).toFixed(0)}h, midweek)`)
    }
  }
  return { weekend, holidayish, suspicious }
}

function bosSignal(pair: string): SignalFn {
  return (h4Slice) => {
    const setup = findBosSetup(pair, h4Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0] }
  }
}

// L1: no entries before H1 coverage exists — the exit walk would otherwise resolve the trade
// against candles from months after the entry.
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// L2: the exact gross+net R:R floors validate-bos enforces (checkRR with instrument = net check
// against typicalSpreadPips), applied to BOTH targets like the live gate.
function withRRFloors(pair: string): SignalFn {
  return (h4Slice) => {
    const setup = findBosSetup(pair, h4Slice)
    if (!setup) return undefined
    const { failures } = checkRR(setup.entry, setup.stop, setup.targets, setup.direction, pair)
    if (failures.length > 0) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0] }
  }
}

// L3: session fitness + Friday cutoff evaluated at the simulated entry moment — the same
// time-based checks validate-bos runs (news checks excluded: no historical calendar).
function withSessionGate(inner: SignalFn, pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

interface Agg { trades: number; wins: number; sumR: number }
const layers = ['L0_raw', 'L1_clean_data', 'L2_rr_floors', 'L3_session_friday'] as const
const aggregate: Record<string, Agg> = {}
const perPairRows: string[] = []
const coverageRows: string[] = []
const gapRows: string[] = []
let contaminatedTrades = 0
let contaminatedR = 0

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

  const firstH1Ms = t(h1[0].time)
  const h4Gaps = auditGaps(h4, H4_MS)
  const h1Gaps = auditGaps(h1, H1_MS)
  const uncoveredMonths = (firstH1Ms - t(h4[0].time)) / (30 * 24 * 36e5)
  coverageRows.push(
    `${pair.padEnd(8)} H4 ${h4[0].time.slice(0, 10)}->${h4[h4.length - 1].time.slice(0, 10)}  ` +
      `H1 ${h1[0].time.slice(0, 10)}->${h1[h1.length - 1].time.slice(0, 10)}  ` +
      `H4-only span: ${uncoveredMonths.toFixed(1)} months`,
  )
  gapRows.push(
    `${pair.padEnd(8)} H4 gaps: ${h4Gaps.weekend} weekend, ${h4Gaps.holidayish} holiday-like, ${h4Gaps.suspicious.length} SUSPICIOUS` +
      `  |  H1 gaps: ${h1Gaps.weekend} weekend, ${h1Gaps.holidayish} holiday-like, ${h1Gaps.suspicious.length} SUSPICIOUS`,
  )
  for (const s of [...h4Gaps.suspicious, ...h1Gaps.suspicious]) gapRows.push(`  !! ${pair} ${s}`)

  const signals: Record<(typeof layers)[number], SignalFn> = {
    L0_raw: bosSignal(pair),
    L1_clean_data: withH1Coverage(bosSignal(pair), firstH1Ms),
    L2_rr_floors: withH1Coverage(withRRFloors(pair), firstH1Ms),
    L3_session_friday: withSessionGate(withH1Coverage(withRRFloors(pair), firstH1Ms), pair),
  }

  for (const layer of layers) {
    const r = walkForward(pair, h4, h1, { signal: signals[layer] })
    if (layer === 'L0_raw') {
      // Quantify the contamination L1 removes: closed trades entered before H1 coverage.
      for (const tr of r.trades) {
        if (tr.status !== 'open' && t(tr.entryTime) + H4_MS < firstH1Ms) {
          contaminatedTrades++
          contaminatedR += tr.r ?? 0
        }
      }
    }
    perPairRows.push(
      `${pair.padEnd(8)} ${layer.padEnd(18)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
        `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R`,
    )
    const agg = (aggregate[layer] ??= { trades: 0, wins: 0, sumR: 0 })
    agg.trades += r.count
    agg.wins += r.wins
    agg.sumR += r.avgR * r.count
  }
}

console.log('=== 1. DATA COVERAGE (the H4-only span is exactly where exits CANNOT be simulated honestly) ===')
console.log(coverageRows.join('\n'))
console.log('\n=== 2. GAP AUDIT (SUSPICIOUS = a hole that is neither a weekend nor a plausible holiday) ===')
console.log(gapRows.join('\n'))
console.log(`\n=== 3. CONTAMINATION REMOVED BY L1 ===`)
console.log(`Closed trades entered before H1 coverage (exits resolved against wrong-period candles): ${contaminatedTrades}, summing ${contaminatedR.toFixed(2)}R`)
console.log('\n=== 4. PER-PAIR, PER-LAYER ===')
console.log(perPairRows.join('\n'))
console.log('\n=== 5. AGGREGATE BY LAYER ===')
for (const layer of layers) {
  const a = aggregate[layer]
  if (!a) continue
  const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
  console.log(`${layer.padEnd(18)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R`)
}
console.log('\nL3 is the number for the strategy as actually gated at entry time (news/discipline/partial-exit management still not replayable — see header).')
process.exit(0)
