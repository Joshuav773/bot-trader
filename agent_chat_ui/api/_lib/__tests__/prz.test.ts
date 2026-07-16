import { describe, expect, it } from 'vitest'
import { findFlippedLevels, findPrzZones } from '../prz.js'
import type { OhlcCandle } from '../swings.js'

// All fixtures use flat plateaus of EQUAL highs/lows around each anchor candle so no stray
// fractals form (same convention as swings.test.ts / confluence.test.ts's bullishWithTail) --
// only the explicitly listed anchor indices are real swing points. The flat background's
// high/low must sit strictly inside every anchor's extreme for that anchor to register as the
// intended swing (a swing high's `high` must exceed the background; a swing low's `low` must
// undercut it) and strictly outside any value an anchor should NOT register as.
function candle(i: number, overrides: Partial<OhlcCandle>, flatHigh: number, flatLow: number): OhlcCandle {
  return {
    time: `t${i}`,
    high: overrides.high ?? flatHigh,
    low: overrides.low ?? flatLow,
    open: overrides.open ?? flatLow + 0.0005,
    close: overrides.close ?? flatHigh - 0.0005,
  }
}

function buildCandles(
  n: number,
  anchors: Record<number, Partial<OhlcCandle>>,
  flatHigh = 1.34,
  flatLow = 1.32,
): OhlcCandle[] {
  return Array.from({ length: n }, (_, i) => candle(i, anchors[i] ?? {}, flatHigh, flatLow))
}

describe('findFlippedLevels — the broken-structure S/R flip (01_FUNDAMENTALS §7: half-closes do NOT count)', () => {
  it('flags a LONG flip only once a later candle FULLY CLOSES above the old swing high', () => {
    // Swing high at idx 2 (1.345, background flatHigh 1.34 so it registers as a real fractal).
    // A later candle (idx 10) fully closes above it -> flipped support.
    const candles = buildCandles(20, {
      2: { high: 1.345, low: 1.335, open: 1.336, close: 1.343 },
      10: { high: 1.35, low: 1.34, open: 1.341, close: 1.348 }, // full close above 1.345
    })
    const flips = findFlippedLevels(candles, 'LONG')
    expect(flips).toContainEqual({ level: 1.345, time: 't2' })
  })

  it('does NOT flag a flip on a wick-only breach (half-close)', () => {
    // Same swing high at idx 2, but the later candle only wicks above 1.345 -- its close stays
    // below the level, so this is a half-close and must not count as a flip.
    const candles = buildCandles(20, {
      2: { high: 1.345, low: 1.335, open: 1.336, close: 1.343 },
      10: { high: 1.35, low: 1.34, open: 1.341, close: 1.344 }, // wicks above 1.345, closes below
    })
    const flips = findFlippedLevels(candles, 'LONG')
    expect(flips.some((f) => f.level === 1.345)).toBe(false)
  })

  it('mirrors for SHORT: a swing low flips to resistance only once a later candle fully closes below it', () => {
    const candles = buildCandles(
      20,
      {
        2: { high: 1.335, low: 1.325, open: 1.334, close: 1.327 },
        10: { high: 1.32, low: 1.31, open: 1.319, close: 1.315 }, // full close below 1.325
      },
      1.34,
      1.33,
    )
    const flips = findFlippedLevels(candles, 'SHORT')
    expect(flips).toContainEqual({ level: 1.325, time: 't2' })
  })
})

describe('findPrzZones — LONG', () => {
  // Leg: swing low at idx 12 (1.1000, legStart) -> swing high at idx 17 (1.1100, legEnd) ->
  // 100-pip leg (EUR/USD pipSize 0.0001), band = max(5 pips, 8% * 100 pips = 8 pips) = 0.0008.
  // An earlier (pre-leg) swing high at idx 2 (1.1035) later gets fully closed above by the rally
  // into legEnd -- a broken-structure flip sitting inside the 61.8% PRZ band
  // (61.8% level = 1.10382, band [1.10302, 1.10462] -- 1.1035 is inside).
  function longLegCandles(): OhlcCandle[] {
    return buildCandles(
      20,
      {
        2: { high: 1.1035, low: 1.1015, open: 1.1016, close: 1.1032 }, // earlier swing high (flip source)
        12: { high: 1.1025, low: 1.1, open: 1.1005, close: 1.102 }, // legStart: swing low
        17: { high: 1.11, low: 1.108, open: 1.1082, close: 1.1098 }, // legEnd: swing high
      },
      1.103,
      1.101,
    )
  }

  it('accepts a PRZ with an independent flipped-level factor at 61.8%', () => {
    const zones = findPrzZones('EUR_USD', longLegCandles(), 'LONG')
    const zone618 = zones.find((z) => z.ratio === 0.618)
    expect(zone618).toBeDefined()
    expect(zone618!.przLevel).toBeCloseTo(1.10382, 5)
    expect(zone618!.legLo).toBeCloseTo(1.1, 10)
    expect(zone618!.legHi).toBeCloseTo(1.11, 10)
    expect(zone618!.factors.some((f) => f.name === 'Fibonacci 61.8% PRZ')).toBe(true)
    const flipFactor = zone618!.factors.find((f) => f.name === 'Flipped S/R (broken swing high)')
    expect(flipFactor).toBeDefined()
    expect(flipFactor!.level).toBeCloseTo(1.1035, 10)
  })

  it('drops the other PRZ levels on the same leg that have no independent factor nearby', () => {
    // 38.2% (1.10618) and 50% (1.105) sit nowhere near the one flip at 1.1035 -- the 2026-07-10
    // rule: a bare PRZ with no independent confluence is dropped, not returned as a zone.
    const zones = findPrzZones('EUR_USD', longLegCandles(), 'LONG')
    expect(zones.some((z) => z.ratio === 0.382)).toBe(false)
    expect(zones.some((z) => z.ratio === 0.5)).toBe(false)
    expect(zones).toHaveLength(1)
  })

  it('rejects every PRZ on a leg with zero independent confluence anywhere', () => {
    // Clean leg, no earlier swing at all -- swingHighs only has the legEnd, swingLows only has
    // the legStart, and nothing after legEnd breaks anything. No flips, no earlier-leg wicks.
    const candles = buildCandles(
      20,
      {
        12: { high: 1.2025, low: 1.2, open: 1.2005, close: 1.202 }, // legStart: swing low
        17: { high: 1.21, low: 1.208, open: 1.2082, close: 1.2085 }, // legEnd: swing high
      },
      1.209,
      1.201,
    )
    expect(findPrzZones('EUR_USD', candles, 'LONG')).toEqual([])
  })

  it('50% PRZ + flip alignment: an earlier flip centered exactly on the 50% level is accepted', () => {
    // Leg: 1.3000 (legStart, idx12) -> 1.3100 (legEnd, idx17), 100-pip leg, band = 8 pips.
    // 50% level = 1.3050. Earlier swing high at idx2 = 1.3050 (dead center of the band), later
    // fully closed above by the rally to legEnd.
    const candles = buildCandles(
      20,
      {
        2: { high: 1.305, low: 1.303, open: 1.3031, close: 1.3048 },
        12: { high: 1.3025, low: 1.3, open: 1.3005, close: 1.302 },
        17: { high: 1.31, low: 1.308, open: 1.3082, close: 1.3098 },
      },
      1.304,
      1.301,
    )
    const zones = findPrzZones('EUR_USD', candles, 'LONG')
    const zone50 = zones.find((z) => z.ratio === 0.5)
    expect(zone50).toBeDefined()
    expect(zone50!.przLevel).toBeCloseTo(1.305, 10)
    expect(zone50!.factors.find((f) => f.name === 'Flipped S/R (broken swing high)')!.level).toBeCloseTo(1.305, 10)
  })

  it('accepts a PRZ confirmed by a prior confirmed swing wick from an earlier leg (no flip needed)', () => {
    // Same 1.1000 -> 1.1100 leg, but instead of a flip, an earlier CONFIRMED SWING LOW at idx 2
    // (1.106) sits inside the 38.2% band (1.10618, band [1.10538, 1.10698]) and is never fully
    // closed below -- so it is purely a wick-S/R factor from an earlier leg, not a flip.
    const candles = buildCandles(
      20,
      {
        2: { high: 1.1075, low: 1.106, open: 1.1062, close: 1.1074 }, // earlier confirmed swing low, never broken
        12: { high: 1.1025, low: 1.1, open: 1.1005, close: 1.102 }, // legStart
        17: { high: 1.11, low: 1.108, open: 1.1082, close: 1.1098 }, // legEnd
      },
      1.109,
      1.1065,
    )
    // Sanity: idx2 must be a genuine swing low, not a flip (LONG flips only ever come from swing
    // HIGHS -- a swing low is structurally never a "flip" source under this direction).
    expect(findFlippedLevels(candles, 'LONG').some((f) => f.level === 1.106)).toBe(false)

    const zones = findPrzZones('EUR_USD', candles, 'LONG')
    const zone382 = zones.find((z) => z.ratio === 0.382)
    expect(zone382).toBeDefined()
    expect(zone382!.przLevel).toBeCloseTo(1.10618, 5)
    const wickFactor = zone382!.factors.find((f) => f.name === 'Wick S/R')
    expect(wickFactor).toBeDefined()
    expect(wickFactor!.level).toBeCloseTo(1.106, 10)
  })
})

describe('findPrzZones — SHORT mirror', () => {
  it('mirrors the LONG case: retraces UP from the leg low, gated on an independent flipped-resistance factor', () => {
    // Leg: swing high at idx 12 (1.5000, legStart) -> swing low at idx 17 (1.4900, legEnd) ->
    // 100-pip leg, band = 8 pips. Earlier swing low at idx 2 (1.4965) sits inside the 61.8% band
    // (przLevel = 1.4900 + 0.618*0.01 = 1.49618, band [1.49538, 1.49698]) and gets fully closed
    // below by the sell-off into legEnd -> flipped resistance.
    const candles = buildCandles(
      20,
      {
        2: { high: 1.4975, low: 1.4965, open: 1.4974, close: 1.4968 }, // earlier swing low (flip source)
        12: { high: 1.5, low: 1.4975, open: 1.4995, close: 1.498 }, // legStart: swing high
        17: { high: 1.492, low: 1.49, open: 1.4918, close: 1.4902 }, // legEnd: swing low
      },
      1.499,
      1.497,
    )
    const zones = findPrzZones('GBP_USD', candles, 'SHORT')
    const zone618 = zones.find((z) => z.ratio === 0.618)
    expect(zone618).toBeDefined()
    expect(zone618!.przLevel).toBeCloseTo(1.49618, 5)
    expect(zone618!.legLo).toBeCloseTo(1.49, 10)
    expect(zone618!.legHi).toBeCloseTo(1.5, 10)
    const flipFactor = zone618!.factors.find((f) => f.name === 'Flipped S/R (broken swing low)')
    expect(flipFactor).toBeDefined()
    expect(flipFactor!.level).toBeCloseTo(1.4965, 10)
  })
})

describe('findPrzZones — leg selection correctness', () => {
  it('returns no zones for LONG when a fresher confirmed swing low forms AFTER the most recent swing high', () => {
    // Swing low idx2 (1.1000) -> swing high idx7 (1.1200) -> a NEWER swing low idx12 (1.1050).
    // The most recent swing overall is the low at idx12, not the high -- the retracement has
    // already run past where a forward-looking PRZ ladder off the idx7 high would apply.
    const candles = buildCandles(
      20,
      {
        2: { high: 1.1015, low: 1.1, open: 1.1005, close: 1.101 },
        7: { high: 1.12, low: 1.1175, open: 1.1176, close: 1.1198 },
        12: { high: 1.1065, low: 1.105, open: 1.1055, close: 1.1063 },
      },
      1.107,
      1.1055,
    )
    expect(findPrzZones('EUR_USD', candles, 'LONG')).toEqual([])
  })

  it('returns no zones when there are not enough fractal swings to form a leg', () => {
    const candles = buildCandles(10, {})
    expect(findPrzZones('EUR_USD', candles, 'LONG')).toEqual([])
    expect(findPrzZones('EUR_USD', candles, 'SHORT')).toEqual([])
  })
})
