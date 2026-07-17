// Deterministic trade arithmetic — pip sizing, pip distance, and risk:reward. Every number that
// affects a trading decision or a journal entry must come from here, not from the model doing
// mental math. This is the fix for the 2026-07-10 GBP/USD incident: a hand-typed "R:R to T1: 1:1.1
// (acceptable given zone quality)" shipped past a strategy rule requiring >= 1:2. See
// docs/forex-reliability-plan.md for the full forensics.

export type Direction = 'LONG' | 'SHORT'

// Gold-pip convention: 1 pip = $0.10 move on XAU_USD (i.e. $412.30 -> $412.40 is 1 pip). This
// matches the plan's spec; some venues instead use $1.00 or $0.01 per pip for gold — if OANDA's
// own pip convention for XAU_USD is ever confirmed to differ, update this single constant.
const XAU_PIP_SIZE = 0.1
const JPY_PIP_SIZE = 0.01
const DEFAULT_PIP_SIZE = 0.0001

export function pipSize(instrument: string): number {
  const code = instrument.toUpperCase()
  if (code === 'XAU_USD') return XAU_PIP_SIZE
  const quote = code.split('_')[1]
  if (quote === 'JPY') return JPY_PIP_SIZE
  return DEFAULT_PIP_SIZE
}

// Signed pip distance from `from` to `to`, rounded to 0.1. Direction-agnostic: a LONG's realized
// pips are pips(instrument, entry, exit); a SHORT's are pips(instrument, exit, entry) (price
// falling is the win, so the arguments flip). Callers apply that, not this function.
export function pips(instrument: string, from: number, to: number): number {
  const size = pipSize(instrument)
  const raw = (to - from) / size
  return Math.round(raw * 10) / 10
}

// Reward:risk ratio for a proposed entry/stop/target. Throws if the stop or target sits on the
// wrong side of entry for the given direction — a guard, not a soft warning, because a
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

export function spreadPips(instrument: string, bid: number, ask: number): number {
  return pips(instrument, bid, ask)
}

// Typical round-trip spread cost, in pips, per pair -- a modeling ASSUMPTION (retail/ECN ballpark
// figures), not live bid/ask. Lives here (the leaf module) so both the backtest engine and the
// live entry gates share ONE cost model without an import cycle (backtest.ts -> confluence.ts ->
// validate-setup.ts; the gates could never import backtest.ts back). Added 2026-07-17 after the
// cost-corrected shootout showed spread-free measurement had overstated every entry type -- most
// starkly AUD_JPY BOS: 64.3% win rate yet NEGATIVE net expectancy, its small per-trade ranges
// eaten by the 3-pip spread the old math pretended didn't exist. XAU_USD's value is in the same
// 0.1-pipSize units used for gold everywhere else (3 "pips" = $0.30).
const TYPICAL_SPREAD_PIPS: Record<string, number> = {
  EUR_USD: 1.0,
  GBP_USD: 1.5,
  USD_JPY: 1.0,
  GBP_JPY: 2.5,
  EUR_JPY: 2.0,
  USD_CHF: 2.0,
  USD_CAD: 2.0,
  AUD_USD: 1.5,
  AUD_JPY: 3.0,
  NZD_USD: 2.0,
  XAU_USD: 3.0,
}
const DEFAULT_SPREAD_PIPS = 2.0 // conservative fallback for any pair not in the table above

export function typicalSpreadPips(pair: string): number {
  return TYPICAL_SPREAD_PIPS[pair.toUpperCase()] ?? DEFAULT_SPREAD_PIPS
}
