import { describe, expect, it } from 'vitest'
import {
  checkZoneChopDecay,
  checkZoneReachability,
  deriveProvisionalSwingOriginZone,
  deriveSwingOriginZone,
  findSwingHighs,
  findSwingLows,
  isDistributing,
  type Candle,
  type OhlcCandle,
} from '../swings.js'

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

describe('deriveProvisionalSwingOriginZone — the 2026-07-15 freshness fix', () => {
  // A confirmed swing low early (idx 2), then a fresh sweep low at the second-to-last candle:
  // full left-side confirmation but only ONE candle after it, so the strict 5-bar fractal cannot
  // see it yet — exactly the EUR/USD 1.14060 morning sweep the gate missed.
  function freshSweepCandles(): OhlcCandle[] {
    const lows = [1.0, 1.0, 0.3, 1.0, 1.0, 1.0, 1.0, 1.0, 0.5, 0.8]
    return lows.map((low, i) => ({
      time: `t${i}`,
      low,
      high: low + 0.4,
      open: i === 8 ? 0.7 : low + 0.2,
      close: i === 8 ? 0.65 : low + 0.3,
    }))
  }

  it('finds the fresh sweep low the confirmed fractal cannot see yet (LONG)', () => {
    const candles = freshSweepCandles()
    // Confirmed detector still points at the old base…
    expect(deriveSwingOriginZone(candles, 'LONG')!.lo).toBeCloseTo(0.3, 10)
    // …while the provisional zone anchors at the fresh sweep origin (idx 8).
    const zone = deriveProvisionalSwingOriginZone(candles, 'LONG')!
    expect(zone.lo).toBeCloseTo(0.5, 10)
    expect(zone.hi).toBeCloseTo(0.7, 10)
  })

  it('returns undefined when no swing is newer than the last confirmed one', () => {
    // Monotonic rise after the confirmed swing low — no fresh local minimum exists.
    const lows = [1.0, 1.0, 0.3, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6]
    const candles: OhlcCandle[] = lows.map((low, i) => ({ time: `t${i}`, low, high: low + 0.4, open: low + 0.2, close: low + 0.3 }))
    expect(deriveProvisionalSwingOriginZone(candles, 'LONG')).toBeUndefined()
  })

  it('mirrors for SHORT: finds the fresh sweep high', () => {
    const highs = [2.0, 2.0, 3.0, 2.0, 2.0, 2.0, 2.0, 2.0, 2.7, 2.3]
    const candles: OhlcCandle[] = highs.map((high, i) => ({
      time: `t${i}`,
      high,
      low: high - 0.4,
      open: i === 8 ? 2.5 : high - 0.3,
      close: i === 8 ? 2.55 : high - 0.2,
    }))
    const zone = deriveProvisionalSwingOriginZone(candles, 'SHORT')!
    expect(zone.hi).toBeCloseTo(2.7, 10)
    expect(zone.lo).toBeCloseTo(2.5, 10)
  })
})

describe('checkZoneReachability — the 2026-07-15 GBP/JPY unreachable-watch fix', () => {
  function flatCandles(low: number, high: number, n = 15): Candle[] {
    return Array.from({ length: n }, (_, i) => ({ time: `t${i}`, low, high }))
  }

  it('flags a LONG zone below the entire recent range as unreachable', () => {
    // Every recent low sits at 217.4; the zone tops out at 216.926 — price must break the
    // near-term base to reach it (the staged GBP/JPY watch the user caught by hand).
    const result = checkZoneReachability(flatCandles(217.4, 217.9), { lo: 216.6725, hi: 216.926 }, 'LONG')
    expect(result.reachable).toBe(false)
    expect(result.reason).toMatch(/breaking the near-term base/)
  })

  it('accepts a LONG zone the recent range has actually traded into', () => {
    const candles = [...flatCandles(217.4, 217.9, 10), { time: 'dip', low: 216.9, high: 217.5 }]
    expect(checkZoneReachability(candles, { lo: 216.6725, hi: 216.926 }, 'LONG').reachable).toBe(true)
  })

  it('mirrors for SHORT: a supply zone above the entire recent range is unreachable', () => {
    const result = checkZoneReachability(flatCandles(1.13, 1.135), { lo: 1.145, hi: 1.147 }, 'SHORT')
    expect(result.reachable).toBe(false)
    expect(result.reason).toMatch(/near-term ceiling/)
  })

  it('only looks at the recent window, not ancient history', () => {
    // An old dip into the zone 20 candles ago does not make it reachable today.
    const old = { time: 'old-dip', low: 216.8, high: 217.2 }
    const candles = [old, ...flatCandles(217.4, 217.9, 14)]
    expect(checkZoneReachability(candles, { lo: 216.6725, hi: 216.926 }, 'LONG', 12).reachable).toBe(false)
  })

  it('treats an empty candle set as reachable (no evidence to block on)', () => {
    expect(checkZoneReachability([], { lo: 1, hi: 2 }, 'LONG').reachable).toBe(true)
  })
})

describe('findSwingHighs/Lows with relaxed right lookaround', () => {
  it('sees a swing with only one right-side candle when rightLookaround=1', () => {
    const lows = [1.0, 1.0, 1.0, 0.5, 0.8]
    const candles: Candle[] = lows.map((low, i) => ({ time: `t${i}`, low, high: low + 0.4 }))
    expect(findSwingLows(candles).some((s) => s.index === 3)).toBe(false) // strict fractal can't
    expect(findSwingLows(candles, 2, 1).some((s) => s.index === 3)).toBe(true) // relaxed can
  })
})

describe('checkZoneChopDecay — the 2026-07-16 USD/JPY false-positive fix', () => {
  // Reproduces the real session data: a zone touched by ~79% of recent candles (USD/JPY) vs a
  // zone touched by ~28% (GBP/USD, a genuine level).
  function candlesWithTouchRate(total: number, touching: number, zone: { lo: number; hi: number }): Candle[] {
    const out: Candle[] = []
    for (let i = 0; i < total; i++) {
      if (i < touching) out.push({ time: `t${i}`, low: zone.lo - 0.001, high: zone.hi + 0.001 })
      else out.push({ time: `t${i}`, low: zone.hi + 0.01, high: zone.hi + 0.02 }) // clear of the zone
    }
    return out
  }

  it('flags a zone touched by 23/29 recent candles as decayed (the actual USD/JPY reading)', () => {
    const zone = { lo: 161.982, hi: 162.1465 }
    const candles = candlesWithTouchRate(29, 23, zone)
    const result = checkZoneChopDecay(candles, zone)
    expect(result.decayed).toBe(true)
    expect(result.touches).toBe(23)
    expect(result.reason).toMatch(/23\/29/)
  })

  it('does not flag a zone touched by 8/29 recent candles as decayed (the actual GBP/USD reading)', () => {
    const zone = { lo: 1.34937, hi: 1.352085 }
    const candles = candlesWithTouchRate(29, 8, zone)
    const result = checkZoneChopDecay(candles, zone)
    expect(result.decayed).toBe(false)
    expect(result.touches).toBe(8)
  })

  it('does not fire on a thin sample below the minimum, even at 100% touch rate', () => {
    const zone = { lo: 1.1, hi: 1.101 }
    const candles = candlesWithTouchRate(10, 10, zone) // all touching, but only 10 candles
    const result = checkZoneChopDecay(candles, zone)
    expect(result.decayed).toBe(false)
    expect(result.sample).toBe(10)
  })

  it('sits exactly at the 50% boundary without decaying (strictly greater-than required)', () => {
    const zone = { lo: 1.1, hi: 1.101 }
    const candles = candlesWithTouchRate(30, 15, zone) // exactly 50%
    const result = checkZoneChopDecay(candles, zone)
    expect(result.decayed).toBe(false)
  })

  it('only evaluates the most recent `lookback` candles, ignoring older history', () => {
    const zone = { lo: 1.1, hi: 1.101 }
    // 25 candles clear of the zone, then 25 touching it -- with lookback=30 only the recent mix matters.
    const old = candlesWithTouchRate(25, 0, zone)
    const recent = candlesWithTouchRate(25, 25, zone)
    const result = checkZoneChopDecay([...old, ...recent], zone, 30)
    // last 30 = 5 clear (tail of `old`) + 25 touching = 25/30 touches, above 50%.
    expect(result.decayed).toBe(true)
    expect(result.sample).toBe(30)
  })
})
