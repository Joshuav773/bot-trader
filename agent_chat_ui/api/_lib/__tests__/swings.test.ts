import { describe, expect, it } from 'vitest'
import {
  checkZoneChopDecay,
  checkZoneReachability,
  checkZoneStructureBreak,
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

describe('checkZoneStructureBreak — the 2026-09-26 structure-break reachability fix', () => {
  // Shared 20-row bearish (LH/LL) skeleton, same anchor spacing confluence.test.ts's bullish
  // fixtures use (swings at 2/7/12/17), mirrored bearish: H1 (older, higher) @2, L1 (older) @7,
  // H2 -- the Lower High that anchors the confirmed SHORT zone -- @12, L2 (Lower Low) @17. Flat
  // filler (high 1.3355 / low 1.335) sits strictly inside every anchor's own extreme so no stray
  // fractal forms anywhere else. idx12's open/close are chosen so deriveSwingOriginZone reproduces
  // the exact reported GBP/USD zone (1.3357-1.3387) and last-LH price (reported ~1.33873, 1.3387
  // here) byte for byte -- what happens AFTER idx12 (the `tail`, idx20+) is what each scenario
  // below varies.
  function bearishSkeleton(): OhlcCandle[] {
    const filler = { high: 1.3355, low: 1.335, open: 1.3351, close: 1.3354 }
    const anchors: Record<number, Partial<OhlcCandle>> = {
      2: { high: 1.345, low: 1.335, open: 1.3352, close: 1.3448 }, // H1 (older, higher LH candidate)
      7: { high: 1.3355, low: 1.33, open: 1.3345, close: 1.3302 }, // L1 (older)
      12: { high: 1.3387, low: 1.335, open: 1.3357, close: 1.338 }, // H2 -- the Lower High / zone anchor
      17: { high: 1.3355, low: 1.328, open: 1.335, close: 1.3282 }, // L2 -- the Lower Low
    }
    return Array.from({ length: 20 }, (_, i) => ({ time: `t${i}`, ...filler, ...anchors[i] }))
  }

  // Monotonic decline, no bounce -- price runs straight down to 1.3258/1.326-ish (the reported
  // GBP/USD price, 1.3260) with zero pullback anywhere in it. A strictly decreasing high/low
  // sequence can never contain a local peak, so no fresh swing high forms -- confirmed OR
  // provisional -- anywhere in the tail; the confirmed (stale) zone from idx12 is all there is.
  function withDeclineTail(base: OhlcCandle[]): OhlcCandle[] {
    const tail = [
      { high: 1.334, low: 1.332, open: 1.3338, close: 1.3322 },
      { high: 1.332, low: 1.33, open: 1.3318, close: 1.3302 },
      { high: 1.33, low: 1.328, open: 1.3298, close: 1.3282 },
      { high: 1.328, low: 1.326, open: 1.3278, close: 1.3262 },
      { high: 1.3262, low: 1.3255, open: 1.326, close: 1.3258 },
    ]
    return [...base, ...tail.map((c, i) => ({ time: `tail${i}`, ...c }))]
  }

  // A genuine pullback: two candles of continued decline, then a real bounce at idx22 (high
  // 1.3315, clearly below the confirmed LH at 1.3387) with only ONE candle after it (idx23) at
  // this array length -- the strict 5-bar fractal cannot confirm idx22 yet (not enough right-side
  // candles), but the relaxed/provisional detector (deriveProvisionalSwingOriginZone's own
  // mechanism) can see it already. idx22's low is set below idx21's so idx21 doesn't itself
  // become a stray confirmed swing low (irrelevant to this SHORT check, but keeps the fixture
  // clean of incidental swings).
  function withPullbackTail(base: OhlcCandle[]): OhlcCandle[] {
    const tail = [
      { high: 1.33, low: 1.328, open: 1.3298, close: 1.3282 },
      { high: 1.328, low: 1.326, open: 1.3278, close: 1.3262 },
      { high: 1.3315, low: 1.3245, open: 1.3292, close: 1.3312 }, // the bounce
      { high: 1.3305, low: 1.3285, open: 1.3303, close: 1.3287 }, // one right-side confirming candle
    ]
    return [...base, ...tail.map((c, i) => ({ time: `tail${i}`, ...c }))]
  }

  it('rejects the GBP/USD SHORT example: zone 1.3357-1.3387 against the last confirmed LH (1.3387), price fallen away with no bounce', () => {
    const candles = withDeclineTail(bearishSkeleton())
    const zone = deriveSwingOriginZone(candles, 'SHORT')!
    expect(zone).toEqual({ lo: 1.3357, hi: 1.3387 })
    const result = checkZoneStructureBreak(candles, zone, 'SHORT')
    expect(result.reachable).toBe(false)
    expect(result.reason).toMatch(/Lower High/)
  })

  it('rejects the AUD/USD SHORT example: zone sits entirely beyond the last LH, price run away in a clean decline', () => {
    // Same skeleton shape, AUD/USD-scaled: H1 0.7150, L1 0.7080, H2/LH 0.71211 (zone anchor,
    // reproducing the reported 0.71061-0.71211 zone exactly), L2 0.7070, tail declining with no
    // bounce to 0.70283 -- the reported price.
    const filler = { high: 0.709, low: 0.7085, open: 0.7086, close: 0.7089 }
    const anchors: Record<number, Partial<OhlcCandle>> = {
      2: { high: 0.715, low: 0.708, open: 0.7086, close: 0.7148 },
      7: { high: 0.709, low: 0.708, open: 0.7085, close: 0.7081 },
      12: { high: 0.71211, low: 0.709, open: 0.71061, close: 0.7118 }, // H2 / LH / zone anchor
      17: { high: 0.709, low: 0.707, open: 0.7085, close: 0.7071 }, // L2 / LL
    }
    const skeleton: OhlcCandle[] = Array.from({ length: 20 }, (_, i) => ({ time: `t${i}`, ...filler, ...anchors[i] }))
    const tail = [
      { high: 0.706, low: 0.7045 },
      { high: 0.7045, low: 0.703 },
      { high: 0.703, low: 0.7015 },
      { high: 0.7015, low: 0.70283 },
    ].map((c, i) => ({ time: `tail${i}`, open: c.high - 0.0002, close: c.low + 0.0002, ...c }))
    const candles = [...skeleton, ...tail]
    const zone = deriveSwingOriginZone(candles, 'SHORT')!
    expect(zone).toEqual({ lo: 0.71061, hi: 0.71211 })
    const result = checkZoneStructureBreak(candles, zone, 'SHORT')
    expect(result.reachable).toBe(false)
    expect(result.reason).toMatch(/Lower High/)
  })

  it('rejects the USD/JPY LONG example (mirrored): zone 157.797-158.065 sits at/below the last confirmed HL while H4 reads BULLISH and price keeps climbing away from it', () => {
    // Mirror skeleton: L1 157.5 (older), H1 158.3 (older), L2/HL 157.797 (zone anchor,
    // reproducing the reported 157.797-158.065 zone exactly), H2/HH 158.9, tail climbing with no
    // pullback to 158.824 -- the reported price.
    const filler = { high: 158.2, low: 158.1, open: 158.12, close: 158.18 }
    const anchors: Record<number, Partial<OhlcCandle>> = {
      2: { high: 158.3, low: 157.5, open: 157.55, close: 158.28 }, // L1 (older, lower)
      7: { high: 158.3, low: 158.1, open: 158.12, close: 158.28 }, // H1 (older)
      12: { high: 158.065, low: 157.797, open: 158.065, close: 157.9 }, // L2 / HL / zone anchor
      17: { high: 158.9, low: 158.1, open: 158.12, close: 158.85 }, // H2 / HH
    }
    const skeleton: OhlcCandle[] = Array.from({ length: 20 }, (_, i) => ({ time: `t${i}`, ...filler, ...anchors[i] }))
    const tail = [
      { high: 158.35, low: 158.25 },
      { high: 158.45, low: 158.35 },
      { high: 158.55, low: 158.45 },
      { high: 158.7, low: 158.6 },
      { high: 158.824, low: 158.75 },
    ].map((c, i) => ({ time: `tail${i}`, open: c.low + 0.02, close: c.high - 0.02, ...c }))
    const candles = [...skeleton, ...tail]
    const zone = deriveSwingOriginZone(candles, 'LONG')!
    expect(zone).toEqual({ lo: 157.797, hi: 158.065 })
    const result = checkZoneStructureBreak(candles, zone, 'LONG')
    expect(result.reachable).toBe(false)
    expect(result.reason).toMatch(/Higher Low/)
  })

  it('does NOT over-block a legitimate nearby pullback: a fresh (provisional) swing high closer to price clears the check even though the same candles still read bearish', () => {
    const candles = withPullbackTail(bearishSkeleton())
    // Production preference order (confluence.ts): provisional zone when one exists.
    const provisional = deriveProvisionalSwingOriginZone(candles, 'SHORT')!
    expect(provisional).toBeDefined()
    // The provisional swing (1.3315ish) is genuinely closer to price than the stale confirmed LH
    // (1.3387) -- deriveSwingOriginZone still points at the old one, unchanged by the pullback.
    const confirmed = deriveSwingOriginZone(candles, 'SHORT')!
    expect(confirmed.hi).toBe(1.3387)
    expect(provisional.hi).toBeLessThan(confirmed.hi)

    const result = checkZoneStructureBreak(candles, provisional, 'SHORT')
    expect(result.reachable).toBe(true)
  })

  it('does not block on indeterminate/insufficient structure -- a gate that can only refuse must have positive evidence first', () => {
    // Fewer than 2 swings of either kind possible at all (5 candles, default lookaround=2 can only
    // ever evaluate a single candidate index) -- structureDirection is undefined regardless of
    // the zone or claimed direction, so this must never block.
    const thin: OhlcCandle[] = [1, 2, 3, 2, 1].map((h, i) => ({
      time: `t${i}`,
      high: h,
      low: h - 1,
      open: h - 0.5,
      close: h - 0.3,
    }))
    expect(checkZoneStructureBreak(thin, { lo: 0, hi: 10 }, 'SHORT').reachable).toBe(true)
    expect(checkZoneStructureBreak(thin, { lo: 0, hi: 10 }, 'LONG').reachable).toBe(true)
  })
})
