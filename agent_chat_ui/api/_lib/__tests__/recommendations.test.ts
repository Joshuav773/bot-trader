import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import type { ValidateSetupResult } from '../validate-setup.js'

// REDIS_URL is set in agent_chat_ui/.env.local for local dev against production-shaped storage.
// These tests force the file-fallback path (dotenv only fills in vars that aren't already set,
// so stubbing REDIS_URL to '' before the module loads keeps it off Redis) and reset the module
// registry between tests so each one gets a fresh in-memory store backed by a clean /tmp file.
const FILE_PATH = resolve(tmpdir(), 'bot-trader-recommendations.json')

// validate_setup does live OANDA/ForexFactory fetches by default -- mocked here so
// log_recommendation's WIRING to the gate (uses its rrToT1, rejects on FAIL, sets codeVerdict on
// PASS) can be tested deterministically. The gate's own math/logic is exhaustively covered in
// validate-setup.test.ts; this file only needs to prove recommendations.ts calls it correctly.
vi.mock('../validate-setup.js', () => ({
  validateSetup: vi.fn(),
}))

// The watch-only path now fetches H4 candles for the zone-reachability gate (2026-07-15 fix) --
// mocked so tests never hit live OANDA. Default is an empty candle set (= reachability trivially
// passes); individual tests override to exercise the unreachable-zone rejection.
//
// fetchOpenTradeInstruments backs the duplicate-position guard's DEFAULT dependency (production
// wiring: executeRecommendationTool's third `deps` param defaults to the real implementation).
// Most tests below never touch this directly -- they either rely on the beforeEach default (an
// empty Set, i.e. "no open positions anywhere") or pass an explicit `deps` override per-call,
// which is the injection path the guard is designed around (see the "duplicate-position guard"
// describe block).
//
// tradingEnv (added 2026-08-11, defect 2) is what recommendations.ts stamps onto every new
// record's `environment` field and uses to scope the session-discipline gate -- mocked so tests
// control which account a log_recommendation call is "trading against" without touching real env
// vars. Defaults to 'practice' below; individual tests override via mockReturnValue.
vi.mock('../oanda.js', () => ({
  fetchCandles: vi.fn(),
  fetchOpenTradeInstruments: vi.fn(),
  tradingEnv: vi.fn(() => 'practice'),
}))

// The break-retest gate (2026-07-16) does its own live fetches -- mocked the same way as
// validate-setup: this file only proves recommendations.ts WIRES it correctly (calls it for
// entryType "break_retest", rejects on FAIL, persists on PASS); the gate's own logic is covered
// in validate-continuation.test.ts.
vi.mock('../validate-continuation.js', () => ({
  validateBreakRetest: vi.fn(),
}))

// Same wiring-only treatment for the BOS gate (2026-07-16, third entry type).
vi.mock('../validate-bos.js', () => ({
  validateBos: vi.fn(),
}))

// Same wiring-only treatment for the intraday BOS gate (2026-07-23, H1 variant). Added 2026-08-11
// alongside the defect-1 zone-optionality tests below, which cover "bos_intraday" too.
vi.mock('../validate-bos-intraday.js', () => ({
  validateBosIntraday: vi.fn(),
}))

function failResult(reason: string): ValidateSetupResult {
  return {
    verdict: 'FAIL',
    effectiveScore: 0,
    failures: [reason],
    warnings: [],
    computed: { rrT1: null, rrT2: null, rrT3: null, spreadPips: null, stopPips: 0 },
    sessionFitness: 'AVOID',
    activeSessions: ['tokyo'],
  }
}

describe('recommendations store (file-fallback, no REDIS_URL)', () => {
  let recommendations: typeof import('../recommendations.js')
  let validateSetupMock: typeof import('../validate-setup.js').validateSetup
  let validateBreakRetestMock: typeof import('../validate-continuation.js').validateBreakRetest
  let validateBosMock: typeof import('../validate-bos.js').validateBos
  let validateBosIntradayMock: typeof import('../validate-bos-intraday.js').validateBosIntraday
  let fetchCandlesMock: typeof import('../oanda.js').fetchCandles
  let fetchOpenTradeInstrumentsMock: typeof import('../oanda.js').fetchOpenTradeInstruments
  let tradingEnvMock: typeof import('../oanda.js').tradingEnv

  beforeEach(async () => {
    vi.stubEnv('REDIS_URL', '')
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
    vi.resetModules()
    recommendations = await import('../recommendations.js')
    validateSetupMock = (await import('../validate-setup.js')).validateSetup
    validateBreakRetestMock = (await import('../validate-continuation.js')).validateBreakRetest
    validateBosMock = (await import('../validate-bos.js')).validateBos
    validateBosIntradayMock = (await import('../validate-bos-intraday.js')).validateBosIntraday
    fetchCandlesMock = (await import('../oanda.js')).fetchCandles
    fetchOpenTradeInstrumentsMock = (await import('../oanda.js')).fetchOpenTradeInstruments
    tradingEnvMock = (await import('../oanda.js')).tradingEnv
    vi.mocked(validateSetupMock).mockReset()
    vi.mocked(validateBreakRetestMock).mockReset()
    vi.mocked(validateBosMock).mockReset()
    vi.mocked(validateBosIntradayMock).mockReset()
    vi.mocked(fetchCandlesMock).mockReset()
    vi.mocked(fetchCandlesMock).mockResolvedValue([])
    vi.mocked(fetchOpenTradeInstrumentsMock).mockReset()
    vi.mocked(fetchOpenTradeInstrumentsMock).mockResolvedValue(new Set())
    vi.mocked(tradingEnvMock).mockReset()
    vi.mocked(tradingEnvMock).mockReturnValue('practice')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
  })

  it('runs the full lifecycle — log (triggered, gate PASS) -> fill -> close — with server-computed pips', async () => {
    const { executeRecommendationTool } = recommendations
    // Reversal entries are disabled (2026-07-17), so the lifecycle runs through the break-retest
    // gate — the wiring under test (log -> fill -> close -> server-computed pips) is identical.
    vi.mocked(validateBreakRetestMock).mockResolvedValue({
      verdict: 'PASS',
      failures: [],
      warnings: [],
      computed: { rrT1: 1.0833, rrLast: 2.5 },
      sessionFitness: 'BEST',
      activeSessions: ['london'],
    })

    const logResult = await executeRecommendationTool('log_recommendation', {
      pair: 'GBP_USD',
      direction: 'LONG',
      entryType: 'break_retest',
      zone: { lo: 1.34, hi: 1.3418 },
      entry: 1.3412,
      stop: 1.3388,
      targets: [1.3438],
      confluenceScore: 3,
      confluenceFactors: [{ name: 'fib 61.8%', level: 1.34105 }],
    })
    expect(logResult.is_error).toBeFalsy()
    expect(validateBreakRetestMock).toHaveBeenCalledOnce()
    const record = JSON.parse(logResult.content)
    expect(record.status).toBe('triggered')
    expect(record.codeVerdict).toBe('PASS')
    // rrToT1 comes straight from the (mocked) validator's computed output, not a second computation
    expect(record.rrToT1).toBeCloseTo(1.0833, 3)

    const updateResult = await executeRecommendationTool('update_recommendation', {
      id: record.id,
      fillPrice: 1.3412,
      note: 'user confirmed entry at 1.3412',
    })
    expect(updateResult.is_error).toBeFalsy()
    const updated = JSON.parse(updateResult.content)
    expect(updated.status).toBe('user_filled')
    expect(updated.userFill.price).toBe(1.3412)

    const closeResult = await executeRecommendationTool('close_recommendation', {
      id: record.id,
      closePrice: 1.33965,
      note: 'manual close',
    })
    expect(closeResult.is_error).toBeFalsy()
    const closed = JSON.parse(closeResult.content)
    expect(closed.status).toBe('closed')
    // matches the corrected trade #6 journal entry exactly
    expect(closed.outcome.pips).toBeCloseTo(-15.5, 5)

    const listResult = await executeRecommendationTool('list_recommendations', {})
    const { open, recentClosed } = JSON.parse(listResult.content)
    expect(open).toHaveLength(0)
    expect(recentClosed).toHaveLength(1)
    expect(recentClosed[0].id).toBe(record.id)
  })

  it('rejects reversal-type entry green-lights outright (disabled 2026-07-17), never calling the gate', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'GBP_USD',
      direction: 'LONG',
      zone: { lo: 1.34, hi: 1.3418 },
      entry: 1.34137,
      stop: 1.3388,
      targets: [1.3438],
      confluenceScore: 3,
      confluenceFactors: [],
      structureClaim: 'HH/HL',
      rejectionCandleTime: '2026-07-10T15:11:00.000Z',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/reversal-type entry green-lights are disabled/)
    expect(validateSetupMock).not.toHaveBeenCalled() // rejected before the gate ever runs

    const listResult = await executeRecommendationTool('list_recommendations', {})
    const { open } = JSON.parse(listResult.content)
    expect(open).toHaveLength(0)
  })

  it('still allows staging a reversal zone as a watch (entry omitted) after the disable', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'GBP_USD',
      direction: 'LONG',
      zone: { lo: 1.34, hi: 1.3418 },
      stop: 1.3388,
      targets: [1.3488],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(result.is_error).toBeFalsy()
    expect(JSON.parse(result.content).status).toBe('watching')
  })

  it('computes realized pips correctly for a JPY pair, SHORT direction (gate PASS)', async () => {
    const { executeRecommendationTool } = recommendations
    vi.mocked(validateBreakRetestMock).mockResolvedValue({
      verdict: 'PASS',
      failures: [],
      warnings: [],
      computed: { rrT1: 2.5, rrLast: 2.5 },
      sessionFitness: 'BEST',
      activeSessions: ['london'],
    })

    const logResult = await executeRecommendationTool('log_recommendation', {
      pair: 'USD_JPY',
      direction: 'SHORT',
      entryType: 'break_retest',
      zone: { lo: 160.5, hi: 160.9 },
      entry: 160.8,
      stop: 161.1,
      targets: [160.0],
      confluenceScore: 4,
      confluenceFactors: [],
    })
    const record = JSON.parse(logResult.content)

    const closeResult = await executeRecommendationTool('close_recommendation', {
      id: record.id,
      closePrice: 160.475,
    })
    const closed = JSON.parse(closeResult.content)
    // SHORT: price fell 160.8 -> 160.475 = +32.5 pips profit
    expect(closed.outcome.pips).toBeCloseTo(32.5, 5)
  })

  it('rejects a watch-only recommendation whose stop is on the wrong side of entry (provisional R:R guard)', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1, hi: 1.101 },
      stop: 1.102, // above the zone entirely -- wrong side for a LONG even using the zone-edge provisional entry
      targets: [1.105],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/stop/i)
    expect(validateSetupMock).not.toHaveBeenCalled() // watch-only never calls the full gate
  })

  it('computes a provisional R:R against the zone edge for a watch-only (no entry) recommendation', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1, hi: 1.101 },
      stop: 1.098,
      targets: [1.105],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(result.is_error).toBeFalsy()
    const record = JSON.parse(result.content)
    expect(record.status).toBe('watching')
    expect(record.codeVerdict).toBe('')
    expect(record.entry).toBeNull()
    // provisional entry = zone.hi (1.101): risk 0.003, reward 0.004 -> rr 1.333
    expect(record.rrToT1).toBeCloseTo(1.333, 3)
  })

  it('records a live fill even when the gate FAILs — reality outranks the gate (2026-07-15 fix)', async () => {
    const { executeRecommendationTool } = recommendations
    vi.mocked(validateSetupMock).mockResolvedValue(failResult('rrT1 < 1.0 (computed 0.62, required >= 1.0).'))

    // Mirrors the actual 2026-07-15 EUR/USD trade: user already filled at 1.1438, gate fails on
    // 5 counts — the old behavior rejected the call, leaving a real open position untracked.
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1406, hi: 1.1417 },
      fillPrice: 1.1438,
      stop: 1.1404,
      targets: [1.1459, 1.14628],
      confluenceScore: 3,
      confluenceFactors: [],
      structureClaim: 'HH/HL',
      rejectionCandleTime: '2026-07-15T14:00:00.000Z',
    })
    expect(result.is_error).toBeFalsy()
    const record = JSON.parse(result.content)
    expect(record.status).toBe('user_filled')
    expect(record.userFill.price).toBe(1.1438)
    expect(record.codeVerdict).toBe('FAIL (advisory — recorded live fill)')
    expect(record.events[0].note).toMatch(/DESPITE gate FAIL/)
    expect(record.events[0].note).toMatch(/rrT1 < 1\.0/)

    // The record is open and closable like any other — outcome tracking works on it.
    const closeResult = await executeRecommendationTool('close_recommendation', { id: record.id, closePrice: 1.144 })
    const closed = JSON.parse(closeResult.content)
    expect(closed.outcome.pips).toBeCloseTo(2.0, 5)
  })

  it('records a live fill with no structure claim as UNVALIDATED without calling the gate', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1406, hi: 1.1417 },
      fillPrice: 1.1438,
      stop: 1.1404,
      targets: [1.1459],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(result.is_error).toBeFalsy()
    const record = JSON.parse(result.content)
    expect(record.status).toBe('user_filled')
    expect(record.codeVerdict).toMatch(/UNVALIDATED/)
    expect(validateSetupMock).not.toHaveBeenCalled()
  })

  it('rejects a live fill whose stop/target sides are impossible for the direction', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1406, hi: 1.1417 },
      fillPrice: 1.1438,
      stop: 1.145, // stop above fill on a LONG
      targets: [1.1459],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/stop/i)
  })

  it('rejects a watch-only zone that is unreachable without a structure break (2026-07-15 GBP/JPY fix)', async () => {
    const { executeRecommendationTool } = recommendations
    // Recent H4 lows all sit far above the zone top: a LONG watch at this zone means price must
    // break the near-term base to get there — exactly the staged GBP/JPY watch the user caught.
    const candles = Array.from({ length: 20 }, (_, i) => ({
      time: `t${i}`,
      complete: true,
      volume: 100,
      open: 217.6,
      high: 217.9,
      low: 217.4,
      close: 217.8,
    }))
    vi.mocked(fetchCandlesMock).mockResolvedValue(candles)

    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'GBP_JPY',
      direction: 'LONG',
      zone: { lo: 216.6725, hi: 216.926 },
      stop: 216.6225,
      targets: [217.467, 218.2, 218.8],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/reachab/i)

    const listResult = await executeRecommendationTool('list_recommendations', {})
    const { open } = JSON.parse(listResult.content)
    expect(open).toHaveLength(0)
  })

  it('still logs a watch when the reachability candle fetch fails (data outage degrades, never blocks)', async () => {
    const { executeRecommendationTool } = recommendations
    vi.mocked(fetchCandlesMock).mockRejectedValue(new Error('OANDA 503'))
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1, hi: 1.101 },
      stop: 1.098,
      targets: [1.105],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(result.is_error).toBeFalsy()
    const record = JSON.parse(result.content)
    expect(record.status).toBe('watching')
    expect(record.events[0].note).toMatch(/reachability unchecked/)
  })

  it('routes entryType "break_retest" through the break-retest gate and persists on PASS with codeVerdict PASS', async () => {
    const { executeRecommendationTool } = recommendations
    vi.mocked(validateBreakRetestMock).mockResolvedValue({
      verdict: 'PASS',
      failures: [],
      warnings: [],
      computed: { rrT1: 2.1, rrLast: 3.4 },
      sessionFitness: 'BEST',
      activeSessions: ['london'],
    })
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      entryType: 'break_retest',
      zone: { lo: 1.3495, hi: 1.3512 },
      entry: 1.3528,
      stop: 1.349,
      targets: [1.357, 1.361],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(result.is_error).toBeFalsy()
    const record = JSON.parse(result.content)
    expect(record.entryType).toBe('break_retest')
    expect(record.status).toBe('triggered')
    expect(record.codeVerdict).toBe('PASS')
    expect(record.rrToT1).toBeCloseTo(2.1, 5)
    expect(validateBreakRetestMock).toHaveBeenCalledOnce()
    expect(validateSetupMock).not.toHaveBeenCalled() // the zone gate must NOT run for this type
  })

  it('rejects a break_retest recommendation outright when the gate FAILs — nothing persisted', async () => {
    const { executeRecommendationTool } = recommendations
    vi.mocked(validateBreakRetestMock).mockResolvedValue({
      verdict: 'FAIL',
      failures: ['No fresh break-retest setup detected server-side.'],
      warnings: [],
      computed: { rrT1: null, rrLast: null },
      sessionFitness: 'BEST',
      activeSessions: ['london'],
    })
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      entryType: 'break_retest',
      zone: { lo: 1.3495, hi: 1.3512 },
      entry: 1.3528,
      stop: 1.349,
      targets: [1.357, 1.361],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/No fresh break-retest setup detected/)
    const listResult = await executeRecommendationTool('list_recommendations', {})
    expect(JSON.parse(listResult.content).open).toHaveLength(0)
  })

  it('rejects a watch-only break_retest recommendation — continuation entries are immediate, not staged', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      entryType: 'break_retest',
      zone: { lo: 1.3495, hi: 1.3512 },
      stop: 1.349,
      targets: [1.357],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/not a watch zone/)
    expect(validateBreakRetestMock).not.toHaveBeenCalled()
  })

  it('routes entryType "bos" through the BOS gate and persists on PASS', async () => {
    const { executeRecommendationTool } = recommendations
    vi.mocked(validateBosMock).mockResolvedValue({
      verdict: 'PASS',
      failures: [],
      warnings: [],
      computed: { rrT1: 2.7, rrLast: 6.4 },
      sessionFitness: 'BEST',
      activeSessions: ['london'],
    })
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'SHORT',
      entryType: 'bos',
      zone: { lo: 1.118, hi: 1.125 },
      entry: 1.12,
      stop: 1.1255,
      targets: [1.105, 1.085],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(result.is_error).toBeFalsy()
    const record = JSON.parse(result.content)
    expect(record.entryType).toBe('bos')
    expect(record.status).toBe('triggered')
    expect(record.codeVerdict).toBe('PASS')
    expect(record.rrToT1).toBeCloseTo(2.7, 5)
    expect(validateBosMock).toHaveBeenCalledOnce()
    expect(validateSetupMock).not.toHaveBeenCalled()
    expect(validateBreakRetestMock).not.toHaveBeenCalled()
  })

  it('rejects a bos recommendation outright when the gate FAILs', async () => {
    const { executeRecommendationTool } = recommendations
    vi.mocked(validateBosMock).mockResolvedValue({
      verdict: 'FAIL',
      failures: ['No fresh BOS first-entry setup detected server-side.'],
      warnings: [],
      computed: { rrT1: null, rrLast: null },
      sessionFitness: 'BEST',
      activeSessions: ['london'],
    })
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'SHORT',
      entryType: 'bos',
      zone: { lo: 1.118, hi: 1.125 },
      entry: 1.12,
      stop: 1.1255,
      targets: [1.105, 1.085],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/rejected by the BOS gate/)
    const listResult = await executeRecommendationTool('list_recommendations', {})
    expect(JSON.parse(listResult.content).open).toHaveLength(0)
  })

  it('locks NEW entries after 2 realized losses today (session-discipline gate) but never blocks fillPrice recording', async () => {
    const { executeRecommendationTool } = recommendations
    // Two live fills recorded and closed at losses today (fillPrice mode skips the entry gate
    // when no structure claims are given).
    for (const [fill, close] of [[1.14, 1.135], [1.15, 1.146]] as const) {
      const logged = JSON.parse(
        (
          await executeRecommendationTool('log_recommendation', {
            pair: 'EUR_USD',
            direction: 'LONG',
            zone: { lo: fill - 0.002, hi: fill },
            fillPrice: fill,
            stop: fill - 0.005,
            targets: [fill + 0.01],
            confluenceScore: 0,
            confluenceFactors: [],
          })
        ).content,
      )
      await executeRecommendationTool('close_recommendation', { id: logged.id, closePrice: close, note: 'stopped' })
    }

    // A NEW gated entry (bos — the primary enabled type) must now be rejected by discipline,
    // before any gate runs.
    const blocked = await executeRecommendationTool('log_recommendation', {
      pair: 'GBP_USD',
      direction: 'LONG',
      entryType: 'bos',
      zone: { lo: 1.34, hi: 1.3418 },
      entry: 1.3412,
      stop: 1.3388,
      targets: [1.3438, 1.346],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(blocked.is_error).toBe(true)
    expect(blocked.content).toMatch(/session-discipline gate/)
    expect(validateBosMock).not.toHaveBeenCalled() // discipline runs first

    // Reality recording stays open: a third live fill is never blocked.
    const fillResult = await executeRecommendationTool('log_recommendation', {
      pair: 'USD_JPY',
      direction: 'LONG',
      zone: { lo: 162.0, hi: 162.2 },
      fillPrice: 162.3,
      stop: 162.0,
      targets: [162.9],
      confluenceScore: 0,
      confluenceFactors: [],
    })
    expect(fillResult.is_error).toBeFalsy()
    expect(JSON.parse(fillResult.content).status).toBe('user_filled')
  })

  it('persists across a fresh module load via the /tmp file (file-fallback works without REDIS_URL)', async () => {
    const { executeRecommendationTool } = recommendations
    await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1, hi: 1.101 },
      stop: 1.098,
      targets: [1.105],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(existsSync(FILE_PATH)).toBe(true)

    // Simulate a new serverless invocation: fresh module load, state must survive via the file.
    vi.resetModules()
    const reloaded = await import('../recommendations.js')
    const listResult = await reloaded.executeRecommendationTool('list_recommendations', {})
    const { open } = JSON.parse(listResult.content)
    expect(open).toHaveLength(1)
  })

  it('returns a clear error for an unknown recommendation id', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('update_recommendation', { id: 'rec_does_not_exist', note: 'x' })
    expect(result.is_error).toBe(true)
  })

  describe('post-loss cooldown (discipline.ts, 04_PSYCHOLOGY: "Never re-enter within 2 minutes of a loss")', () => {
    it('does NOT block fillPrice recording within the cooldown window', async () => {
      const { executeRecommendationTool } = recommendations
      // Log + close a losing fill so a fresh loss exists right at "now".
      const logged = JSON.parse(
        (
          await executeRecommendationTool('log_recommendation', {
            pair: 'EUR_USD',
            direction: 'LONG',
            zone: { lo: 1.098, hi: 1.1 },
            fillPrice: 1.1,
            stop: 1.098,
            targets: [1.105],
            confluenceScore: 0,
            confluenceFactors: [],
          })
        ).content,
      )
      await executeRecommendationTool('close_recommendation', { id: logged.id, closePrice: 1.098, note: 'stopped' })

      // Immediately (well inside the 2-minute window) record a live fill on a DIFFERENT pair --
      // fillPrice recording must never be gated by discipline, cooldown included.
      const fillResult = await executeRecommendationTool('log_recommendation', {
        pair: 'GBP_USD',
        direction: 'LONG',
        zone: { lo: 1.34, hi: 1.3418 },
        fillPrice: 1.3412,
        stop: 1.3388,
        targets: [1.3438],
        confluenceScore: 0,
        confluenceFactors: [],
      })
      expect(fillResult.is_error).toBeFalsy()
      expect(JSON.parse(fillResult.content).status).toBe('user_filled')
    })

    it('does NOT block staging a watch-only zone within the cooldown window', async () => {
      const { executeRecommendationTool } = recommendations
      const logged = JSON.parse(
        (
          await executeRecommendationTool('log_recommendation', {
            pair: 'EUR_USD',
            direction: 'LONG',
            zone: { lo: 1.098, hi: 1.1 },
            fillPrice: 1.1,
            stop: 1.098,
            targets: [1.105],
            confluenceScore: 0,
            confluenceFactors: [],
          })
        ).content,
      )
      await executeRecommendationTool('close_recommendation', { id: logged.id, closePrice: 1.098, note: 'stopped' })

      const watchResult = await executeRecommendationTool('log_recommendation', {
        pair: 'GBP_USD',
        direction: 'LONG',
        zone: { lo: 1.34, hi: 1.3418 },
        stop: 1.3388,
        targets: [1.3488],
        confluenceScore: 0,
        confluenceFactors: [],
      })
      expect(watchResult.is_error).toBeFalsy()
      expect(JSON.parse(watchResult.content).status).toBe('watching')
    })

    it('blocks a NEW gated entry inside the cooldown window, before the entry-type gate runs', async () => {
      const { executeRecommendationTool } = recommendations
      const logged = JSON.parse(
        (
          await executeRecommendationTool('log_recommendation', {
            pair: 'EUR_USD',
            direction: 'LONG',
            zone: { lo: 1.098, hi: 1.1 },
            fillPrice: 1.1,
            stop: 1.098,
            targets: [1.105],
            confluenceScore: 0,
            confluenceFactors: [],
          })
        ).content,
      )
      await executeRecommendationTool('close_recommendation', { id: logged.id, closePrice: 1.098, note: 'stopped' })

      const blocked = await executeRecommendationTool('log_recommendation', {
        pair: 'GBP_USD',
        direction: 'LONG',
        entryType: 'bos',
        zone: { lo: 1.34, hi: 1.3418 },
        entry: 1.3412,
        stop: 1.3388,
        targets: [1.3438, 1.346],
        confluenceScore: 3,
        confluenceFactors: [],
      })
      expect(blocked.is_error).toBe(true)
      expect(blocked.content).toMatch(/session-discipline gate/)
      expect(blocked.content).toMatch(/post-loss cooldown/i)
      expect(validateBosMock).not.toHaveBeenCalled()
    })
  })

  describe('duplicate-position guard (02_CONFLUENCE_STRATEGY.md:329, "Do not average into losing positions")', () => {
    it('refuses a new gated entry when the pair already has an open position', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      const result = await executeRecommendationTool(
        'log_recommendation',
        {
          pair: 'EUR_USD',
          direction: 'SHORT',
          entryType: 'bos',
          zone: { lo: 1.118, hi: 1.125 },
          entry: 1.12,
          stop: 1.1255,
          targets: [1.105, 1.085],
          confluenceScore: 0,
          confluenceFactors: [],
        },
        { getOpenTradeInstruments: async () => new Set(['EUR_USD']) },
      )
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/an open position already exists on EUR_USD/)
      expect(result.content).toMatch(/Do not average into losing positions/)
      expect(validateBosMock).not.toHaveBeenCalled() // rejected before the entry-type gate runs

      const listResult = await executeRecommendationTool('list_recommendations', {})
      expect(JSON.parse(listResult.content).open).toHaveLength(0)
    })

    it('allows a new gated entry when the pair has no open position', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      const result = await executeRecommendationTool(
        'log_recommendation',
        {
          pair: 'EUR_USD',
          direction: 'SHORT',
          entryType: 'bos',
          zone: { lo: 1.118, hi: 1.125 },
          entry: 1.12,
          stop: 1.1255,
          targets: [1.105, 1.085],
          confluenceScore: 0,
          confluenceFactors: [],
        },
        { getOpenTradeInstruments: async () => new Set(['GBP_USD']) }, // a DIFFERENT pair is open
      )
      expect(result.is_error).toBeFalsy()
      expect(JSON.parse(result.content).status).toBe('triggered')
      expect(validateBosMock).toHaveBeenCalledOnce()
    })

    it('fails open (does not block) when the open-trades lookup throws', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      const result = await executeRecommendationTool(
        'log_recommendation',
        {
          pair: 'EUR_USD',
          direction: 'SHORT',
          entryType: 'bos',
          zone: { lo: 1.118, hi: 1.125 },
          entry: 1.12,
          stop: 1.1255,
          targets: [1.105, 1.085],
          confluenceScore: 0,
          confluenceFactors: [],
        },
        {
          getOpenTradeInstruments: async () => {
            throw new Error('OANDA 503')
          },
        },
      )
      expect(result.is_error).toBeFalsy()
      expect(JSON.parse(result.content).status).toBe('triggered')
      expect(validateBosMock).toHaveBeenCalledOnce()
    })

    it('does NOT block fillPrice recording on a pair that already has an open position (reality-tracking is exempt)', async () => {
      const { executeRecommendationTool } = recommendations
      const result = await executeRecommendationTool(
        'log_recommendation',
        {
          pair: 'EUR_USD',
          direction: 'LONG',
          zone: { lo: 1.1406, hi: 1.1417 },
          fillPrice: 1.1438,
          stop: 1.1404,
          targets: [1.1459],
          confluenceScore: 0,
          confluenceFactors: [],
        },
        { getOpenTradeInstruments: async () => new Set(['EUR_USD']) },
      )
      expect(result.is_error).toBeFalsy()
      expect(JSON.parse(result.content).status).toBe('user_filled')
    })

    it('does NOT block staging a watch-only zone on a pair that already has an open position', async () => {
      const { executeRecommendationTool } = recommendations
      const result = await executeRecommendationTool(
        'log_recommendation',
        {
          pair: 'EUR_USD',
          direction: 'LONG',
          zone: { lo: 1.1, hi: 1.101 },
          stop: 1.098,
          targets: [1.105],
          confluenceScore: 3,
          confluenceFactors: [],
        },
        { getOpenTradeInstruments: async () => new Set(['EUR_USD']) },
      )
      expect(result.is_error).toBeFalsy()
      expect(JSON.parse(result.content).status).toBe('watching')
    })

    it('uses the real fetchOpenTradeInstruments (mocked at the module level) when no deps override is passed', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(fetchOpenTradeInstrumentsMock).mockResolvedValue(new Set(['EUR_USD']))
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'SHORT',
        entryType: 'bos',
        zone: { lo: 1.118, hi: 1.125 },
        entry: 1.12,
        stop: 1.1255,
        targets: [1.105, 1.085],
        confluenceScore: 0,
        confluenceFactors: [],
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/an open position already exists on EUR_USD/)
    })
  })

  describe('zone is optional for structural entry types (defect 1, audit finding 2026-08-11)', () => {
    // Shaped EXACTLY like auto-execute.ts's logRecommendation call (auto-execute.ts:153-160) --
    // pair/direction/entry/stop/targets/entryType, and NOTHING else. No zone, no
    // confluenceScore/confluenceFactors. This is the regression test for defect 1: before the fix,
    // every one of auto-execute.ts's candidates hit "zone.lo and zone.hi are required numbers" and
    // AUTO_PAPER_EXECUTE could never place a single trade.
    it('a realistic BOS auto-execute candidate (no zone, no confluence fields) is LOGGED, not rejected', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'SHORT',
        entry: 1.12,
        stop: 1.1255,
        targets: [1.105, 1.085],
        entryType: 'bos',
      })
      expect(result.is_error).toBeFalsy()
      const record = JSON.parse(result.content)
      expect(record.status).toBe('triggered')
      expect(record.codeVerdict).toBe('PASS')
      expect(record.zone).toBeUndefined()
      // confluenceScore silently defaulted to 0 instead of leaking NaN into the stored record.
      expect(record.confluenceScore).toBe(0)
    })

    it('the same no-zone shape works for entryType "bos_intraday"', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(validateBosIntradayMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 1.8, rrLast: 3.0 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'USD_JPY',
        direction: 'LONG',
        entry: 150.2,
        stop: 149.9,
        targets: [150.8],
        entryType: 'bos_intraday',
      })
      expect(result.is_error).toBeFalsy()
      const record = JSON.parse(result.content)
      expect(record.status).toBe('triggered')
      expect(record.codeVerdict).toBe('PASS')
      expect(record.zone).toBeUndefined()
      expect(validateBosIntradayMock).toHaveBeenCalledOnce()
    })

    it('a genuinely bad candidate is still rejected, distinguishably from a missing-field error', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'FAIL',
        failures: ['rrT1 0.24 < 1.0 required.'],
        warnings: [],
        computed: { rrT1: null, rrLast: null },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      // Same no-zone auto-execute shape, but the (mocked) re-detection gate FAILs it -- a real
      // market/strategy rejection, not a construction bug.
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'SHORT',
        entry: 1.12,
        stop: 1.1255,
        targets: [1.105, 1.085],
        entryType: 'bos',
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/rejected by the BOS gate/)
      expect(result.content).not.toMatch(/^INPUT_ERROR:/)
    })

    it('a genuinely malformed call (missing stop) is rejected and IS tagged INPUT_ERROR', async () => {
      const { executeRecommendationTool } = recommendations
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'SHORT',
        entry: 1.12,
        targets: [1.105, 1.085],
        entryType: 'bos',
        // stop omitted -- a genuine construction bug, not a market opinion.
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/^INPUT_ERROR:/)
      expect(validateBosMock).not.toHaveBeenCalled() // never reaches the gate at all
    })

    it('zone is still required (and still tagged INPUT_ERROR) for the default entryType "reversal"', async () => {
      const { executeRecommendationTool } = recommendations
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'LONG',
        stop: 1.098,
        targets: [1.105],
        confluenceScore: 3,
        confluenceFactors: [],
        // zone omitted, entryType omitted -> defaults to 'reversal', where zone is the whole point.
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/^INPUT_ERROR:/)
      expect(result.content).toMatch(/zone is required/)
    })

    it('a present-but-malformed zone still errors regardless of entryType', async () => {
      const { executeRecommendationTool } = recommendations
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'SHORT',
        entry: 1.12,
        stop: 1.1255,
        targets: [1.105],
        entryType: 'bos',
        zone: { lo: 'not-a-number', hi: 1.125 },
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/zone\.lo and zone\.hi are required numbers/)
    })
  })

  describe('discipline gate scoping by trading environment (defect 2, audit finding 2026-08-11)', () => {
    it('stamps the environment tradingEnv() reports at log time onto the new record', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(tradingEnvMock).mockReturnValue('live')
      const result = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'LONG',
        zone: { lo: 1.1, hi: 1.101 },
        stop: 1.098,
        targets: [1.105],
        confluenceScore: 3,
        confluenceFactors: [],
      })
      expect(result.is_error).toBeFalsy()
      expect(JSON.parse(result.content).environment).toBe('live')
    })

    it('PRACTICE auto-execute fills do not consume the LIVE account\'s daily trade quota', async () => {
      const { executeRecommendationTool } = recommendations
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })

      // 3 PRACTICE trades today -- would hit the 3-trade daily cap for practice.
      vi.mocked(tradingEnvMock).mockReturnValue('practice')
      for (let i = 0; i < 3; i++) {
        const r = await executeRecommendationTool('log_recommendation', {
          pair: 'EUR_USD',
          direction: 'SHORT',
          entry: 1.12 - i * 0.001,
          stop: 1.1255,
          targets: [1.105],
          entryType: 'bos',
        })
        expect(r.is_error).toBeFalsy()
      }

      // A 4th PRACTICE entry must now be refused by the daily cap.
      const blockedPractice = await executeRecommendationTool('log_recommendation', {
        pair: 'EUR_USD',
        direction: 'SHORT',
        entry: 1.115,
        stop: 1.1205,
        targets: [1.1],
        entryType: 'bos',
      })
      expect(blockedPractice.is_error).toBe(true)
      expect(blockedPractice.content).toMatch(/session-discipline gate/)

      // But a LIVE entry, right after, must NOT be blocked -- it has spent none of its own quota.
      vi.mocked(tradingEnvMock).mockReturnValue('live')
      const liveResult = await executeRecommendationTool('log_recommendation', {
        pair: 'GBP_USD',
        direction: 'SHORT',
        entry: 1.34,
        stop: 1.345,
        targets: [1.33],
        entryType: 'bos',
      })
      expect(liveResult.is_error).toBeFalsy()
      expect(JSON.parse(liveResult.content).environment).toBe('live')
    })

    it('LIVE realized losses do not lock out a clean PRACTICE account (symmetric)', async () => {
      const { executeRecommendationTool } = recommendations

      // Two LIVE fills, closed at a loss today -- would trip the 2-loss lock for live.
      vi.mocked(tradingEnvMock).mockReturnValue('live')
      for (const [fill, close] of [[1.14, 1.135], [1.15, 1.146]] as const) {
        const logged = JSON.parse(
          (
            await executeRecommendationTool('log_recommendation', {
              pair: 'EUR_USD',
              direction: 'LONG',
              zone: { lo: fill - 0.002, hi: fill },
              fillPrice: fill,
              stop: fill - 0.005,
              targets: [fill + 0.01],
              confluenceScore: 0,
              confluenceFactors: [],
            })
          ).content,
        )
        expect(logged.environment).toBe('live')
        await executeRecommendationTool('close_recommendation', { id: logged.id, closePrice: close, note: 'stopped' })
      }

      // A NEW PRACTICE entry must NOT be blocked -- practice has taken no losses of its own today.
      vi.mocked(tradingEnvMock).mockReturnValue('practice')
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      const practiceResult = await executeRecommendationTool('log_recommendation', {
        pair: 'GBP_USD',
        direction: 'LONG',
        entry: 1.34,
        stop: 1.3388,
        targets: [1.3438, 1.346],
        entryType: 'bos',
      })
      expect(practiceResult.is_error).toBeFalsy()
      expect(JSON.parse(practiceResult.content).environment).toBe('practice')
    })

    it('a legacy record with no environment field (pre-2026-08-11) still locks BOTH accounts', async () => {
      const { executeRecommendationTool } = recommendations
      // Log two losing fills the normal way, then strip `environment` off them directly in the
      // backing file to simulate data written before this field existed. kv-store.ts's file
      // backend re-reads from disk on every load() (no in-process cache to invalidate), so the
      // NEXT call against the SAME already-imported module picks up the edit -- no module reset/
      // re-import needed, which also avoids detaching `tradingEnvMock` from a freshly re-created
      // mock instance the module would use instead.
      vi.mocked(tradingEnvMock).mockReturnValue('practice')
      for (const [fill, close] of [[1.14, 1.135], [1.15, 1.146]] as const) {
        const logged = JSON.parse(
          (
            await executeRecommendationTool('log_recommendation', {
              pair: 'EUR_USD',
              direction: 'LONG',
              zone: { lo: fill - 0.002, hi: fill },
              fillPrice: fill,
              stop: fill - 0.005,
              targets: [fill + 0.01],
              confluenceScore: 0,
              confluenceFactors: [],
            })
          ).content,
        )
        await executeRecommendationTool('close_recommendation', { id: logged.id, closePrice: close, note: 'stopped' })
      }

      const raw = JSON.parse(readFileSync(FILE_PATH, 'utf-8')) as { environment?: string }[]
      expect(raw.every((r) => r.environment === 'practice')).toBe(true) // sanity: they were tagged before stripping
      for (const r of raw) delete r.environment
      writeFileSync(FILE_PATH, JSON.stringify(raw))

      // New gated entries (entryType "bos" — reversal green-lights are disabled outright, before
      // the discipline gate even runs, so they can't be used to probe it). Both a practice AND a
      // live entry must now be refused — an untagged legacy record counts toward every scope,
      // matching this codebase's pre-fix comingled behavior.
      vi.mocked(validateBosMock).mockResolvedValue({
        verdict: 'PASS',
        failures: [],
        warnings: [],
        computed: { rrT1: 2.7, rrLast: 6.4 },
        sessionFitness: 'BEST',
        activeSessions: ['london'],
      })
      vi.mocked(tradingEnvMock).mockReturnValue('practice')
      const blockedPractice = await executeRecommendationTool('log_recommendation', {
        pair: 'GBP_USD',
        direction: 'LONG',
        entry: 1.3412,
        stop: 1.3388,
        targets: [1.3438],
        entryType: 'bos',
      })
      expect(blockedPractice.is_error).toBe(true)
      expect(blockedPractice.content).toMatch(/session-discipline gate/)

      vi.mocked(tradingEnvMock).mockReturnValue('live')
      const blockedLive = await executeRecommendationTool('log_recommendation', {
        pair: 'GBP_USD',
        direction: 'LONG',
        entry: 1.3412,
        stop: 1.3388,
        targets: [1.3438],
        entryType: 'bos',
      })
      expect(blockedLive.is_error).toBe(true)
      expect(blockedLive.content).toMatch(/session-discipline gate/)
    })
  })
})
