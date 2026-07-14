import { describe, expect, it } from 'vitest'
import { pipSize, pips, rr, spreadPips } from '../trade-math.js'

describe('pipSize', () => {
  it('uses 0.01 for JPY-quoted pairs', () => {
    expect(pipSize('USD_JPY')).toBe(0.01)
    expect(pipSize('GBP_JPY')).toBe(0.01)
    expect(pipSize('aud_jpy')).toBe(0.01)
  })

  it('uses 0.1 for XAU_USD (documented gold-pip convention)', () => {
    expect(pipSize('XAU_USD')).toBe(0.1)
  })

  it('defaults to 0.0001 for 4-decimal pairs', () => {
    expect(pipSize('EUR_USD')).toBe(0.0001)
    expect(pipSize('GBP_USD')).toBe(0.0001)
  })
})

describe('pips', () => {
  it('is signed and rounded to 0.1 for a 4-decimal pair', () => {
    expect(pips('EUR_USD', 1.1, 1.1015)).toBeCloseTo(15, 5)
    expect(pips('EUR_USD', 1.1015, 1.1)).toBeCloseTo(-15, 5)
  })

  it('is signed and rounded to 0.1 for a JPY pair', () => {
    expect(pips('USD_JPY', 160.0, 160.325)).toBeCloseTo(32.5, 5)
    expect(pips('USD_JPY', 160.325, 160.0)).toBeCloseTo(-32.5, 5)
  })

  it('reproduces the corrected trade #6 result exactly (GBP/USD, entry 1.3412, exit 1.33965)', () => {
    // agents/forex-trader/context/TRADE_JOURNAL.md, trade #6 — corrected 2026-07-13
    expect(pips('GBP_USD', 1.3412, 1.33965)).toBeCloseTo(-15.5, 5)
  })

  it('rounds sub-0.1-pip noise away', () => {
    expect(pips('EUR_USD', 1.10001, 1.10009)).toBeCloseTo(0.8, 5)
  })
})

describe('rr', () => {
  it('reproduces the corrected trade #6 R:R to T1 (~1:1.1, below the 1:2 hard block)', () => {
    // entry 1.3412, stop 1.33880, T1 1.34380 — the recommended setup, per the plan's forensics
    expect(rr(1.3412, 1.3388, 1.3438, 'LONG')).toBeCloseTo(1.0833, 3)
  })

  it('computes a clean 1:2 LONG', () => {
    expect(rr(100, 90, 120, 'LONG')).toBeCloseTo(2, 5)
  })

  it('computes a clean 1:2 SHORT', () => {
    expect(rr(100, 110, 80, 'SHORT')).toBeCloseTo(2, 5)
  })

  it('throws when the stop is on the wrong side for a LONG', () => {
    expect(() => rr(100, 110, 120, 'LONG')).toThrow(/stop/i)
  })

  it('throws when the target is on the wrong side for a LONG', () => {
    expect(() => rr(100, 90, 95, 'LONG')).toThrow(/target/i)
  })

  it('throws when the stop is on the wrong side for a SHORT', () => {
    expect(() => rr(100, 90, 80, 'SHORT')).toThrow(/stop/i)
  })

  it('throws when the target is on the wrong side for a SHORT', () => {
    expect(() => rr(100, 110, 105, 'SHORT')).toThrow(/target/i)
  })
})

describe('spreadPips', () => {
  it('is positive and rounded to 0.1', () => {
    expect(spreadPips('EUR_USD', 1.1, 1.10012)).toBeCloseTo(1.2, 5)
  })

  it('works for JPY pairs', () => {
    expect(spreadPips('USD_JPY', 160.0, 160.023)).toBeCloseTo(2.3, 5)
  })
})
