import { describe, expect, it } from 'vitest'
import { findChannel, ichimoku, levelFactorsNearZone, weeklyPivots } from '../levels.js'
import type { OhlcCandle } from '../swings.js'

function candle(i: number, high: number, low: number, close?: number, time?: string): OhlcCandle {
  return {
    time: time ?? `t${i}`,
    high,
    low,
    open: low,
    close: close ?? (high + low) / 2,
  }
}

describe('ichimoku', () => {
  it('returns undefined with fewer than 52 candles (Span B needs a 52-period window)', () => {
    const candles = Array.from({ length: 51 }, (_, i) => candle(i, 110, 100))
    expect(ichimoku(candles)).toBeUndefined()
  })

  it('computes conversion/base/spanA/spanB exactly and reads BULLISH when price closes above the cloud', () => {
    // 52 candles, high = 100+i, low = 90+i (steady uptrend so each period window has a distinct,
    // hand-computable midpoint). Last candle (i=51) close overridden to 160, well above the
    // computed cloud top.
    //   conversion (last 8, idx 44-51): high max 151, low min 134 -> mid 142.5
    //   base       (last 21, idx 31-51): high max 151, low min 121 -> mid 136
    //   spanB      (last 52, idx 0-51):  high max 151, low min 90  -> mid 120.5
    //   spanA = (142.5+136)/2 = 139.25 -> cloudTop 139.25, cloudBottom 120.5
    const candles = Array.from({ length: 52 }, (_, i) => candle(i, 100 + i, 90 + i))
    candles[51] = candle(51, 100 + 51, 90 + 51, 160)

    const reading = ichimoku(candles)
    expect(reading).toBeDefined()
    expect(reading!.conversion).toBeCloseTo(142.5, 10)
    expect(reading!.base).toBeCloseTo(136, 10)
    expect(reading!.spanA).toBeCloseTo(139.25, 10)
    expect(reading!.spanB).toBeCloseTo(120.5, 10)
    expect(reading!.cloudTop).toBeCloseTo(139.25, 10)
    expect(reading!.cloudBottom).toBeCloseTo(120.5, 10)
    expect(reading!.conversionAboveBase).toBe(true)
    expect(reading!.bias).toBe('BULLISH')
  })

  it('reads BEARISH when price closes below the cloud', () => {
    // Flat data: every window's high/low midpoint is (110+100)/2 = 105 regardless of period, so
    // conversion == base == spanB == 105 and the cloud collapses to a single value (105) --
    // isolates the bias branch from the conversion/base/spanB arithmetic already covered above.
    const candles = Array.from({ length: 55 }, (_, i) => candle(i, 110, 100))
    candles[54] = candle(54, 110, 100, 90) // close well below cloud (105)
    const reading = ichimoku(candles)
    expect(reading!.cloudTop).toBeCloseTo(105, 10)
    expect(reading!.cloudBottom).toBeCloseTo(105, 10)
    expect(reading!.bias).toBe('BEARISH')
  })

  it('reads INSIDE_CLOUD when price sits on the (collapsed) cloud', () => {
    const candles = Array.from({ length: 55 }, (_, i) => candle(i, 110, 100))
    candles[54] = candle(54, 110, 100, 105) // exactly on the flat cloud
    const reading = ichimoku(candles)
    expect(reading!.bias).toBe('INSIDE_CLOUD')
  })
})

describe('weeklyPivots', () => {
  // Prior week = Monday 2026-07-06T00:00Z (inclusive) .. Monday 2026-07-13T00:00Z (exclusive).
  // `now` sits mid-week the FOLLOWING week (2026-07-15, a Wednesday) so "this week" and "last
  // week" are unambiguous.
  const now = new Date('2026-07-15T12:00:00Z')

  it('computes P/R1-R3/S1-S3 from the prior week H/L/C via the standard floor-pivot formula', () => {
    // H = 1.1100 (2026-07-08), L = 1.0900 (2026-07-08), C = 1.1020 (2026-07-10, chronologically
    // last candle in the window).
    //   P  = (1.1100+1.0900+1.1020)/3        = 1.1006667
    //   R1 = 2P - L = 2.2013333 - 1.0900     = 1.1113333
    //   S1 = 2P - H = 2.2013333 - 1.1100     = 1.0913333
    //   R2 = P + (H-L) = 1.1006667 + 0.0200  = 1.1206667
    //   S2 = P - (H-L) = 1.1006667 - 0.0200  = 1.0806667
    //   R3 = H + 2*(P-L) = 1.1100 + 0.0213333 = 1.1313333
    //   S3 = L - 2*(H-P) = 1.0900 - 0.0186667 = 1.0713333
    const candles: OhlcCandle[] = [
      candle(0, 1.105, 1.095, 1.1, '2026-07-07T00:00:00Z'),
      candle(1, 1.11, 1.09, 1.105, '2026-07-08T00:00:00Z'), // week H/L
      candle(2, 1.108, 1.098, 1.102, '2026-07-10T00:00:00Z'), // chronologically last -> week C
      // Outside the window on both sides -- must be ignored.
      candle(3, 5.0, 5.0, 5.0, '2026-07-05T23:59:59Z'), // Sunday before the window
      candle(4, 9.0, 9.0, 9.0, '2026-07-13T00:00:00Z'), // exactly the current-week Monday boundary
    ]

    const pivots = weeklyPivots(candles, now)
    expect(pivots).toBeDefined()
    expect(pivots!.p).toBeCloseTo(1.100667, 5)
    expect(pivots!.r1).toBeCloseTo(1.111333, 5)
    expect(pivots!.s1).toBeCloseTo(1.091333, 5)
    expect(pivots!.r2).toBeCloseTo(1.120667, 5)
    expect(pivots!.s2).toBeCloseTo(1.080667, 5)
    expect(pivots!.r3).toBeCloseTo(1.131333, 5)
    expect(pivots!.s3).toBeCloseTo(1.071333, 5)
  })

  it('returns undefined when no candles fall inside the prior week window', () => {
    const candles: OhlcCandle[] = [
      candle(0, 1.1, 1.09, 1.095, '2026-06-01T00:00:00Z'),
      candle(1, 1.1, 1.09, 1.095, '2026-07-14T00:00:00Z'), // this week, not last week
    ]
    expect(weeklyPivots(candles, now)).toBeUndefined()
  })
})

describe('findChannel', () => {
  // Ascending channel: upper line through swing highs at idx9 (1.1300) -> idx19 (1.1320), lower
  // line through swing lows at idx4 (1.1000) -> idx14 (1.1020). Both slopes positive (+0.0002/idx
  // upper, +0.0002/idx lower). Background A (idx 0-19, non-anchor) sits strictly between the
  // anchors' extremes (high 1.1250 < both swing highs, low 1.1050 > both swing lows) so only the
  // four anchors register as fractals. Background B (idx 20-39, the "subsequent" touch-scan zone)
  // is deliberately far from both extrapolated line values across that whole index range (verified
  // by hand: lower line spans [1.1032, 1.1070] over idx 20-39, background B low 1.1150 is >8 pips
  // clear; upper line spans [1.1322, 1.1360], background B high 1.1200 is >12 pips clear) so no
  // candle in the base fixture produces an incidental touch.
  // `withExtraTouch`: when true, idx24 AND idx25 both get low=1.1042 (the lower line's exact
  // projected value at x=25). Setting the SAME value on two adjacent candles is deliberate --
  // a single isolated dip candle would itself satisfy the 5-bar fractal test and become a NEW
  // swing low, which would silently replace idx14 as the line's anchor (findChannel always takes
  // the *last two* swings) and invalidate every hand-computed slope/intercept above. Two equal
  // adjacent lows fail the strict "greater than every neighbor" fractal test for BOTH candles
  // (each sees the other as a non-greater neighbor), so neither registers as a swing -- only the
  // four intended anchors do. TOUCH_TOLERANCE is kept tight (0.00005) so idx24 (line value 1.1040
  // at x=24, 0.0002 away from 1.1042) does NOT also count as a touch -- only idx25, which lands
  // exactly on the line (0 distance), does.
  const TOUCH_TOLERANCE = 0.00005

  function ascendingCandles(withExtraTouch = false): OhlcCandle[] {
    const candles: OhlcCandle[] = []
    for (let i = 0; i < 40; i++) {
      if (i < 20) {
        if (i === 4) candles.push(candle(i, 1.125, 1.1)) // swing low anchor 1
        else if (i === 9) candles.push(candle(i, 1.13, 1.105)) // swing high anchor 1
        else if (i === 14) candles.push(candle(i, 1.125, 1.102)) // swing low anchor 2
        else if (i === 19) candles.push(candle(i, 1.132, 1.105)) // swing high anchor 2
        else candles.push(candle(i, 1.125, 1.105)) // background A
      } else if (withExtraTouch && (i === 24 || i === 25)) {
        candles.push(candle(i, 1.12, 1.1042))
      } else {
        candles.push(candle(i, 1.12, 1.115)) // background B
      }
    }
    return candles
  }

  it('reports touches=2 (the two founding points only) and confirmed=false with no subsequent touch', () => {
    const result = findChannel(ascendingCandles(), 'ascending', TOUCH_TOLERANCE)
    expect(result).toBeDefined()
    expect(result!.upper.slope).toBeCloseTo(0.0002, 6)
    expect(result!.lower.slope).toBeCloseTo(0.0002, 6)
    expect(result!.touches).toBe(2)
    expect(result!.confirmed).toBe(false)
  })

  it('reports touches=3 and confirmed=true once one subsequent candle wicks the lower line within tolerance', () => {
    // idx25's low sits exactly on the lower line's projected value at x=25 (1.1042); its high
    // (1.12) stays far clear of the upper line (projected ~1.1332 at x=25). idx24 shares the same
    // low (see comment above) but is 0.0002 off the line at x=24 -- outside TOUCH_TOLERANCE -- so
    // this adds exactly one touch, not two.
    const result = findChannel(ascendingCandles(true), 'ascending', TOUCH_TOLERANCE)
    expect(result).toBeDefined()
    expect(result!.touches).toBe(3)
    expect(result!.confirmed).toBe(true)
  })

  it('returns undefined when the swing geometry does not match the requested direction', () => {
    // The same ascending fixture requested as 'descending' -- both lines slope up, neither
    // matches a descending request.
    expect(findChannel(ascendingCandles(), 'descending', TOUCH_TOLERANCE)).toBeUndefined()
  })

  it('returns undefined with fewer than 2 swings on either side', () => {
    const flat = Array.from({ length: 20 }, (_, i) => candle(i, 1.12, 1.1))
    expect(findChannel(flat, 'ascending', TOUCH_TOLERANCE)).toBeUndefined()
  })

  // Descending channel: upper line through swing highs at idx4 (1.3200) -> idx19 (1.3150, lower
  // than idx4 -> negative slope), lower line through swing lows at idx9 (1.2950) -> idx14 (1.2900,
  // also lower -> negative slope). Background A/B chosen the same way as the ascending fixture,
  // hand-verified clear of both line domains over idx 20-39 (upper domain ~[1.3083,1.3147],
  // background B high 1.2950 is well below; lower domain ~[1.2650,1.2840], background B low 1.2500
  // is well below).
  function descendingCandles(withExtraTouch = false): OhlcCandle[] {
    const candles: OhlcCandle[] = []
    for (let i = 0; i < 40; i++) {
      if (i < 20) {
        if (i === 4) candles.push(candle(i, 1.32, 1.3)) // swing high anchor 1
        else if (i === 9) candles.push(candle(i, 1.31, 1.295)) // swing low anchor 1
        else if (i === 14) candles.push(candle(i, 1.31, 1.29)) // swing low anchor 2
        else if (i === 19) candles.push(candle(i, 1.315, 1.3)) // swing high anchor 2
        else candles.push(candle(i, 1.31, 1.3)) // background A
      } else if (withExtraTouch && (i === 24 || i === 25)) {
        // Same paired-equal-neighbor trick as the ascending fixture: both candles get the lower
        // line's x=25 projected value (1.2790) so neither is a strict local extremum (and so
        // neither becomes a new swing that would displace idx9/idx14 as the line's anchors).
        // idx24 sits 0.0010 off the line at x=24 (line value 1.2800) -- outside TOUCH_TOLERANCE --
        // so only idx25 (0 distance) counts as a touch.
        candles.push(candle(i, 1.295, 1.279))
      } else {
        candles.push(candle(i, 1.295, 1.25)) // background B
      }
    }
    return candles
  }

  it('mirrors for descending: touches=2/confirmed=false, then touches=3/confirmed=true with one subsequent touch', () => {
    const unconfirmed = findChannel(descendingCandles(), 'descending', TOUCH_TOLERANCE)
    expect(unconfirmed).toBeDefined()
    expect(unconfirmed!.upper.slope).toBeLessThan(0)
    expect(unconfirmed!.lower.slope).toBeLessThan(0)
    expect(unconfirmed!.touches).toBe(2)
    expect(unconfirmed!.confirmed).toBe(false)

    const confirmed = findChannel(descendingCandles(true), 'descending', TOUCH_TOLERANCE)
    expect(confirmed!.touches).toBe(3)
    expect(confirmed!.confirmed).toBe(true)
  })
})

describe('levelFactorsNearZone', () => {
  const pivots = {
    p: 1.1,
    r1: 1.11,
    r2: 1.12,
    r3: 1.13,
    s1: 1.09,
    s2: 1.08,
    s3: 1.07,
  }

  it('includes only the pivot levels and Ichimoku baseline that land inside the zone', () => {
    const zone = { lo: 1.105, hi: 1.115 }
    const factors = levelFactorsNearZone('EUR_USD', zone, { pivots, ichimokuBaseline: 1.112 })
    expect(factors).toEqual([
      { name: 'Weekly pivot R1', level: 1.11 },
      { name: 'Ichimoku base line', level: 1.112 },
    ])
  })

  it('returns an empty array when nothing lands in the zone', () => {
    const zone = { lo: 1.2, hi: 1.21 }
    expect(levelFactorsNearZone('EUR_USD', zone, { pivots, ichimokuBaseline: 1.112 })).toEqual([])
  })

  it('returns an empty array when neither pivots nor an Ichimoku baseline are supplied', () => {
    const zone = { lo: 1.105, hi: 1.115 }
    expect(levelFactorsNearZone('EUR_USD', zone, {})).toEqual([])
  })

  it('normalizes a reversed zone (hi < lo) the same way', () => {
    const reversed = { lo: 1.115, hi: 1.105 }
    const factors = levelFactorsNearZone('EUR_USD', reversed, { pivots })
    expect(factors).toEqual([{ name: 'Weekly pivot R1', level: 1.11 }])
  })
})
