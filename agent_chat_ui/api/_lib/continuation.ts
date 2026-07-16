// Break + retest continuation detector — pure functions, no I/O.
//
// The scanner in ./confluence.ts only trades pullback reversals at a demand/supply zone. The
// strategy docs also describe a second, independent entry type it doesn't catch: a level breaks,
// price retests the broken level from the new side, and a confirmation candle fires in the break
// direction. See agents/forex-trader/context/01_FUNDAMENTALS.md §3 ("Level must touch both sides
// … to be valid" — once broken, the level flips and becomes the opposite kind of level) and §5
// ("A break of a trendline = look for a retest of the broken line from the other side → entry" /
// "Confirm with a … 'sexy candle' … at the retest"), and
// agents/forex-trader/context/02_CONFLUENCE_STRATEGY.md §7 ("Retest confirmed — price touched the
// level, pulled back, came back to retest" / "No retest = no entry. Always wait for the retest.").
//
// Real validation case (2026-07-15 GBP/JPY, verified on the H1 tape): H4 swing high 218.015 was
// broken by an H1 candle closing at 218.03 (13:00 UTC) — a clean close-through, not a wick poke.
// The very next H1 candle dipped to 217.959 (a retest of the broken level from above) and closed
// at 218.54 — a strong bullish engulfing continuation candle. Price then ran to 219.615, ~160
// pips from the level. This module's synthetic fixtures reconstruct that exact shape (see
// __tests__/continuation.test.ts) and the detector must catch it.
//
// Note: OhlcCandle (unlike oanda.ts's Candle) carries no `complete` flag. This module trusts its
// caller to pass only fully-closed candles, oldest-first — it does no candle-completion filtering
// of its own. "Completed H1 candle" throughout the rules below means "an element of h1Candles".

import { pipSize, type Direction } from './trade-math.js'
import { findSwingHighs, findSwingLows, type OhlcCandle, type SwingPoint } from './swings.js'

export interface BreakRetestSetup {
  direction: Direction
  level: number
  levelTime: string
  breakCandleTime: string
  retestCandleTime: string
  entry: number
  stop: number
  targets: number[]
  confirmation: { type: string; pass: boolean }
}

// Rule 5 (FRESHNESS): the retest/confirmation candle must be one of the last 3 elements of
// h1Candles — this is a live-entry signal, not a history report of a break that already ran.
const FRESHNESS_WINDOW = 3

// Rule 6, stop buffer: same 5-pip convention as confluence.ts's STOP_BUFFER_PIPS.
const STOP_BUFFER_PIPS = 5

// ── Rule 1: LEVEL ────────────────────────────────────────────────────────
//
// The most recent confirmed H4 fractal swing high (LONG — a level price broke UP through) or
// swing low (SHORT — a level price broke DOWN through). Reuses findSwingHighs/findSwingLows from
// ./swings.js rather than reimplementing fractal detection (same rule the swing-origin zone logic
// follows).
export function findBreakLevel(h4Candles: OhlcCandle[], direction: Direction): SwingPoint | undefined {
  const swings = direction === 'LONG' ? findSwingHighs(h4Candles) : findSwingLows(h4Candles)
  if (swings.length === 0) return undefined
  return swings[swings.length - 1]
}

// ── Rule 2: BREAK ────────────────────────────────────────────────────────
//
// A completed H1 candle whose CLOSE clears the level — "half-closes do NOT count" (01_FUNDAMENTALS
// §3/§5): a wick poking through without the close following is not a break. Only candles at or
// after the level's own H4 candle are eligible; when either timestamp isn't a parseable date (e.g.
// synthetic test fixtures using bare labels like "t0"), the time filter is skipped rather than
// silently excluding everything.
export function findBreakCandle(
  h1Candles: OhlcCandle[],
  level: number,
  levelTime: string,
  direction: Direction,
): { index: number; candle: OhlcCandle } | undefined {
  const levelMs = Date.parse(levelTime)
  const timeFilterActive = Number.isFinite(levelMs)
  for (let i = 0; i < h1Candles.length; i++) {
    const candle = h1Candles[i]
    if (timeFilterActive) {
      const candleMs = Date.parse(candle.time)
      if (Number.isFinite(candleMs) && candleMs <= levelMs) continue
    }
    if (direction === 'LONG' && candle.close > level) return { index: i, candle }
    if (direction === 'SHORT' && candle.close < level) return { index: i, candle }
  }
  return undefined
}

// ── Rule 3: RETEST ───────────────────────────────────────────────────────
//
// Scanning forward from the break candle, the first completed H1 candle whose LOW (LONG) / HIGH
// (SHORT) comes back within tolerance of the level is the retest. Tolerance is
// max(10 pips, 15% of the break candle's range) — generous enough for a real pullback wick (the
// 2026-07-15 case: level 218.015, retest low 217.959, a 0.056 gap comfortably inside the 10-pip
// (0.10) JPY-pair floor) without accepting a retest from clear across the chart.
//
// A completed CLOSE back on the wrong side of the level before any qualifying low/high is a failed
// break (the level didn't hold as support/resistance after flipping) — return undefined, same as
// finding no retest at all: both are "no entry" per 02_CONFLUENCE_STRATEGY §7 ("No retest = no
// entry. Always wait for the retest.").
export function findRetest(
  h1Candles: OhlcCandle[],
  breakIndex: number,
  breakCandle: OhlcCandle,
  level: number,
  direction: Direction,
  pair: string,
): { index: number; candle: OhlcCandle } | undefined {
  const breakRange = breakCandle.high - breakCandle.low
  const tolerance = Math.max(10 * pipSize(pair), 0.15 * breakRange)
  for (let i = breakIndex + 1; i < h1Candles.length; i++) {
    const candle = h1Candles[i]
    if (direction === 'LONG') {
      if (candle.close < level) return undefined // failed break: closed back below the flipped level
      if (Math.abs(candle.low - level) <= tolerance) return { index: i, candle }
    } else {
      if (candle.close > level) return undefined // failed break: closed back above the flipped level
      if (Math.abs(candle.high - level) <= tolerance) return { index: i, candle }
    }
  }
  return undefined // ran the whole series with no pullback -- no retest, no entry
}

// ── Rule 4: CONFIRMATION ─────────────────────────────────────────────────
//
// Close above its open AND above the level (LONG; mirrored for SHORT), plus either a lower wick
// >= body (a rejection/hammer shape) OR a body that engulfs the prior candle's body (a strong
// continuation shape — this is the form the 2026-07-15 GBP/JPY retest candle itself matched: it
// closed 218.54 against an open near the break candle's close, engulfing the break candle's small
// body while barely showing a lower wick at all).
export function checkConfirmation(
  candle: OhlcCandle,
  priorCandle: OhlcCandle,
  level: number,
  direction: Direction,
): { type: string; pass: boolean } {
  const body = Math.abs(candle.close - candle.open)
  const bodyLo = Math.min(candle.open, candle.close)
  const bodyHi = Math.max(candle.open, candle.close)
  const priorBodyLo = Math.min(priorCandle.open, priorCandle.close)
  const priorBodyHi = Math.max(priorCandle.open, priorCandle.close)
  const engulfs = bodyLo <= priorBodyLo && bodyHi >= priorBodyHi

  if (direction === 'LONG') {
    if (!(candle.close > candle.open && candle.close > level)) return { type: 'none', pass: false }
    const lowerWick = bodyLo - candle.low
    if (lowerWick >= body) return { type: 'lower-wick', pass: true }
    if (engulfs) return { type: 'engulfing', pass: true }
    return { type: 'none', pass: false }
  }

  if (!(candle.close < candle.open && candle.close < level)) return { type: 'none', pass: false }
  const upperWick = candle.high - bodyHi
  if (upperWick >= body) return { type: 'upper-wick', pass: true }
  if (engulfs) return { type: 'engulfing', pass: true }
  return { type: 'none', pass: false }
}

// Tries the retest candle itself first (checked against the candle before it), then the candle
// immediately after the retest (checked against the retest candle) — rule 4 allows either to be
// the confirmation bar.
export function findConfirmation(
  h1Candles: OhlcCandle[],
  retestIndex: number,
  level: number,
  direction: Direction,
): { index: number; candle: OhlcCandle; confirmation: { type: string; pass: boolean } } | undefined {
  const retestCandle = h1Candles[retestIndex]
  const beforeRetest = h1Candles[retestIndex - 1]
  if (beforeRetest) {
    const confirmation = checkConfirmation(retestCandle, beforeRetest, level, direction)
    if (confirmation.pass) return { index: retestIndex, candle: retestCandle, confirmation }
  }
  const afterRetest = h1Candles[retestIndex + 1]
  if (afterRetest) {
    const confirmation = checkConfirmation(afterRetest, retestCandle, level, direction)
    if (confirmation.pass) return { index: retestIndex + 1, candle: afterRetest, confirmation }
  }
  return undefined
}

// ── Rule 6: OUTPUT LEVELS ────────────────────────────────────────────────
//
// Targets are a measured-move projection of the leg that broke the level: the same distance
// (level minus the most recent H4 swing low, for LONG) projected forward from the level, then
// 1.5x that same distance for T2. Mirrored for SHORT using the most recent H4 swing high.
export function computeTargets(h4Candles: OhlcCandle[], level: number, direction: Direction): number[] | undefined {
  if (direction === 'LONG') {
    const lows = findSwingLows(h4Candles)
    if (lows.length === 0) return undefined
    const legDistance = level - lows[lows.length - 1].price
    if (legDistance <= 0) return undefined
    return [level + legDistance, level + 1.5 * legDistance]
  }
  const highs = findSwingHighs(h4Candles)
  if (highs.length === 0) return undefined
  const legDistance = highs[highs.length - 1].price - level
  if (legDistance <= 0) return undefined
  return [level - legDistance, level - 1.5 * legDistance]
}

// Stop sits beyond whichever is further out — the retest candle's own extreme or the level itself
// — plus a small buffer, same 5-pip convention confluence.ts uses for its zone-edge stop.
export function computeStop(retestCandle: OhlcCandle, level: number, direction: Direction, pair: string): number {
  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  if (direction === 'LONG') return Math.min(retestCandle.low, level) - buffer
  return Math.max(retestCandle.high, level) + buffer
}

// ── Orchestration ────────────────────────────────────────────────────────

// Runs the full break -> retest -> confirmation -> freshness -> targets pipeline for one
// direction. Exported (not just used internally by findBreakRetest) so a caller/test can pin down
// which direction produced a given result without re-deriving it from the combined output.
export function findBreakRetestForDirection(
  pair: string,
  h4Candles: OhlcCandle[],
  h1Candles: OhlcCandle[],
  direction: Direction,
): BreakRetestSetup | undefined {
  const level = findBreakLevel(h4Candles, direction)
  if (!level) return undefined

  const brk = findBreakCandle(h1Candles, level.price, level.time, direction)
  if (!brk) return undefined

  const retest = findRetest(h1Candles, brk.index, brk.candle, level.price, direction, pair)
  if (!retest) return undefined

  const confirmed = findConfirmation(h1Candles, retest.index, level.price, direction)
  if (!confirmed) return undefined

  // Rule 5: FRESHNESS. Only look at the tail of the series -- an old break/retest that already
  // ran is a history report, not a live-entry signal.
  const freshCutoff = h1Candles.length - FRESHNESS_WINDOW
  if (confirmed.index < freshCutoff) return undefined

  const targets = computeTargets(h4Candles, level.price, direction)
  if (!targets) return undefined

  const stop = computeStop(retest.candle, level.price, direction, pair)
  const entry = confirmed.candle.close

  // Geometry guard, mirroring trade-math.ts's rr() -- a stop/target on the wrong side of entry is
  // not a soft warning, it's a setup that shouldn't be reported at all.
  if (direction === 'LONG' && !(stop < entry && targets.every((t) => t > entry))) return undefined
  if (direction === 'SHORT' && !(stop > entry && targets.every((t) => t < entry))) return undefined

  return {
    direction,
    level: level.price,
    levelTime: level.time,
    breakCandleTime: brk.candle.time,
    retestCandleTime: retest.candle.time,
    entry,
    stop,
    targets,
    confirmation: confirmed.confirmation,
  }
}

// Public entry point. Tries both directions; in the (unusual) case both produce a valid setup off
// the same candle set, LONG wins the tie -- one real setup at a time is what gets acted on, and an
// arbitrary-but-deterministic choice beats a silent pick.
export function findBreakRetest(
  pair: string,
  h4Candles: OhlcCandle[],
  h1Candles: OhlcCandle[],
): BreakRetestSetup | undefined {
  const long = findBreakRetestForDirection(pair, h4Candles, h1Candles, 'LONG')
  if (long) return long
  return findBreakRetestForDirection(pair, h4Candles, h1Candles, 'SHORT')
}
