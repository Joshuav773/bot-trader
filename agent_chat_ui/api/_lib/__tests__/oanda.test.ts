import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TradeRecommendation } from '../recommendations.js'

// Safety: .env.local carries real OANDA credentials (including the paper account) for local
// dev. These tests exercise oanda_place_order's recommendation-gate rejection paths, which must
// never reach a real fetch() call. Every test stubs all OANDA credential env vars to empty BEFORE
// calling the tool, and tradingCreds()/hasTradingCreds() read process.env live on every call (not
// cached at import time), so this is enough to guarantee no network request can happen even if a
// test's gate expectations are wrong.
function stubNoOandaCreds() {
  vi.stubEnv('OANDA_API_KEY', '')
  vi.stubEnv('OANDA_ACCOUNT_ID', '')
  vi.stubEnv('OANDA_PAPER_API_KEY', '')
  vi.stubEnv('OANDA_PAPER_ACCOUNT_ID', '')
}

vi.mock('../recommendations.js', () => ({
  getRecommendation: vi.fn(),
}))

vi.mock('../evaluation.js', () => ({
  hasPositiveTrackRecord: vi.fn(),
  MIN_TRACK_RECORD: 20,
}))

function baseRecommendation(overrides: Partial<TradeRecommendation> = {}): TradeRecommendation {
  return {
    id: 'rec_123_abcde',
    pair: 'EUR_USD',
    direction: 'LONG',
    status: 'triggered',
    zone: { lo: 1.1, hi: 1.102 },
    entry: 1.1015,
    stop: 1.098,
    targets: [1.108, 1.115],
    confluenceScore: 3,
    confluenceFactors: [],
    codeVerdict: 'PASS',
    rrToT1: 1.86,
    createdAt: new Date().toISOString(),
    events: [],
    ...overrides,
  }
}

const validOrderInput = {
  instrument: 'EUR_USD',
  units: 1000,
  stop_loss_price: 1.098,
  take_profit_price: 1.108,
  rationale: 'test',
  recommendation_id: 'rec_123_abcde',
}

describe('oanda_place_order recommendation gate', () => {
  let executeOandaTool: typeof import('../oanda.js').executeOandaTool
  let getRecommendationMock: typeof import('../recommendations.js').getRecommendation

  beforeEach(async () => {
    stubNoOandaCreds()
    const oanda = await import('../oanda.js')
    executeOandaTool = oanda.executeOandaTool
    getRecommendationMock = (await import('../recommendations.js')).getRecommendation
    vi.mocked(getRecommendationMock).mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('rejects with no recommendation_id at all', async () => {
    const { recommendation_id, ...withoutId } = validOrderInput
    void recommendation_id
    const result = await executeOandaTool('oanda_place_order', withoutId)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/recommendation_id is required/)
    expect(getRecommendationMock).not.toHaveBeenCalled()
  })

  it('rejects when no recommendation is found for the given id', async () => {
    vi.mocked(getRecommendationMock).mockResolvedValue(undefined)
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/no recommendation found/i)
  })

  it('rejects when the recommendation does not have a PASS codeVerdict', async () => {
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ codeVerdict: '' }))
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/does not have a PASS verdict/)
  })

  it('rejects when the recommendation has already closed', async () => {
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ status: 'closed' }))
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/status "closed"/)
  })

  it('rejects when the recommendation was invalidated', async () => {
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ status: 'invalidated' }))
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/status "invalidated"/)
  })

  it('passes the gate (fails later, on missing OANDA credentials, not on the gate) for a PASS + triggered recommendation', async () => {
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ status: 'triggered', codeVerdict: 'PASS' }))
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    // Credentials are stubbed empty, so this must fail -- but on the credentials check inside
    // tradingCreds(), which only runs AFTER the gate, proving the gate itself did not block it.
    expect(result.is_error).toBe(true)
    expect(result.content).not.toMatch(/recommendation/i)
    expect(result.content).toMatch(/OANDA_PAPER_API_KEY|OANDA_API_KEY/)
  })

  it('passes the gate for a PASS + watching recommendation (not yet triggered is still valid to act on)', async () => {
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ status: 'watching', codeVerdict: 'PASS' }))
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.content).not.toMatch(/recommendation/i)
  })
})

describe('oanda_place_order live-money expectancy gate', () => {
  let executeOandaTool: typeof import('../oanda.js').executeOandaTool
  let getRecommendationMock: typeof import('../recommendations.js').getRecommendation
  let hasPositiveTrackRecordMock: typeof import('../evaluation.js').hasPositiveTrackRecord

  beforeEach(async () => {
    stubNoOandaCreds()
    const oanda = await import('../oanda.js')
    executeOandaTool = oanda.executeOandaTool
    getRecommendationMock = (await import('../recommendations.js')).getRecommendation
    hasPositiveTrackRecordMock = (await import('../evaluation.js')).hasPositiveTrackRecord
    vi.mocked(getRecommendationMock).mockReset()
    vi.mocked(hasPositiveTrackRecordMock).mockReset()
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ status: 'triggered', codeVerdict: 'PASS' }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not consult the track record at all on the default (practice) trading env', async () => {
    vi.stubEnv('OANDA_TRADING_ENV', 'practice')
    await executeOandaTool('oanda_place_order', validOrderInput)
    expect(hasPositiveTrackRecordMock).not.toHaveBeenCalled()
  })

  it('rejects a live order with fewer than MIN_TRACK_RECORD closed recommendations', async () => {
    vi.stubEnv('OANDA_TRADING_ENV', 'live')
    vi.mocked(hasPositiveTrackRecordMock).mockResolvedValue({
      ok: false,
      report: { count: 6, wins: 0, losses: 6, winRate: 0, avgR: -1, expectancyR: -1, maxDrawdownR: 6, byPair: {}, bySession: {}, byScore: {} },
    })
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/live trading requires/)
    expect(result.content).toMatch(/20/)
  })

  it('rejects a live order with enough closes but negative expectancy', async () => {
    vi.stubEnv('OANDA_TRADING_ENV', 'live')
    vi.mocked(hasPositiveTrackRecordMock).mockResolvedValue({
      ok: false,
      report: { count: 25, wins: 10, losses: 15, winRate: 0.4, avgR: -0.2, expectancyR: -0.2, maxDrawdownR: 5, byPair: {}, bySession: {}, byScore: {} },
    })
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/live trading requires/)
  })

  it('passes the live gate (fails later, on missing credentials) with a proven track record', async () => {
    vi.stubEnv('OANDA_TRADING_ENV', 'live')
    vi.mocked(hasPositiveTrackRecordMock).mockResolvedValue({
      ok: true,
      report: { count: 25, wins: 15, losses: 10, winRate: 0.6, avgR: 0.4, expectancyR: 0.4, maxDrawdownR: 3, byPair: {}, bySession: {}, byScore: {} },
    })
    const result = await executeOandaTool('oanda_place_order', validOrderInput)
    expect(result.content).not.toMatch(/live trading requires/)
    expect(result.content).toMatch(/OANDA_PAPER_API_KEY|OANDA_API_KEY/)
  })
})
