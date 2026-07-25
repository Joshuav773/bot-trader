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
// SAME-TIMEFRAME BREAK RULE (added 2026-07-17): the original version confirmed a break of an
// H4-derived level with a SINGLE H1 close — a direct violation of a rule stated explicitly in the
// scraped source material (context/fundamentals-spanish-english/market-structure-20.md): "A
// structure break requires two candles closing beyond the level... both candles must be on the
// SAME TIMEFRAME as the structure being analyzed... If your structure is drawn on H4, the break
// must be confirmed on H4 — an M30 close does not count." bos.ts already got this right (its
// break check is H4-only); this module didn't. Root-cause candidate for the 2026-07-17 EUR/USD
// break-retest that gate-PASSed, was entered, and reversed within the hour: the "break" was an H1
// close through an H4 level, never confirmed as a genuine H4-timeframe structural fact. Fixed
// here: the BREAK (rule 2) now requires two consecutive completed H4 closes beyond the level,
// matching bos.ts's detectBos exactly. The RETEST and CONFIRMATION (rules 3-4) still drop to H1
// for entry-timing precision — that multi-timeframe split is NOT a violation of the same-timeframe
// rule (which only governs how the structural break itself is confirmed); it's the doc's own
// prescribed cascade (02_CONFLUENCE_STRATEGY.md §11: "Daily/H4 → identify... H1 → confirm...").
//
// Real validation case (2026-07-15 GBP/JPY, re-verified on the H4+H1 tape under the new rule):
// H4 swing high 218.015 was broken by TWO consecutive H4 closes above it, then an H1 candle
// retested down to 217.959 and closed at 218.54 — a strong bullish engulfing continuation candle.
// This module's synthetic fixtures reconstruct that shape with real, cross-referenced H4/H1
// timestamps (see __tests__/continuation.test.ts) and the detector must catch it.
//
// Note: OhlcCandle (unlike oanda.ts's Candle) carries no `complete` flag. This module trusts its
// caller to pass only fully-closed candles, oldest-first — it does no candle-completion filtering
// of its own. "Completed candle" throughout the rules below means "an element of the relevant
// candles array" (h4Candles for the break, h1Candles for the retest/confirmation).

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

// Rule 5 (FRESHNESS): the retest/confirmation candle must be one of the last FRESHNESS_WINDOW
// elements of h1Candles — this is a live-entry signal, not a history report of a break that
// already ran.
const FRESHNESS_WINDOW = 3

// REAL-TIME FRESHNESS BOUND (2026-07-24) — ported from bos.ts's ENTRY_FRESHNESS_HOURS. The
// array-index freshness check (rule 5) is silently defeated by a weekend close exactly as bos.ts's
// bar-count check was (root-caused there on 2026-07-20): candles don't print while the market is
// shut, so a Friday-afternoon confirmation can still occupy one of the last FRESHNESS_WINDOW array
// positions on Monday despite being ~63 real hours old. bos.ts got a real-elapsed-time bound;
// continuation.ts was never brought along until this was found. The bound is FRESHNESS_WINDOW
// bar-intervals of real time — a no-op mid-week (when array position and real time agree), binding
// only across a gap. Skipped when timestamps don't parse (synthetic test fixtures using bare
// labels), matching bos.ts's Number.isFinite convention.
function confirmationTooStale(candles: OhlcCandle[], confirmedTime: string): boolean {
  const lastMs = Date.parse(candles[candles.length - 1].time)
  const confMs = Date.parse(confirmedTime)
  if (!Number.isFinite(lastMs) || !Number.isFinite(confMs)) return false
  // Bar interval = the smallest positive gap between consecutive candles — the true timeframe
  // spacing, unaffected by the very weekend gaps this guards against (a gap is a LARGE diff, never
  // the minimum).
  let intervalMs = Infinity
  for (let i = 1; i < candles.length; i++) {
    const a = Date.parse(candles[i - 1].time)
    const b = Date.parse(candles[i].time)
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const d = b - a
      if (d > 0 && d < intervalMs) intervalMs = d
    }
  }
  if (!Number.isFinite(intervalMs)) return false
  return lastMs - confMs > FRESHNESS_WINDOW * intervalMs
}

// Rule 6, stop buffer: same 5-pip convention as confluence.ts's STOP_BUFFER_PIPS.
const STOP_BUFFER_PIPS = 5

// Rule 2 staleness: an H4-confirmed break more than this many completed H4 candles old is a
// history report, not a live setup to still be watching for a retest of. Same bound and rationale
// as bos.ts's BREAK_STALENESS_H4_CANDLES (30 H4 candles ~ 5 trading days).
const BREAK_STALENESS_H4_CANDLES = 30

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

// ── Rule 2: BREAK (same-timeframe, 2026-07-17) ───────────────────────────
//
// TWO consecutive completed H4 candles whose CLOSES both clear the level — "half-closes do NOT
// count" (01_FUNDAMENTALS §3/§5) AND the same-timeframe rule (see file header): a level found on
// H4 must be broken on H4, matching bos.ts's detectBos exactly. A single close, or two closes on
// the wrong timeframe, is not a break. Only pairs starting at or after the level's own H4 candle
// are eligible; when either timestamp isn't a parseable date (e.g. synthetic test fixtures using
// bare labels like "t0"), the time filter is skipped rather than silently excluding everything.
// Reports the SECOND confirming candle as the break candle (the moment the break became real).
export function findBreakCandle(
  h4Candles: OhlcCandle[],
  level: number,
  levelTime: string,
  direction: Direction,
): { index: number; candle: OhlcCandle } | undefined {
  const levelMs = Date.parse(levelTime)
  const timeFilterActive = Number.isFinite(levelMs)
  for (let i = 0; i < h4Candles.length - 1; i++) {
    const c1 = h4Candles[i]
    const c2 = h4Candles[i + 1]
    if (timeFilterActive) {
      const c1Ms = Date.parse(c1.time)
      if (Number.isFinite(c1Ms) && c1Ms <= levelMs) continue
    }
    const bothBeyond =
      direction === 'LONG' ? c1.close > level && c2.close > level : c1.close < level && c2.close < level
    if (bothBeyond) return { index: i + 1, candle: c2 }
  }
  return undefined
}

// ── Rule 3: RETEST ───────────────────────────────────────────────────────
//
// Scanning forward from the H4 break candle's own timestamp (the break is now an H4 fact — see
// rule 2 — but the retest is read at H1 for entry-timing precision, matching the doc's own
// Daily/H4 → H1 → 15M cascade, not a violation of the same-timeframe rule which only governs the
// break itself), the first completed H1 candle whose LOW (LONG) / HIGH (SHORT) comes back within
// tolerance of the level is the retest. Tolerance is max(10 pips, 15% of the break candle's range)
// — generous enough for a real pullback wick (the 2026-07-15 case: level 218.015, retest low
// 217.959, a 0.056 gap comfortably inside the 10-pip (0.10) JPY-pair floor) without accepting a
// retest from clear across the chart. `afterTime` is the H4 break candle's own timestamp; when
// it isn't a parseable date (synthetic fixtures using bare labels), the time filter is skipped.
//
// A completed CLOSE back on the wrong side of the level before any qualifying low/high is a failed
// break (the level didn't hold as support/resistance after flipping) — return undefined, same as
// finding no retest at all: both are "no entry" per 02_CONFLUENCE_STRATEGY §7 ("No retest = no
// entry. Always wait for the retest.").
export function findRetest(
  h1Candles: OhlcCandle[],
  afterTime: string,
  breakCandle: OhlcCandle,
  level: number,
  direction: Direction,
  pair: string,
): { index: number; candle: OhlcCandle } | undefined {
  const afterMs = Date.parse(afterTime)
  const timeFilterActive = Number.isFinite(afterMs)
  const breakRange = breakCandle.high - breakCandle.low
  const tolerance = Math.max(10 * pipSize(pair), 0.15 * breakRange)
  for (let i = 0; i < h1Candles.length; i++) {
    const candle = h1Candles[i]
    if (timeFilterActive) {
      const candleMs = Date.parse(candle.time)
      if (Number.isFinite(candleMs) && candleMs <= afterMs) continue
    }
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

  const brk = findBreakCandle(h4Candles, level.price, level.time, direction)
  if (!brk) return undefined

  // Staleness (rule 2b): an old H4 break is a history report, not a live setup — same bound and
  // rationale as bos.ts's detectBos.
  if (h4Candles.length - brk.index > BREAK_STALENESS_H4_CANDLES) return undefined

  const retest = findRetest(h1Candles, brk.candle.time, brk.candle, level.price, direction, pair)
  if (!retest) return undefined

  const confirmed = findConfirmation(h1Candles, retest.index, level.price, direction)
  if (!confirmed) return undefined

  // Rule 5: FRESHNESS. Only look at the tail of the series -- an old break/retest that already
  // ran is a history report, not a live-entry signal.
  const freshCutoff = h1Candles.length - FRESHNESS_WINDOW
  if (confirmed.index < freshCutoff) return undefined

  // Rule 5b: REAL-TIME FRESHNESS. The array-index check above is defeated by a weekend gap (see
  // confirmationTooStale's doc) -- a Friday confirmation can still sit in the last FRESHNESS_WINDOW
  // array slots on Monday. Reject a confirmation whose real-clock age exceeds FRESHNESS_WINDOW
  // bar-intervals; a no-op mid-week, binds only across a gap.
  if (confirmationTooStale(h1Candles, confirmed.candle.time)) return undefined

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
