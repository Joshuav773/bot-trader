import { describe, expect, it } from 'vitest'
import { classifySpread, computeRisk, evaluateSpread, type SpreadLegInput } from '../option-spreads.js'

// OCC symbol builder: underlying + YYMMDD + C/P + strike*1000 as an 8-digit integer.
function occ(underlying: string, date: string, right: 'C' | 'P', strike: number): string {
  const digits = String(Math.round(strike * 1000)).padStart(8, '0')
  return `${underlying}${date}${right}${digits}`
}

const NEAR = '261120'
const FAR = '261218'

describe('classifySpread', () => {
  it('classifies a bull call debit vertical (long lower strike, short higher strike)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('vertical_debit')
  })

  it('classifies a bear call credit vertical (long higher strike, short lower strike)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('vertical_credit')
  })

  it('classifies a bull put credit vertical (long lower strike put, short higher strike put)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'P', 140), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'P', 150), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('vertical_credit')
  })

  it('classifies a bear put debit vertical (long higher strike put, short lower strike put)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'P', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'P', 140), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('vertical_debit')
  })

  it('classifies a long straddle (same strike, same expiration, both long)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'P', 150), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('straddle')
  })

  it('classifies a long strangle (different strikes, same expiration, both long)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 155), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'P', 145), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('strangle')
  })

  it('classifies a calendar spread (same strike, short near / long far)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', NEAR, 'C', 150), side: 'sell' },
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.spread.type).toBe('calendar')
      expect(result.spread.frontExpiration).toBe('2026-11-20')
    }
  })

  it('classifies a diagonal spread (different strike AND expiration, short near / long far)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', NEAR, 'C', 150), side: 'sell' },
      { occSymbol: occ('AAPL', FAR, 'C', 155), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('diagonal')
  })

  it('classifies an iron condor (short strikes differ)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('SPY', FAR, 'P', 90), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'P', 95), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 110), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 115), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('iron_condor')
  })

  it('classifies an iron butterfly (short strikes equal, ATM)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('SPY', FAR, 'P', 90), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'P', 100), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 100), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 110), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('iron_butterfly')
  })

  it('accepts legs in any input order', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('SPY', FAR, 'C', 115), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'P', 95), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 110), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'P', 90), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.spread.type).toBe('iron_condor')
  })

  // ── Rejections ──────────────────────────────────────────────────────────

  it('rejects a leg count that is not 2 or 4', () => {
    const one: SpreadLegInput[] = [{ occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' }]
    const three: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 155), side: 'sell' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'buy' },
    ]
    expect(classifySpread(one).ok).toBe(false)
    expect(classifySpread(three).ok).toBe(false)
  })

  it('rejects an unrecognizable OCC symbol', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: 'not-an-occ-symbol', side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/not a recognizable OCC/)
  })

  it('rejects legs on different underlyings', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('MSFT', FAR, 'C', 160), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/same underlying/)
  })

  it('rejects two short legs with nothing covering them (naked short combo)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
      { occSymbol: occ('AAPL', FAR, 'P', 140), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/naked short/)
  })

  it('rejects two legs referencing the identical contract (a wash)', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/wash/)
  })

  it('rejects two long legs of the same type', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/not a recognized combo/)
  })

  it('rejects a one-long-one-short combo mixing call and put', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'P', 140), side: 'sell' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/not a recognized 2-leg strategy/)
  })

  it('rejects a calendar/diagonal with the short leg dated farther out than the long leg', () => {
    const inverted: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'sell' },
      { occSymbol: occ('AAPL', NEAR, 'C', 150), side: 'buy' },
    ]
    const result = classifySpread(inverted)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/nearer-dated expiration/)
  })

  it('rejects a 4-leg spread without exactly 2 puts and 2 calls', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('SPY', FAR, 'C', 90), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'C', 95), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 110), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 115), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/2 put legs and 2 call legs/)
  })

  it('rejects a 4-leg spread with mismatched expirations', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('SPY', FAR, 'P', 90), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'P', 95), side: 'sell' },
      { occSymbol: occ('SPY', NEAR, 'C', 110), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 115), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/same expiration/)
  })

  it('rejects an iron condor/butterfly with inverted put roles', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('SPY', FAR, 'P', 90), side: 'sell' }, // wrong: lower strike should be long
      { occSymbol: occ('SPY', FAR, 'P', 95), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'C', 110), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 115), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/lower-strike put must be long/)
  })

  it('rejects an iron condor/butterfly with crossed short strikes', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('SPY', FAR, 'P', 90), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'P', 120), side: 'sell' }, // short put strike above short call strike
      { occSymbol: occ('SPY', FAR, 'C', 110), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 130), side: 'buy' },
    ]
    const result = classifySpread(legs)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/crossed/)
  })
})

describe('computeRisk', () => {
  it('prices a debit vertical: max loss = debit paid, max profit = width - debit', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, 3, 1)
    expect(risk.ok).toBe(true)
    if (!risk.ok) return
    expect(risk.result.maxLoss).toBeCloseTo(300, 5)
    expect(risk.result.maxProfit).toBeCloseTo(700, 5)
    expect(risk.result.breakevens).toEqual([153])
    expect(risk.result.netDebit).toBe(3)
    expect(risk.result.netCredit).toBeNull()
  })

  it('prices a credit vertical: max loss = width - credit, max profit = credit', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'sell' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, 3, 1)
    expect(risk.ok).toBe(true)
    if (!risk.ok) return
    expect(risk.result.maxLoss).toBeCloseTo(700, 5)
    expect(risk.result.maxProfit).toBeCloseTo(300, 5)
    expect(risk.result.breakevens).toEqual([153])
  })

  it('scales max loss/profit by quantity', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, 3, 4)
    expect(risk.ok).toBe(true)
    if (!risk.ok) return
    expect(risk.result.maxLoss).toBeCloseTo(1200, 5)
    expect(risk.result.maxProfit).toBeCloseTo(2800, 5)
  })

  it('prices an iron condor: max loss = wider wing - credit, breakevens at short strikes +/- credit', () => {
    const classified = classifySpread([
      { occSymbol: occ('SPY', FAR, 'P', 90), side: 'buy' },
      { occSymbol: occ('SPY', FAR, 'P', 95), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 110), side: 'sell' },
      { occSymbol: occ('SPY', FAR, 'C', 115), side: 'buy' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, 2, 1)
    expect(risk.ok).toBe(true)
    if (!risk.ok) return
    expect(risk.result.maxLoss).toBeCloseTo(300, 5) // (5 - 2) * 100
    expect(risk.result.maxProfit).toBeCloseTo(200, 5)
    expect(risk.result.breakevens).toEqual([93, 112])
  })

  it('prices a calendar: max loss = debit paid, no max profit/breakeven fabricated', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', NEAR, 'C', 150), side: 'sell' },
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, 1.5, 1)
    expect(risk.ok).toBe(true)
    if (!risk.ok) return
    expect(risk.result.maxLoss).toBeCloseTo(150, 5)
    expect(risk.result.maxProfit).toBeNull()
    expect(risk.result.breakevens).toEqual([])
  })

  it('prices a long straddle: max loss = debit paid, breakevens on both sides, no max profit', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'P', 150), side: 'buy' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, 8, 1)
    expect(risk.ok).toBe(true)
    if (!risk.ok) return
    expect(risk.result.maxLoss).toBeCloseTo(800, 5)
    expect(risk.result.maxProfit).toBeNull()
    expect(risk.result.breakevens).toEqual([142, 158])
  })

  it('rejects a net price at or beyond the spread width for a vertical', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, 10, 1)
    expect(risk.ok).toBe(false)
    if (!risk.ok) expect(risk.reason).toMatch(/pricing is impossible/)
  })

  it('rejects a negative net price', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    const risk = computeRisk(classified.spread, -1, 1)
    expect(risk.ok).toBe(false)
  })

  it('rejects a non-positive or non-integer quantity', () => {
    const classified = classifySpread([
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ])
    expect(classified.ok).toBe(true)
    if (!classified.ok) return
    expect(computeRisk(classified.spread, 3, 0).ok).toBe(false)
    expect(computeRisk(classified.spread, 3, -1).ok).toBe(false)
    expect(computeRisk(classified.spread, 3, 1.5).ok).toBe(false)
  })
})

describe('evaluateSpread', () => {
  it('classifies and prices in one call on success', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ]
    const result = evaluateSpread(legs, 3, 1)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.spread.type).toBe('vertical_debit')
    expect(result.risk.maxLoss).toBeCloseTo(300, 5)
  })

  it('propagates a classification failure without attempting to price', () => {
    const legs: SpreadLegInput[] = [{ occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' }]
    const result = evaluateSpread(legs, 3, 1)
    expect(result.ok).toBe(false)
  })

  it('propagates a pricing failure for an otherwise-valid classification', () => {
    const legs: SpreadLegInput[] = [
      { occSymbol: occ('AAPL', FAR, 'C', 150), side: 'buy' },
      { occSymbol: occ('AAPL', FAR, 'C', 160), side: 'sell' },
    ]
    const result = evaluateSpread(legs, 999, 1)
    expect(result.ok).toBe(false)
  })
})
