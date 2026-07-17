import { describe, expect, it } from 'vitest'
import { disciplineGate, sessionLossCount, type ClosedRecommendationLike } from '../discipline.js'

const TODAY_NOON = new Date('2026-07-16T12:00:00Z')

function closed(pips: number, at: string): ClosedRecommendationLike {
  return { status: 'closed', outcome: { pips, at } }
}

describe('sessionLossCount — day-boundary behavior (00:00 UTC)', () => {
  it('counts a loss earlier today', () => {
    const recs = [closed(-10, '2026-07-16T08:00:00Z')]
    expect(sessionLossCount(recs, TODAY_NOON)).toEqual({ losses: 1, wins: 0, total: 1 })
  })

  it('does NOT count a loss at 23:59 UTC yesterday', () => {
    const recs = [closed(-10, '2026-07-15T23:59:00Z')]
    expect(sessionLossCount(recs, TODAY_NOON)).toEqual({ losses: 0, wins: 0, total: 0 })
  })

  it('counts a loss at exactly 00:00:00 UTC today', () => {
    const recs = [closed(-10, '2026-07-16T00:00:00Z')]
    expect(sessionLossCount(recs, TODAY_NOON)).toEqual({ losses: 1, wins: 0, total: 1 })
  })

  it('ignores open (non-closed) recommendations', () => {
    const recs: ClosedRecommendationLike[] = [{ status: 'triggered' }]
    expect(sessionLossCount(recs, TODAY_NOON)).toEqual({ losses: 0, wins: 0, total: 0 })
  })

  it('ignores closed recommendations with no outcome recorded', () => {
    const recs: ClosedRecommendationLike[] = [{ status: 'closed' }]
    expect(sessionLossCount(recs, TODAY_NOON)).toEqual({ losses: 0, wins: 0, total: 0 })
  })

  it('treats a breakeven close (pips === 0) as a win, not a loss', () => {
    const recs = [closed(0, '2026-07-16T09:00:00Z')]
    expect(sessionLossCount(recs, TODAY_NOON)).toEqual({ losses: 0, wins: 1, total: 1 })
  })

  it('counts wins and losses together correctly', () => {
    const recs = [
      closed(-15, '2026-07-16T07:00:00Z'),
      closed(20, '2026-07-16T08:00:00Z'),
      closed(-5, '2026-07-15T23:00:00Z'), // yesterday, excluded
    ]
    expect(sessionLossCount(recs, TODAY_NOON)).toEqual({ losses: 1, wins: 1, total: 2 })
  })
})

describe('disciplineGate — lock at exactly 2 losses (04_PSYCHOLOGY: "After 2 consecutive losses: stop for the day")', () => {
  it('is unlocked at 1 loss', () => {
    const recs = [closed(-10, '2026-07-16T08:00:00Z')]
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(false)
  })

  it('locks at exactly 2 losses today', () => {
    const recs = [closed(-10, '2026-07-16T08:00:00Z'), closed(-8, '2026-07-16T09:00:00Z')]
    const result = disciplineGate(recs, TODAY_NOON)
    expect(result.locked).toBe(true)
    expect(result.reason).toMatch(/stop for the day/i)
  })

  it('stays locked at 3+ losses', () => {
    const recs = [
      closed(-10, '2026-07-16T06:00:00Z'),
      closed(-8, '2026-07-16T07:00:00Z'),
      closed(-6, '2026-07-16T08:00:00Z'),
    ]
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(true)
  })

  it('does not count yesterday\'s losses toward today\'s lock', () => {
    const recs = [closed(-10, '2026-07-15T20:00:00Z'), closed(-8, '2026-07-15T23:59:00Z')]
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(false)
  })
})

describe('disciplineGate — 3-trade daily cap (SESSION_PLAYBOOK: "Maximum 2-3 trades per session")', () => {
  it('is unlocked at 2 closed trades and 0 open, no losses', () => {
    const recs = [closed(20, '2026-07-16T06:00:00Z'), closed(15, '2026-07-16T07:00:00Z')]
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(false)
  })

  it('locks at exactly 3 closed trades today (all wins, so the loss rule alone would not lock)', () => {
    const recs = [
      closed(5, '2026-07-16T06:00:00Z'),
      closed(5, '2026-07-16T07:00:00Z'),
      closed(5, '2026-07-16T08:00:00Z'),
    ]
    const result = disciplineGate(recs, TODAY_NOON)
    expect(result.locked).toBe(true)
    expect(result.reason).toMatch(/maximum 2-3 trades per session/i)
  })

  it('counts open trades toward the 3-trade cap via the openToday parameter', () => {
    const recs = [closed(5, '2026-07-16T06:00:00Z'), closed(5, '2026-07-16T07:00:00Z')]
    expect(disciplineGate(recs, TODAY_NOON, 0).locked).toBe(false)
    expect(disciplineGate(recs, TODAY_NOON, 1).locked).toBe(true)
  })

  it('defaults openToday to 0 when omitted', () => {
    const recs = [closed(5, '2026-07-16T06:00:00Z'), closed(5, '2026-07-16T07:00:00Z')]
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(false)
  })

  it('is unlocked below the cap with only open trades and no closed history', () => {
    expect(disciplineGate([], TODAY_NOON, 2).locked).toBe(false)
  })

  it('locks when open trades alone reach the cap', () => {
    expect(disciplineGate([], TODAY_NOON, 3).locked).toBe(true)
  })
})
