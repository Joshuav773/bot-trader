// Fractal swing-high/swing-low detection over OHLC candles. Backs validate_setup's distribution
// guard (Phase 2) and is meant to be reused by the confluence scanner (Phase 3) rather than
// reimplemented — see docs/forex-reliability-plan.md, which explicitly calls out porting this
// logic instead of writing a second copy.

import type { Direction } from './trade-math.js'

export interface Candle {
  time: string
  high: number
  low: number
}

export interface OhlcCandle extends Candle {
  open: number
  close: number
}

export interface SwingPoint {
  index: number
  time: string
  price: number
}

// Standard N-bar fractal: a candle is a swing high if its high is strictly greater than every
// candle within `lookaround` bars on both sides (and the mirror for swing lows). Default 2 (a
// classic 5-bar fractal). `rightLookaround` can be relaxed independently (see
// deriveProvisionalSwingOriginZone) — the left side stays strict so a "fresh swing" still needs
// a real leg into it.
export function findSwingHighs(candles: Candle[], lookaround = 2, rightLookaround = lookaround): SwingPoint[] {
  const swings: SwingPoint[] = []
  for (let i = lookaround; i < candles.length - rightLookaround; i++) {
    const centerHigh = candles[i].high
    let isSwing = true
    for (let j = i - lookaround; j <= i + rightLookaround; j++) {
      if (j === i) continue
      if (candles[j].high >= centerHigh) {
        isSwing = false
        break
      }
    }
    if (isSwing) swings.push({ index: i, time: candles[i].time, price: centerHigh })
  }
  return swings
}

export function findSwingLows(candles: Candle[], lookaround = 2, rightLookaround = lookaround): SwingPoint[] {
  const swings: SwingPoint[] = []
  for (let i = lookaround; i < candles.length - rightLookaround; i++) {
    const centerLow = candles[i].low
    let isSwing = true
    for (let j = i - lookaround; j <= i + rightLookaround; j++) {
      if (j === i) continue
      if (candles[j].low <= centerLow) {
        isSwing = false
        break
      }
    }
    if (isSwing) swings.push({ index: i, time: candles[i].time, price: centerLow })
  }
  return swings
}

// Higher-timeframe structure bias from the last two swing highs and lows: both rising (Higher
// High + Higher Low) = LONG bias; both falling (Lower High + Lower Low) = SHORT bias; anything
// else (mixed, or not enough swings yet) = no clear bias. This is the mechanical form of the
// strategy docs' repeated, explicit rule -- 01_FUNDAMENTALS.md: "Primary analysis timeframes:
// Daily, H4, H1 (in that order)"; 02_CONFLUENCE_STRATEGY.md: "NEVER call a direction opposing
// H4/Daily structure" / "Structure not identified on H4/Daily -> NO TRADE" -- which no detector
// or live gate enforced in code before 2026-07-21 (bos.ts operated on H4 alone, with zero
// higher-timeframe awareness). A backtested Daily-agreement veto on H4 BOS across 11 pairs/~1yr
// (2026-07-21) measured +0.242R/65.5% win (148 trades, no filter) -> +0.367R/71.0% win (100
// trades, Daily-filtered) -- a real improvement, not a lagging-indicator trap like the SMA 66/85
// veto tested and REJECTED the same week (that one ate winners because BOS fires before slow
// moving averages flip; a swing-fractal read reacts fast enough not to have that problem).
// Reused identically for both the swing system (H4 entries filtered by Daily) and the intraday
// system (H1 entries filtered by H4) -- same function, one timeframe up in each case, matching
// the docs' own Daily->H4->H1 cascade instead of hardcoding "Daily" as a special case.
export function structureDirection(candles: OhlcCandle[]): Direction | undefined {
  const highs = findSwingHighs(candles)
  const lows = findSwingLows(candles)
  if (highs.length < 2 || lows.length < 2) return undefined
  const [prevHigh, lastHigh] = highs.slice(-2)
  const [prevLow, lastLow] = lows.slice(-2)
  if (lastHigh.price > prevHigh.price && lastLow.price > prevLow.price) return 'LONG'
  if (lastHigh.price < prevHigh.price && lastLow.price < prevLow.price) return 'SHORT'
  return undefined
}

// The zone-origin rule as code: a demand (LONG) / supply (SHORT) zone is anchored at the origin
// candle of the most recent fractal swing low/high — a real base, never an intermediate fib
// level of the latest micro-leg. Shared by the scanner (which constructs zones this way) and
// validate_setup (which checks the model's *claimed* zone against this mechanical one, so a
// zone can't silently drift wider mid-narrative to keep a thesis alive — the residual failure
// mode observed on 2026-07-14). Returns undefined when there aren't enough swings.
export function deriveSwingOriginZone(
  candles: OhlcCandle[],
  direction: 'LONG' | 'SHORT',
): { lo: number; hi: number } | undefined {
  if (direction === 'LONG') {
    const lows = findSwingLows(candles)
    if (lows.length === 0) return undefined
    const swing = lows[lows.length - 1]
    const origin = candles[swing.index]
    return { lo: Math.min(swing.price, origin.open, origin.close), hi: Math.max(origin.open, origin.close) }
  }
  const highs = findSwingHighs(candles)
  if (highs.length === 0) return undefined
  const swing = highs[highs.length - 1]
  const origin = candles[swing.index]
  return { lo: Math.min(origin.open, origin.close), hi: Math.max(swing.price, origin.open, origin.close) }
}

// Provisional (freshest) swing-origin zone. The standard fractal needs `lookaround` complete
// candles on BOTH sides, so on H4 the most recent ~8 hours can never contain a confirmed swing —
// which is exactly where the day's real base often is. Observed 2026-07-15 (EUR/USD): the 05:00
// EDT sweep low at 1.14060 was the genuine higher-low demand base the whole session traded off,
// but the confirmed-swing zone still pointed 170 pips lower at 1.1378, so the gate FAILed the one
// honest zone of the day. This derives the same origin-candle zone from the most recent swing
// that has full left-side confirmation but only ONE right-side candle (forming candle counts —
// its extreme so far is real evidence, it just isn't final). Returns undefined when no such swing
// exists NEWER than the last fully-confirmed one; callers must label the result provisional.
export function deriveProvisionalSwingOriginZone(
  candles: OhlcCandle[],
  direction: 'LONG' | 'SHORT',
): { lo: number; hi: number } | undefined {
  const confirmed = direction === 'LONG' ? findSwingLows(candles) : findSwingHighs(candles)
  const relaxed = direction === 'LONG' ? findSwingLows(candles, 2, 1) : findSwingHighs(candles, 2, 1)
  if (relaxed.length === 0) return undefined
  const freshest = relaxed[relaxed.length - 1]
  const lastConfirmedIdx = confirmed.length ? confirmed[confirmed.length - 1].index : -1
  if (freshest.index <= lastConfirmedIdx) return undefined
  const origin = candles[freshest.index]
  if (direction === 'LONG') {
    return { lo: Math.min(freshest.price, origin.open, origin.close), hi: Math.max(origin.open, origin.close) }
  }
  return { lo: Math.min(origin.open, origin.close), hi: Math.max(freshest.price, origin.open, origin.close) }
}

// Zone reachability (the 2026-07-15 GBP/JPY failure): the scanner staged a LONG watch at a zone
// 84 pips below price and it was presented as "the trade of the day" — but every low of the last
// two trading days sat well ABOVE the zone top, so price could only reach the zone by breaking
// the near-term base that made the structure bullish in the first place. The user caught it; the
// code didn't. Rule: for a LONG, if the lowest low of the most recent `recentBars` candles is
// still above the zone top, the zone is only reachable via a structure break — same mirrored for
// shorts. `recentBars` default 12 = two trading days on H4.
export function checkZoneReachability(
  candles: Candle[],
  zone: { lo: number; hi: number },
  direction: 'LONG' | 'SHORT',
  recentBars = 12,
): { reachable: boolean; reason?: string } {
  const recent = candles.slice(-recentBars)
  if (recent.length === 0) return { reachable: true }
  const lo = Math.min(zone.lo, zone.hi)
  const hi = Math.max(zone.lo, zone.hi)
  if (direction === 'LONG') {
    const recentLow = Math.min(...recent.map((c) => c.low))
    if (recentLow > hi) {
      return {
        reachable: false,
        reason:
          `Zone reachability: the lowest low of the last ${recent.length} candles (${recentLow}) sits above the zone top (${hi}) — ` +
          `price can only reach this demand zone by breaking the near-term base, which would invalidate the bullish structure the long depends on.`,
      }
    }
    return { reachable: true }
  }
  const recentHigh = Math.max(...recent.map((c) => c.high))
  if (recentHigh < lo) {
    return {
      reachable: false,
      reason:
        `Zone reachability: the highest high of the last ${recent.length} candles (${recentHigh}) sits below the zone bottom (${lo}) — ` +
        `price can only reach this supply zone by breaking the near-term ceiling, which would invalidate the bearish structure the short depends on.`,
    }
  }
  return { reachable: true }
}

// Zone chop-decay guard (the 2026-07-16 USD/JPY false positive): a zone the swing detector
// anchors inside an active trading range gets touched by nearly every recent candle, because in a
// range "the zone" IS wherever price already is -- there's no genuine outside for price to pull
// back FROM. This is invisible to the confluence-factor score: USD/JPY's zone still scored 3/5
// and returned SETUP_WATCH while having been touched by 23 of the last 29 closed H1 candles
// (79%); real levels found the same session (GBP/USD, GBP/JPY, USD/CHF) sat at 21-28%. The 50%
// threshold sits well clear of both observed clusters. A short candle history (e.g. early in a
// session, or a thinly-traded pair) can't establish chop either way, so a minimum sample is
// required before the guard can fire -- silence, not a false "not decayed", when data is thin.
const CHOP_LOOKBACK = 30
const CHOP_MIN_SAMPLE = 20
const CHOP_TOUCH_RATE = 0.5

export function checkZoneChopDecay(
  recentCandles: Candle[],
  zone: { lo: number; hi: number },
  lookback = CHOP_LOOKBACK,
): { decayed: boolean; touches: number; sample: number; reason?: string } {
  const sample = recentCandles.slice(-lookback)
  if (sample.length < CHOP_MIN_SAMPLE) return { decayed: false, touches: 0, sample: sample.length }
  const lo = Math.min(zone.lo, zone.hi)
  const hi = Math.max(zone.lo, zone.hi)
  const touches = sample.filter((c) => c.low <= hi && c.high >= lo).length
  const rate = touches / sample.length
  if (rate > CHOP_TOUCH_RATE) {
    return {
      decayed: true,
      touches,
      sample: sample.length,
      reason:
        `Zone touched by ${touches}/${sample.length} of the most recent candles (${(rate * 100).toFixed(0)}%) -- ` +
        'this reads as the current chop range price has been oscillating through, not a distinct level being approached from outside.',
    }
  }
  return { decayed: false, touches, sample: sample.length }
}

// The distribution guard (the 2026-07-10 killer): the setup that lost money was a "long" at what
// looked like a pullback entry, but the last 3 H4 swing highs were successively lower while price
// sat in the top quarter of its recent range -- distribution, not a healthy demand base. Mirrors
// for shorts (successively higher swing lows + price in the bottom quarter = accumulation working
// against the short). This is a direct port of the reference implementation verified in a live
// dry-run on 2026-07-13 (scan_v2.py, see docs/forex-reliability-plan.md Phase 3) — "within 25%"
// means price position within the last 60 candles' high/low range, not distance from the swing
// point itself.
const RANGE_LOOKBACK = 60
const TOP_QUARTILE = 0.75
const BOTTOM_QUARTILE = 0.25

export function isDistributing(
  candles: Candle[],
  direction: 'LONG' | 'SHORT',
  currentPrice: number,
): boolean {
  const recent = candles.slice(-RANGE_LOOKBACK)
  const rangeHi = Math.max(...recent.map((c) => c.high))
  const rangeLo = Math.min(...recent.map((c) => c.low))
  if (rangeHi === rangeLo) return false
  const pos = (currentPrice - rangeLo) / (rangeHi - rangeLo)

  if (direction === 'LONG') {
    const lastThree = findSwingHighs(candles).slice(-3)
    if (lastThree.length < 3) return false
    const descending = lastThree[0].price > lastThree[1].price && lastThree[1].price > lastThree[2].price
    return pos > TOP_QUARTILE && descending
  }

  const lastThree = findSwingLows(candles).slice(-3)
  if (lastThree.length < 3) return false
  const ascending = lastThree[0].price < lastThree[1].price && lastThree[1].price < lastThree[2].price
  return pos < BOTTOM_QUARTILE && ascending
}
