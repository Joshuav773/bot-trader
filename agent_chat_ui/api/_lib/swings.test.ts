import { describe, expect, it } from 'vitest'
import { findSwingHighs, findSwingLows, isDistributing, type Candle } from './swings.js'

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

describe('isDistributing (the 2026-07-10 distribution guard)', () => {
  it('flags a LONG as distributing: 3 successively lower swing highs, price still near the last one', () => {
    const candles = distributionCandles([3.0, 2.5, 2.0]) // descending highs
    expect(isDistributing(candles, 'LONG', 1.9)).toBe(true) // close to the last peak (2.0)
  })

  it('does not flag a LONG in a healthy uptrend: successively HIGHER swing highs', () => {
    const candles = distributionCandles([2.0, 2.5, 3.0]) // ascending highs
    expect(isDistributing(candles, 'LONG', 2.9)).toBe(false)
  })

  it('does not flag a LONG when price has already pulled well back from the last swing high', () => {
    const candles = distributionCandles([3.0, 2.5, 2.0]) // descending highs, same as the flagged case
    expect(isDistributing(candles, 'LONG', 0.5)).toBe(false) // far from the last high, well outside the 25% band
  })

  it('mirrors for SHORT: 3 successively higher swing lows (accumulation) flags it', () => {
    // Mirror shape: ascending swing lows at idx 2/7/12 (0.3, 0.8, 1.2), plus one clean swing
    // high at idx 9 (3.0) so there's a real range to measure the 25% band against.
    const highs = [1.0, 1.2, 1.0, 1.2, 1.0, 1.0, 1.2, 1.0, 1.2, 3.0, 1.2, 1.0, 1.2, 1.0, 1.2]
    const lows = [2.0, 1.5, 0.3, 1.5, 2.0, 2.0, 1.5, 0.8, 1.5, 2.0, 2.0, 1.5, 1.2, 1.5, 2.0]
    const candles: Candle[] = highs.map((high, i) => ({ time: `t${i}`, high, low: lows[i] }))
    expect(findSwingLows(candles).map((s) => s.price)).toEqual([0.3, 0.8, 1.2])
    expect(findSwingHighs(candles).map((s) => s.price)).toContain(3.0)
    expect(isDistributing(candles, 'SHORT', 1.25)).toBe(true)
  })

  it('returns false when fewer than 3 swing highs/lows exist', () => {
    const candles: Candle[] = [1, 2, 3, 2, 1].map((high, i) => ({ time: `t${i}`, high, low: high - 1 }))
    expect(isDistributing(candles, 'LONG', 2.5)).toBe(false)
  })
})
