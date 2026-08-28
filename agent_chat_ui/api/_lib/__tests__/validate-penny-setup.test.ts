import { describe, expect, it } from 'vitest'
import { checkPennyRR, checkPriceDrift, validatePennySetup } from '../validate-penny-setup.js'

describe('checkPennyRR', () => {
  it('passes a setup clearing both the 1.0 T1 floor and the 2.0 last-target floor', () => {
    const result = checkPennyRR(5, 4.5, [5.5, 6], 'LONG') // T1 rr=1.0, T2 rr=2.0
    expect(result.failures).toHaveLength(0)
  })

  it('fails when rrT1 < 1.0', () => {
    const result = checkPennyRR(5, 4.5, [5.2, 6], 'LONG') // T1 rr=0.4
    expect(result.failures.some((f) => f.includes('rrT1'))).toBe(true)
  })

  it('fails when the last target rr < 2.0 even if T1 clears', () => {
    const result = checkPennyRR(5, 4.5, [5.5, 5.7], 'LONG') // T1 rr=1.0, last rr=1.4
    expect(result.failures.some((f) => f.includes('rrLastTarget'))).toBe(true)
  })

  it('reports null rr values and a failure on invalid geometry rather than throwing', () => {
    const result = checkPennyRR(5, 5.5, [6], 'LONG') // stop above entry on a LONG
    expect(result.rrValues[0]).toBeNull()
    expect(result.failures.length).toBeGreaterThan(0)
  })
})

describe('checkPriceDrift', () => {
  it('passes cleanly when live price matches the proposed entry', () => {
    const result = checkPriceDrift(5, 5)
    expect(result.failures).toHaveLength(0)
    expect(result.warnings).toHaveLength(0)
    expect(result.driftPct).toBe(0)
  })

  it('warns (not fails) between the 3% and 10% drift thresholds', () => {
    const result = checkPriceDrift(5, 5.2) // 4% drift
    expect(result.failures).toHaveLength(0)
    expect(result.warnings.length).toBeGreaterThan(0)
  })

  it('fails above the 10% drift threshold', () => {
    const result = checkPriceDrift(5, 5.75) // 15% drift
    expect(result.failures.length).toBeGreaterThan(0)
  })

  it('warns (does not fail) when no live price is available', () => {
    const result = checkPriceDrift(5, undefined)
    expect(result.failures).toHaveLength(0)
    expect(result.warnings.length).toBeGreaterThan(0)
    expect(result.driftPct).toBeNull()
  })
})

describe('validatePennySetup — orchestrator (injected fetchLivePrice, no live network)', () => {
  it('PASSes a geometrically valid setup with a live price close to the proposed entry', async () => {
    const result = await validatePennySetup(
      { symbol: 'GME', direction: 'LONG', entry: 5, stop: 4.5, targets: [5.5, 6] },
      { fetchLivePrice: async () => 5.01 },
    )
    expect(result.verdict).toBe('PASS')
    expect(result.computed.rrT1).toBeCloseTo(1.0, 1)
  })

  it('FAILs on bad R:R even when the live price matches exactly', async () => {
    const result = await validatePennySetup(
      { symbol: 'GME', direction: 'LONG', entry: 5, stop: 4.9, targets: [5.1] }, // rr = 1.0 but last-target floor is 2.0
      { fetchLivePrice: async () => 5 },
    )
    expect(result.verdict).toBe('FAIL')
  })

  it('FAILs on a stale/drifted entry even with clean R:R geometry', async () => {
    const result = await validatePennySetup(
      { symbol: 'GME', direction: 'LONG', entry: 5, stop: 4.5, targets: [5.5, 6] },
      { fetchLivePrice: async () => 6 }, // 20% drift
    )
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.some((f) => f.includes('drifted'))).toBe(true)
  })

  it('degrades to a warning, not a hard fail, when the live price fetch throws', async () => {
    const result = await validatePennySetup(
      { symbol: 'GME', direction: 'LONG', entry: 5, stop: 4.5, targets: [5.5, 6] },
      {
        fetchLivePrice: async () => {
          throw new Error('MCP connector unavailable')
        },
      },
    )
    expect(result.verdict).toBe('PASS') // R:R alone still clears
    expect(result.warnings.some((w) => w.includes('Live price fetch failed'))).toBe(true)
  })
})
