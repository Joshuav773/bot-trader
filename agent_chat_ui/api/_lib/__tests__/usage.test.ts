import { describe, it, expect } from 'vitest'
import { addApiUsage, emptyUsage, estimateCostUsd, cacheHitRate, summarizeUsage, replyUsage, type UsageRecord } from '../usage.js'

describe('addApiUsage', () => {
  it('sums calls and splits cache writes by TTL', () => {
    let u = emptyUsage()
    u = addApiUsage(u, {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 30000,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 30000 },
    })
    u = addApiUsage(u, {
      input_tokens: 200,
      output_tokens: 400,
      cache_read_input_tokens: 30000,
      cache_creation_input_tokens: 1500,
      cache_creation: { ephemeral_5m_input_tokens: 1500, ephemeral_1h_input_tokens: 0 },
    })
    expect(u).toEqual({
      inputTokens: 300,
      outputTokens: 450,
      cacheReadTokens: 30000,
      cacheWrite5mTokens: 1500,
      cacheWrite1hTokens: 30000,
      apiCalls: 2,
    })
  })

  it('treats null fields as zero and an unsplit write as 5-minute', () => {
    const u = addApiUsage(emptyUsage(), {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: null,
      cache_creation_input_tokens: 700,
      cache_creation: null,
    })
    expect(u.cacheReadTokens).toBe(0)
    expect(u.cacheWrite5mTokens).toBe(700)
    expect(u.cacheWrite1hTokens).toBe(0)
  })
})

describe('estimateCostUsd', () => {
  it('prices each token class at its own rate', () => {
    // 1M of each class on the default model: 4 + 20 + 0.2 + 5 (1.25x) + 8 (2x)
    const u = {
      inputTokens: 1e6,
      outputTokens: 1e6,
      cacheReadTokens: 1e6,
      cacheWrite5mTokens: 1e6,
      cacheWrite1hTokens: 1e6,
      apiCalls: 1,
    }
    expect(estimateCostUsd('claude-opus-5-5', u)).toBeCloseTo(37.2, 6)
  })

  it('returns null for a model with no price entry', () => {
    expect(estimateCostUsd('some-unknown-model', emptyUsage())).toBeNull()
  })
})

describe('cacheHitRate', () => {
  it('is cache reads over all input', () => {
    expect(cacheHitRate({ ...emptyUsage(), inputTokens: 100, cacheReadTokens: 900 })).toBeCloseTo(0.9)
    expect(cacheHitRate(emptyUsage())).toBeNull()
  })
})

describe('replyUsage', () => {
  it('reports total input including cached tokens', () => {
    const r = replyUsage('claude-opus-5-5', { ...emptyUsage(), inputTokens: 100, cacheReadTokens: 900, cacheWrite5mTokens: 50, outputTokens: 10, apiCalls: 2 })
    expect(r.inputTokens).toBe(1050)
    expect(r.apiCalls).toBe(2)
    expect(r.costUsd).not.toBeNull()
  })
})

describe('summarizeUsage', () => {
  const rec = (over: Partial<UsageRecord>): UsageRecord => ({
    ...emptyUsage(),
    at: '2026-12-15T12:00:00Z',
    sessionId: 's1',
    agentId: 'forex-trader',
    model: 'claude-opus-5-5',
    costUsd: 0.1,
    apiCalls: 1,
    ...over,
  })

  it('windows by days and groups by agent, model, day and conversation', () => {
    const records = [
      rec({ at: '2026-11-01T00:00:00Z', costUsd: 5 }), // outside a 7-day window
      rec({ costUsd: 0.1 }),
      rec({ costUsd: 0.3, sessionId: 's2', agentId: 'options-trader' }),
      rec({ costUsd: null, model: 'mystery', sessionId: 's2', agentId: 'options-trader' }),
    ]
    const s = summarizeUsage(records, 7, new Date('2026-12-16T00:00:00Z'))
    expect(s.total.turns).toBe(3)
    expect(s.total.costUsd).toBeCloseTo(0.4)
    expect(s.total.unpricedTurns).toBe(1)
    expect(s.total.avgCostPerTurnUsd).toBeCloseTo(0.2)
    expect(Object.keys(s.byAgent).sort()).toEqual(['forex-trader', 'options-trader'])
    expect(s.byDay['2026-12-15'].turns).toBe(3)
    expect(s.topConversations[0]).toEqual({ sessionId: 's2', agentId: 'options-trader', turns: 2, costUsd: 0.3 })
  })
})
