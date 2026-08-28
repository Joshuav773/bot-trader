// Deterministic trade arithmetic for penny-stock-trader (2026-08-27), mirroring trade-math.ts's
// role for forex: every number that affects a trade decision or a closed-trade record comes from
// here, never from the model doing mental math. Simpler than trade-math.ts because equities need
// no pip-size conversion -- prices are already in dollars, so R:R and realized-R are computed
// directly off raw price differences.

export type Direction = 'LONG' | 'SHORT'

// Reward:risk ratio for a proposed entry/stop/target. Throws if the stop or target sits on the
// wrong side of entry for the given direction -- same guard as trade-math.ts's rr(), a
// geometrically-invalid setup has no meaningful R:R to report.
export function rr(entry: number, stop: number, target: number, direction: Direction): number {
  const risk = direction === 'LONG' ? entry - stop : stop - entry
  const reward = direction === 'LONG' ? target - entry : entry - target
  if (risk <= 0) {
    throw new Error(
      `Invalid stop for ${direction} entry ${entry}: stop ${stop} must be on the losing side of entry (computed risk ${risk}).`,
    )
  }
  if (reward <= 0) {
    throw new Error(
      `Invalid target for ${direction} entry ${entry}: target ${target} must be on the winning side of entry (computed reward ${reward}).`,
    )
  }
  return reward / risk
}

// Realized P&L per share and its R-multiple (realized reward / originally-risked amount) for a
// closed position -- the R-multiple is what this codebase's own backtest results are consistently
// reported in (e.g. "+0.219R"), so closed penny-stock trades are comparable on the same scale.
// `stop` here is the ORIGINAL stop the position was risked against, not a later trailing-stop
// level -- moving the stop after entry changes what got risked in practice, but the R-multiple on
// a closed trade should still answer "how did this do against what I actually signed up for".
export function realized(entry: number, stop: number, exit: number, direction: Direction): { dollars: number; r: number } {
  const dollars = direction === 'LONG' ? exit - entry : entry - exit
  const riskPerShare = Math.abs(entry - stop)
  const r = riskPerShare > 0 ? dollars / riskPerShare : NaN
  return { dollars: Math.round(dollars * 10000) / 10000, r: Math.round(r * 1000) / 1000 }
}
