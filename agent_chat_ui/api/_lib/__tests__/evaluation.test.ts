import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import type { Candle } from '../oanda.js'
import type { ValidateSetupResult } from '../validate-setup.js'

const FILE_PATH = resolve(tmpdir(), 'bot-trader-recommendations.json')

// evaluate_recommendation/performance_report read from the same recommendations store as
// Phase 1 -- same file-fallback isolation pattern as recommendations.test.ts.
vi.mock('../validate-setup.js', () => ({ validateSetup: vi.fn() }))

function passResult(): ValidateSetupResult {
  return {
    verdict: 'PASS',
    effectiveScore: 3,
    failures: [],
    warnings: [],
    computed: { rrT1: 1.5, rrT2: null, rrT3: null, spreadPips: 1, stopPips: 20 },
    sessionFitness: 'BEST',
    activeSessions: ['london'],
  }
}

describe('evaluateFromCandles (pure, no I/O)', () => {
  let evaluateFromCandles: typeof import('../evaluation.js').evaluateFromCandles

  beforeEach(async () => {
    ;({ evaluateFromCandles } = await import('../evaluation.js'))
  })

  it('backfills the corrected trade #6 exactly: final -15.5 pips, MFE ~8-9 pips from the 15:00 candle high 1.34211', () => {
    // agents/forex-trader/context/TRADE_JOURNAL.md trade #6, corrected 2026-07-13: fill 1.3412
    // @ 15:10 UTC, closed ~1.33965 @ ~19:36 UTC. Per the plan's own acceptance criteria.
    const record = {
      pair: 'GBP_USD',
      direction: 'LONG' as const,
      entry: 1.3412,
      stop: 1.3388,
      targets: [1.3438],
      userFill: { price: 1.3412, at: '2026-07-10T15:10:00.000Z' },
    }
    const candles: Candle[] = [
      { time: '2026-07-10T15:00:00.000Z', complete: true, volume: 100, open: 1.3413, high: 1.34211, low: 1.341, close: 1.3411 },
      { time: '2026-07-10T16:00:00.000Z', complete: true, volume: 100, open: 1.3411, high: 1.3412, low: 1.3405, close: 1.3406 },
      { time: '2026-07-10T17:00:00.000Z', complete: true, volume: 100, open: 1.3406, high: 1.3407, low: 1.34, close: 1.3401 },
      { time: '2026-07-10T18:00:00.000Z', complete: true, volume: 100, open: 1.3401, high: 1.3402, low: 1.3396, close: 1.3397 },
      { time: '2026-07-10T19:00:00.000Z', complete: true, volume: 100, open: 1.3397, high: 1.3398, low: 1.3395, close: 1.33965 },
    ]
    const result = evaluateFromCandles(record, candles, 1.33965)
    expect(result.finalPips).toBeCloseTo(-15.5, 5)
    expect(result.mfePips).toBeGreaterThanOrEqual(8)
    expect(result.mfePips).toBeLessThanOrEqual(9.5)
    // Manual close -- price never actually reached the stop (1.388) or T1 (1.3438) in this window.
    expect(result.touchedFirst).toBe('none')
  })

  it('detects the stop touched before the target', () => {
    const record = { pair: 'EUR_USD', direction: 'LONG' as const, entry: 1.1, stop: 1.098, targets: [1.105], userFill: { price: 1.1, at: 't0' } }
    const candles: Candle[] = [
      { time: 't1', complete: true, volume: 1, open: 1.1, high: 1.101, low: 1.0975, close: 1.098 }, // touches stop only
      { time: 't2', complete: true, volume: 1, open: 1.098, high: 1.106, low: 1.098, close: 1.105 }, // touches target later
    ]
    expect(evaluateFromCandles(record, candles).touchedFirst).toBe('stop')
  })

  it('detects the target touched before the stop', () => {
    const record = { pair: 'EUR_USD', direction: 'LONG' as const, entry: 1.1, stop: 1.098, targets: [1.105], userFill: { price: 1.1, at: 't0' } }
    const candles: Candle[] = [
      { time: 't1', complete: true, volume: 1, open: 1.1, high: 1.106, low: 1.099, close: 1.105 }, // touches target only
      { time: 't2', complete: true, volume: 1, open: 1.105, high: 1.105, low: 1.0975, close: 1.098 }, // touches stop later
    ]
    expect(evaluateFromCandles(record, candles).touchedFirst).toBe('target')
  })

  it('resolves a single candle touching both stop and target as "stop" (conservative — OHLC can\'t order it)', () => {
    const record = { pair: 'EUR_USD', direction: 'LONG' as const, entry: 1.1, stop: 1.098, targets: [1.105], userFill: { price: 1.1, at: 't0' } }
    const candles: Candle[] = [{ time: 't1', complete: true, volume: 1, open: 1.1, high: 1.106, low: 1.0975, close: 1.102 }]
    expect(evaluateFromCandles(record, candles).touchedFirst).toBe('stop')
  })

  it('works for SHORT direction (favorable = down, adverse = up)', () => {
    const record = { pair: 'USD_JPY', direction: 'SHORT' as const, entry: 160.8, stop: 161.1, targets: [160.0], userFill: { price: 160.8, at: 't0' } }
    const candles: Candle[] = [
      { time: 't1', complete: true, volume: 1, open: 160.8, high: 160.85, low: 160.5, close: 160.55 },
      { time: 't2', complete: true, volume: 1, open: 160.55, high: 160.6, low: 160.475, close: 160.5 },
    ]
    const result = evaluateFromCandles(record, candles, 160.475)
    expect(result.finalPips).toBeCloseTo(32.5, 5)
    expect(result.mfePips).toBeCloseTo(32.5, 5) // lowest low 160.475 is the best price reached
    expect(result.touchedFirst).toBe('none')
  })

  it('throws when there is no fill price or entry to evaluate from', () => {
    const record = { pair: 'EUR_USD', direction: 'LONG' as const, entry: null, stop: 1.098, targets: [1.105] }
    expect(() => evaluateFromCandles(record, [])).toThrow(/fill price or entry/)
  })
})

describe('maxDrawdownFromRSequence (pure, no I/O)', () => {
  let maxDrawdownFromRSequence: typeof import('../evaluation.js').maxDrawdownFromRSequence

  beforeEach(async () => {
    ;({ maxDrawdownFromRSequence } = await import('../evaluation.js'))
  })

  it('is zero for an all-winning sequence', () => {
    expect(maxDrawdownFromRSequence([1, 2, 1.5])).toBe(0)
  })

  it('finds the peak-to-trough drawdown in a mixed sequence', () => {
    // cumulative: 1.5, 0, 2.0 -- peak 1.5, trough after 2nd trade at 0 -> drawdown 1.5
    expect(maxDrawdownFromRSequence([1.5, -1.5, 2.0])).toBeCloseTo(1.5, 5)
  })

  it('is the full loss for an all-losing sequence', () => {
    expect(maxDrawdownFromRSequence([-1, -1, -1])).toBeCloseTo(3, 5)
  })

  it('is zero for an empty sequence', () => {
    expect(maxDrawdownFromRSequence([])).toBe(0)
  })
})

describe('performance_report / evaluate_recommendation (file-fallback store, no REDIS_URL)', () => {
  let recommendations: typeof import('../recommendations.js')
  let evaluation: typeof import('../evaluation.js')
  let validateSetupMock: typeof import('../validate-setup.js').validateSetup

  beforeEach(async () => {
    vi.stubEnv('REDIS_URL', '')
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
    vi.resetModules()
    recommendations = await import('../recommendations.js')
    evaluation = await import('../evaluation.js')
    validateSetupMock = (await import('../validate-setup.js')).validateSetup
    vi.mocked(validateSetupMock).mockReset()
    vi.mocked(validateSetupMock).mockResolvedValue(passResult())
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
  })

  async function logAndClose(opts: {
    pair: string
    entry: number
    stop: number
    target: number
    closePrice: number
    score: number
  }) {
    const { executeRecommendationTool } = recommendations
    const logResult = await executeRecommendationTool('log_recommendation', {
      pair: opts.pair,
      direction: 'LONG',
      zone: { lo: opts.entry - 0.001, hi: opts.entry },
      entry: opts.entry,
      stop: opts.stop,
      targets: [opts.target],
      confluenceScore: opts.score,
      confluenceFactors: [],
      structureClaim: 'HH/HL',
      rejectionCandleTime: '2026-07-15T09:00:00.000Z',
    })
    const record = JSON.parse(logResult.content)
    await executeRecommendationTool('close_recommendation', { id: record.id, closePrice: opts.closePrice })
    return record.id
  }

  it('returns an empty-but-valid report when there are no closed recommendations', async () => {
    const report = await evaluation.performanceReport()
    expect(report.count).toBe(0)
    expect(report.winRate).toBe(0)
    expect(report.avgR).toBe(0)
  })

  it('aggregates win rate, avg R, and expectancy (which are mathematically always equal) across closed trades', async () => {
    // A: GBP_USD, risk 20 pips, +30 pips -> R=1.5
    await logAndClose({ pair: 'GBP_USD', entry: 1.34, stop: 1.338, target: 1.345, closePrice: 1.343, score: 3 })
    // B: GBP_USD, risk 20 pips, -30 pips -> R=-1.5
    await logAndClose({ pair: 'GBP_USD', entry: 1.3, stop: 1.298, target: 1.305, closePrice: 1.297, score: 2 })
    // C: EUR_USD, risk 20 pips, +40 pips -> R=2.0
    await logAndClose({ pair: 'EUR_USD', entry: 1.1, stop: 1.098, target: 1.106, closePrice: 1.104, score: 4 })

    const report = await evaluation.performanceReport()
    expect(report.count).toBe(3)
    expect(report.wins).toBe(2)
    expect(report.losses).toBe(1)
    expect(report.winRate).toBeCloseTo(2 / 3, 4)
    expect(report.avgR).toBeCloseTo((1.5 - 1.5 + 2.0) / 3, 3)
    // expectancy (win-rate-weighted) and avg-R are mathematically identical by construction.
    expect(report.expectancyR).toBeCloseTo(report.avgR, 6)

    expect(report.byPair.GBP_USD.count).toBe(2)
    expect(report.byPair.GBP_USD.wins).toBe(1)
    expect(report.byPair.EUR_USD.count).toBe(1)
    expect(report.byPair.EUR_USD.wins).toBe(1)

    expect(report.byScore['3'].count).toBe(1)
    expect(report.byScore['2'].count).toBe(1)
    expect(report.byScore['4'].count).toBe(1)
  })

  it('hasPositiveTrackRecord is false below MIN_TRACK_RECORD even with perfect expectancy', async () => {
    await logAndClose({ pair: 'GBP_USD', entry: 1.34, stop: 1.338, target: 1.345, closePrice: 1.345, score: 5 })
    const { ok, report } = await evaluation.hasPositiveTrackRecord()
    expect(report.count).toBeLessThan(evaluation.MIN_TRACK_RECORD)
    expect(ok).toBe(false)
  })

  it('evaluate_recommendation writes an evaluation onto the record via injected candle data', async () => {
    const { executeRecommendationTool } = recommendations
    const logResult = await executeRecommendationTool('log_recommendation', {
      pair: 'GBP_USD',
      direction: 'LONG',
      zone: { lo: 1.3395, hi: 1.3412 },
      entry: 1.3412,
      stop: 1.3388,
      targets: [1.3438],
      confluenceScore: 3,
      confluenceFactors: [],
      structureClaim: 'HH/HL',
      rejectionCandleTime: '2026-07-10T15:00:00.000Z',
    })
    const record = JSON.parse(logResult.content)
    await executeRecommendationTool('update_recommendation', { id: record.id, fillPrice: 1.3412 })
    await executeRecommendationTool('close_recommendation', { id: record.id, closePrice: 1.33965 })

    const candles: Candle[] = [
      { time: '2026-07-10T15:00:00.000Z', complete: true, volume: 100, open: 1.3413, high: 1.34211, low: 1.341, close: 1.3411 },
      { time: '2026-07-10T19:00:00.000Z', complete: true, volume: 100, open: 1.3397, high: 1.3398, low: 1.3395, close: 1.33965 },
    ]
    const result = await evaluation.evaluateRecommendation(record.id, {
      fetchCandles: async () => candles,
      now: new Date('2026-07-10T20:00:00.000Z'),
    })
    expect(result.is_error).toBeFalsy()
    const updated = JSON.parse(result.content)
    expect(updated.evaluation.finalPips).toBeCloseTo(-15.5, 5)
    expect(updated.evaluation.mfePips).toBeGreaterThanOrEqual(8)
  })

  it('evaluate_recommendation errors clearly for an unknown id', async () => {
    const result = await evaluation.evaluateRecommendation('rec_does_not_exist')
    expect(result.is_error).toBe(true)
  })
})
