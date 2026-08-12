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

// LIMIT with an explicit price on purpose: these gate-focused describe blocks (recommendation
// gate, live-money gate) test what happens BEFORE/AROUND the direction-geometry check, not the
// geometry check itself -- a plain MARKET order (no price) now needs to resolve a live reference
// quote to even reach the credentials failure these tests assert on (see the dedicated "market
// orders are gated" describe block below for that). Keeping this a LIMIT order with `price`
// sitting between stop and target keeps these tests isolated to the gate they're named for.
const validOrderInput = {
  instrument: 'EUR_USD',
  units: 1000,
  type: 'LIMIT',
  price: 1.103,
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

// ── Manual risk-based sizing (oanda_calculate_position_size + placeOrder's safety cap) ─────────
// These tests exercise fetchSizingInputs/fetchPrice's real network path (unlike the gate tests
// above, which stub credentials empty specifically to short-circuit before any fetch). Real
// credentials must never be used even for a mocked call, so a fake, obviously-fake paper account
// id/token is stubbed in, and global fetch is replaced entirely -- no request in this block can
// ever reach the real network regardless of what URL the code builds.
//
// mockOandaFetch keys responses off substrings of the request URL/method so one mock function
// covers every endpoint placeOrder/fetchSizingInputs/fetchPrice may hit in a given test: account
// summary (balance), pricing w/ homeConversions (quote->home conversion factor), plain pricing
// (bid/ask for a MARKET order's reference price), and the order-submission POST itself.
function mockOandaFetch(opts: {
  balance?: number
  homeCurrency?: string
  quoteAccountLoss?: number
  quoteCurrency?: string
  bid?: number
  ask?: number
  summaryOk?: boolean
}) {
  const {
    balance = 10000,
    homeCurrency = 'USD',
    quoteAccountLoss = 1,
    quoteCurrency = 'USD',
    bid = 1.1000,
    ask = 1.1002,
    summaryOk = true,
  } = opts
  return vi.fn(async (url: string) => {
    const u = String(url)
    const ok = (body: unknown) => ({ ok: true, text: async () => JSON.stringify(body) }) as Response
    const bad = (status: number, body: string) => ({ ok: false, status, text: async () => body }) as Response
    if (u.includes('/summary')) {
      if (!summaryOk) return bad(500, 'internal server error')
      return ok({ account: { balance: String(balance), currency: homeCurrency } })
    }
    if (u.includes('includeHomeConversions=true')) {
      return ok({ homeConversions: [{ currency: quoteCurrency, accountLoss: String(quoteAccountLoss) }] })
    }
    if (u.includes('/pricing')) {
      return ok({ prices: [{ time: new Date().toISOString(), bids: [{ price: String(bid) }], asks: [{ price: String(ask) }] }] })
    }
    if (u.includes('/orders')) {
      return ok({ orderFillTransaction: { price: String(ask) } })
    }
    throw new Error(`mockOandaFetch: unexpected URL ${u}`)
  })
}

describe('oanda_place_order manual risk cap', () => {
  let executeOandaTool: typeof import('../oanda.js').executeOandaTool
  let getRecommendationMock: typeof import('../recommendations.js').getRecommendation

  const limitOrderInput = {
    instrument: 'EUR_USD',
    units: 25000,
    type: 'LIMIT',
    price: 1.1000,
    stop_loss_price: 1.0900,
    take_profit_price: 1.1200,
    rationale: 'test',
    recommendation_id: 'rec_123_abcde',
  }

  beforeEach(async () => {
    // Real creds must stay empty; a distinct fake paper account stands in so tradingCreds()
    // succeeds without ever touching a real key -- global fetch is fully replaced below so no
    // actual request escapes regardless.
    vi.stubEnv('OANDA_API_KEY', '')
    vi.stubEnv('OANDA_ACCOUNT_ID', '')
    vi.stubEnv('OANDA_PAPER_API_KEY', 'fake-paper-token')
    vi.stubEnv('OANDA_PAPER_ACCOUNT_ID', 'fake-paper-account')
    vi.stubEnv('OANDA_TRADING_ENV', 'practice')
    vi.stubEnv('MAX_MANUAL_RISK_PCT', '')
    const oanda = await import('../oanda.js')
    executeOandaTool = oanda.executeOandaTool
    getRecommendationMock = (await import('../recommendations.js')).getRecommendation
    vi.mocked(getRecommendationMock).mockReset()
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ status: 'triggered', codeVerdict: 'PASS' }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('rejects an order whose implied risk exceeds the 2% cap', async () => {
    // balance 10000 USD, quoteAccountLoss 1 (EUR_USD, USD-quoted), entry 1.1000, stop 1.0900 ->
    // stop distance 0.0100. 25000 units * 0.0100 * 1 = 250 USD implied risk = 2.5% of 10000,
    // above the 2% default cap.
    vi.stubGlobal('fetch', mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' }))
    const result = await executeOandaTool('oanda_place_order', limitOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/2\.50%/)
    expect(result.content).toMatch(/above the 2% cap/)
    // Suggested units at 2%: floor(10000*0.02 / (|1.1000-1.0900|*1)) -- verified in node, this is
    // 19999 not the naive 20000: 1.1000-1.0900 is 0.010000000000000009 in IEEE754, not exactly
    // 0.01, so 200/that lands at 19999.99999998, which floor()s down one unit. Real computeUnits
    // behavior, not a typo -- below the rejected 25000 either way.
    expect(result.content).toMatch(/19999/)
  })

  it('passes an order at/below the cap through to order submission', async () => {
    // balance 10000 USD, quoteAccountLoss 1, entry 1.1000, stop 1.0950 -> stop distance 0.0050.
    // 2000 units * 0.0050 * 1 = 10 USD implied risk = 0.1% of 10000, well under the 2% cap.
    vi.stubGlobal('fetch', mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' }))
    const result = await executeOandaTool('oanda_place_order', {
      ...limitOrderInput,
      units: 2000,
      stop_loss_price: 1.0950,
    })
    expect(result.content).not.toMatch(/risk cap|MAX_MANUAL_RISK_PCT|% of account balance/)
    expect(result.content).toMatch(/Order submitted/)
  })

  it('does not block the order when sizing inputs cannot be fetched (fail-safe)', async () => {
    // /summary itself errors -> fetchSizingInputs returns {error}. The 25000-unit order from the
    // first test would have been rejected had sizing succeeded; here it must sail through to
    // order submission untouched, proving the check fails OPEN, not closed.
    vi.stubGlobal('fetch', mockOandaFetch({ summaryOk: false }))
    const result = await executeOandaTool('oanda_place_order', limitOrderInput)
    expect(result.content).not.toMatch(/risk cap|MAX_MANUAL_RISK_PCT|% of account balance/)
    expect(result.content).toMatch(/Order submitted/)
  })
})

// ── Market-order direction-geometry gate (2026-08-11 audit finding) ────────────────────────────
// Before the fix, a MARKET order (no `price`) left `entry` undefined and skipped the ENTIRE
// direction-geometry check -- a wrong-side stop passed straight through to
// stopLossOnFill/takeProfitOnFill. The fix resolves a live quote (fetchPrice()) as a gating
// stand-in for `entry` and rejects outright if none resolves, mirroring alpaca.ts's identical fix
// (2026-08-11) and the pattern the now-removed tradier.ts used before that.
describe('oanda_place_order market-order direction geometry (closes the market-order gating hole)', () => {
  let executeOandaTool: typeof import('../oanda.js').executeOandaTool
  let getRecommendationMock: typeof import('../recommendations.js').getRecommendation

  const marketOrderInput = {
    instrument: 'EUR_USD',
    units: 1000,
    stop_loss_price: 1.0950,
    take_profit_price: 1.1100,
    rationale: 'test market order',
    recommendation_id: 'rec_123_abcde',
  }

  beforeEach(async () => {
    // fetchPrice() (the reference-price source for a MARKET order) always reads the LIVE
    // credentials regardless of trading env -- see oanda.ts's "market data always live" comment --
    // so these need a fake, obviously-fake live pair too, on top of the paper pair tradingCreds()
    // needs to actually submit. Global fetch is fully replaced in every test below, so no request
    // (real-credentialed or not) can ever reach the network.
    vi.stubEnv('OANDA_API_KEY', 'fake-live-token')
    vi.stubEnv('OANDA_ACCOUNT_ID', 'fake-live-account')
    vi.stubEnv('OANDA_PAPER_API_KEY', 'fake-paper-token')
    vi.stubEnv('OANDA_PAPER_ACCOUNT_ID', 'fake-paper-account')
    vi.stubEnv('OANDA_TRADING_ENV', 'practice')
    vi.stubEnv('MAX_MANUAL_RISK_PCT', '')
    const oanda = await import('../oanda.js')
    executeOandaTool = oanda.executeOandaTool
    getRecommendationMock = (await import('../recommendations.js')).getRecommendation
    vi.mocked(getRecommendationMock).mockReset()
    vi.mocked(getRecommendationMock).mockResolvedValue(baseRecommendation({ status: 'triggered', codeVerdict: 'PASS' }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('rejects a long market order whose stop sits above the quote-derived reference price', async () => {
    // Default mock bid/ask: 1.1000 / 1.1002. A long resolves its reference off the ASK (1.1002) --
    // a stop at 1.1010 sits above it, invalid for a long.
    vi.stubGlobal('fetch', mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' }))
    const result = await executeOandaTool('oanda_place_order', {
      ...marketOrderInput,
      units: 1000,
      stop_loss_price: 1.1010,
      take_profit_price: 1.1100,
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be BELOW reference price \(quote-derived, not the guaranteed fill\)/)
  })

  it('rejects a short market order whose stop sits below the quote-derived reference price', async () => {
    // A short resolves its reference off the BID (1.1000) -- a stop at 1.0990 sits below it,
    // invalid for a short.
    vi.stubGlobal('fetch', mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' }))
    const result = await executeOandaTool('oanda_place_order', {
      ...marketOrderInput,
      units: -1000,
      stop_loss_price: 1.0990,
      take_profit_price: 1.0900,
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be ABOVE reference price \(quote-derived, not the guaranteed fill\)/)
  })

  it('rejects a market order when no reference price can be resolved (fails closed, never places ungated)', async () => {
    const base = mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' })
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url)
      // Plain pricing (no includeHomeConversions) is fetchPrice()'s endpoint -- return a response
      // with no bids/asks so it has nothing usable to read, same shape a real empty pricing
      // response would take.
      if (u.includes('/pricing') && !u.includes('includeHomeConversions')) {
        return { ok: true, text: async () => JSON.stringify({ prices: [{ bids: [], asks: [] }] }) } as Response
      }
      return base(u)
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeOandaTool('oanda_place_order', marketOrderInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/no supplied price/)
    expect(result.content).toMatch(/reference price/)
    const orderCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/orders'))
    expect(orderCalls).toHaveLength(0)
  })

  it('places a market order with correct geometry normally, gated on the quote-derived reference price', async () => {
    const fetchMock = mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeOandaTool('oanda_place_order', marketOrderInput)
    expect(result.is_error).toBeFalsy()
    expect(result.content).toMatch(/Order submitted/)
    // Exactly one plain-pricing fetch -- the geometry check's fetch is reused for the risk-cap
    // block below rather than fetched a second time.
    const plainPricingCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url).includes('/pricing') && !String(url).includes('includeHomeConversions'),
    )
    expect(plainPricingCalls).toHaveLength(1)
  })

  it('rejects a market order whose implied dollar risk (against the quote-derived reference price) exceeds the tiered cap', async () => {
    // balance 10000 USD, quoteAccountLoss 1. Reference resolves to the ask, 1.1002. stop_loss_price
    // 1.0000 -> stop distance ~0.1002. 5000 units * 0.1002 * 1 ~= 501 USD implied risk, ~5.01% of
    // 10000 -- above the 2% default cap.
    vi.stubGlobal('fetch', mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' }))
    const result = await executeOandaTool('oanda_place_order', {
      ...marketOrderInput,
      units: 5000,
      stop_loss_price: 1.0,
      take_profit_price: 1.2,
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/above the 2% cap/)
  })

  it('REGRESSION: a LIMIT order with a wrong-side stop is still rejected, worded "entry" not "reference price" -- byte-identical to pre-fix behavior', async () => {
    const fetchMock = mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeOandaTool('oanda_place_order', {
      instrument: 'EUR_USD',
      units: 1000,
      type: 'LIMIT',
      price: 1.1,
      stop_loss_price: 1.105, // above entry -- invalid for a long
      take_profit_price: 1.12,
      rationale: 'bad geometry limit',
      recommendation_id: 'rec_123_abcde',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be BELOW entry \(1\.1\)/)
    expect(result.content).not.toMatch(/reference price/)
    // A LIMIT order supplies its own price -- fetchPrice()'s plain-pricing endpoint should never
    // be hit at all.
    const plainPricingCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url).includes('/pricing') && !String(url).includes('includeHomeConversions'),
    )
    expect(plainPricingCalls).toHaveLength(0)
  })
})

describe('oanda_calculate_position_size', () => {
  let executeOandaTool: typeof import('../oanda.js').executeOandaTool

  beforeEach(async () => {
    vi.stubEnv('OANDA_API_KEY', '')
    vi.stubEnv('OANDA_ACCOUNT_ID', '')
    vi.stubEnv('OANDA_PAPER_API_KEY', 'fake-paper-token')
    vi.stubEnv('OANDA_PAPER_ACCOUNT_ID', 'fake-paper-account')
    vi.stubEnv('OANDA_TRADING_ENV', 'practice')
    const oanda = await import('../oanda.js')
    executeOandaTool = oanda.executeOandaTool
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns the hand-computed suggested units for a known case', async () => {
    // balance 10000 USD, riskPct default 1% -> riskHome = 100 USD. entry 1.1000, stop 1.0950 ->
    // stopDistance |1.0950-1.1000|. quoteAccountLoss 1 (USD-quoted). units = floor(100 /
    // (stopDistance*1)), positive (stop below entry => LONG). Verified in node: the IEEE754
    // subtraction is 0.0050000000000001155, not exactly 0.0050, so 100/that floors to 19999, not
    // the naive 20000 -- real computeUnits behavior, asserted exactly rather than rounded away.
    // impliedRiskHome recomputed from that same units count: 19999*0.0050000000000001155*1.
    vi.stubGlobal('fetch', mockOandaFetch({ balance: 10000, quoteAccountLoss: 1, quoteCurrency: 'USD' }))
    const result = await executeOandaTool('oanda_calculate_position_size', {
      instrument: 'EUR_USD',
      entry: 1.1000,
      stop: 1.0950,
    })
    expect(result.is_error).toBeFalsy()
    const parsed = JSON.parse(result.content)
    expect(parsed.suggestedUnits).toBe(19999)
    expect(parsed.direction).toBe('LONG')
    expect(parsed.impliedRiskHome).toBeCloseTo(99.99, 1)
    expect(parsed.homeCurrency).toBe('USD')
    expect(parsed.accountBalance).toBe(10000)
    expect(parsed.stopDistancePips).toBeCloseTo(50, 5)
  })

  it('returns is_error and fabricates nothing when sizing inputs cannot be fetched', async () => {
    vi.stubGlobal('fetch', mockOandaFetch({ summaryOk: false }))
    const result = await executeOandaTool('oanda_calculate_position_size', {
      instrument: 'EUR_USD',
      entry: 1.1000,
      stop: 1.0950,
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/Could not calculate position size/)
  })
})
