import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The calendar TTL cache (2026-07-16): FF's feed updates hourly and 429s repeat pulls — one
// 8-pair scan used to fire 8 concurrent fetches and ran the whole day rate-limited. These tests
// reset the module registry per test so each starts with a cold cache, and stub global fetch so
// nothing touches the real feed.

function okResponse(events: unknown[]): Response {
  return { ok: true, status: 200, text: async () => JSON.stringify(events) } as unknown as Response
}

function rateLimited(): Response {
  return { ok: false, status: 429, text: async () => 'Rate Limited' } as unknown as Response
}

const EVENTS = [{ title: 'CPI', country: 'USD', date: '2026-07-17T12:30:00-04:00', impact: 'high', forecast: '', previous: '' }]

describe('fetchCalendar — TTL cache with in-flight dedupe and stale-on-error', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T15:00:00Z'))
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('serves repeat calls within the TTL from one underlying fetch', async () => {
    const { fetchCalendar } = await import('../forexfactory.js')
    fetchMock.mockResolvedValue(okResponse(EVENTS))
    const first = await fetchCalendar('this')
    const second = await fetchCalendar('this')
    expect(first).toEqual(EVENTS)
    expect(second).toEqual(EVENTS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('dedupes CONCURRENT callers into a single in-flight request (the 8-pair scan shape)', async () => {
    const { fetchCalendar } = await import('../forexfactory.js')
    fetchMock.mockResolvedValue(okResponse(EVENTS))
    const results = await Promise.all(Array.from({ length: 8 }, () => fetchCalendar('this')))
    expect(results.every((r) => r.length === 1)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('caches per week key — "this" and "next" fetch separately', async () => {
    const { fetchCalendar } = await import('../forexfactory.js')
    fetchMock.mockResolvedValue(okResponse(EVENTS))
    await fetchCalendar('this')
    await fetchCalendar('next')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('refetches after the TTL expires', async () => {
    const { fetchCalendar } = await import('../forexfactory.js')
    fetchMock.mockResolvedValue(okResponse(EVENTS))
    await fetchCalendar('this')
    vi.setSystemTime(new Date('2026-07-16T15:16:00Z')) // 16 min later, past the 15-min TTL
    await fetchCalendar('this')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not poison the cache with a failure — the next call retries immediately', async () => {
    const { fetchCalendar } = await import('../forexfactory.js')
    fetchMock.mockResolvedValueOnce(rateLimited()).mockResolvedValueOnce(okResponse(EVENTS))
    await expect(fetchCalendar('this')).rejects.toThrow(/429/)
    const retry = await fetchCalendar('this')
    expect(retry).toEqual(EVENTS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('serves the stale successful copy when a refresh fails (hour-stale news beats no news)', async () => {
    const { fetchCalendar } = await import('../forexfactory.js')
    fetchMock.mockResolvedValueOnce(okResponse(EVENTS)).mockResolvedValueOnce(rateLimited())
    await fetchCalendar('this')
    vi.setSystemTime(new Date('2026-07-16T15:20:00Z')) // TTL expired
    const stale = await fetchCalendar('this')
    expect(stale).toEqual(EVENTS) // refresh 429'd, stale copy served instead of throwing
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
