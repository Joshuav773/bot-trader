import { describe, expect, it } from 'vitest'
import { checkPhase3Exhaustion, classifyNewsPhase, newsPhaseGuard } from '../news-phases.js'
import type { OhlcCandle } from '../swings.js'
import type { CalendarEvent } from '../forexfactory.js'

const RELEASE = new Date('2026-07-02T12:30:00Z')

function minutesAfter(minutes: number): Date {
  return new Date(RELEASE.getTime() + minutes * 60000)
}

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    title: 'NFP',
    country: 'USD',
    date: RELEASE.toISOString(),
    impact: 'high',
    forecast: '',
    previous: '',
    ...overrides,
  }
}

describe('classifyNewsPhase — boundaries from SESSION_PLAYBOOK\'s Three-Phase Framework', () => {
  it('is IMPULSE at 89 min', () => {
    expect(classifyNewsPhase(event(), minutesAfter(89)).phase).toBe('IMPULSE')
  })

  it('is CORRECTION at 91 min', () => {
    expect(classifyNewsPhase(event(), minutesAfter(91)).phase).toBe('CORRECTION')
  })

  it('is CORRECTION at 179 min', () => {
    expect(classifyNewsPhase(event(), minutesAfter(179)).phase).toBe('CORRECTION')
  })

  it('is CONTINUATION_WINDOW at 181 min', () => {
    expect(classifyNewsPhase(event(), minutesAfter(181)).phase).toBe('CONTINUATION_WINDOW')
  })

  it('is CONTINUATION_WINDOW just under 13h', () => {
    expect(classifyNewsPhase(event(), minutesAfter(13 * 60 - 1)).phase).toBe('CONTINUATION_WINDOW')
  })

  it('is EXPIRED beyond 13h', () => {
    expect(classifyNewsPhase(event(), minutesAfter(13 * 60 + 1)).phase).toBe('EXPIRED')
  })

  it('is EXPIRED with negative minutes when the event is still in the future', () => {
    const result = classifyNewsPhase(event(), minutesAfter(-30))
    expect(result.phase).toBe('EXPIRED')
    expect(result.minutesSinceRelease).toBeCloseTo(-30, 5)
  })

  it('reports minutesSinceRelease exactly', () => {
    expect(classifyNewsPhase(event(), minutesAfter(45)).minutesSinceRelease).toBeCloseTo(45, 5)
  })
})

// H1 candles for exhaustion tests. Zone is [1.0900, 1.0920]. Direction LONG unless noted.
function candle(o: Partial<OhlcCandle> & { time: string }): OhlcCandle {
  return { open: o.open ?? 1.0, high: o.high ?? 1.0, low: o.low ?? 1.0, close: o.close ?? 1.0, time: o.time }
}

describe('checkPhase3Exhaustion — the three required confirmations', () => {
  const ZONE = { lo: 1.09, hi: 1.092 }

  it('reports all three missing when price never reached the zone', () => {
    const candles: OhlcCandle[] = [
      candle({ time: 't0', open: 1.1, high: 1.105, low: 1.098, close: 1.101 }),
      candle({ time: 't1', open: 1.101, high: 1.106, low: 1.099, close: 1.103 }),
    ]
    const result = checkPhase3Exhaustion('LONG', candles, ZONE)
    expect(result.confirmed).toBe(false)
    expect(result.missing).toContain('price_reached_zone')
    expect(result.missing).toContain('rejection_candle_closed_at_zone')
    expect(result.missing).toContain('higher_low_forming')
  })

  it('reports rejection_candle_closed_at_zone and higher_low_forming missing when price only touched but no rejection close', () => {
    const candles: OhlcCandle[] = [
      // Touches the zone but closes near the low with a small wick — not a qualifying rejection.
      candle({ time: 't0', open: 1.0921, high: 1.0925, low: 1.089, close: 1.0895 }),
      candle({ time: 't1', open: 1.0895, high: 1.0905, low: 1.088, close: 1.089 }),
    ]
    const result = checkPhase3Exhaustion('LONG', candles, ZONE)
    expect(result.confirmed).toBe(false)
    expect(result.missing).not.toContain('price_reached_zone')
    expect(result.missing).toContain('rejection_candle_closed_at_zone')
  })

  it('confirms LONG exhaustion when all three criteria are met', () => {
    // 5 candles so the lookaround=1 fractal can see TWO swing lows to compare: idx1 (1.089) and
    // idx3 (1.091, higher — the higher-low). idx0/idx2/idx4 are neighbor candles that keep both
    // idx1 and idx3 as local minima.
    const candles: OhlcCandle[] = [
      candle({ time: 't0', open: 1.101, high: 1.105, low: 1.1, close: 1.104 }),
      // Rejection candle: touches the zone [1.09, 1.092], small body, big lower wick, closes bullish.
      candle({ time: 't1', open: 1.0913, high: 1.092, low: 1.089, close: 1.0915 }),
      candle({ time: 't2', open: 1.096, high: 1.098, low: 1.095, close: 1.097 }),
      // Higher low vs t1 (1.091 > 1.089).
      candle({ time: 't3', open: 1.092, high: 1.094, low: 1.091, close: 1.093 }),
      candle({ time: 't4', open: 1.101, high: 1.103, low: 1.1, close: 1.102 }),
    ]
    const result = checkPhase3Exhaustion('LONG', candles, ZONE)
    expect(result.confirmed).toBe(true)
    expect(result.missing).toEqual([])
  })

  it('mirrors for SHORT: confirms when price reached the zone, rejection candle closes bearish, and a lower-high forms', () => {
    const shortZone = { lo: 1.098, hi: 1.1 }
    const candles: OhlcCandle[] = [
      candle({ time: 't0', open: 1.088, high: 1.09, low: 1.087, close: 1.089 }),
      // Rejection candle: touches the zone, small body, big upper wick, closes bearish.
      candle({ time: 't1', open: 1.0985, high: 1.101, low: 1.097, close: 1.098 }),
      candle({ time: 't2', open: 1.095, high: 1.097, low: 1.094, close: 1.096 }),
      // Lower high vs t1 (1.099 < 1.101).
      candle({ time: 't3', open: 1.097, high: 1.099, low: 1.0965, close: 1.0975 }),
      candle({ time: 't4', open: 1.088, high: 1.09, low: 1.087, close: 1.089 }),
    ]
    const result = checkPhase3Exhaustion('SHORT', candles, shortZone)
    expect(result.confirmed).toBe(true)
    expect(result.missing).toEqual([])
  })

  it('reports higher_low_forming missing when structure keeps making lower lows despite a rejection close', () => {
    const candles: OhlcCandle[] = [
      candle({ time: 't0', open: 1.1, high: 1.101, low: 1.095, close: 1.0995 }),
      candle({ time: 't1', open: 1.0983, high: 1.099, low: 1.089, close: 1.0985 }), // rejection, qualifies
      candle({ time: 't2', open: 1.0985, high: 1.099, low: 1.086, close: 1.0875 }), // new LOWER low, no higher-low
    ]
    const result = checkPhase3Exhaustion('LONG', candles, ZONE)
    expect(result.missing).toContain('higher_low_forming')
  })
})

describe('newsPhaseGuard', () => {
  it('blocks in IMPULSE with the doc\'s "do NOT chase" language', () => {
    const events = [event()]
    const result = newsPhaseGuard(events, ['USD'], minutesAfter(30))
    expect(result.blocked).toBe(true)
    expect(result.phase).toBe('IMPULSE')
    expect(result.reason).toMatch(/do not chase/i)
  })

  it('blocks in CORRECTION with "The peak is NOT the finish"', () => {
    const events = [event()]
    const result = newsPhaseGuard(events, ['USD'], minutesAfter(120))
    expect(result.blocked).toBe(true)
    expect(result.phase).toBe('CORRECTION')
    expect(result.reason).toMatch(/the peak is not the finish/i)
  })

  it('does not block in CONTINUATION_WINDOW', () => {
    const events = [event()]
    const result = newsPhaseGuard(events, ['USD'], minutesAfter(200))
    expect(result.blocked).toBe(false)
    expect(result.phase).toBe('CONTINUATION_WINDOW')
  })

  it('does not block once EXPIRED', () => {
    const events = [event()]
    const result = newsPhaseGuard(events, ['USD'], minutesAfter(13 * 60 + 30))
    expect(result.blocked).toBe(false)
  })

  it('ignores events for currencies not in the pair', () => {
    const events = [event({ country: 'EUR' })]
    const result = newsPhaseGuard(events, ['USD', 'JPY'], minutesAfter(30))
    expect(result.blocked).toBe(false)
  })

  it('ignores non-high-impact events', () => {
    const events = [event({ impact: 'medium' })]
    const result = newsPhaseGuard(events, ['USD'], minutesAfter(30))
    expect(result.blocked).toBe(false)
  })

  it('ignores events still in the future', () => {
    const events = [event()]
    const result = newsPhaseGuard(events, ['USD'], minutesAfter(-10))
    expect(result.blocked).toBe(false)
  })

  it('uses the freshest of multiple relevant events', () => {
    const now = minutesAfter(200)
    const olderEvent = event({ title: 'Old', date: new Date(now.getTime() - 200 * 60000).toISOString() }) // CONTINUATION_WINDOW
    const freshEvent = event({ title: 'Fresh', date: new Date(now.getTime() - 30 * 60000).toISOString() }) // IMPULSE
    const result = newsPhaseGuard([olderEvent, freshEvent], ['USD'], now)
    expect(result.blocked).toBe(true)
    expect(result.phase).toBe('IMPULSE')
    expect(result.reason).toContain('Fresh')
  })
})
