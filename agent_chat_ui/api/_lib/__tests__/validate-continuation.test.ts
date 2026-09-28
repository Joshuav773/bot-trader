import { describe, expect, it } from 'vitest'
import { validateBreakRetest } from '../validate-continuation.js'
import type { Candle } from '../oanda.js'

// A Tuesday 10:00 UTC — London session, EUR_USD fitness BEST, nowhere near the Friday cutoff.
const LONDON_TUESDAY = new Date('2026-07-14T10:00:00Z')

function candle(o: number, h: number, l: number, c: number, i: number): Candle {
  return { time: `t${i}`, open: o, high: h, low: l, close: c, complete: true, volume: 100 }
}

// H4 set: a confirmed swing low at index 10 (1.335, for computeTargets' measured-move projection)
// and a confirmed swing high (the LEVEL) at index 15 (1.35), same as before the 2026-07-17
// same-timeframe fix. The BREAK now lives here too (was H1-only pre-fix): indices 28-29 -- the
// last two of a 30-length array, deliberately outside findSwingHighs' confirmable range (a
// candidate needs `lookaround`=2 full candles after it to be evaluated) -- carry two consecutive
// closes above 1.35, so they can never register as a new, even-higher swing that would silently
// outrank index 15 as "the most recent" level.
function h4Fixture(): Candle[] {
  return Array.from({ length: 30 }, (_, i) => {
    if (i === 10) return candle(1.336, 1.344, 1.335, 1.342, i)
    if (i === 15) return candle(1.341, 1.35, 1.34, 1.342, i)
    if (i === 28) return candle(1.3495, 1.3505, 1.349, 1.3502, i) // break candle 1: close > 1.35
    if (i === 29) return candle(1.3502, 1.3515, 1.3498, 1.351, i) // break candle 2: close > 1.35
    return candle(1.341, 1.344, 1.34, 1.342, i)
  })
}

// H1 tape: the retest/confirmation sequence only (the break is H4-only now). Time filtering is
// skipped for these bare "tN" labels (unparseable), so findRetest scans from index 0 -- the first
// candle must therefore already sit clear of the level (representing "already broken out"), not
// below it, or it would immediately register as a failed break.
function h1Fixture(): Candle[] {
  const aboveLevel = candle(1.351, 1.3515, 1.352, 1.3518, 0) // comfortably clear, outside retest tolerance
  const retest = candle(1.3508, 1.3512, 1.3495, 1.3502, 1) // dips to within tolerance of 1.35
  const confirmation = candle(1.3502, 1.353, 1.3501, 1.3528, 2) // engulfs the retest candle, closes above level
  return [aboveLevel, retest, confirmation]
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

  it('FAILs when no H4-confirmed break exists, even if the H1 tape looks break-like', async () => {
    // 2026-07-17 same-timeframe regression guard: a single H1-shaped "break" against an
    // unbroken H4 level must not pass -- this is the exact bug the fix closes (the 2026-07-17
    // EUR/USD reversal traced back to exactly this gap).
    const unbrokenH4 = Array.from({ length: 30 }, (_, i) => {
      if (i === 10) return candle(1.336, 1.344, 1.335, 1.342, i)
      if (i === 15) return candle(1.341, 1.35, 1.34, 1.342, i)
      return candle(1.341, 1.344, 1.34, 1.342, i) // no break candles at all
    })
    const result = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.357, 1.361] },
      deps({ h4: unbrokenH4 }),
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

  it('no longer FAILs on session fitness AVOID -- downgraded to a warning (2026-09-26, "forex is a 24hr market")', async () => {
    // ASIA_SUNDAY-ish instant unnecessary -- just force pairSessionFitness to read AVOID by picking
    // a currency pair/session combo known to rate AVOID. EUR_USD during Sydney-only hours (deep
    // Asia, ~21:00-23:00 UTC) rates AVOID in trading-sessions.ts's fitness matrix, and is nowhere
    // near the Friday cutoff or the weekend guard.
    const SYDNEY_ONLY = new Date('2026-07-13T22:00:00Z') // Monday 22:00 UTC -- Sydney session only
    const result = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.357, 1.361] },
      { ...deps(), now: SYDNEY_ONLY },
    )
    expect(result.sessionFitness).toBe('AVOID')
    // The setup itself is otherwise clean (same fixture the first PASS test uses), so a hard FAIL
    // here would be entirely attributable to session fitness -- must not happen anymore.
    expect(result.verdict).toBe('PASS')
    expect(result.failures).toEqual([])
    expect(result.warnings.join(' ')).toMatch(/Session fitness for EUR_USD is AVOID.*informational, not a block/)
  })

  it('still hard-FAILs the Friday cutoff and the weekend guard regardless of the session-fitness downgrade', async () => {
    const FRIDAY_EVENING = new Date('2026-07-17T19:00:00Z') // Friday 19:00 UTC -- past the 18:00 cutoff
    const fridayResult = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.357, 1.361] },
      { ...deps(), now: FRIDAY_EVENING },
    )
    expect(fridayResult.verdict).toBe('FAIL')
    expect(fridayResult.failures.join(' ')).toMatch(/Friday cutoff/)

    const SATURDAY = new Date('2026-07-18T12:00:00Z') // Saturday -- market closed
    const weekendResult = await validateBreakRetest(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.3528, stop: 1.349, targets: [1.357, 1.361] },
      { ...deps(), now: SATURDAY },
    )
    expect(weekendResult.verdict).toBe('FAIL')
    expect(weekendResult.failures.join(' ')).toMatch(/Market closed \(weekend\)/)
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
