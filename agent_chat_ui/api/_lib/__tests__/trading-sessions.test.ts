import { describe, expect, it } from 'vitest'
import { activeSessions, isFridayCutoff, isFxMarketClosed, nextBestSession, orderPairsBySessionFitness, pairSessionFitness } from '../trading-sessions.js'

function utc(hour: number, minute = 0, day = 15 /* a Wednesday in July 2026 */): Date {
  return new Date(Date.UTC(2026, 6, day, hour, minute))
}

describe('activeSessions', () => {
  it('is [london, ny, overlap] during the 13-16 UTC overlap window', () => {
    expect(activeSessions(utc(14))).toEqual(expect.arrayContaining(['london', 'ny', 'overlap']))
    expect(activeSessions(utc(14))).toHaveLength(3)
  })

  it('is [sydney, tokyo] in the early Asia window', () => {
    expect(activeSessions(utc(2))).toEqual(expect.arrayContaining(['sydney', 'tokyo']))
    expect(activeSessions(utc(2))).toHaveLength(2)
  })

  it('is [ny] only in late NY before Sydney opens', () => {
    expect(activeSessions(utc(20))).toEqual(['ny'])
  })

  it('is [sydney] right at the wrap boundary (22:00 UTC, after NY closes)', () => {
    expect(activeSessions(utc(22))).toEqual(['sydney'])
  })

  it('is [tokyo] only in the pre-London gap (sydney already wrapped off, london not open yet)', () => {
    expect(activeSessions(utc(6))).toEqual(['tokyo'])
  })
})

describe('isFridayCutoff', () => {
  it('is true Friday at/after 18:00 UTC', () => {
    // 2026-07-17 is a Friday
    expect(isFridayCutoff(new Date(Date.UTC(2026, 6, 17, 18, 0)))).toBe(true)
    expect(isFridayCutoff(new Date(Date.UTC(2026, 6, 17, 23, 0)))).toBe(true)
  })

  it('is false Friday before 18:00 UTC', () => {
    expect(isFridayCutoff(new Date(Date.UTC(2026, 6, 17, 17, 59)))).toBe(false)
  })

  it('is false on other days regardless of hour', () => {
    // 2026-07-16 is a Thursday
    expect(isFridayCutoff(new Date(Date.UTC(2026, 6, 16, 20, 0)))).toBe(false)
  })
})

describe('isFxMarketClosed — the weekend window (2026-07-18 triple XAU alert)', () => {
  it('is true all of Saturday', () => {
    // 2026-07-18 is a Saturday — the day the same Friday-close setup alerted twice more
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 18, 0, 0)))).toBe(true)
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 18, 8, 20)))).toBe(true)
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 18, 15, 0)))).toBe(true)
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 18, 23, 59)))).toBe(true)
  })

  it('is true Friday from 21:00 UTC (market close) but not before', () => {
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 17, 21, 0)))).toBe(true)
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 17, 20, 59)))).toBe(false)
  })

  it('is true Sunday before 21:00 UTC (pre-open) and false from the open', () => {
    // 2026-07-19 is a Sunday
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 19, 20, 59)))).toBe(true)
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 19, 21, 0)))).toBe(false)
  })

  it('is false midweek regardless of hour', () => {
    // 2026-07-15 is a Wednesday
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 15, 3, 0)))).toBe(false)
    expect(isFxMarketClosed(new Date(Date.UTC(2026, 6, 15, 22, 0)))).toBe(false)
  })

  it('reproduces the corrected trade #6 timing: Friday 15:10 UTC is NOT past the cutoff', () => {
    // 2026-07-10 is a Friday; the corrected journal has entry at 15:10 UTC, well before 18:00.
    // Friday timing alone did not make this trade cutoff-blocked -- the R:R gate should have.
    expect(isFridayCutoff(new Date(Date.UTC(2026, 6, 10, 15, 10)))).toBe(false)
  })
})

describe('pairSessionFitness', () => {
  it('rates GBP/USD AVOID during tokyo+sydney (the plan\'s own example)', () => {
    expect(pairSessionFitness('GBP_USD', ['tokyo'])).toBe('AVOID')
    expect(pairSessionFitness('GBP_USD', ['sydney'])).toBe('AVOID')
    expect(pairSessionFitness('GBP_USD', ['sydney', 'tokyo'])).toBe('AVOID')
  })

  it('rates XAU/USD AVOID during Asia (the plan\'s own example)', () => {
    expect(pairSessionFitness('XAU_USD', ['tokyo'])).toBe('AVOID')
  })

  it('rates GBP/USD BEST during london', () => {
    expect(pairSessionFitness('GBP_USD', ['london'])).toBe('BEST')
  })

  it('takes the best-of-active when multiple sessions overlap', () => {
    // london=BEST, ny=OK, overlap=OK for GBP_USD -> overall BEST during the 13-16 window
    expect(pairSessionFitness('GBP_USD', ['london', 'ny', 'overlap'])).toBe('BEST')
  })

  it('defaults unknown pairs to OK', () => {
    expect(pairSessionFitness('EUR_GBP', ['tokyo'])).toBe('OK')
  })
})

describe('orderPairsBySessionFitness — full-universe scan ordering (Goal 3, 2026-09-26)', () => {
  const UNIVERSE = ['GBP_USD', 'EUR_USD', 'GBP_JPY', 'EUR_JPY', 'USD_CHF', 'XAU_USD', 'USD_JPY', 'USD_CAD']

  it('keeps every pair in the universe, including ones rated AVOID for the current session', () => {
    const ordered = orderPairsBySessionFitness(UNIVERSE, utc(2)) // early Asia window
    expect(ordered).toHaveLength(UNIVERSE.length)
    expect(ordered.map((p) => p.pair).sort()).toEqual([...UNIVERSE].sort())
    // GBP_USD/EUR_USD/XAU_USD are AVOID during Asia (sessionFavoredPairs would drop them) but
    // still appear here — the whole point of Goal 3 is that BOS/break-retest can still fire on them.
    const gbpUsd = ordered.find((p) => p.pair === 'GBP_USD')
    expect(gbpUsd?.fitness).toBe('AVOID')
  })

  it('orders BEST first, then OK, then AVOID last', () => {
    const ordered = orderPairsBySessionFitness(UNIVERSE, utc(14)) // london+ny+overlap
    const fitnessOrder = ordered.map((p) => p.fitness)
    const lastBest = fitnessOrder.lastIndexOf('BEST')
    const firstOk = fitnessOrder.indexOf('OK')
    const firstAvoid = fitnessOrder.indexOf('AVOID')
    if (firstOk !== -1) expect(firstOk).toBeGreaterThan(lastBest)
    if (firstAvoid !== -1) expect(firstAvoid).toBeGreaterThan(fitnessOrder.lastIndexOf('OK'))
  })
})

describe('nextBestSession', () => {
  it('finds london as the next best session for GBP/USD from the tokyo window', () => {
    const result = nextBestSession('GBP_USD', utc(2))
    expect(result?.session).toBe('london')
    expect(result?.startsInHours).toBeCloseTo(5, 5) // 07:00 - 02:00
  })

  it('returns undefined for a pair with no matrix entry', () => {
    expect(nextBestSession('EUR_GBP', utc(2))).toBeUndefined()
  })
})
