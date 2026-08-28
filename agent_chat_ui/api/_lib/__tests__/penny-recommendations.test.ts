import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import type { PennySetupResult } from '../validate-penny-setup.js'

// Same file-fallback pattern as recommendations.test.ts: force off Redis, reset the module
// registry so each test gets a fresh in-memory store backed by a clean /tmp file.
const FILE_PATH = resolve(tmpdir(), 'bot-trader-penny-recommendations.json')

// validate_penny_setup does a live get_equity_quotes fetch by default -- mocked here so
// log_penny_recommendation's WIRING to the gate (rejects on FAIL, persists + stores codeVerdict on
// PASS, never blocks fillPrice recording) can be tested deterministically. The gate's own
// R:R/drift logic is exhaustively covered in validate-penny-setup.test.ts.
vi.mock('../validate-penny-setup.js', () => ({
  validatePennySetup: vi.fn(),
}))

function passResult(rrT1 = 1.5): PennySetupResult {
  return {
    verdict: 'PASS',
    failures: [],
    warnings: [],
    computed: { rrValues: [rrT1], rrT1, rrLast: rrT1 },
    livePrice: 5,
    priceDriftPct: 0,
  }
}

function failResult(reason: string): PennySetupResult {
  return {
    verdict: 'FAIL',
    failures: [reason],
    warnings: [],
    computed: { rrValues: [null], rrT1: null, rrLast: null },
    priceDriftPct: null,
  }
}

describe('penny-recommendations store (file-fallback, no REDIS_URL)', () => {
  let pennyRecs: typeof import('../penny-recommendations.js')
  let validatePennySetupMock: typeof import('../validate-penny-setup.js').validatePennySetup

  beforeEach(async () => {
    vi.stubEnv('REDIS_URL', '')
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
    vi.resetModules()
    pennyRecs = await import('../penny-recommendations.js')
    validatePennySetupMock = (await import('../validate-penny-setup.js')).validatePennySetup
    vi.mocked(validatePennySetupMock).mockReset()
    vi.mocked(validatePennySetupMock).mockResolvedValue(passResult())
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
  })

  describe('log_penny_recommendation', () => {
    it('rejects with INPUT_ERROR for an invalid direction, without touching the store', async () => {
      const result = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'UP',
        environment: 'paper',
        stop: 4.5,
        targets: [5.5],
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/^INPUT_ERROR:/)
    })

    it('rejects with INPUT_ERROR for a missing environment', async () => {
      const result = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        stop: 4.5,
        targets: [5.5],
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/environment/)
    })

    it('requires entryType and catalyst when entry is set (not fillPrice mode)', async () => {
      const result = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        environment: 'paper',
        entry: 5,
        stop: 4.5,
        targets: [5.5],
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/entryType|catalyst/)
    })

    it('logs a watch-only entry (no entry price) without running the gate', async () => {
      const result = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        environment: 'paper',
        stop: 4.5,
        targets: [5.5],
      })
      expect(result.is_error).toBeFalsy()
      const record = JSON.parse(result.content)
      expect(record.status).toBe('watching')
      expect(validatePennySetupMock).not.toHaveBeenCalled()
    })

    it('PASSes the gate and persists a triggered recommendation', async () => {
      vi.mocked(validatePennySetupMock).mockResolvedValue(passResult(1.8))
      const result = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        environment: 'live',
        entry: 5,
        stop: 4.5,
        targets: [5.5, 6],
        entryType: 'bull_flag',
        catalyst: 'FDA approval announced premarket',
      })
      expect(result.is_error).toBeFalsy()
      const record = JSON.parse(result.content)
      expect(record.status).toBe('triggered')
      expect(record.codeVerdict).toBe('PASS')
      expect(record.rrToT1).toBe(1.8)
      expect(record.environment).toBe('live')
    })

    it('REJECTS on gate FAIL and persists nothing', async () => {
      vi.mocked(validatePennySetupMock).mockResolvedValue(failResult('rrT1 < 1.0'))
      const result = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        environment: 'paper',
        entry: 5,
        stop: 4.5,
        targets: [5.1],
        entryType: 'bull_flag',
        catalyst: 'some catalyst',
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/REJECTED/)

      const list = await pennyRecs.executePennyRecommendationTool('list_penny_recommendations', {})
      expect(JSON.parse(list.content).open).toHaveLength(0)
    })

    it('fillPrice mode records the position even when the gate FAILs (advisory, never blocks)', async () => {
      vi.mocked(validatePennySetupMock).mockResolvedValue(failResult('drifted'))
      const result = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        environment: 'live',
        entry: 5,
        fillPrice: 5.05,
        stop: 4.5,
        targets: [5.5],
      })
      expect(result.is_error).toBeFalsy()
      const record = JSON.parse(result.content)
      expect(record.status).toBe('user_filled')
      expect(record.codeVerdict).toBe('FAIL')
      expect(record.userFill.price).toBe(5.05)
    })
  })

  describe('update_penny_recommendation / close_penny_recommendation', () => {
    it('records a fill via update, then closes with a server-computed realized R', async () => {
      vi.mocked(validatePennySetupMock).mockResolvedValue(passResult(2.0))
      const logged = await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        environment: 'paper',
        entry: 5,
        stop: 4.5,
        targets: [5.5, 6],
        entryType: 'gap_and_go',
        catalyst: 'earnings beat',
      })
      const id = JSON.parse(logged.content).id

      const updated = await pennyRecs.executePennyRecommendationTool('update_penny_recommendation', {
        id,
        fillPrice: 5.02,
      })
      expect(JSON.parse(updated.content).status).toBe('user_filled')

      const closed = await pennyRecs.executePennyRecommendationTool('close_penny_recommendation', {
        id,
        closePrice: 6,
      })
      const record = JSON.parse(closed.content)
      expect(record.status).toBe('closed')
      // realized off the FILL price (5.02), not the original recommended entry (5) -- risk unit
      // is |fillPrice - stop| = |5.02 - 4.5| = 0.52, not the originally-quoted 0.5
      expect(record.outcome.realizedDollars).toBeCloseTo(0.98, 5)
      expect(record.outcome.realizedR).toBeCloseTo(0.98 / 0.52, 2)
    })

    it('returns an error for an unknown id, not a crash', async () => {
      const result = await pennyRecs.executePennyRecommendationTool('close_penny_recommendation', {
        id: 'prec_does_not_exist',
        closePrice: 5,
      })
      expect(result.is_error).toBe(true)
    })
  })

  describe('formatOpenPennyRecommendationsBlock', () => {
    it('is empty when nothing is open', async () => {
      expect(await pennyRecs.formatOpenPennyRecommendationsBlock()).toBe('')
    })

    it('lists an open watch-only recommendation', async () => {
      await pennyRecs.executePennyRecommendationTool('log_penny_recommendation', {
        symbol: 'GME',
        direction: 'LONG',
        environment: 'paper',
        stop: 4.5,
        targets: [5.5],
      })
      const block = await pennyRecs.formatOpenPennyRecommendationsBlock()
      expect(block).toMatch(/GME/)
      expect(block).toMatch(/watching/)
    })
  })
})
