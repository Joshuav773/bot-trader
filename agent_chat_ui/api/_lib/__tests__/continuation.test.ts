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

// Shared H4 fixture for the LONG cases: a clean 5-bar fractal swing low at index 2 (217.315) and
// a clean 5-bar fractal swing high at index 7 (218.015 -- the level broken in the real
// 2026-07-15 GBP/JPY case). All other candles are flat spacers (high 217.70 / low 217.40) so no
// stray fractals form, same technique as swings.test.ts / confluence.test.ts.
function gbpjpyH4Candles(): OhlcCandle[] {
  const baseHigh = 217.7
  const baseLow = 217.4
  const anchors: Record<number, Partial<OhlcCandle>> = {
    2: { high: baseHigh, low: 217.315, open: 217.5, close: 217.6 }, // swing low (target-leg anchor)
    7: { high: 218.015, low: baseLow, open: 217.9, close: 218.0 }, // swing high (the LEVEL)
  }
  return Array.from({ length: 15 }, (_, i) => {
    const a = anchors[i]
    return {
      time: `t${i}`,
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
    expect(level?.time).toBe('t7')
  })

  it('picks the most recent confirmed H4 swing low for SHORT', () => {
    const level = findBreakLevel(gbpjpyH4Candles(), 'SHORT')
    expect(level?.price).toBeCloseTo(217.315, 6)
    expect(level?.time).toBe('t2')
  })

  it('returns undefined when there are no fractal swings', () => {
    const flat: OhlcCandle[] = Array.from({ length: 10 }, (_, i) => ({ time: `t${i}`, high: 1, low: 1, open: 1, close: 1 }))
    expect(findBreakLevel(flat, 'LONG')).toBeUndefined()
    expect(findBreakLevel(flat, 'SHORT')).toBeUndefined()
  })
})

describe('findBreakCandle', () => {
  const level = 218.015

  it('finds the first candle whose CLOSE clears the level', () => {
    const h1: OhlcCandle[] = [
      { time: 't0', open: 217.8, high: 217.85, low: 217.75, close: 217.82 },
      { time: 't1', open: 218.0, high: 218.05, low: 217.88, close: 218.03 },
    ]
    const brk = findBreakCandle(h1, level, 't-1', 'LONG')
    expect(brk?.index).toBe(1)
    expect(brk?.candle.close).toBeCloseTo(218.03, 6)
  })

  it('does NOT count a half-close: wick clears the level but close does not', () => {
    // 01_FUNDAMENTALS §3/§5: "half-closes do NOT count" -- the close, not the wick, must clear it.
    const h1: OhlcCandle[] = [
      { time: 't0', open: 217.9, high: 218.05, low: 217.85, close: 217.95 }, // wick pokes above, close doesn't
    ]
    expect(findBreakCandle(h1, level, 't-1', 'LONG')).toBeUndefined()
  })

  it('mirrors for SHORT: first candle whose close drops below the level', () => {
    const h1: OhlcCandle[] = [
      { time: 't0', open: 217.4, high: 217.45, low: 217.35, close: 217.4 },
      { time: 't1', open: 217.32, high: 217.35, low: 217.2, close: 217.28 },
    ]
    const brk = findBreakCandle(h1, 217.315, 't-1', 'SHORT')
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

describe('findRetest', () => {
  const level = 218.015
  const breakCandle: OhlcCandle = { time: 't0', open: 218.0, high: 218.05, low: 217.88, close: 218.03 }

  it('finds the retest candle whose low comes within tolerance of the level', () => {
    const h1: OhlcCandle[] = [
      breakCandle,
      { time: 't1', open: 217.98, high: 218.56, low: 217.959, close: 218.54 },
    ]
    const retest = findRetest(h1, 0, breakCandle, level, 'LONG', 'GBP_JPY')
    expect(retest?.index).toBe(1)
    expect(retest?.candle.low).toBeCloseTo(217.959, 6)
  })

  it('rejects a failed break: a completed close back below the level before any retest low', () => {
    const h1: OhlcCandle[] = [
      breakCandle,
      { time: 't1', open: 218.0, high: 218.02, low: 217.95, close: 217.99 }, // closes back below -- failed
    ]
    expect(findRetest(h1, 0, breakCandle, level, 'LONG', 'GBP_JPY')).toBeUndefined()
  })

  it('returns undefined when price runs away without ever pulling back near the level', () => {
    const h1: OhlcCandle[] = [
      breakCandle,
      { time: 't1', open: 218.1, high: 218.3, low: 218.2, close: 218.3 }, // low 218.2 is 0.185 away, > 0.1 tolerance
      { time: 't2', open: 218.3, high: 218.5, low: 218.4, close: 218.5 },
    ]
    expect(findRetest(h1, 0, breakCandle, level, 'LONG', 'GBP_JPY')).toBeUndefined()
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

describe('findBreakRetest -- the 2026-07-15 GBP/JPY validation case', () => {
  // H4 level 218.015 broken by an H1 close of 218.03 at 13:00 UTC ("t2"); the next H1 candle
  // ("t3") dipped to 217.959 (retest) and closed 218.54, engulfing the break candle's small body
  // -- the exact confirmed continuation the doc case describes, which then ran to 219.615.
  function gbpjpyH1Candles(): OhlcCandle[] {
    return [
      { time: 't0', open: 217.8, high: 217.85, low: 217.75, close: 217.82 },
      { time: 't1', open: 217.82, high: 217.9, low: 217.8, close: 217.88 },
      { time: 't2', open: 218.0, high: 218.05, low: 217.88, close: 218.03 }, // break candle
      { time: 't3', open: 217.98, high: 218.56, low: 217.959, close: 218.54 }, // retest + confirmation
      { time: 't4', open: 218.54, high: 218.7, low: 218.45, close: 218.65 },
    ]
  }

  it('catches the break -> retest -> engulfing-confirmation shape and computes entry/stop/targets', () => {
    const result = findBreakRetest('GBP_JPY', gbpjpyH4Candles(), gbpjpyH1Candles())
    expect(result).toBeDefined()
    const setup = result as BreakRetestSetup
    expect(setup.direction).toBe('LONG')
    expect(setup.level).toBeCloseTo(218.015, 6)
    expect(setup.levelTime).toBe('t7')
    expect(setup.breakCandleTime).toBe('t2')
    expect(setup.retestCandleTime).toBe('t3')
    expect(setup.entry).toBeCloseTo(218.54, 6)
    expect(setup.stop).toBeCloseTo(217.909, 6)
    expect(setup.targets[0]).toBeCloseTo(218.715, 6)
    expect(setup.targets[1]).toBeCloseTo(219.065, 6)
    expect(setup.confirmation).toEqual({ type: 'engulfing', pass: true })
  })

  it('rejects a failed break: price closes back below the level before retesting', () => {
    const h1: OhlcCandle[] = [
      { time: 't0', open: 217.8, high: 217.85, low: 217.75, close: 217.82 },
      { time: 't1', open: 217.82, high: 217.9, low: 217.8, close: 217.88 },
      { time: 't2', open: 218.0, high: 218.05, low: 217.88, close: 218.03 }, // break candle
      { time: 't3', open: 218.0, high: 218.02, low: 217.95, close: 217.99 }, // closes back below level -- failed
      { time: 't4', open: 217.99, high: 218.0, low: 217.9, close: 217.95 },
    ]
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), h1)).toBeUndefined()
  })

  it('rejects a stale retest: the confirmation candle is older than the last 3 completed H1 candles', () => {
    const h1: OhlcCandle[] = [
      { time: 't0', open: 217.8, high: 217.85, low: 217.75, close: 217.82 }, // break candle
      { time: 't0b', open: 218.0, high: 218.05, low: 217.88, close: 218.03 },
      { time: 't1', open: 217.98, high: 218.56, low: 217.959, close: 218.54 }, // retest + confirmation (too old below)
      { time: 't2', open: 218.54, high: 218.6, low: 218.5, close: 218.58 },
      { time: 't3', open: 218.58, high: 218.65, low: 218.55, close: 218.62 },
      { time: 't4', open: 218.62, high: 218.7, low: 218.58, close: 218.66 },
      { time: 't5', open: 218.66, high: 218.75, low: 218.62, close: 218.7 },
      { time: 't6', open: 218.7, high: 218.8, low: 218.66, close: 218.75 },
    ]
    // Break at index 1, retest+confirmation at index 2; series length 8 -> freshCutoff = 5.
    // 2 < 5, so the (otherwise valid) setup is rejected as stale.
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), h1)).toBeUndefined()
  })

  it('returns undefined when price runs without ever pulling back for a retest', () => {
    const h1: OhlcCandle[] = [
      { time: 't0', open: 217.8, high: 217.85, low: 217.75, close: 217.82 },
      { time: 't1', open: 218.0, high: 218.05, low: 217.88, close: 218.03 }, // break candle
      { time: 't2', open: 218.1, high: 218.3, low: 218.2, close: 218.3 }, // runs away, no pullback near level
      { time: 't3', open: 218.3, high: 218.5, low: 218.4, close: 218.5 },
      { time: 't4', open: 218.5, high: 218.7, low: 218.6, close: 218.7 },
    ]
    expect(findBreakRetest('GBP_JPY', gbpjpyH4Candles(), h1)).toBeUndefined()
  })
})

describe('findBreakRetest -- SHORT mirror', () => {
  // H4: swing high 1.2100 (index 2, the target-leg anchor) and swing low 1.2000 (index 7, the
  // LEVEL broken downward). Mirror of the GBP/JPY fixture at EUR/USD-style pip scale.
  function eurusdH4Candles(): OhlcCandle[] {
    const baseHigh = 1.206
    const baseLow = 1.203
    const anchors: Record<number, Partial<OhlcCandle>> = {
      2: { high: 1.21, low: baseLow, open: 1.205, close: 1.208 }, // swing high (target-leg anchor)
      7: { high: baseHigh, low: 1.2, open: 1.203, close: 1.201 }, // swing low (the LEVEL)
    }
    return Array.from({ length: 15 }, (_, i) => {
      const a = anchors[i]
      return {
        time: `t${i}`,
        high: a?.high ?? baseHigh,
        low: a?.low ?? baseLow,
        open: a?.open ?? 1.204,
        close: a?.close ?? 1.205,
      }
    })
  }

  function eurusdH1Candles(): OhlcCandle[] {
    return [
      { time: 't0', open: 1.201, high: 1.2015, low: 1.2005, close: 1.201 }, // above level, no break yet
      { time: 't1', open: 1.2, high: 1.2005, low: 1.198, close: 1.1985 }, // break candle: close < 1.2000
      { time: 't2', open: 1.2002, high: 1.2008, low: 1.194, close: 1.195 }, // retest (high near level) + confirmation
      { time: 't3', open: 1.195, high: 1.1955, low: 1.19, close: 1.191 },
    ]
  }

  it('catches the mirrored SHORT break -> retest -> engulfing-confirmation shape', () => {
    const result = findBreakRetest('EUR_USD', eurusdH4Candles(), eurusdH1Candles())
    expect(result).toBeDefined()
    const setup = result as BreakRetestSetup
    expect(setup.direction).toBe('SHORT')
    expect(setup.level).toBeCloseTo(1.2, 6)
    expect(setup.levelTime).toBe('t7')
    expect(setup.breakCandleTime).toBe('t1')
    expect(setup.retestCandleTime).toBe('t2')
    expect(setup.entry).toBeCloseTo(1.195, 6)
    // stop = max(retest high, level) + 5 pips = max(1.2008, 1.2000) + 0.0005 = 1.2013
    expect(setup.stop).toBeCloseTo(1.2013, 6)
    // legDistance = swingHigh - level = 1.21 - 1.2 = 0.01
    expect(setup.targets[0]).toBeCloseTo(1.19, 6)
    expect(setup.targets[1]).toBeCloseTo(1.185, 6)
    expect(setup.confirmation).toEqual({ type: 'engulfing', pass: true })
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
