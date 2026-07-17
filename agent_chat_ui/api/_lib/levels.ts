// Confirmation/context layers from 03_ADVANCED_TECHNIQUES.md secs 1 (Ichimoku), 4 (Pivot Points),
// and 5 (Channels) -- Donchian (sec 2) and the naked-chart candlestick patterns (sec 3) already
// live in indicators.ts; this module does not duplicate either. Per the doc's framing line
// ("These tools are used alongside the Confluence Strategy as additional confirmation layers.
// Never trade on any single indicator alone."), everything here is a CONFIRMATION/CONTEXT
// provider -- none of it is wired as a standalone entry signal. Pure functions only, no I/O, no
// randomness, same convention as swings.ts / prz.ts, so this stays unit-testable and reusable by
// whatever wires it into the scanner/gate next (levelFactorsNearZone is that integration surface).

import { findSwingHighs, findSwingLows, type Candle, type OhlcCandle } from './swings.js'

export interface IchimokuReading {
  conversion: number
  base: number
  spanA: number
  spanB: number
  cloudTop: number
  cloudBottom: number
  bias: 'BULLISH' | 'BEARISH' | 'INSIDE_CLOUD'
  conversionAboveBase: boolean
}

// Ichimoku Kinko Hyo (03_ADVANCED_TECHNIQUES.md sec 1). Doc settings: conversion (Tenkan) 8
// periods, base (Kijun) 21 periods -- both explicit. The doc gives no Senkou Span B period (it
// only lists a 26-period "Lagging Line," which is a different line entirely, plotted 26 periods
// back, and isn't part of the return shape asked for here). CONVENTION CHOICE: this uses the
// classic Span B period of 52 rather than scaling it down proportionally to the doc's halved
// 8/21 (which would land near 42) -- 52 is the number every Ichimoku reference ties to Span B as
// a named constant (not derived from the other two periods), so scaling it alongside
// conversion/base risks inventing a number the doc never implies. Anyone revisiting this can flip
// ICHIMOKU_SPAN_B_PERIOD to a scaled value if the doc is ever updated to specify one.
//
// CONVENTION CHOICE: no forward (Senkou) displacement. Classic Ichimoku plots Span A/B
// `base`-periods ahead of the candle that produced them, so "today's cloud" on a chart reflects
// data from `base` periods ago. The doc never mentions displacement -- its framing is "instant
// trend bias at a glance" (sec 1 purpose line), read directly off the current cloud position, so
// this computes spanA/spanB from the trailing window ending at the LAST candle and compares
// against that same candle's close, undisplaced. A future caller wanting the classical displaced
// read can shift the input window by `base` periods before calling.
//
// Returns undefined when there are fewer than 52 candles (Span B's window) -- not enough data to
// compute the full cloud.
const ICHIMOKU_CONVERSION_PERIOD = 8
const ICHIMOKU_BASE_PERIOD = 21
const ICHIMOKU_SPAN_B_PERIOD = 52

function midpointOfRange(candles: OhlcCandle[], period: number): number {
  const window = candles.slice(-period)
  const high = Math.max(...window.map((c) => c.high))
  const low = Math.min(...window.map((c) => c.low))
  return (high + low) / 2
}

export function ichimoku(candles: OhlcCandle[]): IchimokuReading | undefined {
  if (candles.length < ICHIMOKU_SPAN_B_PERIOD) return undefined

  const conversion = midpointOfRange(candles, ICHIMOKU_CONVERSION_PERIOD)
  const base = midpointOfRange(candles, ICHIMOKU_BASE_PERIOD)
  const spanA = (conversion + base) / 2
  const spanB = midpointOfRange(candles, ICHIMOKU_SPAN_B_PERIOD)
  const cloudTop = Math.max(spanA, spanB)
  const cloudBottom = Math.min(spanA, spanB)

  const price = candles[candles.length - 1].close
  const bias: IchimokuReading['bias'] =
    price > cloudTop ? 'BULLISH' : price < cloudBottom ? 'BEARISH' : 'INSIDE_CLOUD'

  return { conversion, base, spanA, spanB, cloudTop, cloudBottom, bias, conversionAboveBase: conversion > base }
}

export interface WeeklyPivots {
  p: number
  r1: number
  r2: number
  r3: number
  s1: number
  s2: number
  s3: number
}

// Standard floor-pivot formula (03_ADVANCED_TECHNIQUES.md sec 4: "Standard Pivot Points... Standard
// Weekly"), computed from the PRIOR completed week's H/L/C. Week boundary: Monday 00:00 UTC
// (CONVENTION CHOICE -- the doc names "Standard Weekly" but never states which day starts the
// week; Monday 00:00 UTC is this codebase's existing UTC-anchored convention for hard cutoffs, see
// trading-sessions.ts's Friday-18:00-UTC rule, so week boundaries follow the same anchor rather
// than introducing a second time convention). "Prior completed week" = the Monday-to-Monday UTC
// window immediately before the one `now` falls in -- i.e. if `now` is any time this week, the
// pivots are drawn from last week's H/L/C, never the week still in progress.
//
// Formula (R1/S1 are, per the doc, "the strongest levels" -- reflected only in factor-naming by
// callers, not in the math here):
//   P  = (H + L + C) / 3
//   R1 = 2P - L        S1 = 2P - H
//   R2 = P + (H - L)   S2 = P - (H - L)
//   R3 = H + 2*(P - L) S3 = L - 2*(H - P)
//
// Returns undefined if no candles fall inside the prior week's window (nothing to compute from).
function mostRecentMondayUTC(d: Date): Date {
  const dayOfWeek = d.getUTCDay() // Sun=0 .. Sat=6
  const daysSinceMonday = (dayOfWeek + 6) % 7 // Mon=0, Tue=1, ..., Sun=6
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  monday.setUTCDate(monday.getUTCDate() - daysSinceMonday)
  return monday
}

export function weeklyPivots(dailyOrH4Candles: OhlcCandle[], now: Date): WeeklyPivots | undefined {
  const currentMonday = mostRecentMondayUTC(now)
  const priorMonday = new Date(currentMonday)
  priorMonday.setUTCDate(priorMonday.getUTCDate() - 7)

  const priorWeek = dailyOrH4Candles
    .filter((c) => {
      const t = new Date(c.time).getTime()
      return t >= priorMonday.getTime() && t < currentMonday.getTime()
    })
    .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())

  if (priorWeek.length === 0) return undefined

  const h = Math.max(...priorWeek.map((c) => c.high))
  const l = Math.min(...priorWeek.map((c) => c.low))
  const c = priorWeek[priorWeek.length - 1].close

  const p = (h + l + c) / 3
  const r1 = 2 * p - l
  const s1 = 2 * p - h
  const r2 = p + (h - l)
  const s2 = p - (h - l)
  const r3 = h + 2 * (p - l)
  const s3 = l - 2 * (h - p)

  return { p, r1, r2, r3, s1, s2, s3 }
}

export interface ChannelLine {
  slope: number
  intercept: number
}

export interface Channel {
  upper: ChannelLine
  lower: ChannelLine
  touches: number
  confirmed: boolean
}

// Parallel channel from fractal swings (03_ADVANCED_TECHNIQUES.md sec 5: "Use 2 points to create,
// 3rd touch confirms the channel... use all wicks OR all bodies -- never mix." Wicks are
// implemented here (the doc allows either; wicks are the more common TradingView default and this
// module has no caller-supplied preference to switch on). The upper boundary is a line through the
// two most recent fractal swing HIGHS; the lower boundary through the two most recent swing LOWS
// (candle index as the line's x-axis, price as y -- a straight index-vs-price line, not
// time-weighted). `direction` gates which slope sign is accepted: 'ascending' requires both lines
// sloping up, 'descending' requires both sloping down; if the actual swing geometry doesn't match
// the requested direction (or either side has fewer than 2 swings), this returns undefined -- it
// is not this function's job to report "the opposite channel exists instead."
//
// CONVENTION CHOICE (touches/confirmed): the doc's "2 points to create, 3rd touch confirms" reads
// as classic single-trendline theory applied to what is, here, a two-line channel with one
// combined touches count in the return shape. `touches` starts at a baseline of 2 -- the pair of
// points that "creates" the channel per the doc's own phrasing -- then increments once per
// SUBSEQUENT candle (strictly after the later of the four founding swing points) whose wick sits
// within `tolerance` of either boundary's projected price at that candle's index; a candle
// touching both boundaries counts twice, since each is an independent piece of evidence the line
// is real. `confirmed` is `touches >= 3`, i.e. any one additional touch past the founding two
// flips the channel from "drawn" to "confirmed" -- exactly the doc's "3rd touch confirms."
// `tolerance` is a plain price distance (not pips) so this module stays pair-agnostic; callers
// compute it (e.g. `tolerancePips * pipSize(pair)`) the same way indicators.ts's tweezer detectors
// take a pre-multiplied tolerance instead of a pair code.
export function findChannel(
  candles: OhlcCandle[],
  direction: 'ascending' | 'descending',
  tolerance: number,
): Channel | undefined {
  const highs = findSwingHighs(candles)
  const lows = findSwingLows(candles)
  if (highs.length < 2 || lows.length < 2) return undefined

  const [upperP1, upperP2] = highs.slice(-2)
  const [lowerP1, lowerP2] = lows.slice(-2)

  const upperSlope = (upperP2.price - upperP1.price) / (upperP2.index - upperP1.index)
  const lowerSlope = (lowerP2.price - lowerP1.price) / (lowerP2.index - lowerP1.index)

  const wantsUp = direction === 'ascending'
  const upperMatches = wantsUp ? upperSlope > 0 : upperSlope < 0
  const lowerMatches = wantsUp ? lowerSlope > 0 : lowerSlope < 0
  if (!upperMatches || !lowerMatches) return undefined

  const upperIntercept = upperP1.price - upperSlope * upperP1.index
  const lowerIntercept = lowerP1.price - lowerSlope * lowerP1.index

  const lastFoundingIndex = Math.max(upperP1.index, upperP2.index, lowerP1.index, lowerP2.index)

  let touches = 2
  for (let i = lastFoundingIndex + 1; i < candles.length; i++) {
    const upperValue = upperSlope * i + upperIntercept
    const lowerValue = lowerSlope * i + lowerIntercept
    if (Math.abs(candles[i].high - upperValue) <= tolerance) touches++
    if (Math.abs(candles[i].low - lowerValue) <= tolerance) touches++
  }

  return {
    upper: { slope: upperSlope, intercept: upperIntercept },
    lower: { slope: lowerSlope, intercept: lowerIntercept },
    touches,
    confirmed: touches >= 3,
  }
}

export interface LevelFactor {
  name: string
  level: number
}

// Integration surface (not yet called by confluence.ts -- same "built but not wired" posture as
// prz.ts before it): given a zone, report which weekly-pivot levels (03_ADVANCED_TECHNIQUES.md
// sec 4) or the Ichimoku base/Kijun line (sec 1: "Base line acts as dynamic S/R -- price
// frequently bounces off it") land INSIDE it, shaped as the same {name, level} confluence-factor
// entries the scanner already uses (see confluence.ts's `factors.push({ name, level })` calls).
// `pair` is accepted but unused today -- the zone bounds already carry whatever pip-based margin
// the caller wants baked in, so no pair-aware tolerance is computed here; it's kept in the
// signature so callers don't need a different call shape once this needs pair-specific behavior.
export function levelFactorsNearZone(
  _pair: string,
  zone: { lo: number; hi: number },
  inputs: { pivots?: WeeklyPivots; ichimokuBaseline?: number },
): LevelFactor[] {
  const lo = Math.min(zone.lo, zone.hi)
  const hi = Math.max(zone.lo, zone.hi)
  const inZone = (level: number) => level >= lo && level <= hi

  const factors: LevelFactor[] = []

  if (inputs.pivots) {
    const named: [string, number][] = [
      ['Weekly pivot P', inputs.pivots.p],
      ['Weekly pivot R1', inputs.pivots.r1],
      ['Weekly pivot R2', inputs.pivots.r2],
      ['Weekly pivot R3', inputs.pivots.r3],
      ['Weekly pivot S1', inputs.pivots.s1],
      ['Weekly pivot S2', inputs.pivots.s2],
      ['Weekly pivot S3', inputs.pivots.s3],
    ]
    for (const [name, level] of named) {
      if (inZone(level)) factors.push({ name, level })
    }
  }

  if (inputs.ichimokuBaseline !== undefined && inZone(inputs.ichimokuBaseline)) {
    factors.push({ name: 'Ichimoku base line', level: inputs.ichimokuBaseline })
  }

  return factors
}

// Re-exported so callers of this module don't need a separate import from swings.ts just for the
// candle shape.
export type { Candle, OhlcCandle }
