// Fractal swing-high/swing-low detection over OHLC candles. Backs validate_setup's distribution
// guard (Phase 2) and is meant to be reused by the confluence scanner (Phase 3) rather than
// reimplemented — see docs/forex-reliability-plan.md, which explicitly calls out porting this
// logic instead of writing a second copy.

export interface Candle {
  time: string
  high: number
  low: number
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

// The distribution guard (the 2026-07-10 killer): the setup that lost money was a "long" at what
// looked like a pullback entry, but the last 3 H4 swing highs were successively lower and price
// was still hovering near the most recent one -- distribution, not a healthy demand base. FAILs
// for longs when the last 3 swing highs step down AND current price sits within 25% of the most
// recent swing-high-to-swing-low range of that high (i.e. hasn't meaningfully pulled back).
// Mirrors for shorts (successively higher swing lows = accumulation working against the short).
export function isDistributing(
  candles: Candle[],
  direction: 'LONG' | 'SHORT',
  currentPrice: number,
): boolean {
  const swingHighs = findSwingHighs(candles)
  const swingLows = findSwingLows(candles)

  if (direction === 'LONG') {
    if (swingHighs.length < 3) return false
    const lastThree = swingHighs.slice(-3)
    const successivelyLower = lastThree[0].price > lastThree[1].price && lastThree[1].price > lastThree[2].price
    if (!successivelyLower) return false
    const recentHigh = lastThree[2].price
    const recentLow = swingLows.length ? swingLows[swingLows.length - 1].price : recentHigh
    const range = Math.abs(recentHigh - recentLow) || Math.abs(recentHigh) * 0.001
    return Math.abs(currentPrice - recentHigh) <= 0.25 * range
  }

  if (swingLows.length < 3) return false
  const lastThree = swingLows.slice(-3)
  const successivelyHigher = lastThree[0].price < lastThree[1].price && lastThree[1].price < lastThree[2].price
  if (!successivelyHigher) return false
  const recentLow = lastThree[2].price
  const recentHigh = swingHighs.length ? swingHighs[swingHighs.length - 1].price : recentLow
  const range = Math.abs(recentHigh - recentLow) || Math.abs(recentLow) * 0.001
  return Math.abs(currentPrice - recentLow) <= 0.25 * range
}
