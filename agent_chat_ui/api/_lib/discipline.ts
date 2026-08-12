// Session-discipline rules from agents/forex-trader/context/04_PSYCHOLOGY.md ("After 2
// consecutive losses: stop for the day") and SESSION_PLAYBOOK.md ("2 losses in any session =
// that session is DONE. Move to next." / "Maximum 2-3 trades per session"), made mechanical.
// These rules existed only as prose the model was expected to self-police; this module lets the
// gate integration enforce them the same way validate-setup.ts enforces R:R and zone rules.

export type TradingEnvironment = 'practice' | 'live'

export interface ClosedRecommendationLike {
  status: string
  outcome?: { pips: number; at: string }
  // Which OANDA account (OANDA_TRADING_ENV at the moment the recommendation was logged) this trade
  // belongs to. Added 2026-08-11 (audit finding, defect 2): before this field existed, the
  // discipline gate had no account awareness at all, so AUTO_PAPER_EXECUTE's unattended PRACTICE
  // fills silently consumed the same daily loss/trade quota meant to protect a human's LIVE
  // account -- a legitimate live setup could be refused with "3 trades today" purely because the
  // paper forward-tester already spent them. Optional because records logged before this field
  // existed have no value here -- see matchesTradingEnvironment below for how those are treated.
  environment?: TradingEnvironment
}

// Scoping predicate for defect 2. A record with a KNOWN environment matches only that same
// environment (a practice loss must never count toward live's lock, and vice versa -- that's the
// whole fix). A record with NO environment field (logged before 2026-08-11) matches EITHER
// environment queried against it, rather than neither: this exactly reproduces this codebase's
// PRE-FIX behavior for old data (every record counted against every gate check, comingled),
// instead of silently UNDER-counting real losses/trades for whichever scope they actually
// belonged to -- the wrong failure direction for a guard whose only job is to refuse trading, never
// to permit it (same "which direction is safe for a may-only-block guard" reasoning as the
// duplicate-position guard's fail-open comment in recommendations.ts, just pointed the opposite
// way because failing OPEN there means "don't block" while failing INCLUSIVE here means "still
// count it"). The seam is narrow in practice: every check in this module only ever looks at TODAY,
// so an untagged legacy record stops being relevant to any count after its first UTC day post-fix.
export function matchesTradingEnvironment(
  record: { environment?: TradingEnvironment },
  env: TradingEnvironment,
): boolean {
  return record.environment === undefined || record.environment === env
}

// "Per session" (SESSION_PLAYBOOK) vs "for the day" (04_PSYCHOLOGY) are two different scopes in
// the source docs — a session is a few-hour UTC window (see trading-sessions.ts), a day is the
// full 24h. This module counts at day granularity (00:00 UTC boundary) rather than per-session:
// day-level is a conservative SUPERSET of every session boundary (a session never spans two UTC
// days in this codebase's window definitions except Sydney's midnight wrap, which is the
// smallest/lowest-volume session), and 04_PSYCHOLOGY's own rule is explicitly day-scoped
// ("stop for the day", not "stop for the session"). Using the wider day boundary means a losing
// streak that happens to straddle a session boundary still trips the lock instead of silently
// resetting the count.
function isSameUtcDay(isoA: string, isoB: Date): boolean {
  const a = new Date(isoA)
  return (
    a.getUTCFullYear() === isoB.getUTCFullYear() &&
    a.getUTCMonth() === isoB.getUTCMonth() &&
    a.getUTCDate() === isoB.getUTCDate()
  )
}

// A "loss" is realized pips < 0; a flat/breakeven close (pips === 0, e.g. a manual close at
// entry) counts as a win here, not a loss — neither doc addresses breakeven exits, and counting
// them as losses would trip the 2-loss lock on a session that took zero actual drawdown, which
// contradicts the rule's intent (stop because of real losses compounding, not because of a
// disciplined scratch). Single definition, shared by every loss-counting check in this module —
// the post-loss cooldown below reuses this instead of re-deriving "what counts as a loss".
function isLoss(r: ClosedRecommendationLike): boolean {
  return r.status === 'closed' && !!r.outcome && r.outcome.pips < 0
}

export function sessionLossCount(
  closedRecommendations: ClosedRecommendationLike[],
  now: Date,
): { losses: number; wins: number; total: number } {
  const today = closedRecommendations.filter(
    (r) => r.status === 'closed' && r.outcome && isSameUtcDay(r.outcome.at, now),
  )
  const losses = today.filter(isLoss).length
  const wins = today.length - losses
  return { losses, wins, total: today.length }
}

// "Never re-enter within 2 minutes of a loss." (04_PSYCHOLOGY.md:20).
const POST_LOSS_COOLDOWN_MINUTES = 2

// TIMESTAMP CAVEAT: the only "when did this close" field on a recommendation record is
// outcome.at (recommendations.ts's close_recommendation), which is stamped from the SERVER clock
// at the moment close_recommendation is CALLED — not necessarily the real market timestamp the
// stop/target was actually hit at (no candle-level reconciliation happens at close time; that's
// evaluation.ts's job, after the fact, and its result isn't fed back into outcome.at). Checked:
// there is no other close-time field on TradeRecommendation — events[].at exists but is a free-
// form log, not guaranteed to have a close-specific entry at a fixed index. outcome.at is used
// as-is rather than reconstructed from evaluation data this module doesn't have access to. This
// is the conservative direction for a guard that may only ever REFUSE: if the user reports a
// loss late (away from the screen — exactly what 04_PSYCHOLOGY.md is guarding against), outcome.at
// lags the real loss, and a cooldown window measured from a LATER timestamp only ever extends
// further into the future than one measured from the true, earlier loss time — never shorter.
function mostRecentLossCloseTime(closedRecommendations: ClosedRecommendationLike[]): Date | null {
  const lossTimes = closedRecommendations.filter(isLoss).map((r) => new Date(r.outcome!.at).getTime())
  if (lossTimes.length === 0) return null
  return new Date(Math.max(...lossTimes))
}

// "Maximum 2-3 trades per session" (SESSION_PLAYBOOK, Option C schedule) is implemented as a
// 3-per-DAY cap, not 3-per-session: the doc's own numbers are already a range ("2-3"), the
// day-count here is the conservative superset used elsewhere in this module (see
// sessionLossCount), and a hard per-session counter would need session-boundary bookkeeping this
// module deliberately doesn't own (trading-sessions.ts's activeSessions() can report MULTIPLE
// concurrent sessions, e.g. london+ny+overlap, which has no single well-defined "trades this
// session" denominator). Ceiling of the documented range (3) is used since it's stated as the
// max, not the floor.
const MAX_LOSSES_PER_DAY = 2
const MAX_TRADES_PER_DAY = 3

export function disciplineGate(
  closedRecommendations: ClosedRecommendationLike[],
  now: Date,
  openToday = 0,
  // Optional (defect 2, 2026-08-11): when given, every check below is scoped to trades matching
  // this account via matchesTradingEnvironment BEFORE counting -- a practice-account loss/trade no
  // longer locks live, and vice versa. Omitting it preserves the exact pre-fix behavior (every
  // record counts, unscoped) so every existing call site/test above this comment keeps working
  // unchanged; recommendations.ts's real call site always passes it going forward.
  env?: TradingEnvironment,
): { locked: boolean; reason?: string } {
  const scoped = env === undefined ? closedRecommendations : closedRecommendations.filter((r) => matchesTradingEnvironment(r, env))
  const { losses, total } = sessionLossCount(scoped, now)

  if (losses >= MAX_LOSSES_PER_DAY) {
    return {
      locked: true,
      reason:
        `${losses} loss(es) today (04_PSYCHOLOGY: "After 2 consecutive losses: stop for the day"; ` +
        `SESSION_PLAYBOOK: "2 losses in any session = that session is DONE"). Stop trading for today.`,
    }
  }

  const tradesToday = total + openToday
  if (tradesToday >= MAX_TRADES_PER_DAY) {
    return {
      locked: true,
      reason:
        `${tradesToday} trade(s) today (${total} closed + ${openToday} open), at the ${MAX_TRADES_PER_DAY}-trade ` +
        `daily cap (SESSION_PLAYBOOK: "Maximum 2-3 trades per session"). Stop trading for today.`,
    }
  }

  // Post-loss cooldown (04_PSYCHOLOGY.md:20, "Never re-enter within 2 minutes of a loss").
  // Unscoped by day (unlike the two checks above) — a loss at 23:59 followed by a re-entry
  // attempt at 00:01 is exactly the impulsive re-entry this rule exists to stop, and the doc
  // gives no reason to reset the clock at a UTC day boundary. `elapsedMs < cooldownMs` (rather
  // than `0 <= elapsedMs < cooldownMs`) is deliberate: a `now` that reads earlier than the
  // recorded loss (clock skew, an out-of-order call) is not expected in normal operation, and a
  // guard that may only ever REFUSE should fail toward "still locked" in that case, not toward
  // silently ignoring it. Scoped the same as the two checks above (defect 2) -- a practice loss
  // must not start a live cooldown, and vice versa.
  const lastLossAt = mostRecentLossCloseTime(scoped)
  if (lastLossAt) {
    const cooldownMs = POST_LOSS_COOLDOWN_MINUTES * 60 * 1000
    const elapsedMs = now.getTime() - lastLossAt.getTime()
    if (elapsedMs < cooldownMs) {
      const remainingSec = Math.max(0, Math.ceil((cooldownMs - elapsedMs) / 1000))
      return {
        locked: true,
        reason:
          `Last loss closed ${Math.round(elapsedMs / 1000)}s ago, inside the ${POST_LOSS_COOLDOWN_MINUTES}-minute ` +
          `post-loss cooldown (04_PSYCHOLOGY: "Never re-enter within 2 minutes of a loss"). Wait ~${remainingSec}s.`,
      }
    }
  }

  return { locked: false }
}

// "Do not average into losing positions." (02_CONFLUENCE_STRATEGY.md:329).
//
// CONVENTION CHOICE: the doc's literal target is a LOSING position, but this module (and its
// caller, recommendations.ts) has no live P&L feed at gate time — a recommendation record only
// gets pips once it's closed, and an OPEN position's floating P&L isn't tracked anywhere the gate
// can see without a live price fetch. Enforced instead as "refuse a second entry on a pair with
// ANY open position, winning or losing" — a strict superset of the doc's rule (it can never be
// looser than the doc intends: every case the doc forbids is also caught here) and it mirrors
// auto-execute.ts's own one-position-per-pair rule (~line 116) for the paper auto-executor, which
// this extends to the manual/user-facing entry path that had no equivalent check.
export function hasOpenPositionOnPair(openInstruments: Set<string>, pair: string): boolean {
  return openInstruments.has(pair.toUpperCase())
}
