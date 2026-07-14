import { describe, expect, it } from 'vitest'
import { dualTimeLabel } from '../clock.js'

describe('dualTimeLabel', () => {
  it('formats the corrected trade #6 entry time correctly: 15:10 UTC = 11:10 AM ET', () => {
    // The exact misread from the 2026-07-10 incident: 11 AM ET (15:00 UTC) was read back as
    // 11:00 UTC. This is the fix -- both zones always rendered together.
    expect(dualTimeLabel('2026-07-10T15:10:00.000Z')).toBe('15:10 UTC (11:10 AM ET)')
  })

  it('accepts a Date object as well as an ISO string', () => {
    expect(dualTimeLabel(new Date('2026-07-10T15:10:00.000Z'))).toBe('15:10 UTC (11:10 AM ET)')
  })

  it('handles a morning UTC time that is still the previous evening in ET', () => {
    // 02:00 UTC in July (EDT, UTC-4) is 22:00 (10:00 PM) the previous day in ET.
    expect(dualTimeLabel('2026-07-15T02:00:00.000Z')).toBe('02:00 UTC (10:00 PM ET)')
  })
})
