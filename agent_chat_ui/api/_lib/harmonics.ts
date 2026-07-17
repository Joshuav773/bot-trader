// XABCD harmonic pattern detection (Gartley / Bat / Butterfly) — confluence factor #5 of 5 in
// agents/forex-trader/context/02_CONFLUENCE_STRATEGY.md §3 ("Harmonic Pattern — XABCD completion
// point (Gartley/Bat/Butterfly) at zone") — pure functions, no I/O, same convention as prz.ts and
// continuation.ts. Reuses findSwingHighs/findSwingLows from ./swings.js rather than reimplementing
// fractal detection (the standing rule in this codebase since confluence.ts/validate-setup.ts).
//
// Doc source: 02_CONFLUENCE_STRATEGY.md §5 "Harmonic Patterns (XABCD)":
//   X→A: Initial impulse leg
//   A→B: Retracement (38.2–61.8% of XA)
//   B→C: Continuation (38.2–88.6% of AB)
//   C→D: Final leg completing at PRZ (78.6% [gartley] or 88.6% [bat] of XA)
//   Target: 38.2% of AD leg first, then 61.8%
// and §8 "Stop Loss Placement": "For harmonic patterns: stop beyond X point (invalidates the
// pattern)".
//
// AMBIGUITY (butterfly): §5's prose only names "Bat & Gartley" and gives their D ratios; butterfly
// appears only in the §3 factor table ("Gartley/Bat/Butterfly") with no ratio spelled out in this
// doc. Per this task's explicit instruction, butterfly's D is the standard convention — a 127.2%
// EXTENSION of XA beyond X (not a retracement within XA like gartley/bat) — and it shares the same
// AB/BC ranges as gartley/bat, since the doc never gives butterfly a distinct AB/BC range either.
//
// AMBIGUITY (one XABC quad -> up to 3 named patterns): the doc's AB/BC ranges don't disambiguate
// gartley from bat from butterfly — only the D ratio does, and D hasn't happened yet (it's
// projected, not a realized swing). So a single X/A/B/C swing quad that clears the AB/BC checks is
// a valid skeleton for all three named projections simultaneously; this module returns one
// HarmonicPattern entry per name that projects a geometrically valid D (all three, when the quad
// qualifies), rather than picking one. Callers wanting a single "most likely" candidate can filter
// by name (gartley's shallower 78.6% completion is the traditional first choice).
//
// AMBIGUITY (ratio tolerance): the doc gives ranges/exact targets, not a tolerance for real-world
// noise around them. This module uses a flat ±3% (0.03 absolute, e.g. a 61.8% target's accept
// window is 58.8–64.8%) on every leg ratio and on every D completion ratio — chosen as a single
// documented constant so the gate is legible and consistent across all three pattern names, mirroring
// how prz.ts and validate-setup.ts each pick one documented tolerance/band constant rather than
// per-call tuning.

import { findSwingHighs, findSwingLows, type OhlcCandle, type SwingPoint } from './swings.js'
import { pipSize, type Direction } from './trade-math.js'

export interface HarmonicPattern {
  name: 'gartley' | 'bat' | 'butterfly'
  direction: Direction
  x: SwingPoint
  a: SwingPoint
  b: SwingPoint
  c: SwingPoint
  dZone: { lo: number; hi: number }
  dLevel: number
  stop: number
  targets: [number, number]
}

// A→B retraces 38.2–61.8% of XA (§5). Shared by all three pattern names — see butterfly ambiguity
// note above.
const AB_MIN = 0.382
const AB_MAX = 0.618

// B→C is 38.2–88.6% of AB (§5). Shared by all three pattern names.
const BC_MIN = 0.382
const BC_MAX = 0.886

// D completion ratio of XA: gartley retraces 78.6% (§5), bat retraces 88.6% (§5), butterfly
// EXTENDS 127.2% beyond X (task instruction; not in this doc's §5 prose — see ambiguity note above).
const GARTLEY_D_RATIO = 0.786
const BAT_D_RATIO = 0.886
const BUTTERFLY_D_RATIO = 1.272

// ±3% ratio tolerance applied to every leg/D ratio check above — see the tolerance ambiguity note.
const RATIO_TOLERANCE = 0.03

// Stop beyond the X point (§8) plus a 5-pip buffer — same STOP_BUFFER_PIPS convention as
// confluence.ts / continuation.ts.
const STOP_BUFFER_PIPS = 5

// dZone band: the wider of a fixed 5-pip cushion and 10% of the CD leg's projected length —
// mirrors prz.ts's MIN_BAND_PIPS/BAND_LEG_FRACTION pattern (there 8%; 10% here per this task's
// explicit spec) so a butterfly's much longer CD leg gets a proportionally wider band than a
// gartley's shorter one instead of an unrealistically tight fixed pip band.
const MIN_DZONE_BAND_PIPS = 5
const DZONE_LEG_FRACTION = 0.1

// Retracement of leg p2->p3 relative to leg p1->p2, always >= 0. Individually testable per the
// task spec. Degenerate case (p1 === p2, a zero-length leg) returns Infinity so it fails every
// tolerance/range check below rather than dividing by zero or silently passing.
export function legRatio(p1: number, p2: number, p3: number): number {
  const leg1 = Math.abs(p2 - p1)
  if (leg1 === 0) return Infinity
  return Math.abs(p3 - p2) / leg1
}

function withinRange(value: number, min: number, max: number, tolerance: number): boolean {
  return value >= min - tolerance && value <= max + tolerance
}

type TypedSwing = { kind: 'high' | 'low'; point: SwingPoint }

// All confirmed fractal swings (highs and lows), interleaved and sorted by candle index — the
// sequence X/A/B/C are drawn from as 4 CONSECUTIVE (adjacent in this merged sequence) entries of
// alternating kind. A non-alternating window (e.g. two swing highs in a row with no swing low
// between them) is not a valid XABCD skeleton and is skipped, not patched over.
function mergedSwings(h4Candles: OhlcCandle[]): TypedSwing[] {
  const highs = findSwingHighs(h4Candles).map((point): TypedSwing => ({ kind: 'high', point }))
  const lows = findSwingLows(h4Candles).map((point): TypedSwing => ({ kind: 'low', point }))
  return [...highs, ...lows].sort((a, b) => a.point.index - b.point.index)
}

// Has any completed candle strictly after `afterIndex` closed beyond `stop` in the invalidating
// direction? Uses CLOSE, not wick — same "half-closes do NOT count" convention as
// prz.ts/findFlippedLevels and continuation.ts's break detection.
function stopAlreadyBroken(
  h4Candles: OhlcCandle[],
  afterIndex: number,
  stop: number,
  direction: Direction,
): boolean {
  return h4Candles
    .slice(afterIndex + 1)
    .some((c) => (direction === 'LONG' ? c.close < stop : c.close > stop))
}

// Finds XABCD harmonic-pattern candidates (confluence factor #5) for one trade direction.
// Bullish (LONG): X=low, A=high, B=low, C=high, D=projected low (buy the D completion).
// Bearish (SHORT): X=high, A=low, B=high, C=low, D=projected high (sell the D completion) —
// mirrored per §5's "Bullish/Bearish Bat & Gartley" heading.
export function findXabcdPatterns(
  pair: string,
  h4Candles: OhlcCandle[],
  direction: Direction,
): HarmonicPattern[] {
  const merged = mergedSwings(h4Candles)
  if (merged.length < 4) return []

  const expected: Array<'high' | 'low'> = direction === 'LONG' ? ['low', 'high', 'low', 'high'] : ['high', 'low', 'high', 'low']

  const results: HarmonicPattern[] = []

  for (let i = 0; i + 4 <= merged.length; i++) {
    const window = merged.slice(i, i + 4)
    if (window.some((w, idx) => w.kind !== expected[idx])) continue

    const [x, a, b, c] = window.map((w) => w.point)

    const abRatio = legRatio(x.price, a.price, b.price)
    const bcRatio = legRatio(a.price, b.price, c.price)
    if (!withinRange(abRatio, AB_MIN, AB_MAX, RATIO_TOLERANCE)) continue
    if (!withinRange(bcRatio, BC_MIN, BC_MAX, RATIO_TOLERANCE)) continue

    const xaLeg = Math.abs(a.price - x.price)
    if (xaLeg === 0) continue

    const stop =
      direction === 'LONG'
        ? x.price - STOP_BUFFER_PIPS * pipSize(pair)
        : x.price + STOP_BUFFER_PIPS * pipSize(pair)

    // §8: "stop beyond X point (invalidates the pattern)" — if a completed candle has already
    // closed beyond that stop since C formed, the pattern is dead; skip all three named
    // projections for this quad rather than reporting a pattern the market already invalidated.
    if (stopAlreadyBroken(h4Candles, c.index, stop, direction)) continue

    const candidates: Array<{ name: HarmonicPattern['name']; dRatio: number }> = [
      { name: 'gartley', dRatio: GARTLEY_D_RATIO },
      { name: 'bat', dRatio: BAT_D_RATIO },
      { name: 'butterfly', dRatio: BUTTERFLY_D_RATIO },
    ]

    for (const { name, dRatio } of candidates) {
      const dLevel = direction === 'LONG' ? a.price - dRatio * xaLeg : a.price + dRatio * xaLeg

      const band = Math.max(MIN_DZONE_BAND_PIPS * pipSize(pair), DZONE_LEG_FRACTION * Math.abs(dLevel - c.price))
      const dZone = { lo: dLevel - band, hi: dLevel + band }

      // §5: "Target: 38.2% of AD leg first, then 61.8%" — retracement of the A->D leg measured
      // back from D toward A. LONG: D sits below A, targets rise from D toward A (T1 < T2).
      // SHORT: D sits above A, targets fall from D toward A (T1 > T2).
      const adLeg = Math.abs(dLevel - a.price)
      const targets: [number, number] =
        direction === 'LONG'
          ? [dLevel + 0.382 * adLeg, dLevel + 0.618 * adLeg]
          : [dLevel - 0.382 * adLeg, dLevel - 0.618 * adLeg]

      results.push({ name, direction, x, a, b, c, dZone, dLevel, stop, targets })
    }
  }

  return results
}
