import { describe, expect, it } from 'vitest'
import { findXabcdPatterns, legRatio, type HarmonicPattern } from '../harmonics.js'
import type { OhlcCandle } from '../swings.js'

// Same fixture convention as prz.test.ts / confluence.test.ts's bullishWithTail: a flat
// "background" band (flatHigh/flatLow) shared by every non-anchor candle, with each anchor candle
// overriding ONLY the extreme (high for a swing-high anchor, low for a swing-low anchor) that
// pushes it outside the background -- the untouched extreme stays at the background value so the
// anchor never accidentally registers as the OTHER kind of fractal too. Anchors are spaced 5 apart
// (>= 2*lookaround + 1) so their 5-bar-fractal windows never overlap.
function candle(i: number, overrides: Partial<OhlcCandle>, flatHigh: number, flatLow: number): OhlcCandle {
  return {
    time: `t${i}`,
    high: overrides.high ?? flatHigh,
    low: overrides.low ?? flatLow,
    open: overrides.open ?? flatLow + (flatHigh - flatLow) * 0.4,
    close: overrides.close ?? flatHigh - (flatHigh - flatLow) * 0.4,
  }
}

function buildCandles(
  n: number,
  anchors: Record<number, Partial<OhlcCandle>>,
  flatHigh: number,
  flatLow: number,
): OhlcCandle[] {
  return Array.from({ length: n }, (_, i) => candle(i, anchors[i] ?? {}, flatHigh, flatLow))
}

// ── Bullish fixture ──────────────────────────────────────────────────────
// X (low, idx 2) = 1.1000, A (high, idx 7) = 1.1100 -> XA = 0.0100 (100 pips).
// B (low, idx 12) = A - 0.5*XA = 1.1050 -- AB ratio 0.5 (inside 38.2-61.8%).
// C (high, idx 17) = B + 0.5*(B-A leg) = 1.1075 -- BC ratio 0.5 (inside 38.2-88.6%).
// Background band [1.1055, 1.1065] sits strictly between X/B (below) and A/C (above), so only the
// four anchors register as fractals.
function bullishGartleyCandles(overrides: Record<number, Partial<OhlcCandle>> = {}): OhlcCandle[] {
  return buildCandles(
    25,
    {
      2: { low: 1.1, high: 1.1065 },
      7: { high: 1.11, low: 1.1055 },
      12: { low: 1.105, high: 1.1065 },
      17: { high: 1.1075, low: 1.1055 },
      ...overrides,
    },
    1.1065,
    1.1055,
  )
}

// ── Bearish mirror fixture ───────────────────────────────────────────────
// X (high, idx 2) = 1.1100, A (low, idx 7) = 1.1000 -> XA = 0.0100.
// B (high, idx 12) = A + 0.5*XA = 1.1050 -- AB ratio 0.5.
// C (low, idx 17) = B - 0.5*(B-A leg) = 1.1025 -- BC ratio 0.5.
// Background band [1.1030, 1.1040] sits strictly between A/C (below) and X/B (above).
function bearishGartleyCandles(overrides: Record<number, Partial<OhlcCandle>> = {}): OhlcCandle[] {
  return buildCandles(
    25,
    {
      2: { high: 1.11, low: 1.104 },
      7: { low: 1.1, high: 1.103 },
      12: { high: 1.105, low: 1.103 },
      17: { low: 1.1025, high: 1.104 },
      ...overrides,
    },
    1.104,
    1.103,
  )
}

describe('legRatio', () => {
  it('computes the retracement of p2->p3 relative to p1->p2', () => {
    expect(legRatio(1.0, 1.1, 1.05)).toBeCloseTo(0.5, 10)
  })

  it('is direction-agnostic (absolute value of both legs)', () => {
    expect(legRatio(1.1, 1.0, 1.05)).toBeCloseTo(0.5, 10)
  })

  it('returns Infinity for a degenerate zero-length first leg (fails every tolerance check)', () => {
    expect(legRatio(1.1, 1.1, 1.05)).toBe(Infinity)
  })
})

describe('findXabcdPatterns — bullish gartley (02_CONFLUENCE_STRATEGY.md §5)', () => {
  it('detects the gartley completion with correct dZone/stop/targets', () => {
    const candles = bullishGartleyCandles()
    const patterns = findXabcdPatterns('EUR_USD', candles, 'LONG')
    const gartley = patterns.find((p) => p.name === 'gartley')
    expect(gartley).toBeDefined()
    const p = gartley as HarmonicPattern

    expect(p.direction).toBe('LONG')
    expect(p.x.index).toBe(2)
    expect(p.a.index).toBe(7)
    expect(p.b.index).toBe(12)
    expect(p.c.index).toBe(17)

    // D = A - 0.786*XA = 1.1100 - 0.00786 = 1.10214
    expect(p.dLevel).toBeCloseTo(1.10214, 6)
    // band = max(5*0.0001, 0.10*|D-C|=0.10*0.00536=0.000536) = 0.000536
    expect(p.dZone.lo).toBeCloseTo(1.101604, 6)
    expect(p.dZone.hi).toBeCloseTo(1.102676, 6)
    // stop = X - 5 pips = 1.1000 - 0.0005
    expect(p.stop).toBeCloseTo(1.0995, 6)
    // targets: D + 0.382*|D-A|, D + 0.618*|D-A|  (|D-A| = 0.00786)
    expect(p.targets[0]).toBeCloseTo(1.10514252, 6)
    expect(p.targets[1]).toBeCloseTo(1.10699748, 6)
  })

  it('also projects a bat variant off the same X/A/B/C swings, with its own D/zone/targets', () => {
    const candles = bullishGartleyCandles()
    const patterns = findXabcdPatterns('EUR_USD', candles, 'LONG')
    const bat = patterns.find((p) => p.name === 'bat')
    expect(bat).toBeDefined()
    const p = bat as HarmonicPattern

    // D = A - 0.886*XA = 1.1100 - 0.00886 = 1.10114
    expect(p.dLevel).toBeCloseTo(1.10114, 6)
    expect(p.dZone.lo).toBeCloseTo(1.100504, 6)
    expect(p.dZone.hi).toBeCloseTo(1.101776, 6)
    expect(p.stop).toBeCloseTo(1.0995, 6)
    expect(p.targets[0]).toBeCloseTo(1.10452452, 6)
    expect(p.targets[1]).toBeCloseTo(1.10661548, 6)
  })

  it('also projects a butterfly variant, with D beyond the X point (127.2% extension)', () => {
    const candles = bullishGartleyCandles()
    const patterns = findXabcdPatterns('EUR_USD', candles, 'LONG')
    const butterfly = patterns.find((p) => p.name === 'butterfly')
    expect(butterfly).toBeDefined()
    const p = butterfly as HarmonicPattern

    // D = A - 1.272*XA = 1.1100 - 0.01272 = 1.09728 -- below X (1.1000), a genuine extension.
    expect(p.dLevel).toBeCloseTo(1.09728, 6)
    expect(p.dLevel).toBeLessThan(p.x.price)
    expect(p.dZone.lo).toBeCloseTo(1.096258, 6)
    expect(p.dZone.hi).toBeCloseTo(1.098302, 6)
    expect(p.stop).toBeCloseTo(1.0995, 6)
    expect(p.targets[0]).toBeCloseTo(1.10213904, 6)
    expect(p.targets[1]).toBeCloseTo(1.10514096, 6)
  })
})

describe('findXabcdPatterns — ratio tolerance rejection', () => {
  it('rejects the whole quad when B retraces 75% of XA (outside 38.2-61.8% +/- 3%)', () => {
    // Same X/A/C as the valid fixture, but B = A - 0.75*XA = 1.1025 (AB ratio 0.75, well past the
    // 0.648 tolerance ceiling). Background band adjusted to stay strictly between the new B and A/C.
    const candles = buildCandles(
      25,
      {
        2: { low: 1.1, high: 1.104 },
        7: { high: 1.11, low: 1.103 },
        12: { low: 1.1025, high: 1.104 },
        17: { high: 1.1075, low: 1.103 },
      },
      1.104,
      1.103,
    )
    const patterns = findXabcdPatterns('EUR_USD', candles, 'LONG')
    expect(patterns.some((p) => p.x.index === 2)).toBe(false)
  })
})

describe('findXabcdPatterns — bearish mirror', () => {
  it('detects a bearish gartley: X=high, A=low, B=high, C=low, D=projected high', () => {
    const candles = bearishGartleyCandles()
    const patterns = findXabcdPatterns('EUR_USD', candles, 'SHORT')
    const gartley = patterns.find((p) => p.name === 'gartley')
    expect(gartley).toBeDefined()
    const p = gartley as HarmonicPattern

    expect(p.direction).toBe('SHORT')
    expect(p.x.index).toBe(2)
    expect(p.a.index).toBe(7)
    expect(p.b.index).toBe(12)
    expect(p.c.index).toBe(17)

    // D = A + 0.786*XA = 1.1000 + 0.00786 = 1.10786
    expect(p.dLevel).toBeCloseTo(1.10786, 6)
    expect(p.dZone.lo).toBeCloseTo(1.107324, 6)
    expect(p.dZone.hi).toBeCloseTo(1.108396, 6)
    // stop = X + 5 pips = 1.1100 + 0.0005
    expect(p.stop).toBeCloseTo(1.1105, 6)
    // targets fall from D back toward A: D - 0.382*|D-A|, D - 0.618*|D-A| (|D-A| = 0.00786)
    expect(p.targets[0]).toBeCloseTo(1.10485748, 6)
    expect(p.targets[1]).toBeCloseTo(1.10300252, 6)
  })
})

describe('findXabcdPatterns — stop-already-broken rejection', () => {
  it('drops the pattern once a completed candle closes beyond the X-based stop after C formed', () => {
    // Gartley/bat/butterfly stop = X - 5 pips = 1.0995. A trailing candle (idx 20, well after C at
    // 17) closes at 1.0990 -- a full close beyond the stop, invalidating the pattern per §8.
    const candles = bullishGartleyCandles({
      20: { open: 1.0993, high: 1.0995, low: 1.0985, close: 1.099 },
    })
    const patterns = findXabcdPatterns('EUR_USD', candles, 'LONG')
    expect(patterns.some((p) => p.x.index === 2)).toBe(false)
  })

  it('still detects the pattern when the trailing candle only wicks near the stop without closing beyond it', () => {
    const candles = bullishGartleyCandles({
      20: { open: 1.1, high: 1.1005, low: 1.0994, close: 1.1002 },
    })
    const patterns = findXabcdPatterns('EUR_USD', candles, 'LONG')
    expect(patterns.some((p) => p.name === 'gartley' && p.x.index === 2)).toBe(true)
  })
})
