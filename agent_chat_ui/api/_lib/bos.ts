// Break of Structure (BOS) detection + first-entry-after-BOS — pure functions, no I/O.
//
// Source: agents/forex-trader/context/01_FUNDAMENTALS.md §7 "Market Structure":
//   "Uptrend breaks: two bearish candles fully close below a Higher Low.
//    Downtrend breaks: two bullish candles fully close above a Lower High.
//    Partial closes do NOT count."
//   "First entry after BOS:
//    Uptrend -> Downtrend: BOS confirmed -> first entry = first Lower High after BOS.
//    Downtrend -> Uptrend: BOS confirmed -> first entry = first Higher Low after BOS."
//
// The doc defines the structural rule (which swing breaks, and which swing is the first entry)
// but says nothing about entry/stop/target arithmetic -- that part is this module's own design,
// built to the same shape as continuation.ts's BreakRetestSetup so a caller/backtest harness can
// treat a BosSetup the same way (see backtest.ts's SignalFn: {direction, entry, stop, target}).
//
// Reuses findSwingHighs/findSwingLows from ./swings.js for all fractal detection -- never
// reimplemented, same rule continuation.ts and confluence.ts follow.

import { pipSize, type Direction } from './trade-math.js'
import { findSwingHighs, findSwingLows, type OhlcCandle, type SwingPoint } from './swings.js'

export interface BosEvent {
  brokenDirection: 'UPTREND' | 'DOWNTREND'
  newDirection: Direction
  level: number
  levelTime: string
  breakCandleTimes: [string, string]
}

export interface BosSetup {
  direction: Direction
  entry: number
  stop: number
  targets: [number, number]
  entrySwing: SwingPoint
}

// STALENESS (detectBos): the doc doesn't give a numeric bound for "the break already ran too far
// to be a live entry" -- this is this module's own operationalization, chosen as a simple,
// deterministic bar-count proxy (30 completed H4 candles = 5 trading days) rather than a
// distance-based "moved more than the original leg away" check, which would need a second
// reference point (the pre-break swing) this module doesn't otherwise track. 30 mirrors the order
// of magnitude of continuation.ts's/confluence.ts's own freshness windows scaled up for a
// structural (not tactical) event -- a BOS is a slower, higher-timeframe signal than a
// break-retest, so it gets a longer, not identical, staleness bound.
const STALE_BOS_BARS = 30

// FRESHNESS (findFirstEntryAfterBos): same FRESHNESS_WINDOW convention as continuation.ts --
// this is a live-entry signal, not a history report, so the entry swing must be one of the last 3
// completed candles.
const ENTRY_FRESHNESS_WINDOW = 3

// REAL-TIME FRESHNESS BOUND (2026-07-20, root-caused from the AUD_JPY/NZD_USD alerts that fired
// 2026-07-20T03:53 UTC and immediately reversed): bar-count freshness alone is silently defeated
// by a weekend close. Candles don't print while the market is shut (Fri 21:00 -> Sun 21:00 UTC),
// so a swing candle from Friday afternoon can still occupy array position `length - 3` on Monday
// morning -- only 2 real candles (Fri 17:00, Sun 21:00 reopen) separate it from "now," even though
// ~2.5 real days have passed and the weekend gave the market time to fully re-price. Both live
// alerts anchored on the SAME Friday-13:00 swing and both saw their structure re-break in the
// opposite direction within the first two H4 candles of the new week. During a normal weekday, 3
// H4 bars IS 12 hours -- this bound is a no-op then and only binds across a weekend gap, which is
// exactly the case it exists to catch.
//
// TIMEFRAME-DERIVED (2026-07-27): originally hardcoded as `ENTRY_FRESHNESS_WINDOW * 4` -- an H4
// bar width baked into the constant. But findBosSetup/findFirstEntryAfterBos is deliberately
// reused UNMODIFIED on H1 candles for the intraday-BOS variant (see confluence.ts's
// bosSetupIntraday field and validate-bos-intraday.ts, both of which pass H1 series into this same
// function). On H1, 3 bars is 3 real hours, but a hardcoded 12-hour bound stayed 4x too loose --
// the exact weekend-defeat failure mode this constant exists to catch, unfixed on the timeframe it
// now also runs on. The bound is now derived per-call from the candles themselves: the smallest
// positive gap between consecutive timestamps (the true bar interval -- immune to the weekend gaps
// it guards against, since a gap is a LARGE diff, never the minimum), times ENTRY_FRESHNESS_WINDOW.
// This is the same derivation continuation.ts's confirmationTooStale already uses for the
// equivalent break-retest bound. On H4 candles this reproduces the original bound byte-for-byte
// (min gap 4h * 3 = 12h -- no published backtest number changes). On H1 candles it correctly
// tightens to 1h * 3 = 3h.
function entryTooStale(candles: OhlcCandle[], entryTime: string): boolean {
  const lastMs = Date.parse(candles[candles.length - 1].time)
  const entryMs = Date.parse(entryTime)
  if (!Number.isFinite(lastMs) || !Number.isFinite(entryMs)) return false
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
  return lastMs - entryMs > ENTRY_FRESHNESS_WINDOW * intervalMs
}

// Tightened from 5 to 2 pips (2026-07-21) after a parameter sweep found the wider buffer wasn't
// optimal: 2 pips beat 5 on expectancy, trade count, AND drawdown, confirmed multi-year (~1yr:
// 0.650R/49 trades -> 0.869R/51; ~3.2yr: 1.107R/175 trades -> 1.502R/187, maxDD 7.04R -> 6.19R).
// A tighter stop directly improves each setup's own R:R, which lets more setups clear checkRR's
// floors -- the gain comes from more trades passing the gate, not from a thinner sample surviving
// by luck. This departs from continuation.ts's own 5-pip buffer (untested by this sweep) --
// intentional, not an oversight; the two entry types were not assumed to share an optimum.
const STOP_BUFFER_PIPS = 2

// The ATR stop-floor multiple used by the INTRADAY BOS path (scanner + gate). Exported as the
// single source of truth precisely because two independent call sites consume it: confluence.ts
// produces the ticket and validate-bos-intraday.ts re-detects it server-side. If those two ever
// used different floors, every intraday ticket the scanner emitted would be rejected by its own
// gate on stop mismatch. 2.0 is the measured best of {1.0, 1.5, 2.0} on realistic fills -- see the
// stop-derivation note in findFirstEntryAfterBos.
export const INTRADAY_ATR_STOP_FLOOR = 2.0

// Options for the entry/stop derivation. Everything here is opt-in: omitting `opts` entirely must
// reproduce the pre-2026-08-20 behaviour byte-for-byte, which is what keeps the H4 callers (and
// every published H4 baseline) unchanged while the intraday path opts into the ATR stop floor.
export interface BosEntryOptions {
  // Minimum stop distance as a multiple of ATR(14), measured from entry. See the long note at the
  // stop derivation in findFirstEntryAfterBos for the measurement behind this and why it is
  // intraday-only.
  atrStopFloorMult?: number
}

// ATR(14) over a candle series -- simple (non-Wilder) mean of True Range, matching the convention
// used by this repo's own measurement scripts so live behaviour and backtest numbers agree. Returns
// undefined when there aren't enough candles to form a full period.
const ATR_PERIOD = 14
function atr14(candles: OhlcCandle[]): number | undefined {
  if (candles.length < ATR_PERIOD + 1) return undefined
  const trs: number[] = []
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close
    trs.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - prevClose),
        Math.abs(candles[i].low - prevClose),
      ),
    )
  }
  const window = trs.slice(-ATR_PERIOD)
  if (window.length < ATR_PERIOD) return undefined
  return window.reduce((a, b) => a + b, 0) / ATR_PERIOD
}

// The most recent Higher Low: walking backward through confirmed swing lows, the first one whose
// price exceeds the swing low immediately before it. A plain "most recent swing low" isn't
// enough -- the doc's structural break is specifically of a *Higher* Low (an uptrend low), not
// just any low.
function mostRecentHigherLow(lows: SwingPoint[]): SwingPoint | undefined {
  for (let i = lows.length - 1; i >= 1; i--) {
    if (lows[i].price > lows[i - 1].price) return lows[i]
  }
  return undefined
}

// Mirror: the most recent Lower High.
function mostRecentLowerHigh(highs: SwingPoint[]): SwingPoint | undefined {
  for (let i = highs.length - 1; i >= 1; i--) {
    if (highs[i].price < highs[i - 1].price) return highs[i]
  }
  return undefined
}

// Scans forward from `fromIndex` for the first pair of CONSECUTIVE candles that are both bearish
// (close < open) and both fully close below `level` (uptrend break), or both bullish and both
// fully close above `level` (downtrend break, `bearish = false`). "Fully close below/above" is
// the doc's "partial closes do NOT count" -- a wick piercing the level without the close following
// does not count, and this only ever looks at .close, never .low/.high.
function findConsecutiveBreak(
  candles: OhlcCandle[],
  fromIndex: number,
  level: number,
  bearish: boolean,
): [number, number] | undefined {
  for (let i = fromIndex; i < candles.length - 1; i++) {
    const a = candles[i]
    const b = candles[i + 1]
    const aOk = bearish ? a.close < a.open && a.close < level : a.close > a.open && a.close > level
    const bOk = bearish ? b.close < b.open && b.close < level : b.close > b.open && b.close > level
    if (aOk && bOk) return [i, i + 1]
  }
  return undefined
}

// A candidate break for one direction, paired with its recency (`age` = bars between its second
// break candle and the end of the array -- smaller is fresher, same definition detectBos always
// used internally).
export interface BosCandidate {
  event: BosEvent
  age: number
}

function detectUptrendBreak(h4Candles: OhlcCandle[]): BosCandidate | undefined {
  const lows = findSwingLows(h4Candles)
  const hl = mostRecentHigherLow(lows)
  if (!hl) return undefined
  const brk = findConsecutiveBreak(h4Candles, hl.index + 1, hl.price, true)
  if (!brk) return undefined
  const [i1, i2] = brk
  const age = h4Candles.length - 1 - i2
  if (age > STALE_BOS_BARS) return undefined
  return {
    age,
    event: {
      brokenDirection: 'UPTREND',
      newDirection: 'SHORT',
      level: hl.price,
      levelTime: hl.time,
      breakCandleTimes: [h4Candles[i1].time, h4Candles[i2].time],
    },
  }
}

// Mirror of detectUptrendBreak.
function detectDowntrendBreak(h4Candles: OhlcCandle[]): BosCandidate | undefined {
  const highs = findSwingHighs(h4Candles)
  const lh = mostRecentLowerHigh(highs)
  if (!lh) return undefined
  const brk = findConsecutiveBreak(h4Candles, lh.index + 1, lh.price, false)
  if (!brk) return undefined
  const [i1, i2] = brk
  const age = h4Candles.length - 1 - i2
  if (age > STALE_BOS_BARS) return undefined
  return {
    age,
    event: {
      brokenDirection: 'DOWNTREND',
      newDirection: 'LONG',
      level: lh.price,
      levelTime: lh.time,
      breakCandleTimes: [h4Candles[i1].time, h4Candles[i2].time],
    },
  }
}

// Picks the more recent (smaller `age`) of the two candidates. Exported so the tie rule below is
// directly unit-testable on synthetic inputs (see the comment on why a real tie can't be
// constructed from actual candles).
//
// TIE RULE: on an exact age tie, SHORT wins. This branch is unreachable from detectBos's real
// candle scanning -- a tie requires both candidates' SECOND break candle to be the SAME array
// index, but findConsecutiveBreak requires that candle to be simultaneously bearish (close <
// open, the uptrend-break/SHORT condition) and bullish (close > open, the downtrend-break/LONG
// condition), which is a contradiction (and if close === open, neither condition holds, so
// neither candidate would exist at all). Kept explicit and deterministic anyway -- defensive
// against that invariant ever changing, not a case this code expects to hit -- and picking SHORT
// preserves the pre-fix ordering in this theoretical case rather than an arbitrary new default.
export function pickMoreRecentBreak(short: BosCandidate | undefined, long: BosCandidate | undefined): BosEvent | undefined {
  if (!short) return long?.event
  if (!long) return short.event
  return long.age < short.age ? long.event : short.event
}

// Detects a Break of Structure from H4 candles. Evaluates BOTH the uptrend-break (-> SHORT) and
// downtrend-break (-> LONG) cases and returns whichever is more recent (see pickMoreRecentBreak).
//
// This is NOT a synthetic edge case: it's ordinary price action. A downtrend reversing into an
// uptrend (or vice versa) routinely leaves a stale structural break in the OLD direction sitting
// in the candle history alongside a fresh break in the NEW direction, both inside
// STALE_BOS_BARS -- e.g. a Higher Low broken days ago (declining into the reversal) next to a
// Lower High broken hours ago (confirming it). Evaluating only one branch and returning
// immediately (the pre-2026-08-06 behavior) meant whichever direction happened to be checked
// first -- SHORT, unconditionally -- always won, even when the LONG break was the one price
// actually followed. Confirmed live on USD_CHF H1 2026-08-06: a 14-bar-old SHORT break and an
// 8-bar-old LONG break both qualified; the old code returned the stale SHORT while price rallied
// on the fresh LONG.
export function detectBos(h4Candles: OhlcCandle[]): BosEvent | undefined {
  const short = detectUptrendBreak(h4Candles)
  const long = detectDowntrendBreak(h4Candles)
  return pickMoreRecentBreak(short, long)
}

// First entry after a confirmed BOS: the first fractal swing (high for a SHORT/uptrend-break,
// low for a LONG/downtrend-break) confirmed after the second break candle.
//
// DESIGN CHOICE beyond the doc's literal text: the doc only says "first entry = first Lower High
// after BOS" (mirrored) -- it does not further qualify the Lower High's price relative to the
// broken level, and this implementation does NOT add one. This function takes the first confirmed
// swing after the break with no additional price-vs-level filter, and relies on the geometry guard
// below to reject any case where that doesn't hold up as a same-direction setup: the entry swing
// is expected to be a genuine retest-and-reject of the just-broken level from its new side (the
// swing forms *between* the level and the stop), which is what puts the level<->entrySwing leg on
// the correct side to project the targets below beyond the level, in the trade's direction, rather
// than back toward entry.
export function findFirstEntryAfterBos(
  h4Candles: OhlcCandle[],
  bos: BosEvent,
  pair: string,
  opts?: BosEntryOptions,
): BosSetup | undefined {
  const breakEndIndex = h4Candles.findIndex((c) => c.time === bos.breakCandleTimes[1])
  if (breakEndIndex === -1) return undefined // bos wasn't produced from (a prefix of) this candle set

  const direction = bos.newDirection
  const swings = direction === 'SHORT' ? findSwingHighs(h4Candles) : findSwingLows(h4Candles)
  const entrySwing = swings.find((s) => s.index > breakEndIndex)
  if (!entrySwing) return undefined

  // FRESHNESS: same convention as continuation.ts -- this is a live-entry signal, so the entry
  // swing must be confirmed within the last 3 completed candles of the array.
  const freshCutoff = h4Candles.length - ENTRY_FRESHNESS_WINDOW
  if (entrySwing.index < freshCutoff) return undefined

  // REAL-TIME FRESHNESS BOUND: reject a swing that only passes the bar-count check because a
  // weekend close suppressed candle prints (see entryTooStale's doc above). Timeframe-derived so
  // this also binds correctly when h4Candles is actually an H1 series (intraday-BOS reuse). Skipped
  // only if timestamps fail to parse (defensive; live OANDA candles always have valid ISO times).
  if (entryTooStale(h4Candles, entrySwing.time)) return undefined

  const swingCandle = h4Candles[entrySwing.index]
  const entry = swingCandle.close
  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  // Stop sits beyond the swing's own wick extreme (SwingPoint.price IS that extreme -- .high for
  // a swing high, .low for a swing low, per swings.ts), plus the buffer.
  const structuralStop = direction === 'SHORT' ? entrySwing.price + buffer : entrySwing.price - buffer

  // ATR STOP FLOOR (2026-08-20), OPT-IN and currently used by the INTRADAY path only.
  //
  // The structural stop above is derived from one candle's close-to-wick distance, which on H1 is
  // routinely far below the pair's actual volatility: measured across ~3yr/11 pairs, intraday BOS
  // stops ran a median 0.73x H1 ATR(14) with 70.3% of them under 1x ATR -- i.e. most stops sat
  // inside one ordinary hour's range and were being taken out by noise rather than by the thesis
  // failing. Enforcing a floor of `mult` x ATR (measured from ENTRY, not from the swing) moved the
  // realistic-fill (Arm D) gated result from -0.128R/702 trades to +0.047R/227 trades, win rate
  // 24.8% -> 32.6%, and pairs-positive 3/11 -> 6/11 -- monotonic across floors of 1.0/1.5/2.0x.
  //
  // Deliberately NOT applied on H4: the same sweep measured H4 as flat-to-worse at every floor
  // (baseline +0.054R -> +0.049 at 1.0x -> +0.049 at 1.5x -> -0.007R at 2.0x), which is consistent
  // with H4 structural stops already running a median 1.33x ATR with only 31% under 1x. So this is
  // a parameter, not a new default -- callers opt in, and `findBosSetup`'s H4 callers pass nothing,
  // leaving their output byte-identical.
  //
  // HONEST BOUNDS: +0.047R is approximately breakeven, not an edge -- it removes most of the loss
  // rather than creating profit, and it costs frequency (19.2 -> 6.2 gated trades/month). The
  // absolute level also sits within this harness's own measurement variance (two independent
  // scripts disagreed by ~0.05R on an identical baseline cell); the -0.128 -> +0.047 SWING is
  // larger than that noise, so the direction is trustworthy while the level is not.
  //
  // No lookahead: ATR is computed only from `h4Candles`, the same already-closed array the detector
  // reads for everything else.
  let stop = structuralStop
  if (opts?.atrStopFloorMult && opts.atrStopFloorMult > 0) {
    const atr = atr14(h4Candles)
    if (atr !== undefined && atr > 0) {
      const floorDistance = opts.atrStopFloorMult * atr
      if (floorDistance > Math.abs(structuralStop - entry)) {
        stop = direction === 'SHORT' ? entry + floorDistance : entry - floorDistance
      }
    }
  }

  const level = bos.level
  // Measured move, projected BEYOND the level (2026-08-03 fix): T1/T2 used to be
  // [level, 2*level - entrySwing.price] -- T1 was the level itself, a zero-projection round trip
  // back to the price the trade already broke through (a live 2026-08-03 USD/JPY alert priced T1
  // only 8.4 pips from entry against 34.5 pips of risk, R:R 0.24). Mirrors continuation.ts's
  // computeTargets in spirit (project the same distance the setup's own reference leg covered, then
  // 1.5x that distance for T2) but the reference leg here is level<->entrySwing, not
  // level<->opposing H4 swing, since the doc's BOS/first-entry rule doesn't name a second swing to
  // measure from.
  const leg = Math.abs(level - entrySwing.price)
  const targets: [number, number] =
    direction === 'SHORT' ? [level - leg, level - 1.5 * leg] : [level + leg, level + 1.5 * leg]

  // Geometry guard, same convention as continuation.ts's: a stop/target on the wrong side of
  // entry is not a soft warning, it's a setup that shouldn't be reported at all. This is what
  // actually enforces the design choice above -- an entry swing on the level's far side produces
  // targets on the wrong side of entry and gets rejected here rather than returned as a broken
  // setup.
  if (direction === 'SHORT' && !(stop > entry && targets.every((tg) => tg < entry))) return undefined
  if (direction === 'LONG' && !(stop < entry && targets.every((tg) => tg > entry))) return undefined

  return { direction, entry, stop, targets, entrySwing }
}

// Composed one-call form: detect the BOS, then find the first entry after it.
export function findBosSetup(pair: string, h4Candles: OhlcCandle[], opts?: BosEntryOptions): BosSetup | undefined {
  const bos = detectBos(h4Candles)
  if (!bos) return undefined
  return findFirstEntryAfterBos(h4Candles, bos, pair, opts)
}
