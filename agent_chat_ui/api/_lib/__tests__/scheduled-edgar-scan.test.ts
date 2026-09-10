import { afterEach, describe, expect, it, vi } from 'vitest'
import { runScheduledEdgarScan } from '../scheduled-edgar-scan.js'
import type { EdgarSignal } from '../edgar-signals.js'
import type { EdgarDiscoveryResult } from '../edgar.js'

const NOW = new Date('2026-08-31T15:00:00Z')

function candidate(overrides: Partial<EdgarSignal> = {}): EdgarSignal {
  return {
    id: 'esig_test',
    at: NOW.toISOString(),
    kind: 'insider_cluster',
    ticker: 'TMCI',
    issuerName: 'Test Micro Cap Inc',
    issuerCik: '0001111111',
    price: 5,
    summary: '3 insiders bought TMCI',
    details: {},
    notified: false,
    ...overrides,
  }
}

function discoveryResult(candidates: EdgarSignal[]): EdgarDiscoveryResult {
  return { clusters: [], fresh13Ds: [], candidates }
}

describe('runScheduledEdgarScan', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('reports EDGAR-not-configured without calling discover when SEC_EDGAR_USER_AGENT is unset', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', '')
    const discover = vi.fn()
    const summary = await runScheduledEdgarScan({ now: NOW, discover })
    expect(summary.email).toEqual({ sent: false, reason: 'EDGAR not configured' })
    expect(discover).not.toHaveBeenCalled()
  })

  it('journals and emails new candidates, skipping duplicates', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const sendEmail = vi.fn().mockResolvedValue({ sent: true })
    const appendSignals = vi.fn().mockResolvedValue(undefined)
    const summary = await runScheduledEdgarScan({
      now: NOW,
      discover: async () => discoveryResult([candidate({ issuerCik: 'NEW-1' }), candidate({ issuerCik: 'DUP-1' })]),
      loadSignals: async () => [
        { ...candidate({ issuerCik: 'DUP-1' }), at: new Date(NOW.getTime() - 3600 * 1000).toISOString() },
      ],
      appendSignals,
      sendEmail,
    })
    expect(summary.duplicatesSkipped).toBe(1)
    expect(summary.newSignals).toHaveLength(1)
    expect(summary.newSignals[0].issuerCik).toBe('NEW-1')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(appendSignals).toHaveBeenCalledTimes(1)
    expect(summary.email).toEqual({ sent: true })
  })

  it('does not email when every candidate is a duplicate', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const sendEmail = vi.fn()
    const summary = await runScheduledEdgarScan({
      now: NOW,
      discover: async () => discoveryResult([candidate({ issuerCik: 'DUP-1' })]),
      loadSignals: async () => [{ ...candidate({ issuerCik: 'DUP-1' }), at: NOW.toISOString() }],
      appendSignals: async () => {},
      sendEmail,
    })
    expect(summary.newSignals).toHaveLength(0)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(summary.email).toEqual({ sent: false, reason: 'no new signals' })
  })

  it('reports the underlying error cleanly when discover throws, without crashing', async () => {
    vi.stubEnv('SEC_EDGAR_USER_AGENT', 'BotTrader-Test test@example.com')
    const summary = await runScheduledEdgarScan({
      now: NOW,
      discover: async () => {
        throw new Error('SEC EDGAR getcurrent 403: forbidden')
      },
    })
    expect(summary.error).toMatch(/403/)
    expect(summary.email).toEqual({ sent: false, reason: 'EDGAR not configured' })
  })
})
