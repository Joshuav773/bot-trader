import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import { autoExecuteBosSetups, computeUnits, type AutoExecCandidate, type AutoExecDeps } from '../auto-execute.js'

// Mocked ONLY for the integration describe block near the bottom of this file, which wires the
// REAL recommendations.ts (not a hand-rolled mock) into autoExecuteBosSetups to prove defect 1 is
// actually fixed end-to-end. Declared at module scope (vi.mock calls are hoisted regardless of
// where they're written) but inert for every OTHER test above -- nothing in this file's
// `computeUnits`/`autoExecuteBosSetups` unit tests imports oanda.js or validate-bos.js, so an
// unconfigured mock module sitting unused changes nothing for them. Same REDIS_URL/file-fallback
// convention as recommendations.test.ts.
vi.mock('../oanda.js', () => ({
  fetchCandles: vi.fn(),
  fetchOpenTradeInstruments: vi.fn(),
  tradingEnv: vi.fn(() => 'practice'),
  // recommendations.ts statically imports validate-setup.ts (for the reversal gate, unused by the
  // "bos" path this integration test exercises), and validate-setup.ts's own default deps object
  // reads fetchPrice from oanda.js at MODULE LOAD time -- unmocked, that throw happens before any
  // test code runs. Never actually called on the bos entryType path below.
  fetchPrice: vi.fn(),
}))
vi.mock('../validate-bos.js', () => ({
  validateBos: vi.fn(),
}))

describe('computeUnits — risk-based position sizing', () => {
  // $10,000 balance, 0.5% risk = $50 risk budget.
  const bal = 10000
  const risk = 0.005
  const cap = 1_000_000

  // Float-floor tolerance: 1.1 - 1.095 isn't exactly 0.0050 in IEEE-754, so floor() can land one
  // unit off exact. That's the safe direction (never over-size) and immaterial (0.01%); assert near.
  const near = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2)

  it('USD-quoted long: units = riskHome / (stopDistance * 1)', () => {
    // EUR_USD entry 1.1000, stop 1.0950 -> 0.0050 distance, factor 1. 50 / 0.0050 ≈ 10000, long +.
    near(computeUnits(bal, risk, 1.1, 1.095, 1, cap), 10000)
    expect(computeUnits(bal, risk, 1.1, 1.095, 1, cap)).toBeGreaterThan(0)
  })

  it('USD-quoted short: same magnitude, negative units', () => {
    const u = computeUnits(bal, risk, 1.095, 1.1, 1, cap)
    near(u, -10000)
    expect(u).toBeLessThan(0)
  })

  it('JPY-quoted uses the small home-conversion factor', () => {
    // USD_JPY entry 150.00, stop 149.50 -> 0.50 distance, factor ~0.0066. 50 / (0.50*0.0066) ≈ 15151.
    near(computeUnits(bal, risk, 150.0, 149.5, 0.0066, cap), 15151)
  })

  it('caps at maxUnits', () => {
    expect(computeUnits(bal, risk, 1.1, 1.095, 1, 5000)).toBe(5000)
  })

  it('returns 0 (skip) on zero stop distance, non-positive inputs, or sub-unit risk', () => {
    expect(computeUnits(bal, risk, 1.1, 1.1, 1, cap)).toBe(0) // zero distance
    expect(computeUnits(0, risk, 1.1, 1.095, 1, cap)).toBe(0) // no balance
    expect(computeUnits(bal, risk, 1.1, 1.095, 0, cap)).toBe(0) // bad factor
    expect(computeUnits(bal, risk, NaN, 1.095, 1, cap)).toBe(0) // NaN input
    // risk budget can't cover one unit: tiny balance, huge stop distance
    expect(computeUnits(1, risk, 2000, 1000, 1, cap)).toBe(0)
  })
})

// Deps factory: a fully-working "happy path" set, individually overridable per test.
function makeDeps(over: Partial<AutoExecDeps> = {}): AutoExecDeps {
  return {
    enabled: true,
    tradingEnv: () => 'practice',
    riskFraction: 0.005,
    maxUnits: 1_000_000,
    getOpenPairs: async () => new Set<string>(),
    getSizingInputs: async () => ({ balance: 10000, quoteAccountLoss: 1 }),
    logRecommendation: async () => ({ content: JSON.stringify({ id: 'rec_1', codeVerdict: 'PASS', targets: [1.11] }) }),
    placeOrder: async () => ({ content: 'Order submitted (PRACTICE). {"orderFillTransaction":{"price":"1.1002"}}' }),
    updateRecommendation: async () => ({ content: '{}' }),
    ...over,
  }
}

const cand: AutoExecCandidate = { pair: 'EUR_USD', entryType: 'bos', direction: 'LONG', entry: 1.1, stop: 1.095, targets: [1.11, 1.12] }

describe('autoExecuteBosSetups — safety layers and happy path', () => {
  it('does nothing when disabled', async () => {
    const place = vi.fn()
    const out = await autoExecuteBosSetups([cand], makeDeps({ enabled: false, placeOrder: place }))
    expect(out).toEqual([])
    expect(place).not.toHaveBeenCalled()
  })

  it('HARD-refuses every candidate when trading env is live, and never places', async () => {
    const place = vi.fn()
    const out = await autoExecuteBosSetups([cand], makeDeps({ tradingEnv: () => 'live', placeOrder: place }))
    expect(out).toHaveLength(1)
    expect(out[0].placed).toBe(false)
    expect(out[0].reason).toMatch(/paper-only/)
    expect(place).not.toHaveBeenCalled()
  })

  it('skips a pair that already has an open position (one-per-pair)', async () => {
    const place = vi.fn()
    const out = await autoExecuteBosSetups([cand], makeDeps({ getOpenPairs: async () => new Set(['EUR_USD']), placeOrder: place }))
    expect(out[0].placed).toBe(false)
    expect(out[0].reason).toMatch(/open position already exists/)
    expect(place).not.toHaveBeenCalled()
  })

  it('skips (never guesses) when sizing inputs are unavailable', async () => {
    const place = vi.fn()
    const out = await autoExecuteBosSetups([cand], makeDeps({ getSizingInputs: async () => ({ error: 'no factor' }), placeOrder: place }))
    expect(out[0].placed).toBe(false)
    expect(out[0].reason).toMatch(/sizing unavailable/)
    expect(place).not.toHaveBeenCalled()
  })

  it('skips and does NOT place when the gate rejects the recommendation', async () => {
    const place = vi.fn()
    const out = await autoExecuteBosSetups(
      [cand],
      makeDeps({ logRecommendation: async () => ({ content: 'rejected by the BOS gate: thin R:R', is_error: true }), placeOrder: place }),
    )
    expect(out[0].placed).toBe(false)
    expect(out[0].reason).toMatch(/gate rejected/)
    expect(place).not.toHaveBeenCalled()
  })

  it('skips when a recommendation is logged without a PASS verdict', async () => {
    const place = vi.fn()
    const out = await autoExecuteBosSetups(
      [cand],
      makeDeps({ logRecommendation: async () => ({ content: JSON.stringify({ id: 'r', codeVerdict: 'UNVALIDATED' }) }), placeOrder: place }),
    )
    expect(out[0].placed).toBe(false)
    expect(out[0].reason).toMatch(/codeVerdict/)
    expect(place).not.toHaveBeenCalled()
  })

  it('happy path: sizes, logs, places a market order, and records the actual fill', async () => {
    // No expect() inside the mock (the SUT's try/catch would swallow a thrown assertion) — capture
    // the call and assert on it afterward.
    const place = vi.fn(async (_input: Record<string, unknown>) => ({ content: 'Order submitted (PRACTICE). {"orderFillTransaction":{"price":"1.1003"}}' }))
    const update = vi.fn(async (_input: Record<string, unknown>) => ({ content: '{}' }))
    const out = await autoExecuteBosSetups([cand], makeDeps({ placeOrder: place, updateRecommendation: update }))

    expect(place).toHaveBeenCalledOnce()
    const orderInput = place.mock.calls[0][0] as Record<string, unknown>
    expect(orderInput.instrument).toBe('EUR_USD')
    expect(Math.abs((orderInput.units as number) - 10000)).toBeLessThanOrEqual(2) // sized long ~10000
    expect(orderInput.units as number).toBeGreaterThan(0)
    expect(orderInput.type).toBe('MARKET')
    expect(orderInput.stop_loss_price).toBe(1.095)
    expect(orderInput.take_profit_price).toBe(1.11) // rec.targets[0]
    expect(orderInput.recommendation_id).toBe('rec_1')

    expect(out[0].placed).toBe(true)
    expect(out[0].recommendationId).toBe('rec_1')
    expect(out[0].fillPrice).toBeCloseTo(1.1003, 6)
    // the actual fill is written back onto the recommendation for intended-vs-real measurement
    expect(update).toHaveBeenCalledOnce()
    expect((update.mock.calls[0][0] as { fillPrice?: number }).fillPrice).toBeCloseTo(1.1003, 6)
  })

  it('reports logged-but-order-failed without throwing', async () => {
    const out = await autoExecuteBosSetups(
      [cand],
      makeDeps({ placeOrder: async () => ({ content: 'OANDA error: MARKET_ORDER_REJECT', is_error: true }) }),
    )
    expect(out[0].placed).toBe(false)
    expect(out[0].recommendationId).toBe('rec_1')
    expect(out[0].reason).toMatch(/order placement failed/)
  })

  it('labels an INPUT_ERROR (malformed-candidate) rejection distinctly from a real gate rejection (defect 1/2, audit finding 2026-08-11)', async () => {
    const place = vi.fn()
    const out = await autoExecuteBosSetups(
      [cand],
      makeDeps({
        logRecommendation: async () => ({ content: 'INPUT_ERROR: zone.lo and zone.hi are required numbers.', is_error: true }),
        placeOrder: place,
      }),
    )
    expect(out[0].placed).toBe(false)
    expect(out[0].reason).toMatch(/malformed candidate/)
    expect(out[0].reason).not.toMatch(/gate rejected/)
    expect(place).not.toHaveBeenCalled()
  })
})

// Integration: wires the REAL recommendations.ts (not a hand-rolled mock) into
// autoExecuteBosSetups, the same way scheduled-scan.ts's realAutoExecDeps() does in production
// (only placeOrder/updateRecommendation stay stubbed -- this proves the LOGGING half of the
// pipeline, not real OANDA order placement). This is the regression test for defect 1: a BOS
// candidate shaped EXACTLY as this module builds it (no zone, no confluence fields) used to hit
// recommendations.ts's unconditional "zone.lo and zone.hi are required numbers" and could never be
// placed -- fails against the pre-fix code, passes after it.
describe('integration: autoExecuteBosSetups wired to the REAL recommendations.ts (defect 1 regression, audit finding 2026-08-11)', () => {
  const FILE_PATH = resolve(tmpdir(), 'bot-trader-recommendations.json')

  beforeEach(() => {
    vi.stubEnv('REDIS_URL', '')
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
  })

  it('places a real BOS candidate end-to-end through the actual log_recommendation gate', async () => {
    const recommendations = await import('../recommendations.js')
    const { validateBos } = await import('../validate-bos.js')
    const { fetchOpenTradeInstruments } = await import('../oanda.js')
    vi.mocked(validateBos).mockResolvedValue({
      verdict: 'PASS',
      failures: [],
      warnings: [],
      computed: { rrT1: 2.7, rrLast: 6.4 },
      sessionFitness: 'BEST',
      activeSessions: ['london'],
    })
    vi.mocked(fetchOpenTradeInstruments).mockResolvedValue(new Set())

    const place = vi.fn(async () => ({ content: 'Order submitted (PRACTICE). {"orderFillTransaction":{"price":"1.1003"}}' }))
    const update = vi.fn(async () => ({ content: '{}' }))
    const candidate: AutoExecCandidate = {
      pair: 'EUR_USD',
      entryType: 'bos',
      direction: 'SHORT',
      entry: 1.12,
      stop: 1.1255,
      targets: [1.105, 1.085],
    }
    const deps: AutoExecDeps = {
      enabled: true,
      tradingEnv: () => 'practice',
      riskFraction: 0.005,
      maxUnits: 1_000_000,
      getOpenPairs: async () => new Set(),
      getSizingInputs: async () => ({ balance: 10000, quoteAccountLoss: 1 }),
      logRecommendation: (input) => recommendations.executeRecommendationTool('log_recommendation', input),
      placeOrder: place,
      updateRecommendation: update,
    }

    const out = await autoExecuteBosSetups([candidate], deps)

    expect(out).toHaveLength(1)
    expect(out[0].reason).not.toMatch(/zone/i) // no zone-related rejection of any kind
    expect(out[0].placed).toBe(true)
    expect(out[0].recommendationId).toBeTruthy()
    expect(place).toHaveBeenCalledOnce()

    // Confirm the persisted record's actual shape, not just the orchestration's success verdict.
    const listResult = await recommendations.executeRecommendationTool('list_recommendations', {})
    const { open } = JSON.parse(listResult.content)
    expect(open).toHaveLength(1)
    expect(open[0].zone).toBeUndefined()
    expect(open[0].entryType).toBe('bos')
    expect(open[0].environment).toBe('practice')
  })
})
