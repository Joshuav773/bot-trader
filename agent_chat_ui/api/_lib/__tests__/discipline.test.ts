import { describe, expect, it } from 'vitest'
import {
  disciplineGate,
  hasOpenPositionOnPair,
  matchesTradingEnvironment,
  sessionLossCount,
  type ClosedRecommendationLike,
} from '../discipline.js'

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

describe('disciplineGate — post-loss cooldown (04_PSYCHOLOGY: "Never re-enter within 2 minutes of a loss")', () => {
  it('refuses a new entry 30s after a loss (inside the 2-minute window)', () => {
    const recs = [closed(-10, '2026-07-16T11:59:30Z')] // 30s before TODAY_NOON
    const result = disciplineGate(recs, TODAY_NOON)
    expect(result.locked).toBe(true)
    expect(result.reason).toMatch(/post-loss cooldown/i)
  })

  it('allows a new entry at exactly the 2-minute boundary (elapsed === cooldown, strict inequality)', () => {
    // TODAY_NOON is exactly 120s after 11:58:00 -- the check is `elapsedMs < cooldownMs`, so an
    // elapsed time exactly equal to the cooldown is already outside the locked range.
    const recs = [closed(-10, '2026-07-16T11:58:00Z')]
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(false)
  })

  it('allows a new entry once the 2-minute window has fully elapsed', () => {
    const recs = [closed(-10, '2026-07-16T11:57:59Z')] // 121s before TODAY_NOON
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(false)
  })

  it('is not tripped by a win, however recent', () => {
    const recs = [closed(20, '2026-07-16T11:59:59Z')] // 1s before TODAY_NOON, but a win
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(false)
  })

  it('uses the MOST RECENT loss by timestamp, regardless of array order', () => {
    // Only ONE loss falls today (the day-loss/trade caps stay well under their limits), so if
    // this trips, it can only be the cooldown check -- and the older loss is listed FIRST in the
    // array to prove the max-timestamp logic isn't just picking off the first/last element.
    const recs = [
      closed(-3, '2026-07-15T08:00:00Z'), // yesterday, long past any cooldown
      closed(-5, '2026-07-16T11:59:50Z'), // 10s before TODAY_NOON -- this is the one that matters
    ]
    const result = disciplineGate(recs, TODAY_NOON)
    expect(result.locked).toBe(true)
    expect(result.reason).toMatch(/post-loss cooldown/i)
  })

  it('can straddle a UTC day boundary (unscoped by day, unlike the other two checks)', () => {
    // Loss at 23:59:30 on 07-15, "now" at 00:00:30 on 07-16 -- 60s elapsed, still inside cooldown,
    // despite being a different UTC day (which would reset sessionLossCount to 0).
    const recs = [closed(-10, '2026-07-15T23:59:30Z')]
    const now = new Date('2026-07-16T00:00:30Z')
    const result = disciplineGate(recs, now)
    expect(result.locked).toBe(true)
    expect(result.reason).toMatch(/post-loss cooldown/i)
  })
})

describe('hasOpenPositionOnPair (duplicate-position guard predicate)', () => {
  it('is true when the pair has an open trade', () => {
    expect(hasOpenPositionOnPair(new Set(['EUR_USD']), 'EUR_USD')).toBe(true)
  })

  it('is false when the pair has no open trade', () => {
    expect(hasOpenPositionOnPair(new Set(['GBP_USD']), 'EUR_USD')).toBe(false)
  })

  it('is false against an empty set', () => {
    expect(hasOpenPositionOnPair(new Set(), 'EUR_USD')).toBe(false)
  })

  it('is case-insensitive on the queried pair', () => {
    expect(hasOpenPositionOnPair(new Set(['EUR_USD']), 'eur_usd')).toBe(true)
  })
})

describe('matchesTradingEnvironment (defect 2, audit finding 2026-08-11: practice/live cross-contamination)', () => {
  it('matches when the record\'s environment equals the queried one', () => {
    expect(matchesTradingEnvironment({ environment: 'practice' }, 'practice')).toBe(true)
    expect(matchesTradingEnvironment({ environment: 'live' }, 'live')).toBe(true)
  })

  it('does not match a record tagged for the OTHER environment', () => {
    expect(matchesTradingEnvironment({ environment: 'practice' }, 'live')).toBe(false)
    expect(matchesTradingEnvironment({ environment: 'live' }, 'practice')).toBe(false)
  })

  it('matches EITHER queried environment for a legacy record with no environment field (pre-2026-08-11)', () => {
    expect(matchesTradingEnvironment({}, 'practice')).toBe(true)
    expect(matchesTradingEnvironment({}, 'live')).toBe(true)
  })
})

describe('disciplineGate — environment scoping (defect 2, audit finding 2026-08-11)', () => {
  // Same shape as `closed()` above, plus the new environment tag.
  function closedIn(pips: number, at: string, environment: 'practice' | 'live'): ClosedRecommendationLike {
    return { status: 'closed', outcome: { pips, at }, environment }
  }

  it('a PRACTICE loss streak locks practice but does not touch a clean LIVE quota', () => {
    const recs = [
      closedIn(-10, '2026-07-16T08:00:00Z', 'practice'),
      closedIn(-8, '2026-07-16T09:00:00Z', 'practice'),
    ]
    expect(disciplineGate(recs, TODAY_NOON, 0, 'practice').locked).toBe(true)
    expect(disciplineGate(recs, TODAY_NOON, 0, 'live').locked).toBe(false)
  })

  it('symmetric: a LIVE loss streak locks live but does not touch a clean PRACTICE quota', () => {
    const recs = [
      closedIn(-10, '2026-07-16T08:00:00Z', 'live'),
      closedIn(-8, '2026-07-16T09:00:00Z', 'live'),
    ]
    expect(disciplineGate(recs, TODAY_NOON, 0, 'live').locked).toBe(true)
    expect(disciplineGate(recs, TODAY_NOON, 0, 'practice').locked).toBe(false)
  })

  it('the 3-trade daily cap is scoped the same way — practice fills do not spend live\'s quota', () => {
    // 3 practice trades today hits the cap for practice, but live (0 of its own trades, openToday
    // counted separately per-account by the caller) stays unlocked.
    const recs = [
      closedIn(5, '2026-07-16T06:00:00Z', 'practice'),
      closedIn(5, '2026-07-16T07:00:00Z', 'practice'),
      closedIn(5, '2026-07-16T08:00:00Z', 'practice'),
    ]
    expect(disciplineGate(recs, TODAY_NOON, 0, 'practice').locked).toBe(true)
    expect(disciplineGate(recs, TODAY_NOON, 0, 'live').locked).toBe(false)
  })

  it('the post-loss cooldown is scoped too — a practice loss does not start a live cooldown', () => {
    const recs = [closedIn(-10, '2026-07-16T11:59:30Z', 'practice')] // 30s before TODAY_NOON
    expect(disciplineGate(recs, TODAY_NOON, 0, 'practice').locked).toBe(true)
    expect(disciplineGate(recs, TODAY_NOON, 0, 'live').locked).toBe(false)
  })

  it('omitting env preserves the exact pre-fix comingled behavior (backward compatible)', () => {
    const recs = [closedIn(-10, '2026-07-16T08:00:00Z', 'practice'), closedIn(-8, '2026-07-16T09:00:00Z', 'live')]
    // Neither account has 2 losses of its own, but unscoped (no env passed) they comingle to 2.
    expect(disciplineGate(recs, TODAY_NOON).locked).toBe(true)
    expect(disciplineGate(recs, TODAY_NOON, 0, 'practice').locked).toBe(false)
    expect(disciplineGate(recs, TODAY_NOON, 0, 'live').locked).toBe(false)
  })

  it('a legacy record with no environment field counts toward BOTH scopes, not neither', () => {
    // Pre-2026-08-11 records have no `environment` at all -- closed() (no tag) mirrors that shape.
    const recs = [closed(-10, '2026-07-16T08:00:00Z'), closed(-8, '2026-07-16T09:00:00Z')]
    expect(disciplineGate(recs, TODAY_NOON, 0, 'practice').locked).toBe(true)
    expect(disciplineGate(recs, TODAY_NOON, 0, 'live').locked).toBe(true)
  })
})
