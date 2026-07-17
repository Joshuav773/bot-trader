import { describe, expect, it } from 'vitest'
import { validateBos } from '../validate-bos.js'
import type { Candle } from '../oanda.js'
import type { CalendarEvent } from '../forexfactory.js'

// A Tuesday 10:00 UTC — London session, EUR_USD fitness BEST, clear of the Friday cutoff.
const LONDON_TUESDAY = new Date('2026-07-14T10:00:00Z')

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

function deps(overrides: Partial<{ h4: Candle[]; calendar: CalendarEvent[] }> = {}) {
  return {
    fetchCandles: async () => overrides.h4 ?? h4Fixture(),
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
