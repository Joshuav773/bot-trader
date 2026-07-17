// Session-discipline rules from agents/forex-trader/context/04_PSYCHOLOGY.md ("After 2
// consecutive losses: stop for the day") and SESSION_PLAYBOOK.md ("2 losses in any session =
// that session is DONE. Move to next." / "Maximum 2-3 trades per session"), made mechanical.
// These rules existed only as prose the model was expected to self-police; this module lets the
// gate integration enforce them the same way validate-setup.ts enforces R:R and zone rules.

export interface ClosedRecommendationLike {
  status: string
  outcome?: { pips: number; at: string }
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
// disciplined scratch).
export function sessionLossCount(
  closedRecommendations: ClosedRecommendationLike[],
  now: Date,
): { losses: number; wins: number; total: number } {
  const today = closedRecommendations.filter(
    (r) => r.status === 'closed' && r.outcome && isSameUtcDay(r.outcome.at, now),
  )
  const losses = today.filter((r) => r.outcome!.pips < 0).length
  const wins = today.filter((r) => r.outcome!.pips >= 0).length
  return { losses, wins, total: today.length }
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
): { locked: boolean; reason?: string } {
  const { losses, total } = sessionLossCount(closedRecommendations, now)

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

  return { locked: false }
}
