// Entry-type shootout, round 2 (2026-07-16): measures the strategy components built from the
// context docs by the second agent swarm — BOS first-entry (bos.ts), harmonic D-completion
// (harmonics.ts), and the engulfing-or-wick rejection relaxation the doc's own words support
// ("engulfing or long lower wick", 02 STEP 3) — against the same walk-forward engine, same
// data, same exits as round 1 (scripts/backtest-compare.mts). Nothing gets enabled in the live
// scanner without a positive number here first; that rule is why the PRZ ladder is dormant.
//   cd agent_chat_ui && npx tsx scripts/backtest-full.mts

import { fetchCandles } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn } from '../api/_lib/backtest.js'
import { scanPairFromCandles, DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { findXabcdPatterns } from '../api/_lib/harmonics.js'
import { isBullishEngulfing, isBearishEngulfing } from '../api/_lib/indicators.js'
import type { Candle as OandaCandle } from '../api/_lib/oanda.js'
import type { OhlcCandle } from '../api/_lib/swings.js'
import { rr, type Direction } from '../api/_lib/trade-math.js'

const H4_COUNT = 1500
const H1_COUNT = 5000

function toOanda(c: OhlcCandle): OandaCandle {
  return { ...c, complete: true, volume: 0 }
}

// BOS first-entry signal — the module's own freshness window (3 candles) keeps it live-only.
function bosSignal(pair: string): SignalFn {
  return (h4Slice) => {
    const setup = findBosSetup(pair, h4Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0] }
  }
}

// Harmonic D-completion signal: price inside a projected D zone + a closed H1 candle confirming
// in the pattern's direction (same wick-or-engulfing forms the break-retest gate accepts).
function harmonicSignal(pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    if (h1Slice.length < 2) return undefined
    const last = h1Slice[h1Slice.length - 1]
    const prior = h1Slice[h1Slice.length - 2]
    for (const direction of ['LONG', 'SHORT'] as Direction[]) {
      const pattern = findXabcdPatterns(pair, h4Slice, direction).find((p) => mid >= p.dZone.lo && mid <= p.dZone.hi)
      if (!pattern) continue
      const body = Math.abs(last.close - last.open)
      const confirmed =
        direction === 'LONG'
          ? (last.close > last.open && (Math.min(last.open, last.close) - last.low >= body || isBullishEngulfing(last, prior)))
          : (last.close < last.open && (last.high - Math.max(last.open, last.close) >= body || isBearishEngulfing(last, prior)))
      if (!confirmed) continue
      try {
        if (rr(mid, pattern.stop, pattern.targets[0], direction) < 1) continue
      } catch {
        continue
      }
      return { direction, entry: mid, stop: pattern.stop, target: pattern.targets[0] }
    }
    return undefined
  }
}

// Engulfing-relaxed reversal: identical to the wired reversal signal except that when the strict
// wick-rejection candle fails, a body-engulfing candle in the trade direction also confirms —
// the doc's own STEP 3 wording ("engulfing or long lower wick"). Measures the relaxation delta.
function reversalEngulfSignal(pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const scan = scanPairFromCandles(pair, h4Slice.map(toOanda), h1Slice.map(toOanda), mid, 'BEST', ['london'], undefined)
    if (scan.verdict !== 'AT_ZONE' || !scan.computed || !scan.direction) return undefined
    let confirmed = scan.rejectionCandle?.pass === true
    if (!confirmed && h1Slice.length >= 2) {
      const last = h1Slice[h1Slice.length - 1]
      const prior = h1Slice[h1Slice.length - 2]
      confirmed = scan.direction === 'LONG' ? isBullishEngulfing(last, prior) : isBearishEngulfing(last, prior)
    }
    if (!confirmed) return undefined
    return { direction: scan.direction, entry: scan.computed.entry, stop: scan.computed.stop, target: scan.computed.t1 }
  }
}

const aggregate: Record<string, { trades: number; wins: number; sumR: number }> = {}
const rows: string[] = []

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([
      fetchCandles(pair, 'H4', { count: H4_COUNT }),
      fetchCandles(pair, 'H1', { count: H1_COUNT }),
    ])
  } catch (err) {
    rows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  const signals: Record<string, SignalFn> = {
    bos: bosSignal(pair),
    harmonic_d: harmonicSignal(pair),
    reversal_engulf: reversalEngulfSignal(pair),
  }
  for (const [name, signal] of Object.entries(signals)) {
    const r = walkForward(pair, h4, h1, { signal })
    rows.push(
      `${pair.padEnd(8)} ${name.padEnd(16)} trades ${String(r.count).padStart(3)}  wins ${String(r.wins).padStart(3)}  ` +
        `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
        `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(8)}`,
    )
    const agg = (aggregate[name] ??= { trades: 0, wins: 0, sumR: 0 })
    agg.trades += r.count
    agg.wins += r.wins
    agg.sumR += r.avgR * r.count
  }
}

console.log(rows.join('\n'))
console.log('\n=== AGGREGATE (all pairs) ===')
for (const [name, a] of Object.entries(aggregate)) {
  const winRate = a.trades ? ((a.wins / a.trades) * 100).toFixed(1) : 'n/a'
  const expectancy = a.trades ? (a.sumR / a.trades).toFixed(3) : 'n/a'
  console.log(`${name.padEnd(16)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R`)
}
console.log('\nRound-1 baselines for comparison (measured 2026-07-16 AM, 8 pairs): reversal -0.496R/31, prz_ladder -0.487R/61, break_retest +0.151R/212.')
process.exit(0)
