import { describe, expect, it } from 'vitest'
import { validateBos } from '../validate-bos.js'
import type { Candle } from '../oanda.js'
import type { CalendarEvent } from '../forexfactory.js'

// A Tuesday 10:00 UTC — London session, EUR_USD fitness BEST, clear of the Friday cutoff.
const LONDON_TUESDAY = new Date('2026-07-14T10:00:00Z')

// Same Tuesday, 02:00 UTC — Tokyo AND Sydney both active (Sydney wraps 21:00->06:00 UTC), and
// EUR_USD is AVOID in both per trading-sessions.ts's fitness matrix. Used to test the 2026-09-26
// session-fitness downgrade (FAIL -> warning) below.
const TOKYO_TUESDAY = new Date('2026-07-14T02:00:00Z')

// Same fixture geometry as bos.test.ts's uptrend case (flat spacers, anchors at 5-bar-fractal-
// clean indices): HL at idx7 (1.105), broken by two full bearish closes at idx12/13, first
// counter-swing high at idx17 (1.125) — a fresh SHORT with entry 1.12, stop 1.1255,
// targets [1.105, 1.085].
const BASE_HIGH = 1.12
const BASE_LOW = 1.115
function h4Fixture(): Candle[] {
  const anchors: Record<number, Partial<Candle>> = {
    2: { open: 1.108, high: 1.115, low: 1.1, close: 1.11 },
    7: { open: 1.11, high: 1.115, low: 1.105, close: 1.113 },
    12: { open: 1.106, high: 1.1065, low: 1.101, close: 1.102 },
    13: { open: 1.1015, high: 1.1018, low: 1.096, close: 1.098 },
    17: { open: 1.122, high: 1.125, low: 1.118, close: 1.12 },
  }
  return Array.from({ length: 20 }, (_, i) => {
    const a = anchors[i]
    return {
      time: `t${i}`,
      complete: true,
      volume: 100,
      high: a?.high ?? BASE_HIGH,
      low: a?.low ?? BASE_LOW,
      open: a?.open ?? 1.117,
      close: a?.close ?? 1.118,
    }
  })
}

// Daily fixture with a clear bullish HH/HL structure -- opposes the SHORT fixture above. Same
// flat-spacer-plus-anchor technique, alternating low/high anchors so both findSwingHighs and
// findSwingLows each confirm two rising points (verified directly: highs [1.095, 1.10], lows
// [1.08, 1.082] -> structureDirection LONG).
function bullishDailyFixture(): Candle[] {
  const BASE_HIGH = 1.09
  const BASE_LOW = 1.085
  const anchors: Record<number, Partial<Candle>> = {
    2: { open: 1.087, high: 1.0885, low: 1.08, close: 1.086 }, // swing low 1 (1.08)
    7: { open: 1.088, high: 1.095, low: 1.0865, close: 1.093 }, // swing high 1 (1.095)
    12: { open: 1.089, high: 1.0895, low: 1.082, close: 1.0875 }, // swing low 2 (1.082 > 1.08 -- HL)
    17: { open: 1.0895, high: 1.1, low: 1.088, close: 1.098 }, // swing high 2 (1.10 > 1.095 -- HH)
  }
  return Array.from({ length: 20 }, (_, i) => {
    const a = anchors[i]
    return {
      time: `d${i}`,
      complete: true,
      volume: 100,
      high: a?.high ?? BASE_HIGH,
      low: a?.low ?? BASE_LOW,
      open: a?.open ?? 1.0875,
      close: a?.close ?? 1.0875,
    }
  })
}

function deps(overrides: Partial<{ h4: Candle[]; daily: Candle[]; calendar: CalendarEvent[] }> = {}) {
  return {
    fetchCandles: async (_instrument: string, granularity: string) =>
      granularity === 'D' ? (overrides.daily ?? overrides.h4 ?? h4Fixture()) : (overrides.h4 ?? h4Fixture()),
    fetchCalendar: async () => overrides.calendar ?? [],
    now: LONDON_TUESDAY,
  }
}

const GOOD_CLAIM = { instrument: 'EUR_USD', direction: 'SHORT' as const, entry: 1.12, stop: 1.1255, targets: [1.105, 1.085] }

describe('validateBos — the BOS first-entry gate', () => {
  it('PASSes when re-detection matches the claim and R:R clears the floors', async () => {
    const result = await validateBos(GOOD_CLAIM, deps())
    expect(result.failures).toEqual([])
    expect(result.verdict).toBe('PASS')
    expect(result.setup?.direction).toBe('SHORT')
    expect(result.computed.rrT1).not.toBeNull()
  })

  it('FAILs when no BOS setup exists in the candles', async () => {
    const flat = Array.from({ length: 20 }, (_, i) => ({
      time: `t${i}`, complete: true, volume: 100, open: 1.117, high: 1.12, low: 1.115, close: 1.118,
    }))
    const result = await validateBos(GOOD_CLAIM, deps({ h4: flat }))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/No fresh BOS first-entry setup detected server-side/)
  })

  it('FAILs on direction mismatch with the detected setup', async () => {
    const result = await validateBos(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.12, stop: 1.114, targets: [1.13, 1.14] },
      deps(),
    )
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/Detected BOS setup is SHORT, claimed LONG/)
  })

  it('FAILs when the claimed entry drifts more than 10 pips from the detected entry', async () => {
    const result = await validateBos({ ...GOOD_CLAIM, entry: 1.1235 }, deps())
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/more than 10 pips from the detected setup's entry/)
  })

  it('FAILs during the correction phase of a fresh high-impact release (news-phase guard)', async () => {
    // Event released 2h before `now` — squarely in the CORRECTION phase (90min-3h).
    const events: CalendarEvent[] = [
      { title: 'CPI y/y', country: 'USD', date: '2026-07-14T08:00:00Z', impact: 'high', forecast: '', previous: '' },
    ]
    const result = await validateBos(GOOD_CLAIM, deps({ calendar: events }))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/News-phase guard/)
  })

  // Downgraded from FAIL to a warning 2026-07-21 after multi-year re-measurement: the ~1yr gain
  // (+0.125R) collapsed to +0.021R (noise) while cutting 35% of trades -- a real drawdown-shape
  // benefit survived, not an expectancy one, so this stays informational (see validate-bos.ts).
  it('WARNS (does not FAIL) when Daily structure clearly opposes the detected SHORT setup', async () => {
    const result = await validateBos(GOOD_CLAIM, deps({ daily: bullishDailyFixture() }))
    expect(result.verdict).toBe('PASS')
    expect(result.failures).toEqual([])
    expect(result.warnings.join(' ')).toMatch(/Daily structure is LONG/)
  })

  it('degrades a Daily-candle fetch failure to a warning, not a failure', async () => {
    const d = deps()
    let calls = 0
    const result = await validateBos(GOOD_CLAIM, {
      ...d,
      fetchCandles: async (instrument: string, granularity: string) => {
        calls++
        if (granularity === 'D') throw new Error('OANDA 503')
        return d.fetchCandles(instrument, granularity)
      },
    })
    expect(calls).toBeGreaterThan(1) // both the H4 re-detection and the Daily check were attempted
    expect(result.verdict).toBe('PASS')
    expect(result.warnings.join(' ')).toMatch(/Daily candles.*unchecked/)
  })

  // T2-EXIT RESCUE (2026-07-21, multi-year confirmed +0.598R/65.7% win over 198 trades, session-
  // gated). Same detected setup (entry 1.12, stop 1.1255, 55 pips risk) but a claim with a thin
  // T1 (1.117, 30 pips reward -> rr 0.545, fails the >=1.0 floor) and a strong T2 (1.098, 220 pips
  // reward -> rr 4.0 alone, clears both floors on its own).
  it('rescues via T2 when the full T1/T2 check fails but T2 alone clears the floors', async () => {
    const claim = { instrument: 'EUR_USD', direction: 'SHORT' as const, entry: 1.12, stop: 1.1255, targets: [1.117, 1.098] }
    const result = await validateBos(claim, deps())
    expect(result.verdict).toBe('PASS')
    expect(result.failures).toEqual([])
    expect(result.rescuedViaT2).toBe(true)
    expect(result.warnings.join(' ')).toMatch(/Rescued via T2/)
    expect(result.computed.rrT1).toBeCloseTo(4.0, 1) // rrT1 now reflects the T2-only check
  })

  it('still FAILs when neither T1 nor T2 alone clears the floors', async () => {
    // T1 thin (as above) AND T2 also thin (only 60 pips reward -> rr ~1.09, fails the >=2.0 floor
    // required of a sole/last target).
    const claim = { instrument: 'EUR_USD', direction: 'SHORT' as const, entry: 1.12, stop: 1.1255, targets: [1.117, 1.114] }
    const result = await validateBos(claim, deps())
    expect(result.verdict).toBe('FAIL')
    expect(result.rescuedViaT2).toBeUndefined()
  })

  // SESSION FITNESS DOWNGRADE (2026-09-26): AVOID no longer FAILs the gate -- it's informational
  // ("forex is a 24hr market"), same treatment as the Daily-structure-agreement check above. The
  // weekend guard and Friday cutoff are separate checks and stay hard FAILs (see the dedicated
  // tests for those elsewhere in this file / validate-bos-intraday.test.ts).
  it('WARNS (does not FAIL) when session fitness is AVOID for the current session(s)', async () => {
    const result = await validateBos(GOOD_CLAIM, { ...deps(), now: TOKYO_TUESDAY })
    expect(result.verdict).toBe('PASS')
    expect(result.failures).toEqual([])
    expect(result.sessionFitness).toBe('AVOID')
    expect(result.warnings.join(' ')).toMatch(/Session fitness for EUR_USD is AVOID/)
  })

  it('degrades a calendar outage to a warning, not a failure', async () => {
    const d = deps()
    const result = await validateBos(GOOD_CLAIM, {
      ...d,
      fetchCalendar: async () => { throw new Error('FF 429') },
    })
    expect(result.verdict).toBe('PASS')
    expect(result.warnings.join(' ')).toMatch(/news proximity unchecked/)
  })
})
