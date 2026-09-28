import { describe, expect, it } from 'vitest'
import { findPullbackContinuation, DEFAULT_MAX_RETRACEMENT_PCT, T2_PROJECTION_MULTIPLE } from '../pullback.js'
import type { OhlcCandle } from '../swings.js'

const PAIR = 'EUR_USD' // pipSize 0.0001 throughout

// ── HTF (H4) trend fixtures — bare time labels, only structureDirection reads these ─────────────
// Same flat-spacer-plus-anchor technique as bos.test.ts/validate-bos.test.ts: two descending swing
// highs + two descending swing lows (SHORT), or two ascending of each (LONG), each far enough from
// the BASE_HIGH/BASE_LOW spacer band and 2 spacers apart to confirm under the default 5-bar fractal.
function bearishHtf(): OhlcCandle[] {
  const BASE_HIGH = 1.089
  const BASE_LOW = 1.086
  const anchors: Record<number, Partial<OhlcCandle>> = {
    2: { open: 1.087, high: 1.1, low: 1.0865, close: 1.088 }, // swing high 1 (1.10)
    7: { open: 1.0865, high: 1.0875, low: 1.08, close: 1.0855 }, // swing low 1 (1.080)
    12: { open: 1.088, high: 1.095, low: 1.0865, close: 1.089 }, // swing high 2 (1.095 < 1.10 -- LH)
    17: { open: 1.0855, high: 1.0865, low: 1.078, close: 1.0805 }, // swing low 2 (1.078 < 1.080 -- LL)
  }
  return Array.from({ length: 20 }, (_, i) => {
    const a = anchors[i]
    return { time: `h${i}`, high: a?.high ?? BASE_HIGH, low: a?.low ?? BASE_LOW, open: a?.open ?? 1.0875, close: a?.close ?? 1.0875 }
  })
}

// Mirror of bearishHtf — two ascending swing lows + two ascending swing highs (LONG).
function bullishHtf(): OhlcCandle[] {
  const BASE_HIGH = 1.09
  const BASE_LOW = 1.085
  const anchors: Record<number, Partial<OhlcCandle>> = {
    2: { open: 1.087, high: 1.0885, low: 1.08, close: 1.086 }, // swing low 1 (1.08)
    7: { open: 1.088, high: 1.095, low: 1.0865, close: 1.093 }, // swing high 1 (1.095)
    12: { open: 1.089, high: 1.0895, low: 1.082, close: 1.0875 }, // swing low 2 (1.082 > 1.08 -- HL)
    17: { open: 1.0895, high: 1.1, low: 1.088, close: 1.098 }, // swing high 2 (1.10 > 1.095 -- HH)
  }
  return Array.from({ length: 20 }, (_, i) => {
    const a = anchors[i]
    return { time: `d${i}`, high: a?.high ?? BASE_HIGH, low: a?.low ?? BASE_LOW, open: a?.open ?? 1.0875, close: a?.close ?? 1.0875 }
  })
}

// ── LTF (H1) SHORT fixture — structurally the 2026-09-23 GBP/USD ground truth ────────────────────
//
// Verified live against OANDA before writing pullback.ts (fetchCandles('GBP_USD','H1',...)): H4/H1
// structureDirection SHORT, a confirmed swing high, a leg down to the leg's own low (not a
// separately-confirmed swing — see pullback.ts's IMPULSE-END SEARCH comment for why), a bounce to a
// fresh Lower High at ~42-44% retracement, and a rejection that resumes the downtrend.
//
// The one deliberate departure from the literal live numbers: the live 11:00 candle does NOT clear
// continuation.ts's checkConfirmation wick/engulf test (verified by calling the real function
// against the real candles — see pullback.ts's file-header disclosure for the exact pip numbers).
// This fixture keeps every other structural fact (impulse size, retracement depth, direction, the
// same confirmed-vs-relaxed swing-detection shape) and gives the confirmation candle a genuinely
// dominant upper wick (15 pips vs a 5-pip body) so it actually clears the SAME, unmodified
// checkConfirmation the live candle does not — proving the detector's logic on the real trade's
// structure, not a fictional one.
const SPACER = { open: 1.1175, high: 1.12, low: 1.115, close: 1.1178 }

function shortLtf(lastCandleTime: string): OhlcCandle[] {
  return [
    { time: '2026-07-17T00:00:00Z', ...SPACER },
    { time: '2026-07-17T01:00:00Z', ...SPACER },
    { time: '2026-07-17T02:00:00Z', ...SPACER },
    { time: '2026-07-17T03:00:00Z', ...SPACER },
    { time: '2026-07-17T04:00:00Z', ...SPACER },
    { time: '2026-07-17T05:00:00Z', open: 1.144, high: 1.145, low: 1.143, close: 1.1435 }, // impulseStart (confirmed swing high, 1.1450)
    { time: '2026-07-17T06:00:00Z', open: 1.14, high: 1.1405, low: 1.135, close: 1.136 }, // leg down
    { time: '2026-07-17T07:00:00Z', open: 1.1355, high: 1.136, low: 1.13, close: 1.1305 }, // leg down
    { time: '2026-07-17T08:00:00Z', open: 1.1258, high: 1.1262, low: 1.125, close: 1.1255 }, // impulse's own low (1.1250)
    { time: '2026-07-17T09:00:00Z', open: 1.1265, high: 1.128, low: 1.124, close: 1.126 }, // bounceExtreme + confirmation (shooting star: 15p wick vs 5p body)
    { time: lastCandleTime, open: 1.1258, high: 1.1262, low: 1.12, close: 1.121 }, // relaxed right-neighbor for the bounce high
  ]
}

describe('findPullbackContinuation — GBP/USD 2026-09-23 ground truth (SHORT)', () => {
  it('detects the SHORT continuation entry with the expected geometry', () => {
    const setup = findPullbackContinuation(PAIR, bearishHtf(), shortLtf('2026-07-17T10:00:00Z'))
    expect(setup).toBeDefined()
    expect(setup!.direction).toBe('SHORT')
    expect(setup!.entry).toBeCloseTo(1.126, 5)
    expect(setup!.stop).toBeCloseTo(1.1282, 5) // bounce extreme 1.1280 + 2-pip buffer
    // PROJECTION INVARIANT, asserted against the setup's own reported anchors instead of hardcoded
    // prices: T1 sits one full impulse leg BEYOND the bounce extreme and T2 sits
    // T2_PROJECTION_MULTIPLE legs beyond. Pinning the formula rather than magic numbers is
    // deliberate -- the first version of this detector parked T1 AT the impulse's own extreme, which
    // measured negative at every retracement setting (median intended rrT1 0.96, 51% under 1.0). A
    // hardcoded-price test happily passes a degenerate ladder; this one cannot.
    {
      const legSize = Math.abs(setup!.impulseStart.price - setup!.impulseEnd.price)
      const sign = setup!.direction === 'SHORT' ? -1 : 1
      expect(setup!.targets[0]).toBeCloseTo(setup!.bounceExtreme.price + sign * legSize, 9)
      expect(setup!.targets[1]).toBeCloseTo(setup!.bounceExtreme.price + sign * T2_PROJECTION_MULTIPLE * legSize, 9)
      // The defect guard: T1 must be strictly BEYOND the impulse's own extreme, never sitting on it.
      if (setup!.direction === 'SHORT') expect(setup!.targets[0]).toBeLessThan(setup!.impulseEnd.price)
      else expect(setup!.targets[0]).toBeGreaterThan(setup!.impulseEnd.price)
    }
    expect(setup!.retracementPct).toBeCloseTo(0.15, 2)
    expect(setup!.retracementPct).toBeLessThanOrEqual(DEFAULT_MAX_RETRACEMENT_PCT)
    expect(setup!.confirmation.pass).toBe(true)
    // Geometry: stop beyond entry on the losing side, both targets beyond entry on the winning side.
    expect(setup!.stop).toBeGreaterThan(setup!.entry)
    expect(setup!.targets.every((t) => t < setup!.entry)).toBe(true)
  })

  it('rejects a too-deep retracement (a bounce past the default 50% ceiling reads as a possible reversal, not a continuation)', () => {
    // Same impulse (1.1450 -> 1.1250, 200 pips) but the bounce goes to 1.1400 -- a 75% retracement.
    const deepBounce: OhlcCandle[] = [
      { time: '2026-07-17T00:00:00Z', ...SPACER },
      { time: '2026-07-17T01:00:00Z', ...SPACER },
      { time: '2026-07-17T02:00:00Z', ...SPACER },
      { time: '2026-07-17T03:00:00Z', ...SPACER },
      { time: '2026-07-17T04:00:00Z', ...SPACER },
      { time: '2026-07-17T05:00:00Z', open: 1.144, high: 1.145, low: 1.143, close: 1.1435 },
      { time: '2026-07-17T06:00:00Z', open: 1.14, high: 1.1405, low: 1.135, close: 1.136 },
      { time: '2026-07-17T07:00:00Z', open: 1.1355, high: 1.136, low: 1.13, close: 1.1305 },
      { time: '2026-07-17T08:00:00Z', open: 1.1258, high: 1.1262, low: 1.125, close: 1.1255 },
      { time: '2026-07-17T09:00:00Z', open: 1.138, high: 1.14, low: 1.136, close: 1.137 }, // 75% retracement, otherwise a clean confirmation shape
      { time: '2026-07-17T10:00:00Z', open: 1.1258, high: 1.1262, low: 1.12, close: 1.121 },
    ]
    expect(findPullbackContinuation(PAIR, bearishHtf(), deepBounce)).toBeUndefined()
  })

  it('rejects a weekend-stale confirmation that array-index freshness alone would pass', () => {
    // Same shape as the ground-truth fixture, but the array's final candle (the bounce's relaxed
    // right-neighbor) lands on the following Monday instead of one hour later -- a real FX weekend
    // gap (Fri 09:00 confirmation -> Mon 09:00, 72h). Array-index freshness alone (last 3 of 11
    // candles) would still pass this; only the real-elapsed-time bound should catch it.
    const weekendGap = shortLtf('2026-07-20T09:00:00Z')
    expect(findPullbackContinuation(PAIR, bearishHtf(), weekendGap)).toBeUndefined()

    // Control: the identical shape with the last candle one hour later (no weekend gap) still
    // fires -- proving the rejection above is about staleness, not the shape.
    const noGap = shortLtf('2026-07-17T10:00:00Z')
    expect(findPullbackContinuation(PAIR, bearishHtf(), noGap)).toBeDefined()
  })
})

describe('findPullbackContinuation — repeatability (the whole point, vs. bos.ts firing once per trend)', () => {
  it('fires on a second, later, DIFFERENT pullback within the same still-running trend', () => {
    const extended: OhlcCandle[] = [
      ...shortLtf('2026-07-17T10:00:00Z'), // indices 0-10, ends with the first pullback's entry
      { time: '2026-07-17T11:00:00Z', open: 1.1205, high: 1.121, low: 1.115, close: 1.116 }, // leg 2 continuing down
      { time: '2026-07-17T12:00:00Z', open: 1.1155, high: 1.1158, low: 1.11, close: 1.1105 }, // leg 2's own low (1.1100)
      { time: '2026-07-17T13:00:00Z', open: 1.113, high: 1.117, low: 1.109, close: 1.112 }, // second bounce + confirmation (40p wick vs 10p body)
      { time: '2026-07-17T14:00:00Z', open: 1.1115, high: 1.112, low: 1.105, close: 1.106 }, // relaxed right-neighbor for the second bounce
    ]

    const first = findPullbackContinuation(PAIR, bearishHtf(), extended.slice(0, 11))
    const second = findPullbackContinuation(PAIR, bearishHtf(), extended.slice(0, 15))

    expect(first).toBeDefined()
    expect(second).toBeDefined()
    // Different bounce extremes, different entries -- this is NOT the same setup returned twice.
    expect(second!.bounceExtreme.index).toBeGreaterThan(first!.bounceExtreme.index)
    expect(second!.entry).not.toBeCloseTo(first!.entry, 3)
    expect(second!.entry).toBeCloseTo(1.112, 5)
    expect(second!.stop).toBeCloseTo(1.1172, 5)
    // PROJECTION INVARIANT, asserted against the setup's own reported anchors instead of hardcoded
    // prices: T1 sits one full impulse leg BEYOND the bounce extreme and T2 sits
    // T2_PROJECTION_MULTIPLE legs beyond. Pinning the formula rather than magic numbers is
    // deliberate -- the first version of this detector parked T1 AT the impulse's own extreme, which
    // measured negative at every retracement setting (median intended rrT1 0.96, 51% under 1.0). A
    // hardcoded-price test happily passes a degenerate ladder; this one cannot.
    {
      const legSize = Math.abs(second!.impulseStart.price - second!.impulseEnd.price)
      const sign = second!.direction === 'SHORT' ? -1 : 1
      expect(second!.targets[0]).toBeCloseTo(second!.bounceExtreme.price + sign * legSize, 9)
      expect(second!.targets[1]).toBeCloseTo(second!.bounceExtreme.price + sign * T2_PROJECTION_MULTIPLE * legSize, 9)
      // The defect guard: T1 must be strictly BEYOND the impulse's own extreme, never sitting on it.
      if (second!.direction === 'SHORT') expect(second!.targets[0]).toBeLessThan(second!.impulseEnd.price)
      else expect(second!.targets[0]).toBeGreaterThan(second!.impulseEnd.price)
    }
    expect(second!.retracementPct).toBeCloseTo(0.2, 2)
  })
})

describe('findPullbackContinuation — LONG mirror', () => {
  it('detects a LONG continuation entry with mirrored geometry', () => {
    const longLtf: OhlcCandle[] = [
      { time: 'l0', ...SPACER },
      { time: 'l1', ...SPACER },
      { time: 'l2', ...SPACER },
      { time: 'l3', ...SPACER },
      { time: 'l4', ...SPACER },
      { time: 'l5', open: 1.091, high: 1.092, low: 1.09, close: 1.0915 }, // impulseStart (confirmed swing low, 1.0900)
      { time: 'l6', open: 1.095, high: 1.1, low: 1.0945, close: 1.0995 }, // leg up
      { time: 'l7', open: 1.1, high: 1.105, low: 1.0995, close: 1.1045 }, // leg up
      { time: 'l8', open: 1.109, high: 1.11, low: 1.1085, close: 1.1095 }, // impulse's own high (1.1100)
      { time: 'l9', open: 1.1085, high: 1.109, low: 1.106, close: 1.1088 }, // bounceExtreme + confirmation (hammer: 25p wick vs 3p body)
      { time: 'l10', open: 1.109, high: 1.113, low: 1.1085, close: 1.112 }, // relaxed right-neighbor for the bounce low
    ]
    const setup = findPullbackContinuation(PAIR, bullishHtf(), longLtf)
    expect(setup).toBeDefined()
    expect(setup!.direction).toBe('LONG')
    expect(setup!.entry).toBeCloseTo(1.1088, 5)
    expect(setup!.stop).toBeCloseTo(1.1058, 5) // bounce extreme 1.1060 - 2-pip buffer
    // PROJECTION INVARIANT, asserted against the setup's own reported anchors instead of hardcoded
    // prices: T1 sits one full impulse leg BEYOND the bounce extreme and T2 sits
    // T2_PROJECTION_MULTIPLE legs beyond. Pinning the formula rather than magic numbers is
    // deliberate -- the first version of this detector parked T1 AT the impulse's own extreme, which
    // measured negative at every retracement setting (median intended rrT1 0.96, 51% under 1.0). A
    // hardcoded-price test happily passes a degenerate ladder; this one cannot.
    {
      const legSize = Math.abs(setup!.impulseStart.price - setup!.impulseEnd.price)
      const sign = setup!.direction === 'SHORT' ? -1 : 1
      expect(setup!.targets[0]).toBeCloseTo(setup!.bounceExtreme.price + sign * legSize, 9)
      expect(setup!.targets[1]).toBeCloseTo(setup!.bounceExtreme.price + sign * T2_PROJECTION_MULTIPLE * legSize, 9)
      // The defect guard: T1 must be strictly BEYOND the impulse's own extreme, never sitting on it.
      if (setup!.direction === 'SHORT') expect(setup!.targets[0]).toBeLessThan(setup!.impulseEnd.price)
      else expect(setup!.targets[0]).toBeGreaterThan(setup!.impulseEnd.price)
    }
    expect(setup!.retracementPct).toBeCloseTo(0.2, 2)
    expect(setup!.stop).toBeLessThan(setup!.entry)
    expect(setup!.targets.every((t) => t > setup!.entry)).toBe(true)
  })
})

describe('findPullbackContinuation — trend filter', () => {
  it('returns undefined when the higher timeframe has no clear structure', () => {
    const flatHtf: OhlcCandle[] = Array.from({ length: 20 }, (_, i) => ({ time: `f${i}`, high: 1.09, low: 1.085, open: 1.087, close: 1.0875 }))
    expect(findPullbackContinuation(PAIR, flatHtf, shortLtf('2026-07-17T10:00:00Z'))).toBeUndefined()
  })
})
