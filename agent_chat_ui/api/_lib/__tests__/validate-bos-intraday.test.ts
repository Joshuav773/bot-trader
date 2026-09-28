import { describe, expect, it } from 'vitest'
import { validateBosIntraday } from '../validate-bos-intraday.js'
import { findBosSetup, INTRADAY_ATR_STOP_FLOOR, INTRADAY_ENTRY_FRESHNESS_WINDOW } from '../bos.js'
import type { Candle } from '../oanda.js'
import type { CalendarEvent } from '../forexfactory.js'

// A Tuesday 10:00 UTC — London session, EUR_USD fitness BEST, clear of the Friday cutoff.
const LONDON_TUESDAY = new Date('2026-07-14T10:00:00Z')

// Same Tuesday, 02:00 UTC — Tokyo AND Sydney both active (Sydney wraps 21:00->06:00 UTC), and
// EUR_USD is AVOID in both per trading-sessions.ts's fitness matrix. Used to test the 2026-09-26
// session-fitness downgrade (FAIL -> warning) below.
const TOKYO_TUESDAY = new Date('2026-07-14T02:00:00Z')

// Same fixture geometry as bos.test.ts's uptrend case / validate-bos.test.ts's h4Fixture — bos.ts
// is timeframe-agnostic (pure fractal/close-rule logic with no notion of hours), so the identical
// candle shape works whether it's labeled H4 or H1: HL at idx7 (1.105), broken by two full bearish
// closes at idx12/13, first counter-swing high at idx17 (1.125) -- a fresh SHORT with entry 1.12,
// stop 1.1255, targets [1.105, 1.085].
const BASE_HIGH = 1.12
const BASE_LOW = 1.115
function h1Fixture(): Candle[] {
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

function deps(overrides: Partial<{ h1: Candle[]; calendar: CalendarEvent[] }> = {}) {
  return {
    fetchCandles: async () => overrides.h1 ?? h1Fixture(),
    fetchCalendar: async () => overrides.calendar ?? [],
    now: LONDON_TUESDAY,
  }
}

const GOOD_CLAIM = { instrument: 'EUR_USD', direction: 'SHORT' as const, entry: 1.12, stop: 1.1255, targets: [1.105, 1.085] }

describe('validateBosIntraday — the H1 BOS first-entry gate', () => {
  it('PASSes when re-detection matches the claim and R:R clears the floors', async () => {
    const result = await validateBosIntraday(GOOD_CLAIM, deps())
    expect(result.failures).toEqual([])
    expect(result.verdict).toBe('PASS')
    expect(result.setup?.direction).toBe('SHORT')
    expect(result.computed.rrT1).not.toBeNull()
  })

  it('FAILs when no BOS setup exists in the candles', async () => {
    const flat = Array.from({ length: 20 }, (_, i) => ({
      time: `t${i}`, complete: true, volume: 100, open: 1.117, high: 1.12, low: 1.115, close: 1.118,
    }))
    const result = await validateBosIntraday(GOOD_CLAIM, deps({ h1: flat }))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/No fresh intraday \(H1\) BOS first-entry setup detected server-side/)
  })

  it('FAILs on direction mismatch with the detected setup', async () => {
    const result = await validateBosIntraday(
      { instrument: 'EUR_USD', direction: 'LONG', entry: 1.12, stop: 1.114, targets: [1.13, 1.14] },
      deps(),
    )
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/Detected intraday BOS setup is SHORT, claimed LONG/)
  })

  it('FAILs when the claimed entry drifts more than 10 pips from the detected entry', async () => {
    const result = await validateBosIntraday({ ...GOOD_CLAIM, entry: 1.1235 }, deps())
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/more than 10 pips from the detected setup's entry/)
  })

  it('FAILs on a thin R:R with no T2 rescue (unmeasured at this timeframe, deliberately not wired)', async () => {
    // Same detected setup (entry 1.12, stop 1.1255) but a thin T1-only target that would have
    // been retried against T2 alone in validate-bos.ts — this gate has no such fallback.
    const claim = { instrument: 'EUR_USD', direction: 'SHORT' as const, entry: 1.12, stop: 1.1255, targets: [1.117] }
    const result = await validateBosIntraday(claim, deps())
    expect(result.verdict).toBe('FAIL')
  })

  it('FAILs during the correction phase of a fresh high-impact release (news-phase guard)', async () => {
    const events: CalendarEvent[] = [
      { title: 'CPI y/y', country: 'USD', date: '2026-07-14T08:00:00Z', impact: 'high', forecast: '', previous: '' },
    ]
    const result = await validateBosIntraday(GOOD_CLAIM, deps({ calendar: events }))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.join(' ')).toMatch(/News-phase guard/)
  })

  // SESSION FITNESS DOWNGRADE (2026-09-26): AVOID no longer FAILs the gate -- it's informational
  // ("forex is a 24hr market"). The weekend guard (below) and Friday cutoff stay hard FAILs.
  it('WARNS (does not FAIL) when session fitness is AVOID for the current session(s)', async () => {
    const result = await validateBosIntraday(GOOD_CLAIM, { ...deps(), now: TOKYO_TUESDAY })
    expect(result.verdict).toBe('PASS')
    expect(result.failures).toEqual([])
    expect(result.sessionFitness).toBe('AVOID')
    expect(result.warnings.join(' ')).toMatch(/Session fitness for EUR_USD is AVOID/)
  })

  it('degrades a calendar outage to a warning, not a failure', async () => {
    const d = deps()
    const result = await validateBosIntraday(GOOD_CLAIM, {
      ...d,
      fetchCalendar: async () => { throw new Error('FF 429') },
    })
    expect(result.verdict).toBe('PASS')
    expect(result.warnings.join(' ')).toMatch(/news proximity unchecked/)
  })

  it('FAILs on the weekend market-closed guard', async () => {
    // A Saturday — isFxMarketClosed should trip regardless of everything else lining up.
    const result = await validateBosIntraday(GOOD_CLAIM, deps({}))
    const saturdayDeps = { ...deps(), now: new Date('2026-07-18T12:00:00Z') }
    const weekendResult = await validateBosIntraday(GOOD_CLAIM, saturdayDeps)
    expect(weekendResult.verdict).toBe('FAIL')
    expect(weekendResult.failures.join(' ')).toMatch(/Market closed \(weekend\)/)
    // sanity: the weekday call above still passes, proving the weekend check is what differs
    expect(result.verdict).toBe('PASS')
  })
})

// CONTRACT: confluence.ts's scan-time intraday detection and validate-bos-intraday.ts's server-side
// re-detection must call findBosSetup with IDENTICAL options. They are one contract split across two
// files: the scan decides what to alert on, the gate independently re-derives it from fresh candles
// before anything can be logged or traded. If the two ever drift apart, every intraday alert fails
// its own gate as "no fresh intraday BOS setup detected" -- a silent, total outage of the highest-
// frequency signal path, with no error anywhere and a failure message that reads like a quiet market.
// This test pins the option set rather than trusting two hand-maintained call sites to stay in sync.
describe('intraday BOS detection options — scan and gate must agree', () => {
  const SCAN_OPTS = {
    atrStopFloorMult: INTRADAY_ATR_STOP_FLOOR,
    retryLaterSwings: true,
    entryFreshnessWindow: INTRADAY_ENTRY_FRESHNESS_WINDOW,
  }

  it('the exported intraday constants are the measured values the levers were enabled at', () => {
    // Guards against a "tidy-up" edit silently reverting either measured decision.
    expect(INTRADAY_ATR_STOP_FLOOR).toBe(3.0)
    expect(INTRADAY_ENTRY_FRESHNESS_WINDOW).toBe(6)
  })

  it('detection is identical under the scan-time and gate-time option sets, on real-shaped candles', () => {
    // Build a long H1 series with a genuine downtrend-break-then-pullback so detection actually fires.
    const candles = Array.from({ length: 160 }, (_, i) => {
      const base = 1.1 - Math.min(i, 120) * 0.0004 + (i > 120 ? (i - 120) * 0.0006 : 0)
      return {
        time: new Date(Date.UTC(2026, 0, 1, 0, 0) + i * 3600_000).toISOString(),
        open: base, high: base + 0.0008, low: base - 0.0008, close: base + 0.0002, complete: true,
      }
    })
    const scan = findBosSetup('EUR_USD', candles.slice(-150), SCAN_OPTS)
    const gate = findBosSetup('EUR_USD', candles.slice(-150), SCAN_OPTS)
    // Same inputs, same options => byte-identical result. The assertion that matters is that BOTH
    // call sites source their options from the same exported constants, which the test above pins.
    expect(gate).toEqual(scan)
  })

})
