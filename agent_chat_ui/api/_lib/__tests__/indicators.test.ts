import { describe, expect, it } from 'vitest'
import {
  donchian,
  isBearishEngulfing,
  isBearishVariation,
  isBullishEngulfing,
  isBullishVariation,
  isEveningStar,
  isMorningStar,
  isTweezerBottom,
  isTweezerTop,
  type Candle,
} from '../indicators.js'

// Minimal candle builder -- defaults give a real (non-doji) body/range unless overridden, since
// most fixtures below care about direction/price, not doji-ness (that's tested explicitly).
function candle(overrides: Partial<Candle> & { open: number; close: number }): Candle {
  const { open, close } = overrides
  const lo = Math.min(open, close)
  const hi = Math.max(open, close)
  return {
    time: 't',
    high: hi + 0.5,
    low: lo - 0.5,
    ...overrides,
  }
}

describe('donchian (03_ADVANCED_TECHNIQUES.md sec 2 -- 55-period channel)', () => {
  it('computes upper/lower/middle over exactly 55 completed candles (default period)', () => {
    const candles: Candle[] = Array.from({ length: 55 }, (_, i) => ({
      time: `t${i}`,
      open: 5 + i,
      close: 5 + i,
      high: 10 + i, // 10..64
      low: i, // 0..54
    }))
    const result = donchian(candles)!
    expect(result.upper).toBe(64)
    expect(result.lower).toBe(0)
    expect(result.middle).toBe(32)
  })

  it('returns undefined with fewer than `period` completed candles', () => {
    const candles: Candle[] = Array.from({ length: 54 }, (_, i) => ({
      time: `t${i}`,
      open: 5,
      close: 5,
      high: 10 + i,
      low: i,
    }))
    expect(donchian(candles)).toBeUndefined()
  })

  it('returns undefined for an empty candle list', () => {
    expect(donchian([])).toBeUndefined()
  })

  it('only looks at the last `period` completed candles, and excludes a still-forming trailing candle even though it is chronologically last', () => {
    const candles: Candle[] = [
      { time: 't0', open: 0, close: 0, high: 100, low: -100 }, // outlier, outside the 3-window
      { time: 't1', open: 0, close: 0, high: 10, low: 1 },
      { time: 't2', open: 0, close: 0, high: 12, low: 2 },
      { time: 't3', open: 0, close: 0, high: 8, low: 3 },
      { time: 't4', open: 0, close: 0, high: 999, low: -999, complete: false }, // forming, must be excluded
    ]
    const result = donchian(candles, 3)!
    expect(result.upper).toBe(12)
    expect(result.lower).toBe(1)
    expect(result.middle).toBe(6.5)
  })

  it('respects a custom period smaller than the candle list', () => {
    const candles: Candle[] = Array.from({ length: 10 }, (_, i) => ({
      time: `t${i}`,
      open: 0,
      close: 0,
      high: i, // 0..9
      low: -i,
    }))
    const result = donchian(candles, 5)!
    // last 5 candles: indices 5..9 -> highs 5..9, lows -5..-9
    expect(result.upper).toBe(9)
    expect(result.lower).toBe(-9)
  })
})

describe('isBullishEngulfing / isBearishEngulfing (03_ADVANCED_TECHNIQUES.md sec 3)', () => {
  it('detects a bullish engulfing candle that fully wraps the prior bearish body', () => {
    const prior = candle({ open: 10, close: 9, high: 10.2, low: 8.8 })
    const engulf = candle({ open: 8, close: 11 })
    expect(isBullishEngulfing(engulf, prior)).toBe(true)
  })

  it('treats an exact-boundary wrap (body edges equal, not just interior) as engulfing', () => {
    const prior = candle({ open: 10, close: 9, high: 10.5, low: 8.5 })
    const engulf = candle({ open: 9, close: 10, high: 10.5, low: 8.5 })
    expect(isBullishEngulfing(engulf, prior)).toBe(true)
  })

  it('rejects a bullish candle that does not fully cover the prior body', () => {
    const prior = candle({ open: 10.2, close: 9, high: 10.4, low: 8.8 })
    const partial = candle({ open: 9.5, close: 10 })
    expect(isBullishEngulfing(partial, prior)).toBe(false)
  })

  it('rejects when the candidate candle is a doji, even if it geometrically wraps', () => {
    const prior = candle({ open: 10, close: 9, high: 10.2, low: 8.8 })
    const doji = candle({ open: 9.5, close: 9.49, high: 11, low: 8 }) // huge range, tiny body
    expect(isBullishEngulfing(doji, prior)).toBe(false)
  })

  it('detects a bearish engulfing candle that fully wraps the prior bullish body', () => {
    const prior = candle({ open: 9, close: 10, high: 10.2, low: 8.8 })
    const engulf = candle({ open: 11, close: 8 })
    expect(isBearishEngulfing(engulf, prior)).toBe(true)
  })

  it('rejects a bearish engulfing candidate when the prior candle is a doji', () => {
    const priorDoji = candle({ open: 9.5, close: 9.49, high: 11, low: 8 })
    const engulf = candle({ open: 11, close: 8 })
    expect(isBearishEngulfing(engulf, priorDoji)).toBe(false)
  })
})

describe('isMorningStar / isEveningStar (03_ADVANCED_TECHNIQUES.md sec 3)', () => {
  it('detects a valid morning star: large bearish -> small candle closing below it -> large bullish closing >=50% into c1 body', () => {
    const c1 = candle({ open: 10, close: 9, high: 10.2, low: 8.8 }) // body 1, midpoint 9.5
    const c2 = candle({ open: 8.9, close: 8.7, high: 9.0, low: 8.6 }) // small body 0.2, closes below c1.close(9)
    const c3 = candle({ open: 8.8, close: 9.8, high: 10, low: 8.7 }) // closes at midpoint exactly
    expect(isMorningStar(c1, c2, c3)).toBe(true)
  })

  it('rejects a morning star when the middle candle is not small (body >= half of c1 body)', () => {
    const c1 = candle({ open: 10, close: 9, high: 10.2, low: 8.8 })
    const c2 = candle({ open: 8.9, close: 8.0, high: 9.0, low: 7.9 }) // body 0.9 >= 0.5
    const c3 = candle({ open: 8.8, close: 9.8, high: 10, low: 8.7 })
    expect(isMorningStar(c1, c2, c3)).toBe(false)
  })

  it('rejects a morning star when the middle candle does not close below c1.close', () => {
    const c1 = candle({ open: 10, close: 9, high: 10.2, low: 8.8 })
    const c2 = candle({ open: 9.1, close: 9.5, high: 9.6, low: 9.0 }) // closes above c1.close(9)
    const c3 = candle({ open: 8.8, close: 9.8, high: 10, low: 8.7 })
    expect(isMorningStar(c1, c2, c3)).toBe(false)
  })

  it('rejects a morning star when c3 does not close at least 50% into c1 body', () => {
    const c1 = candle({ open: 10, close: 9, high: 10.2, low: 8.8 }) // midpoint 9.5
    const c2 = candle({ open: 8.9, close: 8.7, high: 9.0, low: 8.6 })
    const c3 = candle({ open: 8.8, close: 9.2, high: 9.3, low: 8.7 }) // closes below midpoint
    expect(isMorningStar(c1, c2, c3)).toBe(false)
  })

  it('rejects a morning star when c1 is a doji (no real bearish body to reverse out of)', () => {
    const c1 = candle({ open: 9.5, close: 9.49, high: 9.6, low: 9.4 }) // tiny body, wide-ish range -> doji
    const c2 = candle({ open: 8.9, close: 8.7, high: 9.0, low: 8.6 })
    const c3 = candle({ open: 8.8, close: 9.8, high: 10, low: 8.7 })
    expect(isMorningStar(c1, c2, c3)).toBe(false)
  })

  it('detects a valid evening star: large bullish -> small candle closing above it -> large bearish closing >=50% into c1 body', () => {
    const c1 = candle({ open: 9, close: 10, high: 10.2, low: 8.8 }) // body 1, midpoint 9.5
    const c2 = candle({ open: 10.1, close: 10.3, high: 10.4, low: 10.0 }) // small body 0.2, closes above c1.close(10)
    const c3 = candle({ open: 10.2, close: 9.2, high: 10.3, low: 9.0 }) // closes below midpoint 9.5
    expect(isEveningStar(c1, c2, c3)).toBe(true)
  })

  it('rejects an evening star when c3 does not close at least 50% into c1 body', () => {
    const c1 = candle({ open: 9, close: 10, high: 10.2, low: 8.8 }) // midpoint 9.5
    const c2 = candle({ open: 10.1, close: 10.3, high: 10.4, low: 10.0 })
    const c3 = candle({ open: 10.2, close: 9.8, high: 10.3, low: 9.7 }) // closes above midpoint
    expect(isEveningStar(c1, c2, c3)).toBe(false)
  })
})

describe('isTweezerBottom / isTweezerTop (03_ADVANCED_TECHNIQUES.md sec 3)', () => {
  const pipSize = 0.0001 // e.g. EUR/USD

  it('detects matching lows within tolerance', () => {
    const c1 = candle({ open: 1.1005, close: 1.101, high: 1.1015, low: 1.1 })
    const c2 = candle({ open: 1.1012, close: 1.1008, high: 1.1018, low: 1.10015 })
    expect(isTweezerBottom(c1, c2, 2, pipSize)).toBe(true) // diff 0.00015 <= 0.0002
  })

  it('rejects lows outside tolerance', () => {
    const c1 = candle({ open: 1.1005, close: 1.101, high: 1.1015, low: 1.1 })
    const c2 = candle({ open: 1.1032, close: 1.1028, high: 1.1035, low: 1.103 })
    expect(isTweezerBottom(c1, c2, 2, pipSize)).toBe(false) // diff 0.003 > 0.0002
  })

  it('rejects a tweezer bottom when either candle is a doji', () => {
    const dojiC1 = candle({ open: 1.1, close: 1.10001, high: 1.1015, low: 1.0985 }) // wide range, tiny body
    const c2 = candle({ open: 1.1012, close: 1.1008, high: 1.1018, low: 1.10015 })
    expect(isTweezerBottom(dojiC1, c2, 2, pipSize)).toBe(false)
  })

  it('detects matching highs within tolerance', () => {
    const c1 = candle({ open: 1.1005, close: 1.1, high: 1.102, low: 1.0995 })
    const c2 = candle({ open: 1.1008, close: 1.1012, high: 1.10215, low: 1.1002 })
    expect(isTweezerTop(c1, c2, 2, pipSize)).toBe(true) // diff 0.00015 <= 0.0002
  })

  it('rejects highs outside tolerance', () => {
    const c1 = candle({ open: 1.1005, close: 1.1, high: 1.102, low: 1.0995 })
    const c2 = candle({ open: 1.1008, close: 1.103, high: 1.105, low: 1.0995 })
    expect(isTweezerTop(c1, c2, 2, pipSize)).toBe(false)
  })
})

describe('isBullishVariation / isBearishVariation (01_FUNDAMENTALS.md sec 9)', () => {
  it('confirms a bullish variation: bullish candle closes above prior bearish candle open', () => {
    const prior = candle({ open: 10, close: 9, high: 10.2, low: 8.8 })
    const confirm = candle({ open: 9, close: 10.5, high: 10.6, low: 8.9 })
    expect(isBullishVariation(confirm, prior)).toBe(true)
  })

  it('rejects a bullish variation when the close only reaches (not exceeds) the prior open', () => {
    const prior = candle({ open: 10, close: 9, high: 10.2, low: 8.8 })
    const confirm = candle({ open: 9, close: 10, high: 10.1, low: 8.9 }) // close === prior.open
    expect(isBullishVariation(confirm, prior)).toBe(false)
  })

  it('rejects a bullish variation when the prior candle is a doji ("Doji = ignore")', () => {
    const priorDoji = candle({ open: 10, close: 9.99, high: 10.5, low: 9.5 })
    const confirm = candle({ open: 9, close: 10.5, high: 10.6, low: 8.9 })
    expect(isBullishVariation(confirm, priorDoji)).toBe(false)
  })

  it('confirms a bearish variation: bearish candle closes below prior bullish candle open', () => {
    const prior = candle({ open: 9, close: 10, high: 10.2, low: 8.8 })
    const confirm = candle({ open: 10, close: 8.5, high: 10.1, low: 8.4 })
    expect(isBearishVariation(confirm, prior)).toBe(true)
  })

  it('rejects a bearish variation when the confirming candle is itself a doji', () => {
    const prior = candle({ open: 9, close: 10, high: 10.2, low: 8.8 })
    const confirmDoji = candle({ open: 9, close: 9.01, high: 9.5, low: 8.5 })
    expect(isBearishVariation(confirmDoji, prior)).toBe(false)
  })
})
