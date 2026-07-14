import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'

// REDIS_URL is set in agent_chat_ui/.env.local for local dev against production-shaped storage.
// These tests force the file-fallback path (dotenv only fills in vars that aren't already set,
// so stubbing REDIS_URL to '' before the module loads keeps it off Redis) and reset the module
// registry between tests so each one gets a fresh in-memory store backed by a clean /tmp file.
const FILE_PATH = resolve(tmpdir(), 'bot-trader-recommendations.json')

describe('recommendations store (file-fallback, no REDIS_URL)', () => {
  let recommendations: typeof import('./recommendations.js')

  beforeEach(async () => {
    vi.stubEnv('REDIS_URL', '')
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
    vi.resetModules()
    recommendations = await import('./recommendations.js')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
  })

  it('runs the full lifecycle — log -> fill -> close — with server-computed R:R and pips (4-decimal pair)', async () => {
    const { executeRecommendationTool } = recommendations

    const logResult = await executeRecommendationTool('log_recommendation', {
      pair: 'GBP_USD',
      direction: 'LONG',
      zone: { lo: 1.34, hi: 1.3418 },
      entry: 1.3412,
      stop: 1.3388,
      targets: [1.3438],
      confluenceScore: 3,
      confluenceFactors: [{ name: 'fib 61.8%', level: 1.34105 }],
    })
    expect(logResult.is_error).toBeFalsy()
    const record = JSON.parse(logResult.content)
    expect(record.status).toBe('triggered')
    // matches the corrected trade #6 R:R to T1 (~1:1.1) from trade-math.test.ts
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

  it('computes realized pips correctly for a JPY pair, SHORT direction', async () => {
    const { executeRecommendationTool } = recommendations

    const logResult = await executeRecommendationTool('log_recommendation', {
      pair: 'USD_JPY',
      direction: 'SHORT',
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

  it('rejects a recommendation whose stop is on the wrong side of entry (R:R guard at logging time)', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1, hi: 1.101 },
      entry: 1.1005,
      stop: 1.101, // above entry -- wrong side for a LONG
      targets: [1.105],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/stop/i)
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
    expect(record.entry).toBeNull()
    // provisional entry = zone.hi (1.101): risk 0.003, reward 0.004 -> rr 1.333
    expect(record.rrToT1).toBeCloseTo(1.333, 3)
  })

  it('persists across a fresh module load via the /tmp file (file-fallback works without REDIS_URL)', async () => {
    const { executeRecommendationTool } = recommendations
    await executeRecommendationTool('log_recommendation', {
      pair: 'EUR_USD',
      direction: 'LONG',
      zone: { lo: 1.1, hi: 1.101 },
      entry: 1.1005,
      stop: 1.098,
      targets: [1.105],
      confluenceScore: 3,
      confluenceFactors: [],
    })
    expect(existsSync(FILE_PATH)).toBe(true)

    // Simulate a new serverless invocation: fresh module load, state must survive via the file.
    vi.resetModules()
    const reloaded = await import('./recommendations.js')
    const listResult = await reloaded.executeRecommendationTool('list_recommendations', {})
    const { open } = JSON.parse(listResult.content)
    expect(open).toHaveLength(1)
  })

  it('returns a clear error for an unknown recommendation id', async () => {
    const { executeRecommendationTool } = recommendations
    const result = await executeRecommendationTool('update_recommendation', { id: 'rec_does_not_exist', note: 'x' })
    expect(result.is_error).toBe(true)
  })
})
