import { describe, expect, it, vi } from 'vitest'
import { autoExecuteBosSetups, computeUnits, type AutoExecCandidate, type AutoExecDeps } from '../auto-execute.js'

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
})
