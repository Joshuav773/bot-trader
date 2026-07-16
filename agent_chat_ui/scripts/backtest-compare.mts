// Entry-type shootout: runs the SAME walk-forward engine over the SAME historical candles with
// three different signal functions — the wired reversal scanner (baseline), the PRZ ladder, and
// the break-retest continuation detector — so the decision about which entry types to enable in
// the live scanner is made from measured expectancy, not anecdotes. Only file that touches the
// network besides scripts/backtest.mts; run from agent_chat_ui/:
//   npx tsx scripts/backtest-compare.mts

import { fetchCandles } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn } from '../api/_lib/backtest.js'
import { findBreakRetest } from '../api/_lib/continuation.js'
import { findPrzZones } from '../api/_lib/prz.js'
import { findSwingHighs, findSwingLows } from '../api/_lib/swings.js'
import { checkRejectionCandle } from '../api/_lib/validate-setup.js'
import { pipSize, rr, type Direction } from '../api/_lib/trade-math.js'
import type { Candle as OandaCandle } from '../api/_lib/oanda.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const PAIRS = ['GBP_USD', 'EUR_USD', 'GBP_JPY', 'EUR_JPY', 'USD_CHF', 'XAU_USD', 'USD_JPY', 'USD_CAD']
const H4_COUNT = 1500
const H1_COUNT = 5000

// Replay candles are always fully closed — same convention (and comment) as backtest.ts.
function toOanda(c: OhlcCandle): OandaCandle {
  return { ...c, complete: true, volume: 0 }
}

// Structure read identical to scanPairFromCandles' (last two fractal swings each side).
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

// PRZ-ladder signal: structure direction -> price inside a confluence-gated PRZ zone -> same H1
// wick-rejection confirmation the reversal path uses -> entry at zone edge, stop 5 pips beyond
// the band, target = return to the leg end. rr >= 1 required (same floor the scanner hard-blocks).
function przSignal(pair: string): SignalFn {
  const ps = pipSize(pair)
  return (h4Slice, h1Slice, mid) => {
    const direction = structureDirection(h4Slice)
    if (!direction) return undefined
    const zone = findPrzZones(pair, h4Slice, direction).find((z) => mid >= z.lo && mid <= z.hi)
    if (!zone || h1Slice.length < 2) return undefined
    const last = toOanda(h1Slice[h1Slice.length - 1])
    const prior = toOanda(h1Slice[h1Slice.length - 2])
    if (!checkRejectionCandle(last, prior, direction).pass) return undefined
    const entry = direction === 'LONG' ? zone.hi : zone.lo
    const stop = direction === 'LONG' ? zone.lo - 5 * ps : zone.hi + 5 * ps
    const target = direction === 'LONG' ? zone.legHi : zone.legLo
    try {
      if (rr(entry, stop, target, direction) < 1) return undefined
    } catch {
      return undefined
    }
    return { direction, entry, stop, target }
  }
}

// Break-retest continuation signal: the module's own freshness window (3 H1 candles) keeps this
// from re-firing on stale shapes; the engine's one-open-trade rule dedupes consecutive fires.
function breakRetestSignal(pair: string): SignalFn {
  return (h4Slice, h1Slice) => {
    const setup = findBreakRetest(pair, h4Slice, h1Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0] }
  }
}

const rows: string[] = []
const aggregate: Record<string, { trades: number; wins: number; sumR: number }> = {}

for (const pair of PAIRS) {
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
  const signals: Record<string, SignalFn | undefined> = {
    reversal: undefined, // engine default = the wired scanner
    prz_ladder: przSignal(pair),
    break_retest: breakRetestSignal(pair),
  }
  for (const [name, signal] of Object.entries(signals)) {
    const r = walkForward(pair, h4, h1, signal ? { signal } : {})
    rows.push(
      `${pair.padEnd(8)} ${name.padEnd(13)} trades ${String(r.count).padStart(3)}  wins ${String(r.wins).padStart(3)}  ` +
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
  console.log(`${name.padEnd(13)} trades ${String(a.trades).padStart(4)}  winRate ${winRate}%  expectancy ${expectancy}R`)
}
process.exit(0)
