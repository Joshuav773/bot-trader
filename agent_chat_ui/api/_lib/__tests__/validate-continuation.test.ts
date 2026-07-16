import { describe, expect, it } from 'vitest'
import { validateBreakRetest } from '../validate-continuation.js'
import type { Candle } from '../oanda.js'

// A Tuesday 10:00 UTC — London session, EUR_USD fitness BEST, nowhere near the Friday cutoff.
const LONDON_TUESDAY = new Date('2026-07-14T10:00:00Z')

function candle(o: number, h: number, l: number, c: number, i: number): Candle {
  return { time: `t${i}`, open: o, high: h, low: l, close: c, complete: true, volume: 100 }
}

// H4 set with one confirmed swing high at 1.35 and one confirmed swing low at 1.335 (needed by
// computeTargets' measured-move projection); flat plateaus everywhere else — equal highs/lows
// can't form stray fractals — and closes that never breach the level on H4.
function h4Fixture(): Candle[] {
  return Array.from({ length: 30 }, (_, i) =>
    i === 15
      ? candle(1.341, 1.35, 1.34, 1.342, i)
      : i === 10
        ? candle(1.336, 1.344, 1.335, 1.342, i)
        : candle(1.341, 1.344, 1.34, 1.342, i),
  )
}

// H1 tape: five candles below the 1.35 level, an H1 break close above it, a retest dip to
// within tolerance, and an engulfing confirmation candle at the very end (fresh).
function h1Fixture(): Candle[] {
  const pre = Array.from({ length: 5 }, (_, i) => candle(1.346, 1.349, 1.345, 1.348, i))
  const breakCandle = candle(1.348, 1.3512, 1.3478, 1.351, 5)
  const retest = candle(1.3508, 1.3512, 1.3495, 1.3502, 6)
  const confirmation = candle(1.3502, 1.353, 1.3501, 1.3528, 7)
  return [...pre, breakCandle, retest, confirmation]
}

function deps(overrides: Partial<{ h4: Candle[]; h1: Candle[] }> = {}) {
  return {
    fetchCandles: async (_pair: string, granularity: string) =>
      granularity === 'H4' ? (overrides.h4 ?? h4Fixture()) : (overrides.h1 ?? h1Fixture()),
    fetchCalendar: async () => [],
    now: LONDON_TUESDAY,
  }
}

describe('validateBreakRetest — the break-retest continuation gate', () => {
  it('PASSes when the server-side re-detection matches the claim and R:R clears the floors', async () => {
    const result = await validateBreakRetest(
      // Entry claimed at the detected confirmation close; stop below the retest low; targets
      // giving rrT1 >= 1 and last >= 2.
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.357, 1.361] },
      deps(),
    )
    expect(result.failures).toEqual([])
    expect(result.verdict).toBe('PASS')
    expect(result.setup?.direction).toBe('LONG')
    expect(result.setup?.level).toBe(1.35)
    expect(result.computed.rrT1).not.toBeNull()
  })

  it('FAILs when no break-retest setup exists in the candles', async () => {
    const flatH1 = Array.from({ length: 10 }, (_, i) => candle(1.341, 1.343, 1.34, 1.342, i))
    const result = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.357, 1.361] },
      deps({ h1: flatH1 }),
    )
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/No fresh break-retest setup detected server-side/)
  })

  it('FAILs when the claimed direction contradicts the detected setup', async () => {
    const result = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'SHORT', entry: 1.3528, stop: 1.357, targets: [1.349, 1.345] },
      deps(),
    )
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/Detected break-retest setup is LONG, claimed SHORT/)
  })

  it('FAILs when the claimed entry drifts more than 10 pips from the detected entry', async () => {
    const result = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.355, stop: 1.349, targets: [1.359, 1.363] },
      deps(),
    )
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/more than 10 pips from the detected setup's entry/)
  })

  it('FAILs on the same R:R floors as the reversal gate', async () => {
    const result = await validateBreakRetest(
      // Target barely above entry: rrT1 far below 1.
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.353] },
      deps(),
    )
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/rrT1 < 1\.0|rrLastTarget < 2\.0/)
  })

  it('degrades a calendar outage to a warning, not a failure', async () => {
    const d = deps()
    const result = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.357, 1.361] },
      { ...d, fetchCalendar: async () => { throw new Error('FF 429') } },
    )
    expect(result.verdict).toBe('PASS')
    expect(result.warnings.join(' ')).toMatch(/news proximity unchecked/)
  })
})
