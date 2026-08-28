import { describe, expect, it, vi } from 'vitest'
import { runScheduledPennyScan } from '../scheduled-penny-scan.js'
import { isDuplicatePennySignal, type PennyNumericCandidate } from '../penny-signals.js'
import type { RawScanCandidate } from '../penny-screen.js'

// 2026-08-27 (a Thursday) at 15:00 UTC = 11:00 AM EDT -- regular US equity session (9:30-16:00 ET).
const MARKET_OPEN = new Date('2026-08-27T15:00:00Z')
// Same day, 12:00 UTC = 8:00 AM EDT -- premarket (4:00-9:30 ET).
const PREMARKET = new Date('2026-08-27T12:00:00Z')
// Saturday -- market closed.
const WEEKEND = new Date('2026-08-29T15:00:00Z')

function raw(overrides: Partial<RawScanCandidate> = {}): RawScanCandidate {
  return {
    symbol: 'ABCD',
    price: 5,
    pctChangeOnDay: 20,
    rvol: 8,
    float: 10_000_000,
    premarketVolume: 500_000,
    ...overrides,
  }
}

describe('runScheduledPennyScan', () => {
  it('skips entirely when US equities are closed (weekend), without calling scanUniverse', async () => {
    const scanUniverse = vi.fn()
    const summary = await runScheduledPennyScan({ now: WEEKEND, scanUniverse })
    expect(summary.email).toEqual({ sent: false, reason: 'market closed' })
    expect(scanUniverse).not.toHaveBeenCalled()
  })

  it('still scans during premarket (gap-and-go is a premarket phenomenon)', async () => {
    const scanUniverse = vi.fn().mockResolvedValue([])
    const summary = await runScheduledPennyScan({
      now: PREMARKET,
      scanUniverse,
      loadSignals: async () => [],
      appendSignals: async () => {},
      sendEmail: async () => ({ sent: true }),
    })
    expect(scanUniverse).toHaveBeenCalled()
    expect(summary.usEquities).toBe('pre-market')
  })

  it('reports scan-not-implemented cleanly when scanUniverse throws (the current real default)', async () => {
    const summary = await runScheduledPennyScan({ now: MARKET_OPEN })
    expect(summary.email).toEqual({ sent: false, reason: 'scan not implemented' })
    expect(summary.error).toMatch(/not implemented/)
  })

  it('journals and emails candidates that pass the numeric screen, skipping ones that fail it', async () => {
    const sendEmail = vi.fn().mockResolvedValue({ sent: true })
    const appendSignals = vi.fn().mockResolvedValue(undefined)
    const summary = await runScheduledPennyScan({
      now: MARKET_OPEN,
      scanUniverse: async () => [raw({ symbol: 'GOOD' }), raw({ symbol: 'BAD', rvol: 1 })],
      loadSignals: async () => [],
      appendSignals,
      sendEmail,
    })
    expect(summary.scanned).toBe(2)
    expect(summary.passed).toBe(1)
    expect(summary.newSignals).toHaveLength(1)
    expect(summary.newSignals[0].symbol).toBe('GOOD')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(appendSignals).toHaveBeenCalledTimes(1)
    expect(summary.email).toEqual({ sent: true })
  })

  it('skips a duplicate (same symbol, price within 2%, inside the 6h window) and does not re-email', async () => {
    const existing: PennyNumericCandidate[] = [
      {
        id: 'psig_1',
        at: new Date(MARKET_OPEN.getTime() - 3600 * 1000).toISOString(),
        symbol: 'GOOD',
        price: 5.05,
        pctChangeOnDay: 18,
        rvol: 7,
        float: 10_000_000,
        premarketVolume: 400_000,
        clearedFilters: [],
        notified: true,
      },
    ]
    const sendEmail = vi.fn().mockResolvedValue({ sent: true })
    const summary = await runScheduledPennyScan({
      now: MARKET_OPEN,
      scanUniverse: async () => [raw({ symbol: 'GOOD', price: 5 })],
      loadSignals: async () => existing,
      appendSignals: async () => {},
      sendEmail,
    })
    expect(summary.duplicatesSkipped).toBe(1)
    expect(summary.newSignals).toHaveLength(0)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(summary.email).toEqual({ sent: false, reason: 'no new signals' })
  })

  it('does not treat a >2%-away price on the same symbol as a duplicate', async () => {
    const existing: PennyNumericCandidate[] = [
      {
        id: 'psig_1',
        at: new Date(MARKET_OPEN.getTime() - 3600 * 1000).toISOString(),
        symbol: 'GOOD',
        price: 5,
        pctChangeOnDay: 18,
        rvol: 7,
        float: 10_000_000,
        premarketVolume: 400_000,
        clearedFilters: [],
        notified: true,
      },
    ]
    expect(isDuplicatePennySignal(existing, { symbol: 'GOOD', price: 5.5 }, MARKET_OPEN)).toBe(false)
  })
})
