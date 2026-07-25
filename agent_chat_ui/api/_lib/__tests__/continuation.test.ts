import { describe, expect, it } from 'vitest'
import {
  checkConfirmation,
  computeStop,
  computeTargets,
  findBreakCandle,
  findBreakLevel,
  findBreakRetest,
  findConfirmation,
  findRetest,
  type BreakRetestSetup,
} from '../continuation.js'
import type { OhlcCandle } from '../swings.js'

// Real, cross-correlated timestamps (2026-07-17 fix): the break (rule 2) now lives on H4 while
// the retest/confirmation (rules 3-4) live on H1 -- two different arrays that must line up in
// real time, not just by shared index. H4 candles are 4h apart starting at this anchor; h1At(n)
// gives hourly candles from the same anchor so tests can place H1 events precisely relative to a
// given H4 candle's timestamp.
const H4_START = Date.parse('2026-07-14T01:00:00Z')
function h4Time(i: number): string {
  return new Date(H4_START + i * 4 * 3600 * 1000).toISOString()
}
function h1At(h4Index: number, hourOffset: number): string {
  return new Date(H4_START + h4Index * 4 * 3600 * 1000 + hourOffset * 3600 * 1000).toISOString()
}

// Shared H4 fixture for the LONG cases: a clean 5-bar fractal swing low at index 2 (217.315,
// the target-leg anchor) and a clean 5-bar fractal swing high at index 7 (218.015 -- the level
// broken in the real 2026-07-15 GBP/JPY case). Indices 8-9 are flat spacers that confirm 7 as a
// fractal from the right (highs below 218.015, so they don't out-rank it). The BREAK sits at
// indices 13-14 -- the LAST two candles of the 15-length array, deliberately outside
// findSwingHighs' confirmable range (a candidate at index i needs `lookaround`=2 full candles
// after it to even be evaluated) -- so no matter how high their own highs go, they can never
// register as a new, even-higher swing high that would silently outrank index 7 as "the most
// recent" level (an earlier version of this fixture put the break at 10-11, which DID get
// re-picked as the level -- caught by the tests failing, not reasoned out in advance).
function gbpjpyH4Candles(): OhlcCandle[] {
  const baseHigh = 217.7
  const baseLow = 217.4
  const anchors: Record<number, Partial<OhlcCandle>> = {
    2: { high: baseHigh, low: 217.315, open: 217.5, close: 217.6 }, // swing low (target-leg anchor)
    7: { high: 218.015, low: baseLow, open: 217.9, close: 218.0 }, // swing high (the LEVEL)
    // Break candles sit at 13-14 -- the last two indices of a 15-length array -- so they fall
    // outside findSwingHighs' confirmable range (i < length - lookaround) and can NEVER register
    // as a new, even-higher swing high that would outrank index 7 as "the most recent" level,
    // regardless of how high their own highs/lows go.
    13: { high: 218.02, low: 217.98, open: 217.99, close: 218.02 }, // break candle 1: close > level
    14: { high: 218.05, low: 217.99, open: 218.0, close: 218.03 }, // break candle 2: close > level
  }
  return Array.from({ length: 15 }, (_, i) => {
    const a = anchors[i]
    return {
      time: h4Time(i),
      high: a?.high ?? baseHigh,
      low: a?.low ?? baseLow,
      open: a?.open ?? 217.5,
      close: a?.close ?? 217.6,
    }
  })
}

describe('findBreakLevel', () => {
  it('picks the most recent confirmed H4 swing high for LONG', () => {
    const level = findBreakLevel(gbpjpyH4Candles(), 'LONG')
    expect(level?.price).toBeCloseTo(218.015, 6)
    expect(level?.time).toBe(h4Time(7))
  })

  it('picks the most recent confirmed H4 swing low for SHORT', () => {
    const level = findBreakLevel(gbpjpyH4Candles(), 'SHORT')
    expect(level?.price).toBeCloseTo(217.315, 6)
    expect(level?.time).toBe(h4Time(2))
  })

  it('returns undefined when there are no fractal swings', () => {
    const flat: OhlcCandle[] = Array.from({ length: 10 }, (_, i) => ({ time: `t${i}`, high: 1, low: 1, open: 1, close: 1 }))
    expect(findBreakLevel(flat, 'LONG')).toBeUndefined()
    expect(findBreakLevel(flat, 'SHORT')).toBeUndefined()
  })
})

describe('findBreakCandle -- same-timeframe rule (2026-07-17 fix)', () => {
  const level = 218.015

  it('requires TWO consecutive H4 closes beyond the level, reports the second as the break', () => {
    const brk = findBreakCandle(gbpjpyH4Candles(), level, h4Time(7), 'LONG')
    expect(brk?.index).toBe(14)
    expect(brk?.candle.time).toBe(h4Time(14))
    expect(brk?.candle.close).toBeCloseTo(218.03, 6)
  })

  it('does NOT count a single close: one H4 candle beyond the level with no confirming second', () => {
    const h4: OhlcCandle[] = [
      { time: h4Time(0), open: 217.9, high: 218.05, low: 217.85, close: 218.03 }, // clears level once...
      { time: h4Time(1), open: 218.0, high: 218.02, low: 217.9, close: 217.95 }, // ...but this one doesn't
    ]
    expect(findBreakCandle(h4, level, 't-1', 'LONG')).toBeUndefined()
  })

  it('does NOT count a half-close: wick clears the level but close does not, on either candle', () => {
    // 01_FUNDAMENTALS §3/§5: "half-closes do NOT count" -- the close, not the wick, must clear it.
    const h4: OhlcCandle[] = [
      { time: h4Time(0), open: 217.9, high: 218.05, low: 217.85, close: 217.95 }, // wick pokes above, close doesn't
      { time: h4Time(1), open: 217.95, high: 218.03, low: 217.9, close: 217.98 }, // same
    ]
    expect(findBreakCandle(h4, level, 't-1', 'LONG')).toBeUndefined()
  })

  it('mirrors for SHORT: two consecutive H4 closes below the level', () => {
    const h4: OhlcCandle[] = [
      { time: h4Time(0), open: 217.4, high: 217.45, low: 217.31, close: 217.31 },
      { time: h4Time(1), open: 217.31, high: 217.32, low: 217.2, close: 217.28 },
    ]
    const brk = findBreakCandle(h4, 217.315, 't-1', 'SHORT')
    expect(brk?.index).toBe(1)
  })
})

describe('checkConfirmation', () => {
  const level = 218.015

  it('confirms via a lower wick >= body (hammer/rejection shape)', () => {
    const prior: OhlcCandle = { time: 't0', open: 217.5, high: 217.6, low: 217.3, close: 217.4 }
    const candle: OhlcCandle = { time: 't1', open: 218.1, high: 218.2, low: 217.0, close: 218.5 } // deep lower wick, small body
    const result = checkConfirmation(candle, prior, level, 'LONG')
    expect(result).toEqual({ type: 'lower-wick', pass: true })
  })

  it('confirms via a body engulfing the prior candle (the 2026-07-15 GBP/JPY shape)', () => {
    const prior: OhlcCandle = { time: 't0', open: 218.0, high: 218.05, low: 217.88, close: 218.03 } // break candle
    const candle: OhlcCandle = { time: 't1', open: 217.98, high: 218.56, low: 217.959, close: 218.54 } // retest candle
    const result = checkConfirmation(candle, prior, level, 'LONG')
    expect(result).toEqual({ type: 'engulfing', pass: true })
  })

  it('rejects when close does not clear the level even if the shape looks right', () => {
    const prior: OhlcCandle = { time: 't0', open: 217.5, high: 217.6, low: 217.3, close: 217.4 }
    const candle: OhlcCandle = { time: 't1', open: 217.9, high: 218.0, low: 216.9, close: 218.0 } // close 218.0 < level 218.015
    expect(checkConfirmation(candle, prior, level, 'LONG').pass).toBe(false)
  })

  it('rejects a bearish candle for a LONG confirmation regardless of shape', () => {
    const prior: OhlcCandle = { time: 't0', open: 217.5, high: 217.6, low: 217.3, close: 217.4 }
    const candle: OhlcCandle = { time: 't1', open: 218.6, high: 218.7, low: 217.0, close: 218.1 } // close < open
    expect(checkConfirmation(candle, prior, level, 'LONG').pass).toBe(false)
  })
})

describe('findRetest -- now time-bounded against the H4 break candle (2026-07-17)', () => {
  const level = 218.015
  const breakCandle: OhlcCandle = { time: h4Time(14), open: 218.0, high: 218.05, low: 217.99, close: 218.03 }

  it('finds the retest candle whose low comes within tolerance of the level, after the break time', () => {
    // Tolerance here is 10 pips = 0.1 for a JPY pair -- the "before qualifying" candle's low must
    // sit clearly outside that (0.235 away) or it would itself accidentally register as the
    // retest, which is exactly the bug an earlier version of this fixture had.
    const h1: OhlcCandle[] = [
      { time: h1At(14, 1), open: 218.2, high: 218.3, low: 218.25, close: 218.28 }, // before qualifying, well clear
      { time: h1At(14, 2), open: 217.98, high: 218.56, low: 217.959, close: 218.54 }, // the retest
    ]
    const retest = findRetest(h1, breakCandle.time, breakCandle, level, 'LONG', 'GBP_JPY')
    expect(retest?.candle.low).toBeCloseTo(217.959, 6)
  })

  it('ignores H1 candles at or before the break time (time boundary honored)', () => {
    const h1: OhlcCandle[] = [
      { time: h1At(14, 0), open: 217.98, high: 218.0, low: 217.959, close: 217.99 }, // AT break time -- must be skipped
    ]
    expect(findRetest(h1, breakCandle.time, breakCandle, level, 'LONG', 'GBP_JPY')).toBeUndefined()
  })

  it('rejects a failed break: a completed close back below the level before any retest low', () => {
    const h1: OhlcCandle[] = [
      { time: h1At(14, 1), open: 218.0, high: 218.02, low: 217.95, close: 217.99 }, // closes back below -- failed
    ]
    expect(findRetest(h1, breakCandle.time, breakCandle, level, 'LONG', 'GBP_JPY')).toBeUndefined()
  })

  it('returns undefined when price runs away without ever pulling back near the level', () => {
    const h1: OhlcCandle[] = [
      { time: h1At(14, 1), open: 218.1, high: 218.3, low: 218.2, close: 218.3 }, // low 218.2 is 0.185 away, > 0.1 tolerance
      { time: h1At(14, 2), open: 218.3, high: 218.5, low: 218.4, close: 218.5 },
    ]
    expect(findRetest(h1, breakCandle.time, breakCandle, level, 'LONG', 'GBP_JPY')).toBeUndefined()
  })
})

describe('computeTargets', () => {
  it('LONG: projects the break-leg distance from the level, then 1.5x that distance', () => {
    const targets = computeTargets(gbpjpyH4Candles(), 218.015, 'LONG')
    // legDistance = level - swingLow = 218.015 - 217.315 = 0.7
    expect(targets?.[0]).toBeCloseTo(218.715, 6)
    expect(targets?.[1]).toBeCloseTo(219.065, 6)
  })

  it('returns undefined when no opposing H4 swing exists', () => {
    const flat: OhlcCandle[] = Array.from({ length: 10 }, (_, i) => ({ time: `t${i}`, high: 1, low: 1, open: 1, close: 1 }))
    expect(computeTargets(flat, 218.015, 'LONG')).toBeUndefined()
  })
})

describe('computeStop', () => {
  it('LONG: min(retest low, level) minus 5 pips', () => {
    const retest: OhlcCandle = { time: 't1', open: 217.98, high: 218.56, low: 217.959, close: 218.54 }
    // pipSize('GBP_JPY') = 0.01, so buffer = 0.05
    expect(computeStop(retest, 218.015, 'LONG', 'GBP_JPY')).toBeCloseTo(217.909, 6)
  })
})

describe('findBreakRetest -- the 2026-07-15 GBP/JPY validation case, re-verified under the same-timeframe fix', () => {
  // H4 level 218.015 broken by TWO consecutive H4 closes (indices 10, 11 in gbpjpyH4Candles).
  // The H1 retest sequence starts after the break candle's (index 11) own timestamp: one hour
  // later dips to 217.959 (retest) and closes 218.54, engulfing the prior H1 candle's small body.
  function gbpjpyH1Candles(): OhlcCandle[] {
    return [
      // Tolerance is 10 pips (0.1) for a JPY pair -- this candle's low must sit clearly outside
      // that or it accidentally registers as the retest itself (same trap fixed in the standalone
      // findRetest tests above).
      { time: h1At(14, 1), open: 218.2, high: 218.3, low: 218.25, close: 218.28 },
      { time: h1At(14, 2), open: 217.98, high: 218.56, low: 217.959, close: 218.54 }, // retest + confirmation
      { time: h1At(14, 3), open: 218.54, high: 218.7, low: 218.45, close: 218.65 },
    ]
  }

  it('catches the H4 break -> H1 retest -> engulfing-confirmation shape and computes entry/stop/targets', () => {
    const result = findBreakRetest('GBP_JPY', gbpjpyH4Candles(), gbpjpyH1Candles())
    expect(result).toBeDefined()
    const setup = result as BreakRetestSetup
    expect(setup.direction).toBe('LONG')
    expect(setup.level).toBeCloseTo(218.015, 6)
    expect(setup.levelTime).toBe(h4Time(7))
    expect(setup.breakCandleTime).toBe(h4Time(14))
    expect(setup.retestCandleTime).toBe(h1At(14, 2))
    expect(setup.entry).toBeCloseTo(218.54, 6)
    expect(setup.stop).toBeCloseTo(217.909, 6)
    expect(setup.targets[0]).toBeCloseTo(218.715, 6)
    expect(setup.targets[1]).toBeCloseTo(219.065, 6)
    expect(setup.confirmation).toEqual({ type: 'engulfing', pass: true })
  })

  it('rejects a failed break: price closes back below the level before retesting', () => {
    const h1: OhlcCandle[] = [
      { time: h1At(14, 1), open: 218.0, high: 218.05, low: 217.99, close: 218.02 },
      { time: h1At(14, 2), open: 218.0, high: 218.02, low: 217.95, close: 217.99 }, // closes back below level -- failed
      { time: h1At(14, 3), open: 217.99, high: 218.0, low: 217.9, close: 217.95 },
    ]
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), h1)).toBeUndefined()
  })

  it('rejects a stale retest: the confirmation candle is older than the last 3 completed H1 candles', () => {
    const h1: OhlcCandle[] = [
      { time: h1At(14, 1), open: 217.98, high: 218.56, low: 217.959, close: 218.54 }, // retest + confirmation (too old below)
      { time: h1At(14, 2), open: 218.54, high: 218.6, low: 218.5, close: 218.58 },
      { time: h1At(14, 3), open: 218.58, high: 218.65, low: 218.55, close: 218.62 },
      { time: h1At(14, 4), open: 218.62, high: 218.7, low: 218.58, close: 218.66 },
      { time: h1At(14, 5), open: 218.66, high: 218.75, low: 218.62, close: 218.7 },
    ]
    // Retest+confirmation at index 0; series length 5 -> freshCutoff = 2. 0 < 2, rejected as stale.
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), h1)).toBeUndefined()
  })

  it('rejects a weekend-stale confirmation that array-index freshness alone would pass (rule 5b, 2026-07-24)', () => {
    // The break candle is h4Time(14) = 2026-07-16T09:00Z (a Thursday). Place the retest+confirmation
    // late Friday, then the next array element on Monday — a real FX weekend gap. The confirmation
    // sits at index 1 of a 3-element array, so the ARRAY-INDEX freshness check (freshCutoff = 0)
    // passes it; only the real-time bound (rule 5b) can catch that it is ~72h stale. A Friday
    // confirmation reading "fresh" on Monday is the exact bug bos.ts fixed on 2026-07-20.
    const weekendGap: OhlcCandle[] = [
      { time: '2026-07-17T20:00:00Z', open: 218.2, high: 218.3, low: 218.25, close: 218.28 }, // Fri, before-qualifying
      { time: '2026-07-17T21:00:00Z', open: 217.98, high: 218.56, low: 217.959, close: 218.54 }, // Fri, retest+confirmation
      { time: '2026-07-20T21:00:00Z', open: 218.54, high: 218.7, low: 218.45, close: 218.65 }, // Mon (weekend gap)
    ]
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), weekendGap)).toBeUndefined()

    // Control: the identical OHLC shape with the third candle one hour later (no weekend gap) is
    // genuinely fresh and must still be caught — proving rule 5b rejects staleness, not the shape.
    const noGap: OhlcCandle[] = [
      { time: '2026-07-17T20:00:00Z', open: 218.2, high: 218.3, low: 218.25, close: 218.28 },
      { time: '2026-07-17T21:00:00Z', open: 217.98, high: 218.56, low: 217.959, close: 218.54 },
      { time: '2026-07-17T22:00:00Z', open: 218.54, high: 218.7, low: 218.45, close: 218.65 },
    ]
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), noGap)).toBeDefined()
  })

  it('rejects a stale H4 break: more than 30 completed H4 candles have passed since the break', () => {
    // Same shape as the base fixture, but padded with 30 extra flat H4 candles after the break so
    // the break (still at index 11) is now more than BREAK_STALENESS_H4_CANDLES old.
    const base = gbpjpyH4Candles()
    const padded = [...base]
    for (let i = 0; i < 35; i++) {
      padded.push({ time: h4Time(15 + i), high: 218.05, low: 217.98, open: 218.0, close: 218.02 })
    }
    expect(findBreakRetest('GBP_JPY', padded, gbpjpyH1Candles())).toBeUndefined()
  })

  it('returns undefined when price runs without ever pulling back for a retest', () => {
    const h1: OhlcCandle[] = [
      { time: h1At(14, 1), open: 218.1, high: 218.3, low: 218.2, close: 218.3 }, // runs away, no pullback near level
      { time: h1At(14, 2), open: 218.3, high: 218.5, low: 218.4, close: 218.5 },
      { time: h1At(14, 3), open: 218.5, high: 218.7, low: 218.6, close: 218.7 },
    ]
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), h1)).toBeUndefined()
  })
})

describe('findBreakRetest -- SHORT mirror', () => {
  // H4: swing high 1.2100 (index 2, the target-leg anchor) and swing low 1.2000 (index 7, the
  // LEVEL broken downward). Break at indices 10-11 (two closes below 1.2000), mirroring the LONG
  // fixture's shape at EUR/USD-style pip scale.
  function eurusdH4Candles(): OhlcCandle[] {
    const baseHigh = 1.206
    const baseLow = 1.203
    const anchors: Record<number, Partial<OhlcCandle>> = {
      2: { high: 1.21, low: baseLow, open: 1.205, close: 1.208 }, // swing high (target-leg anchor)
      7: { high: baseHigh, low: 1.2, open: 1.203, close: 1.201 }, // swing low (the LEVEL)
      // Break at 13-14 (last two indices) -- same reasoning as the LONG fixture: outside
      // findSwingLows' confirmable range, so these can never register as a new, even-lower
      // swing low that would outrank index 7 as "the most recent" level.
      13: { high: 1.2005, low: 1.198, open: 1.2, close: 1.1985 }, // break candle 1: close < level
      14: { high: 1.199, low: 1.194, open: 1.1985, close: 1.195 }, // break candle 2: close < level
    }
    return Array.from({ length: 15 }, (_, i) => {
      const a = anchors[i]
      return {
        time: h4Time(i),
        high: a?.high ?? baseHigh,
        low: a?.low ?? baseLow,
        open: a?.open ?? 1.204,
        close: a?.close ?? 1.205,
      }
    })
  }

  function eurusdH1Candles(): OhlcCandle[] {
    return [
      { time: h1At(14, 1), open: 1.195, high: 1.1955, low: 1.194, close: 1.1948 },
      { time: h1At(14, 2), open: 1.1949, high: 1.2008, low: 1.1935, close: 1.194 }, // retest (high near level) + confirmation
      { time: h1At(14, 3), open: 1.194, high: 1.1945, low: 1.19, close: 1.191 },
    ]
  }

  it('catches the mirrored SHORT break -> retest -> engulfing-confirmation shape', () => {
    const result = findBreakRetest('EUR_USD', eurusdH4Candles(), eurusdH1Candles())
    expect(result).toBeDefined()
    const setup = result as BreakRetestSetup
    expect(setup.direction).toBe('SHORT')
    expect(setup.level).toBeCloseTo(1.2, 6)
    expect(setup.levelTime).toBe(h4Time(7))
    expect(setup.breakCandleTime).toBe(h4Time(14))
    expect(setup.retestCandleTime).toBe(h1At(14, 2))
    expect(setup.entry).toBeCloseTo(1.194, 6)
    // stop = max(retest high, level) + 5 pips = max(1.2008, 1.2000) + 0.0005 = 1.2013
    expect(setup.stop).toBeCloseTo(1.2013, 6)
    // legDistance = swingHigh - level = 1.21 - 1.2 = 0.01
    expect(setup.targets[0]).toBeCloseTo(1.19, 6)
    expect(setup.targets[1]).toBeCloseTo(1.185, 6)
    expect(setup.confirmation.pass).toBe(true)
  })
})

describe('findConfirmation', () => {
  const level = 218.015

  it('falls back to the candle immediately after the retest when the retest candle itself does not confirm', () => {
    const h1: OhlcCandle[] = [
      { time: 't0', open: 218.0, high: 218.05, low: 217.88, close: 218.03 }, // break candle
      { time: 't1', open: 218.0, high: 218.02, low: 217.959, close: 218.0 }, // retest low but close does not clear level
      { time: 't2', open: 218.0, high: 218.3, low: 217.95, close: 218.25 }, // confirms: engulfs t1's body, closes above level
    ]
    const confirmed = findConfirmation(h1, 1, level, 'LONG')
    expect(confirmed?.index).toBe(2)
    expect(confirmed?.confirmation.pass).toBe(true)
  })

  it('returns undefined when neither the retest candle nor the next one confirms', () => {
    const h1: OhlcCandle[] = [
      { time: 't0', open: 218.0, high: 218.05, low: 217.88, close: 218.03 },
      { time: 't1', open: 218.0, high: 218.02, low: 217.959, close: 217.98 }, // close below level
      { time: 't2', open: 217.98, high: 218.0, low: 217.9, close: 217.95 }, // still below level
    ]
    expect(findConfirmation(h1, 1, level, 'LONG')).toBeUndefined()
  })
})
