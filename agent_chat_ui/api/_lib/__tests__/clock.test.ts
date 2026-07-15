import { describe, expect, it } from 'vitest'
import { dualTimeLabel, localTimestampLabel, parseLabeledTime, withUserTimeZone, userTimeZone, toolTimeStamp } from '../clock.js'

describe('userTimeZone / withUserTimeZone', () => {
  it('defaults to America/New_York outside any request context', () => {
    expect(userTimeZone()).toBe('America/New_York')
  })

  it('scopes the zone inside the callback and falls back on garbage input', () => {
    withUserTimeZone('America/Chicago', () => expect(userTimeZone()).toBe('America/Chicago'))
    withUserTimeZone('Not/AZone', () => expect(userTimeZone()).toBe('America/New_York'))
    withUserTimeZone(undefined, () => expect(userTimeZone()).toBe('America/New_York'))
  })
})

describe('dualTimeLabel', () => {
  it('formats the corrected trade #6 entry time user-zone-first: 11:10 AM EDT (15:10 UTC)', () => {
    // The exact misread from the 2026-07-10 incident: 11 AM ET (15:00 UTC) was read back as
    // 11:00 UTC. Both zones always rendered together — and the user's zone leads.
    expect(dualTimeLabel('2026-07-10T15:10:00.000Z')).toBe('11:10 AM EDT (15:10 UTC)')
  })

  it('accepts a Date object as well as an ISO string', () => {
    expect(dualTimeLabel(new Date('2026-07-10T15:10:00.000Z'))).toBe('11:10 AM EDT (15:10 UTC)')
  })

  it('renders in the request-scoped zone, not hardcoded Eastern', () => {
    withUserTimeZone('America/Chicago', () => {
      expect(dualTimeLabel('2026-07-10T15:10:00.000Z')).toBe('10:10 AM CDT (15:10 UTC)')
    })
    withUserTimeZone('America/Los_Angeles', () => {
      expect(dualTimeLabel('2026-07-10T15:10:00.000Z')).toBe('08:10 AM PDT (15:10 UTC)')
    })
  })

  it('handles a morning UTC time that is still the previous evening locally', () => {
    // 02:00 UTC in July (EDT, UTC-4) is 22:00 (10:00 PM) the previous day in ET.
    expect(dualTimeLabel('2026-07-15T02:00:00.000Z')).toBe('10:00 PM EDT (02:00 UTC)')
  })
})

describe('localTimestampLabel', () => {
  it('renders a UTC instant as user-zone wall clock with an explicit zone suffix (EDT, summer)', () => {
    expect(localTimestampLabel('2026-07-14T13:00:00.000Z')).toBe('2026-07-14 09:00EDT')
  })

  it('uses the standard-time abbreviation in winter', () => {
    expect(localTimestampLabel('2026-01-14T13:00:00.000Z')).toBe('2026-01-14 08:00EST')
  })

  it('follows the request-scoped zone', () => {
    withUserTimeZone('America/Chicago', () => {
      expect(localTimestampLabel('2026-07-14T13:00:00.000Z')).toBe('2026-07-14 08:00CDT')
    })
  })

  it('rolls the date back when UTC is past midnight but the user zone is not', () => {
    expect(localTimestampLabel('2026-07-15T02:00:00.000Z')).toBe('2026-07-14 22:00EDT')
  })
})

describe('parseLabeledTime', () => {
  it('round-trips a localTimestampLabel back to the exact UTC instant (EDT)', () => {
    expect(parseLabeledTime('2026-07-14 09:00EDT').toISOString()).toBe('2026-07-14T13:00:00.000Z')
  })

  it('round-trips a winter (EST) label', () => {
    expect(parseLabeledTime('2026-01-14 08:00EST').toISOString()).toBe('2026-01-14T13:00:00.000Z')
  })

  it('interprets zone-suffixed wall times in the request-scoped zone', () => {
    withUserTimeZone('America/Chicago', () => {
      expect(parseLabeledTime('2026-07-14 08:00CDT').toISOString()).toBe('2026-07-14T13:00:00.000Z')
    })
    withUserTimeZone('Europe/London', () => {
      expect(parseLabeledTime('2026-07-14 14:00GMT+1').toISOString()).toBe('2026-07-14T13:00:00.000Z')
    })
  })

  it('accepts a space before the zone and a T separator', () => {
    expect(parseLabeledTime('2026-07-14T09:00 EDT').toISOString()).toBe('2026-07-14T13:00:00.000Z')
  })

  it('parses UTC-suffixed and Z-suffixed times as UTC regardless of user zone', () => {
    withUserTimeZone('America/Chicago', () => {
      expect(parseLabeledTime('2026-07-14 13:00UTC').toISOString()).toBe('2026-07-14T13:00:00.000Z')
      expect(parseLabeledTime('2026-07-14T13:00Z').toISOString()).toBe('2026-07-14T13:00:00.000Z')
    })
  })

  it('treats a bare zoneless timestamp as UTC, not server-local', () => {
    // new Date('2026-07-14T13:00') would read as LOCAL time and shift by the machine's zone;
    // the old candle-line format was exactly this shape, so bare must mean UTC deterministically.
    expect(parseLabeledTime('2026-07-14T13:00').toISOString()).toBe('2026-07-14T13:00:00.000Z')
  })

  it('parses full ISO strings with explicit offsets', () => {
    expect(parseLabeledTime('2026-07-15T08:30:00-04:00').toISOString()).toBe('2026-07-15T12:30:00.000Z')
  })

  it('throws on garbage instead of returning an Invalid Date', () => {
    expect(() => parseLabeledTime('yesterday-ish')).toThrow()
  })
})

describe('toolTimeStamp', () => {
  it('leads with the user-zone clock and keeps the UTC ISO anchor', () => {
    withUserTimeZone('America/Chicago', () => {
      const stamp = toolTimeStamp(new Date('2026-07-14T15:00:00Z'))
      expect(stamp).toContain('10:00:00 AM CDT Tuesday')
      expect(stamp).toContain('(2026-07-14T15:00:00Z)')
      expect(stamp.indexOf('CDT')).toBeLessThan(stamp.indexOf('2026-07-14T15:00:00Z'))
    })
  })
})
