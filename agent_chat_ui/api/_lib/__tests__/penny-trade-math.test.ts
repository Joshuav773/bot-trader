import { describe, expect, it } from 'vitest'
import { realized, rr } from '../penny-trade-math.js'

describe('rr', () => {
  it('computes a clean 1:2 LONG', () => {
    expect(rr(5, 4.5, 6, 'LONG')).toBeCloseTo(2, 5)
  })

  it('computes a clean 1:2 SHORT', () => {
    expect(rr(5, 5.5, 4, 'SHORT')).toBeCloseTo(2, 5)
  })

  it('throws on a LONG stop above entry (invalid geometry)', () => {
    expect(() => rr(5, 5.5, 6, 'LONG')).toThrow(/losing side/)
  })

  it('throws on a LONG target below entry (invalid geometry)', () => {
    expect(() => rr(5, 4.5, 4.8, 'LONG')).toThrow(/winning side/)
  })

  it('throws on a SHORT stop below entry', () => {
    expect(() => rr(5, 4.5, 4, 'SHORT')).toThrow(/losing side/)
  })
})

describe('realized', () => {
  it('computes a positive R on a winning LONG closed at target', () => {
    // entry 5, stop 4.5 (risk $0.50/share), closed at 6 (reward $1.00/share) -> +2R
    const result = realized(5, 4.5, 6, 'LONG')
    expect(result.dollars).toBeCloseTo(1, 5)
    expect(result.r).toBeCloseTo(2, 5)
  })

  it('computes a negative R on a LONG closed below entry', () => {
    const result = realized(5, 4.5, 4.5, 'LONG')
    expect(result.dollars).toBeCloseTo(-0.5, 5)
    expect(result.r).toBeCloseTo(-1, 5)
  })

  it('computes a positive R on a winning SHORT', () => {
    const result = realized(5, 5.5, 4, 'SHORT')
    expect(result.dollars).toBeCloseTo(1, 5)
    expect(result.r).toBeCloseTo(2, 5)
  })

  it('uses the ORIGINAL stop distance as the risk unit, not a later trailing-stop level', () => {
    // A trade risked $0.50/share at entry; even if the stop was later moved to breakeven, the
    // R-multiple on close should still be computed against the ORIGINAL risk, per this function's
    // contract (the caller is responsible for passing the original stop, not a moved one).
    const result = realized(5, 4.5, 5.25, 'LONG')
    expect(result.r).toBeCloseTo(0.5, 5)
  })
})
