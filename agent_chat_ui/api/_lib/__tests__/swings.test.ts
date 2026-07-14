import { describe, expect, it } from 'vitest'
import { deriveSwingOriginZone, findSwingHighs, findSwingLows, isDistributing, type Candle } from '../swings.js'

// Three clean 5-bar-fractal swing highs at indices 2, 7, 12 (values 3.0, 2.5, 2.0 -- descending),
// with one swing low at index 9 (0.3) sitting between the last two highs.
function distributionCandles(peakValues: [number, number, number]): Candle[] {
  const highs = [1.0, 1.5, peakValues[0], 1.5, 1.0, 1.0, 1.5, peakValues[1], 1.5, 1.0, 1.0, 1.5, peakValues[2], 1.5, 1.0]
  const lows = [0.0, 0.5, 2.0, 0.5, 0.0, 0.0, 0.5, 1.5, 0.5, 0.3, 1.0, 1.0, 1.0, 0.5, 0.0]
  return highs.map((high, i) => ({ time: `t${i}`, high, low: lows[i] }))
}

describe('findSwingHighs / findSwingLows', () => {
  it('finds the three fractal swing highs at the expected indices', () => {
    const candles = distributionCandles([3.0, 2.5, 2.0])
    const swings = findSwingHighs(candles)
    expect(swings.map((s) => s.index)).toEqual([2, 7, 12])
    expect(swings.map((s) => s.price)).toEqual([3.0, 2.5, 2.0])
  })

  it('finds the fractal swing low at the expected index', () => {
    const candles = distributionCandles([3.0, 2.5, 2.0])
    const swings = findSwingLows(candles)
    expect(swings.some((s) => s.index === 9 && s.price === 0.3)).toBe(true)
  })
})

describe('isDistributing (the 2026-07-10 distribution guard — ported from scan_v2.py)', () => {
  // distributionCandles([3.0, 2.5, 2.0]) has overall H/L range [0.0, 3.0] across all 15 candles
  // (rangeHi = max high = 3.0, rangeLo = min low = 0.0), so the top quartile starts at 2.25.

  it('flags a LONG as distributing: 3 successively lower swing highs, price in the top quarter of the range', () => {
    const candles = distributionCandles([3.0, 2.5, 2.0]) // descending highs
    expect(isDistributing(candles, 'LONG', 2.8)).toBe(true) // pos = 2.8/3.0 = 0.93 > 0.75
  })

  it('does not flag a LONG in a healthy uptrend: successively HIGHER swing highs', () => {
    const candles = distributionCandles([2.0, 2.5, 3.0]) // ascending highs
    expect(isDistributing(candles, 'LONG', 2.9)).toBe(false) // top quartile, but not descending
  })

  it('does not flag a LONG when price is not in the top quarter of the range', () => {
    const candles = distributionCandles([3.0, 2.5, 2.0]) // descending highs, same as the flagged case
    expect(isDistributing(candles, 'LONG', 0.5)).toBe(false) // pos = 0.5/3.0 = 0.17, well below 0.75
  })

  it('mirrors for SHORT: 3 successively higher swing lows, price in the bottom quarter of the range', () => {
    // Mirror shape: ascending swing lows at idx 2/7/12 (0.3, 0.8, 1.2), plus one clean swing
    // high at idx 9 (3.0). Overall range [0.3, 3.0] -> bottom quartile ends at 0.975.
    const highs = [1.0, 1.2, 1.0, 1.2, 1.0, 1.0, 1.2, 1.0, 1.2, 3.0, 1.2, 1.0, 1.2, 1.0, 1.2]
    const lows = [2.0, 1.5, 0.3, 1.5, 2.0, 2.0, 1.5, 0.8, 1.5, 2.0, 2.0, 1.5, 1.2, 1.5, 2.0]
    const candles: Candle[] = highs.map((high, i) => ({ time: `t${i}`, high, low: lows[i] }))
    expect(findSwingLows(candles).map((s) => s.price)).toEqual([0.3, 0.8, 1.2])
    expect(findSwingHighs(candles).map((s) => s.price)).toContain(3.0)
    expect(isDistributing(candles, 'SHORT', 0.5)).toBe(true) // pos = (0.5-0.3)/2.7 = 0.07 < 0.25
  })

  it('does not flag a SHORT when price is not in the bottom quarter of the range', () => {
    const highs = [1.0, 1.2, 1.0, 1.2, 1.0, 1.0, 1.2, 1.0, 1.2, 3.0, 1.2, 1.0, 1.2, 1.0, 1.2]
    const lows = [2.0, 1.5, 0.3, 1.5, 2.0, 2.0, 1.5, 0.8, 1.5, 2.0, 2.0, 1.5, 1.2, 1.5, 2.0]
    const candles: Candle[] = highs.map((high, i) => ({ time: `t${i}`, high, low: lows[i] }))
    expect(isDistributing(candles, 'SHORT', 2.5)).toBe(false) // pos = (2.5-0.3)/2.7 = 0.81, nowhere near the bottom
  })

  it('returns false when fewer than 3 swing highs/lows exist', () => {
    const candles: Candle[] = [1, 2, 3, 2, 1].map((high, i) => ({ time: `t${i}`, high, low: high - 1 }))
    expect(isDistributing(candles, 'LONG', 2.9)).toBe(false)
  })

  it('returns false when the overall range is flat (zero-width)', () => {
    const candles: Candle[] = Array.from({ length: 10 }, (_, i) => ({ time: `t${i}`, high: 1.0, low: 1.0 }))
    expect(isDistributing(candles, 'LONG', 1.0)).toBe(false)
  })
})

describe('deriveSwingOriginZone', () => {
  it('anchors a LONG zone at the last swing-low origin candle', () => {
    // Reuse the bullish shape: swing lows at idx 2 (0.3-based) and via distributionCandles' anchors.
    const candles = distributionCandles([2.0, 2.5, 3.0]).map((c, i) => ({ ...c, open: c.low + 0.1, close: c.high - 0.1, time: `t${i}` }))
    const zone = deriveSwingOriginZone(candles, 'LONG')!
    // last swing low is idx 9 (low 0.3); origin candle open/close bracket the zone
    expect(zone.lo).toBeLessThanOrEqual(candles[9].low + 0.2)
    expect(zone.hi).toBeGreaterThan(zone.lo)
  })

  it('returns undefined when there are no fractal swings', () => {
    const flat = Array.from({ length: 10 }, (_, i) => ({ time: `t${i}`, high: 1, low: 1, open: 1, close: 1 }))
    expect(deriveSwingOriginZone(flat, 'LONG')).toBeUndefined()
    expect(deriveSwingOriginZone(flat, 'SHORT')).toBeUndefined()
  })
})
