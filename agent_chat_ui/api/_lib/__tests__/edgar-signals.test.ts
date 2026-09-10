import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import { vi } from 'vitest'

const FILE_PATH = resolve(tmpdir(), 'bot-trader-edgar-signals.json')

describe('edgar-signals store (file-fallback, no REDIS_URL)', () => {
  let mod: typeof import('../edgar-signals.js')

  beforeEach(async () => {
    vi.stubEnv('REDIS_URL', '')
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
    vi.resetModules()
    mod = await import('../edgar-signals.js')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
  })

  it('starts empty', async () => {
    expect(await mod.loadEdgarSignals()).toEqual([])
  })

  it('appends and reads back signals', async () => {
    await mod.appendEdgarSignals([
      {
        id: mod.newEdgarSignalId(),
        at: new Date().toISOString(),
        kind: 'insider_cluster',
        ticker: 'TMCI',
        issuerName: 'Test Micro Cap Inc',
        issuerCik: '0001111111',
        price: 5,
        summary: '3 insiders bought TMCI',
        details: {},
        notified: true,
      },
    ])
    const all = await mod.loadEdgarSignals()
    expect(all).toHaveLength(1)
    expect(all[0].ticker).toBe('TMCI')
  })

  describe('isDuplicateEdgarSignal', () => {
    it('treats the same kind+issuer within the 7-day window as a duplicate', () => {
      const now = new Date('2026-08-31T12:00:00Z')
      const existing = [
        {
          id: 'esig_1',
          at: new Date(now.getTime() - 3 * 24 * 3600 * 1000).toISOString(),
          kind: 'insider_cluster' as const,
          ticker: 'TMCI',
          issuerName: 'Test Micro Cap Inc',
          issuerCik: '0001111111',
          price: 5,
          summary: '',
          details: {},
          notified: true,
        },
      ]
      expect(mod.isDuplicateEdgarSignal(existing, { kind: 'insider_cluster', issuerCik: '0001111111' }, now)).toBe(true)
    })

    it('does not treat a different kind on the same issuer as a duplicate', () => {
      const now = new Date('2026-08-31T12:00:00Z')
      const existing = [
        {
          id: 'esig_1',
          at: now.toISOString(),
          kind: 'insider_cluster' as const,
          ticker: 'TMCI',
          issuerName: 'Test Micro Cap Inc',
          issuerCik: '0001111111',
          price: 5,
          summary: '',
          details: {},
          notified: true,
        },
      ]
      expect(mod.isDuplicateEdgarSignal(existing, { kind: 'fresh_13d', issuerCik: '0001111111' }, now)).toBe(false)
    })

    it('does not treat a signal older than the window as a duplicate', () => {
      const now = new Date('2026-08-31T12:00:00Z')
      const existing = [
        {
          id: 'esig_1',
          at: new Date(now.getTime() - 10 * 24 * 3600 * 1000).toISOString(),
          kind: 'insider_cluster' as const,
          ticker: 'TMCI',
          issuerName: 'Test Micro Cap Inc',
          issuerCik: '0001111111',
          price: 5,
          summary: '',
          details: {},
          notified: true,
        },
      ]
      expect(mod.isDuplicateEdgarSignal(existing, { kind: 'insider_cluster', issuerCik: '0001111111' }, now)).toBe(false)
    })
  })

  describe('get_recent_edgar_signals tool', () => {
    it('filters by kind and ticker, most recent first', async () => {
      await mod.appendEdgarSignals([
        {
          id: 'esig_1',
          at: '2026-08-30T00:00:00Z',
          kind: 'insider_cluster',
          ticker: 'AAA',
          issuerName: 'A Inc',
          issuerCik: 'C1',
          price: 3,
          summary: 's1',
          details: {},
          notified: true,
        },
        {
          id: 'esig_2',
          at: '2026-08-31T00:00:00Z',
          kind: 'fresh_13d',
          ticker: 'BBB',
          issuerName: 'B Inc',
          issuerCik: 'C2',
          price: 4,
          summary: 's2',
          details: {},
          notified: true,
        },
      ])
      const result = await mod.executeEdgarSignalsTool('get_recent_edgar_signals', {})
      const all = JSON.parse(result.content)
      expect(all).toHaveLength(2)
      expect(all[0].id).toBe('esig_2') // most recent first

      const byKind = await mod.executeEdgarSignalsTool('get_recent_edgar_signals', { kind: 'fresh_13d' })
      expect(JSON.parse(byKind.content)).toHaveLength(1)

      const byTicker = await mod.executeEdgarSignalsTool('get_recent_edgar_signals', { ticker: 'aaa' })
      expect(JSON.parse(byTicker.content)).toHaveLength(1)
      expect(JSON.parse(byTicker.content)[0].id).toBe('esig_1')
    })
  })

  describe('getEdgarSignalsTools gating', () => {
    it('is offered to penny-stock-trader only', () => {
      expect(mod.getEdgarSignalsTools('penny-stock-trader')).toBeDefined()
      expect(mod.getEdgarSignalsTools('options-trader')).toBeUndefined()
      expect(mod.getEdgarSignalsTools('forex-trader')).toBeUndefined()
    })
  })
})
