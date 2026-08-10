// Donchian Channel + naked-chart candlestick pattern detectors (agents/forex-trader/context/
// 03_ADVANCED_TECHNIQUES.md secs 2-3, agents/forex-trader/context/01_FUNDAMENTALS.md sec 9). Pure
// functions only -- no I/O, no dates, no randomness -- so this stays unit-testable and reusable by
// whatever wires it into the scanner/gate next. donchian/engulfing/star/tweezer/variation/sma are
// still not called from confluence.ts or validate-setup.ts. isDoji IS exported and used by
// validate-setup.ts's checkRejectionCandle (2026-07-29) -- see that function's comment for why.

import type { Direction } from './trade-math.js'

export interface Candle {
  time: string
  open: number
  high: number
  low: number
  close: number
  complete?: boolean
}

// Doji = ignore (01_FUNDAMENTALS.md sec 9): a body under 10% of the candle's full range carries no
// directional conviction, so every pattern detector below treats a doji input as a hard "no match"
// rather than trying to classify its direction. A zero-range candle (high === low) has no
// body-to-range ratio to compute and is treated as a doji too -- there is even less conviction in
// a candle that didn't move at all.
const DOJI_BODY_RATIO = 0.1

function candleBody(c: Candle): number {
  return Math.abs(c.close - c.open)
}

function candleRange(c: Candle): number {
  return c.high - c.low
}

export function isDoji(c: Candle): boolean {
  const range = candleRange(c)
  if (range === 0) return true
  return candleBody(c) / range < DOJI_BODY_RATIO
}

function isBullish(c: Candle): boolean {
  return c.close > c.open
}

function isBearish(c: Candle): boolean {
  return c.close < c.open
}

function bodyLow(c: Candle): number {
  return Math.min(c.open, c.close)
}

function bodyHigh(c: Candle): number {
  return Math.max(c.open, c.close)
}

// Donchian Channel (03_ADVANCED_TECHNIQUES.md sec 2): "Change default setting from 20 -> 55
// periods." Upper = highest high / lower = lowest low over the last `period` COMPLETED candles;
// middle = the channel midpoint. A still-forming candle (`complete: false`) is dropped from the
// window entirely rather than just excluded as the reference point -- its high/low can still move
// before it closes, so counting it would make the channel itself non-deterministic between calls.
// Returns undefined when fewer than `period` completed candles are available (nothing to compute).
export function donchian(
  candles: Candle[],
  period = 55,
): { upper: number; lower: number; middle: number } | undefined {
  const completed = candles.filter((c) => c.complete !== false)
  if (completed.length < period) return undefined
  const window = completed.slice(-period)
  const upper = Math.max(...window.map((c) => c.high))
  const lower = Math.min(...window.map((c) => c.low))
  return { upper, lower, middle: (upper + lower) / 2 }
}

// Bullish/Bearish Engulfing (03_ADVANCED_TECHNIQUES.md sec 3): "Large bullish candle fully wraps
// the previous bearish candle body" (mirrored for bearish). "Fully wraps" is read as the current
// candle's body range containing the prior candle's body range, boundary-inclusive -- a body edge
// landing exactly on the prior body's edge still counts as wrapping it, since it does not leave any
// part of the prior body uncovered.
export function isBullishEngulfing(candle: Candle, prior: Candle): boolean {
  if (isDoji(candle) || isDoji(prior)) return false
  if (!isBullish(candle) || !isBearish(prior)) return false
  return bodyLow(candle) <= bodyLow(prior) && bodyHigh(candle) >= bodyHigh(prior)
}

export function isBearishEngulfing(candle: Candle, prior: Candle): boolean {
  if (isDoji(candle) || isDoji(prior)) return false
  if (!isBearish(candle) || !isBullish(prior)) return false
  return bodyLow(candle) <= bodyLow(prior) && bodyHigh(candle) >= bodyHigh(prior)
}

// Morning/Evening Star (03_ADVANCED_TECHNIQUES.md sec 3): "Large bearish candle -> small/doji
// candle closing below it -> large bullish candle closing >=50% into first candle" (mirrored for
// Evening Star). Doc ambiguities resolved:
//   1. "closing below it" reads as c2 closing below c1's CLOSE (continuing the down move one step
//      further before the reversal candle), not below c1's low/wick.
//   2. The doc names "small" as one category alongside "doji" but never gives it a number. Defined
//      here as a body under half of c1's body -- consistent with "small" being presented as its own
//      middle-ground case, distinct from both "large" (c1/c3) and "doji" (body ~0).
//   3. "Closing >=50% into the first candle" is read as c3's close reaching at least the midpoint
//      of c1's body (open+close)/2, i.e. c3 recovers at least half of c1's bearish body.
export function isMorningStar(c1: Candle, c2: Candle, c3: Candle): boolean {
  if (isDoji(c1) || !isBearish(c1)) return false
  if (isDoji(c3) || !isBullish(c3)) return false
  if (candleBody(c2) >= candleBody(c1) / 2) return false
  if (c2.close >= c1.close) return false
  const midpoint = (c1.open + c1.close) / 2
  return c3.close >= midpoint
}

export function isEveningStar(c1: Candle, c2: Candle, c3: Candle): boolean {
  if (isDoji(c1) || !isBullish(c1)) return false
  if (isDoji(c3) || !isBearish(c3)) return false
  if (candleBody(c2) >= candleBody(c1) / 2) return false
  if (c2.close <= c1.close) return false
  const midpoint = (c1.open + c1.close) / 2
  return c3.close <= midpoint
}

// Tweezer Bottom/Top (03_ADVANCED_TECHNIQUES.md sec 3): "Two candles with matching lows/highs at
// support/resistance." Tolerance is passed as pips + a pip size (not a raw price distance) so this
// stays pair-agnostic across the codebase's per-instrument pip sizes (see trade-math.ts's
// pipSize()) -- callers compute `tolerancePips * pipSize` isn't done here on purpose, it's passed
// in as two separate numbers so this module never needs to know an instrument code. Doji inputs are
// still rejected per the blanket "Doji = ignore" rule (01_FUNDAMENTALS.md sec 9), even though a
// tweezer's signal lives in the wicks rather than the bodies -- an indecisive doji on either side
// isn't the "reversal candle" the pattern calls for.
export function isTweezerBottom(c1: Candle, c2: Candle, tolerancePips: number, pipSize: number): boolean {
  if (isDoji(c1) || isDoji(c2)) return false
  return Math.abs(c1.low - c2.low) <= tolerancePips * pipSize
}

export function isTweezerTop(c1: Candle, c2: Candle, tolerancePips: number, pipSize: number): boolean {
  if (isDoji(c1) || isDoji(c2)) return false
  return Math.abs(c1.high - c2.high) <= tolerancePips * pipSize
}

// Bullish/Bearish Variation (01_FUNDAMENTALS.md sec 9): "Bullish variation: bullish candle closes
// above prior bearish candle open -> buyers confirmed" (mirrored for bearish). Doji = ignore applies
// to both the confirming candle and the prior candle it's judged against -- a "prior bearish
// candle" that's actually a doji has no real body for the confirmation candle to close beyond.
export function isBullishVariation(candle: Candle, prior: Candle): boolean {
  if (isDoji(candle) || isDoji(prior)) return false
  if (!isBullish(candle) || !isBearish(prior)) return false
  return candle.close > prior.open
}

export function isBearishVariation(candle: Candle, prior: Candle): boolean {
  if (isDoji(candle) || isDoji(prior)) return false
  if (!isBearish(candle) || !isBullish(prior)) return false
  return candle.close < prior.open
}

// Simple moving average over the LAST `period` values -- the primitive behind the source
// material's SMA 66/85 momentum read (01_FUNDAMENTALS §2 "ITT"). Added 2026-07-17 for the
// conviction layer; deliberately value-based (caller passes closes) so it stays candle-shape
// agnostic like the rest of this module.
export function sma(values: number[], period: number): number | undefined {
  if (values.length < period) return undefined
  const window = values.slice(-period)
  return window.reduce((a, b) => a + b, 0) / period
}

// Momentum-contradiction detector (the 2026-08-06 USD/CHF miss, confluence.ts): scanPair's H4
// structure call comes from the last two fractal swing highs/lows, which by construction lag price
// -- on 2026-08-06 it read BEARISH/SHORT off two descending H4 swings while the three H4 candles
// immediately before the scan were ALL strong-bodied bullish candles closing in the top of their
// own range (81-92%), and price broke the zone ceiling within 2 hours. This is a pure, mechanical
// check for that exact shape: fires only when ALL of the last 3 (completed) candles have a real
// body (>=50% of their own high-low range) AND close in the outer third of that range, unanimously
// opposing the claimed direction -- one weak or mixed candle among the three is enough to NOT fire,
// on purpose, since this is meant to flag unanimous momentum, not ordinary noise. Information only
// (see confluence.ts's PairScanResult.reasons) -- never a gate, matching this codebase's standing
// convention that higher-timeframe/momentum reads are disclosed, not enforced.
const MOMENTUM_BODY_RATIO = 0.5
const MOMENTUM_CLOSE_POSITION = 0.67

export function checkMomentumContradiction(
  candles: Candle[],
  direction: Direction,
): { fires: boolean; reason?: string } {
  const last3 = candles.filter((c) => c.complete !== false).slice(-3)
  if (last3.length < 3) return { fires: false }

  const allOppose = last3.every((c) => {
    const range = candleRange(c)
    if (range <= 0) return false
    if (candleBody(c) / range < MOMENTUM_BODY_RATIO) return false
    if (direction === 'SHORT') {
      // Opposing a SHORT read: a strong bullish candle closing high in its own range.
      if (!isBullish(c)) return false
      return (c.close - c.low) / range >= MOMENTUM_CLOSE_POSITION
    }
    // Opposing a LONG read: a strong bearish candle closing low in its own range.
    if (!isBearish(c)) return false
    return (c.high - c.close) / range >= MOMENTUM_CLOSE_POSITION
  })

  if (!allOppose) return { fires: false }

  const structureLabel = direction === 'SHORT' ? 'BEARISH' : 'BULLISH'
  const opposingLabel = direction === 'SHORT' ? 'bullish' : 'bearish'
  return {
    fires: true,
    reason:
      `MOMENTUM CONFLICT: last 3 H4 candles are strong-bodied ${opposingLabel} against the ${structureLabel} read -- ` +
      'fractal swings lag; the label may be stale.',
  }
}
