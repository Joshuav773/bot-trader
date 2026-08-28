import { describe, expect, it } from 'vitest'
import { applyNumericScreen, NUMERIC_SCREEN_THRESHOLDS, type RawScanCandidate } from '../penny-screen.js'

function candidate(overrides: Partial<RawScanCandidate> = {}): RawScanCandidate {
  return {
    symbol: 'ABCD',
    price: 5,
    pctChangeOnDay: 20,
    rvol: 8,
    float: 10_000_000,
    premarketVolume: 500_000,
    ...overrides,
  }
}

describe('applyNumericScreen — 01_SCREENING_FRAMEWORK.md numeric criteria', () => {
  it('passes a candidate that clears every threshold', () => {
    const result = applyNumericScreen(candidate())
    expect(result.passes).toBe(true)
    expect(result.failedFilters).toHaveLength(0)
    expect(result.clearedFilters.length).toBeGreaterThan(0)
  })

  it('fails outside the $1-$20 price band', () => {
    expect(applyNumericScreen(candidate({ price: 0.5 })).passes).toBe(false)
    expect(applyNumericScreen(candidate({ price: 25 })).passes).toBe(false)
  })

  it('fails below the 4% absolute pct-change floor (checked as an absolute value, so a big down move also clears it)', () => {
    expect(applyNumericScreen(candidate({ pctChangeOnDay: 1 })).passes).toBe(false)
    expect(applyNumericScreen(candidate({ pctChangeOnDay: -10 })).passes).toBe(true)
  })

  it('fails below 5x RVOL', () => {
    expect(applyNumericScreen(candidate({ rvol: 4.9 })).passes).toBe(false)
    expect(applyNumericScreen(candidate({ rvol: 5 })).passes).toBe(true)
  })

  it('fails above the 20M float cap when float is known', () => {
    expect(applyNumericScreen(candidate({ float: 20_000_001 })).passes).toBe(false)
    expect(applyNumericScreen(candidate({ float: 20_000_000 })).passes).toBe(true)
  })

  it('fails below the 300K premarket volume floor when known', () => {
    expect(applyNumericScreen(candidate({ premarketVolume: 299_999 })).passes).toBe(false)
  })

  it('treats a null float/premarket volume as neither cleared nor failed -- absence is not a free pass or a guessed failure', () => {
    const result = applyNumericScreen(candidate({ float: null, premarketVolume: null }))
    expect(result.passes).toBe(true) // the other three thresholds still clear
    expect(result.clearedFilters.some((f) => f.includes('float'))).toBe(false)
    expect(result.failedFilters.some((f) => f.includes('float'))).toBe(false)
    expect(result.clearedFilters.some((f) => f.includes('premarket'))).toBe(false)
  })

  it('thresholds match the documented table in 01_SCREENING_FRAMEWORK.md', () => {
    expect(NUMERIC_SCREEN_THRESHOLDS).toEqual({
      priceMin: 1,
      priceMax: 20,
      pctChangeFloor: 4,
      rvolMin: 5,
      floatMax: 20_000_000,
      premarketVolumeMin: 300_000,
    })
  })
})
