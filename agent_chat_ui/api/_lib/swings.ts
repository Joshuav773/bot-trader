// Fractal swing-high/swing-low detection over OHLC candles. Backs validate_setup's distribution
// guard (Phase 2) and is meant to be reused by the confluence scanner (Phase 3) rather than
// reimplemented — see docs/forex-reliability-plan.md, which explicitly calls out porting this
// logic instead of writing a second copy.

export interface Candle {
  time: string
  high: number
  low: number
}

export interface OhlcCandle extends Candle {
  open: number
  close: number
}

export interface SwingPoint {
  index: number
  time: string
  price: number
}

// Standard N-bar fractal: a candle is a swing high if its high is strictly greater than every
// candle within `lookaround` bars on both sides (and the mirror for swing lows). Default 2 (a
// classic 5-bar fractal).
export function findSwingHighs(candles: Candle[], lookaround = 2): SwingPoint[] {
  const swings: SwingPoint[] = []
  for (let i = lookaround; i < candles.length - lookaround; i++) {
    const centerHigh = candles[i].high
    let isSwing = true
    for (let j = i - lookaround; j <= i + lookaround; j++) {
      if (j === i) continue
      if (candles[j].high >= centerHigh) {
        isSwing = false
        break
      }
    }
    if (isSwing) swings.push({ index: i, time: candles[i].time, price: centerHigh })
  }
  return swings
}

export function findSwingLows(candles: Candle[], lookaround = 2): SwingPoint[] {
  const swings: SwingPoint[] = []
  for (let i = lookaround; i < candles.length - lookaround; i++) {
    const centerLow = candles[i].low
    let isSwing = true
    for (let j = i - lookaround; j <= i + lookaround; j++) {
      if (j === i) continue
      if (candles[j].low <= centerLow) {
        isSwing = false
        break
      }
    }
    if (isSwing) swings.push({ index: i, time: candles[i].time, price: centerLow })
  }
  return swings
}

// The zone-origin rule as code: a demand (LONG) / supply (SHORT) zone is anchored at the origin
// candle of the most recent fractal swing low/high — a real base, never an intermediate fib
// level of the latest micro-leg. Shared by the scanner (which constructs zones this way) and
// validate_setup (which checks the model's *claimed* zone against this mechanical one, so a
// zone can't silently drift wider mid-narrative to keep a thesis alive — the residual failure
// mode observed on 2026-07-14). Returns undefined when there aren't enough swings.
export function deriveSwingOriginZone(
  candles: OhlcCandle[],
  direction: 'LONG' | 'SHORT',
): { lo: number; hi: number } | undefined {
  if (direction === 'LONG') {
    const lows = findSwingLows(candles)
    if (lows.length === 0) return undefined
    const swing = lows[lows.length - 1]
    const origin = candles[swing.index]
    return { lo: Math.min(swing.price, origin.open, origin.close), hi: Math.max(origin.open, origin.close) }
  }
  const highs = findSwingHighs(candles)
  if (highs.length === 0) return undefined
  const swing = highs[highs.length - 1]
  const origin = candles[swing.index]
  return { lo: Math.min(origin.open, origin.close), hi: Math.max(swing.price, origin.open, origin.close) }
}

// The distribution guard (the 2026-07-10 killer): the setup that lost money was a "long" at what
// looked like a pullback entry, but the last 3 H4 swing highs were successively lower while price
// sat in the top quarter of its recent range -- distribution, not a healthy demand base. Mirrors
// for shorts (successively higher swing lows + price in the bottom quarter = accumulation working
// against the short). This is a direct port of the reference implementation verified in a live
// dry-run on 2026-07-13 (scan_v2.py, see docs/forex-reliability-plan.md Phase 3) — "within 25%"
// means price position within the last 60 candles' high/low range, not distance from the swing
// point itself.
const RANGE_LOOKBACK = 60
const TOP_QUARTILE = 0.75
const BOTTOM_QUARTILE = 0.25

export function isDistributing(
  candles: Candle[],
  direction: 'LONG' | 'SHORT',
  currentPrice: number,
): boolean {
  const recent = candles.slice(-RANGE_LOOKBACK)
  const rangeHi = Math.max(...recent.map((c) => c.high))
  const rangeLo = Math.min(...recent.map((c) => c.low))
  if (rangeHi === rangeLo) return false
  const pos = (currentPrice - rangeLo) / (rangeHi - rangeLo)

  if (direction === 'LONG') {
    const lastThree = findSwingHighs(candles).slice(-3)
    if (lastThree.length < 3) return false
    const descending = lastThree[0].price > lastThree[1].price && lastThree[1].price > lastThree[2].price
    return pos > TOP_QUARTILE && descending
  }

  const lastThree = findSwingLows(candles).slice(-3)
  if (lastThree.length < 3) return false
  const ascending = lastThree[0].price < lastThree[1].price && lastThree[1].price < lastThree[2].price
  return pos < BOTTOM_QUARTILE && ascending
}
