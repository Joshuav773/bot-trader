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
//
// LEVER 2 (2026-09-26, freshness-window sweep): `freshnessWindow` now overrides the multiple used
// for the real-time bound, defaulting to ENTRY_FRESHNESS_WINDOW so every existing call site (which
// never passes this) reproduces the original bound byte-for-byte. This must scale WITH whatever bar
// count findFirstEntryAfterBos is using for the bar-count freshness check itself -- a wider
// bar-count window with a real-time bound still pinned to 3 bars would silently reintroduce the
// exact weekend-defeat failure mode this function exists to catch (a widened bar-count window makes
// a Friday swing look "fresher" for longer, so the real-time guard must widen by the same factor to
// keep catching it).
function entryTooStale(candles: OhlcCandle[], entryTime: string, freshnessWindow: number = ENTRY_FRESHNESS_WINDOW): boolean {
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
  return lastMs - entryMs > freshnessWindow * intervalMs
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
// gate on stop mismatch. 2.0 was the measured best of an initial {1.0, 1.5, 2.0} sweep on
// realistic fills; a wider Round 15 (2026-09-10) sweep to {2.0, 2.5, 3.0, 4.0} found 3.0 the best
// choice for BREADTH (8/11 pairs positive vs 2.5x's 6/11, top-2-pair concentration 86% vs 98%),
// even though 2.5x measured a higher total R and lower drawdown -- see the Round 15 note above the
// ATR-floor logic in findFirstEntryAfterBos for the numbers, and CLAUDE.md's Round 15 entry for the
// full table and honest caveats.
export const INTRADAY_ATR_STOP_FLOOR = 3.0

// Entry-freshness window used ONLY by the intraday (H1) callers, exported as the single source of
// truth the same way INTRADAY_ATR_STOP_FLOOR is -- confluence.ts's scan-time detection and
// validate-bos-intraday.ts's server-side re-detection must pass the identical value or every alert
// fails re-detection. ENTRY_FRESHNESS_WINDOW (3) stays the default for the H4 path, which was not
// measured with this lever. 6 was chosen by measurement, not convention: at a realistic fill it was
// the single best per-trade cell on the intraday path (avg R -0.0003, effectively breakeven, vs the
// shipped -0.0272) and combined with retryLaterSwings gave 6.16 -> 10.60 trades/month at a LOWER
// portfolio drawdown. The mechanism it fixes is arithmetic: findSwingHighs' 2-bar right-side
// confirmation lag eats 2 of ENTRY_FRESHNESS_WINDOW's 3 bars, leaving exactly ONE usable bar -- a
// window narrower than the live scan's own ~2h cadence, so signals expired before they were looked
// for. Re-measure before changing it.
export const INTRADAY_ENTRY_FRESHNESS_WINDOW = 6

// T2-EXIT-RESCUE REACHABILITY FIX -- see the long comment at the target-ladder derivation in
// findFirstEntryAfterBos for the full derivation of why the OLD `level +/- 1.5*leg` formula made
// validate-bos.ts's T2-only rescue mathematically unreachable (verified: 0/100 real BOS signals
// ever rescued). T2_FALLBACK_REWARD_MULTIPLE is the multiple of T1's OWN reward-from-entry used
// when no real structural swing beyond T1 exists yet to anchor T2 to instead. Because rrT1 and
// rrT2 share the same `risk` denominator in checkRR, this GUARANTEES rr(T2) = 2.5 * rr(T1) exactly
// whenever the fallback is used -- opening a real, non-empty rescue window: any setup whose full
// check fails with rrT1 in [2.0/2.5, 1.0) = [0.8, 1.0) now clears the T2-only floor (rrT2 >= 2.0)
// instead of being discarded outright. 2.5 is chosen as comfortably clear of the 2.0 floor (so
// floating-point/ pip-rounding on a real fill can't tip a should-rescue setup back under it) without
// being so large that the fallback rarely fires in practice -- unlike leg-based scaling, THIS ratio
// is exact and risk-independent by construction, so there's no measurement-dependent "right"
// value here the way there was for e.g. STOP_BUFFER_PIPS or INTRADAY_ATR_STOP_FLOOR.
const T2_FALLBACK_REWARD_MULTIPLE = 2.5

// DEGENERATE-GEOMETRY GUARD threshold -- see its use at the end of findFirstEntryAfterBos. Real
// live-journal examples of the ATR-floor/leg mismatch measured reward(T1)/risk ratios of roughly
// 0.02, 0.04, and 0.25; 0.25 is set to clearly catch the first two (obviously degenerate, a target
// closer to noise than to a real second reference point) while leaving genuinely "thin but not
// nonsensical" targets to checkRR's own (more lenient) 1.0/2.0 R:R floors to adjudicate.
const MIN_T1_REWARD_TO_STOP_RATIO = 0.25

// Options for the entry/stop derivation. Everything here is opt-in: omitting `opts` entirely must
// reproduce the pre-2026-08-20 behaviour byte-for-byte, which is what keeps the H4 callers (and
// every published H4 baseline) unchanged while the intraday path opts into the ATR stop floor.
//
// 2026-09-26 (three alert-volume levers, see the long comment above findFirstEntryAfterBos's
// candidate-search loop): retryLaterSwings, entryFreshnessWindow, and entrySwingRightLookaround
// were added the same day for the same reason as atrStopFloorMult originally was -- each is
// independently measured and independently roll-backable, and the two existing no-opts callers
// (validate-bos.ts, validate-bos-intraday.ts via confluence.ts) must see zero behavioral change.
export interface BosEntryOptions {
  // Minimum stop distance as a multiple of ATR(14), measured from entry. See the long note at the
  // stop derivation in findFirstEntryAfterBos for the measurement behind this and why it is
  // intraday-only.
  atrStopFloorMult?: number
  // LEVER 1: when true, every confirmed counter-trend swing after the break is tried as a candidate
  // entry swing (freshest first), not just the single closest-to-break one. Default (false/undefined)
  // reproduces the original single-candidate behavior exactly.
  retryLaterSwings?: boolean
  // LEVER 2: overrides ENTRY_FRESHNESS_WINDOW (default 3 completed candles) for both the bar-count
  // freshness check and the real-time staleness bound it feeds into entryTooStale.
  entryFreshnessWindow?: number
  // LEVER 3: overrides the `rightLookaround` used ONLY for entry-swing fractal confirmation (not for
  // detecting the BOS structural break itself, which always uses the standard 2-bar fractal).
  // Passing 1 matches the relaxed confirmation this repo already trusts for zone derivation
  // (deriveProvisionalSwingOriginZone) -- cuts the entry-swing confirmation lag from 2 bars to 1.
  // Default 2 reproduces the original entry-swing detection byte-for-byte.
  entrySwingRightLookaround?: number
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

// Real-structure anchor for T2 (see the long comment at the target-ladder derivation in
// findFirstEntryAfterBos). Searches for the most recent CONFIRMED swing of the type that would
// serve as a target -- swing lows for a SHORT, swing highs for a LONG -- that already sits beyond
// `nearTarget` (T1) in the trade's direction: a genuine prior support/resistance level price would
// have to travel through to get there, not a projection. Walks the swing list backward from "now"
// and returns the first (i.e. most recent in time, not necessarily nearest in price) qualifying
// one -- same backward-scan convention as mostRecentHigherLow/mostRecentLowerHigh above. Returns
// undefined when no confirmed swing beyond T1 exists yet, in which case the caller falls back to a
// guaranteed-ratio projection instead (see T2_FALLBACK_REWARD_MULTIPLE).
function nextStructuralTarget(candles: OhlcCandle[], nearTarget: number, direction: Direction): number | undefined {
  const swings = direction === 'SHORT' ? findSwingLows(candles) : findSwingHighs(candles)
  for (let i = swings.length - 1; i >= 0; i--) {
    const qualifies = direction === 'SHORT' ? swings[i].price < nearTarget : swings[i].price > nearTarget
    if (qualifies) return swings[i].price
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
// ALERT-VOLUME LEVERS (2026-09-26, measured against a 3.2-3.8yr/11-pair/282,700-step walk-forward):
// the two largest kills in this function, by a wide margin over the R:R/session/Friday floors
// downstream, were (a) only ever trying the SINGLE closest-to-break confirmed swing and never
// retrying when it wasn't fresh (avg 3.93 correct-type counter-trend swings exist per BOS event,
// 2.93 structurally never considered), and (b) the freshness window (3 bars) minus the swing
// detector's own 2-bar confirmation lag leaving exactly ONE usable bar of freshness. All three
// levers below are opt-in via BosEntryOptions and independently measured/rollback-able -- see
// CLAUDE.md's Round 16 (or the nearest dated entry documenting this sweep) for the actual
// trades/month and Arm-A/Arm-D numbers each was shipped or rejected on.
//
// LEVER 1 -- retryLaterSwings: candidate SELECTION, not a quality relaxation. Every candidate below
// still has to independently clear every existing invariant (freshness, real-time staleness,
// degenerate-geometry guard, geometry guard, the T2 farther-of-structural-or-fallback rule, the ATR
// floor) via buildSetupFromEntrySwing -- nothing about what makes a setup valid changes, only how
// many chances a BOS event gets to produce one. DESIGN CHOICE: freshest-candidate-first, not
// "return every qualifying candidate and let the caller pick" -- the two existing callers
// (validate-bos.ts, validate-bos-intraday.ts) each re-detect a SINGLE claimed setup and compare it
// to ONE candidate; handing them an array would require changing the return shape they depend on,
// which the no-opts-unchanged constraint forecloses. Freshest-first also matches the freshness
// window's own intent (a live-entry signal should prefer its most current read of the retest), and
// only falls back to an older-but-still-fresh candidate when the freshest fails a downstream
// invariant it has nothing to do with freshness (e.g. degenerate geometry) -- so falling back never
// trades a fresher signal for a stale one on quality grounds, only recovers a signal the single-
// candidate design would have discarded outright.
export function findFirstEntryAfterBos(
  h4Candles: OhlcCandle[],
  bos: BosEvent,
  pair: string,
  opts?: BosEntryOptions,
): BosSetup | undefined {
  const breakEndIndex = h4Candles.findIndex((c) => c.time === bos.breakCandleTimes[1])
  if (breakEndIndex === -1) return undefined // bos wasn't produced from (a prefix of) this candle set

  const direction = bos.newDirection

  // LEVER 3 -- entrySwingRightLookaround: relaxes ONLY the entry-swing fractal's right-side
  // confirmation (default 2, matching findSwingHighs/findSwingLows's own default). The BOS
  // structural break's own swing detection (detectUptrendBreak/detectDowntrendBreak, above) is
  // untouched by this option -- relaxing the break's own confirmation is a different, unmeasured
  // change this lever does not make.
  const rightLookaround = opts?.entrySwingRightLookaround ?? 2
  const swings = direction === 'SHORT' ? findSwingHighs(h4Candles, 2, rightLookaround) : findSwingLows(h4Candles, 2, rightLookaround)
  const candidates = swings.filter((s) => s.index > breakEndIndex)
  if (candidates.length === 0) return undefined

  // LEVER 2 -- entryFreshnessWindow: overrides ENTRY_FRESHNESS_WINDOW for both the bar-count check
  // below and the real-time bound entryTooStale derives from the same value (see its doc above for
  // why the two must scale together).
  const freshnessWindow = opts?.entryFreshnessWindow ?? ENTRY_FRESHNESS_WINDOW
  const freshCutoff = h4Candles.length - freshnessWindow

  // LEVER 1 -- retryLaterSwings: default (false/undefined) tries ONLY candidates[0], the single
  // closest-to-break swing `swings.find(...)` always returned before this date -- byte-identical to
  // the pre-2026-09-26 behavior, which is what keeps every existing no-opts caller unchanged. When
  // enabled, every candidate is tried, freshest (highest index) first.
  const tryOrder = opts?.retryLaterSwings ? [...candidates].reverse() : [candidates[0]]

  for (const entrySwing of tryOrder) {
    // FRESHNESS: same convention as continuation.ts -- this is a live-entry signal, so the entry
    // swing must be confirmed within the last `freshnessWindow` completed candles of the array.
    if (entrySwing.index < freshCutoff) continue

    // REAL-TIME FRESHNESS BOUND: reject a swing that only passes the bar-count check because a
    // weekend close suppressed candle prints (see entryTooStale's doc above). Timeframe-derived so
    // this also binds correctly when h4Candles is actually an H1 series (intraday-BOS reuse). Skipped
    // only if timestamps fail to parse (defensive; live OANDA candles always have valid ISO times).
    if (entryTooStale(h4Candles, entrySwing.time, freshnessWindow)) continue

    const setup = buildSetupFromEntrySwing(h4Candles, bos, pair, direction, entrySwing, opts)
    if (setup) return setup
    // else: this candidate failed a downstream invariant (degenerate geometry / wrong-side
    // targets) -- fall through to the next (older, but still within the freshness window)
    // candidate when retryLaterSwings is on; the default single-candidate tryOrder simply ends here.
  }
  return undefined
}

// Builds entry/stop/targets from ONE already-freshness-checked candidate swing. Split out of
// findFirstEntryAfterBos (2026-09-26) so Lever 1's candidate loop can call this once per candidate
// -- the arithmetic and every guard below are unchanged from the pre-split single-candidate version,
// just parameterized on `entrySwing` instead of closing over a single local.
function buildSetupFromEntrySwing(
  h4Candles: OhlcCandle[],
  bos: BosEvent,
  pair: string,
  direction: Direction,
  entrySwing: SwingPoint,
  opts?: BosEntryOptions,
): BosSetup | undefined {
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
  // HONEST BOUNDS (at the time, 2.0x): +0.047R was approximately breakeven, not an edge -- it
  // removed most of the loss rather than creating profit, and cost frequency (19.2 -> 6.2 gated
  // trades/month). The absolute level also sat within this harness's own measurement variance (two
  // independent scripts disagreed by ~0.05R on an identical baseline cell); the -0.128 -> +0.047
  // SWING was larger than that noise, so the direction was trustworthy while the level was not --
  // which is exactly what Round 15 below found: the level wasn't the best one available.
  //
  // ROUND 15 (2026-09-10): the sweep above only compared {1.0, 1.5, 2.0}x and stopped at the top of
  // that range -- it never asked whether a wider floor helps further. A follow-up sweep to
  // {2.0, 2.5, 3.0, 4.0}x, ~39.6 months/11 pairs/cost-corrected, found 2.0x's own Arm D result
  // (-0.0577R/234 trades) sits inside this harness's documented noise band -- flat-to-marginal, not
  // a clean edge -- while carrying the worst drawdown measured for this entry type (52.31R). Both
  // 2.5x (+0.1267R/144 trades, 34.7% win, +18.2R total, maxDD 16.13R) and 3.0x (+0.1610R/96 trades,
  // 37.5% win, +15.5R total, maxDD 18.03R) sit clearly outside that noise band. **3.0x is the one
  // shipped**, chosen over 2.5x for BREADTH rather than raw total: at 2.5x, GBP_JPY and EUR_JPY
  // together supply ~98% of the total with only 6/11 pairs positive; at 3.0x the top two pairs
  // supply ~86% with 8/11 pairs positive. The owner's reasoning: breadth is what survives a regime
  // change, and this is the same single-pair-dependency trade-off Round 13 flagged for H4 Arm D's
  // AUD_JPY concentration. Shipping 3.0x over 2.5x trades some total R and drawdown headroom
  // (+18.2R/16.13R at 2.5x vs +15.5R/18.03R at 3.0x) for that broader distribution. Frequency falls
  // further than at 2.5x, 5.9 -> 2.4 gated trades/month. On the SAME idealized (Arm A) fill this
  // file elsewhere assumes, 3.0x is 131 trades/42.0% win/+0.2704R avg/+35.4R total/maxDD 11.44R
  // (2.0x was 371/39.6%/+0.2350R) -- idealized expectancy actually improves at 3.0x, and drawdown
  // improves sharply too; the realistic-fill gain is still primarily a drawdown/breadth effect, not
  // a detection-quality one.
  //
  // BOTH wider floors clear 2.0x's noise band -- 2.5x was NOT passed over because it measured
  // worse. It measured BETTER on total R and drawdown (+18.2R/16.13R vs 3.0x's +15.5R/18.03R) and
  // was passed over anyway, deliberately, for its narrower, two-pair-dependent distribution (6/11
  // positive, ~98% concentration vs 3.0x's 8/11, ~86%).
  // 4.0x was rejected outright: sign-unstable across window lengths (positive on the ~39.6mo
  // window, negative on an independent ~10.2mo window). Cross-window confirmation for 3.0x: the
  // independent ~10.2mo run gave +0.2576R/20 trades, positive in both windows same as 2.5x. Full
  // sweep table (including the passed-over 2.5x row), the rejected T2-rescue-at-H1 and
  // drift-tolerance-variant follow-ups, and an open question this round surfaced about whether
  // validate-bos.ts's H4 T2 rescue is now inert by construction: CLAUDE.md, Round 15.
  //
  // No lookahead: ATR is computed only from `h4Candles`, the same already-closed array the detector
  // reads for everything else.
  let stop = structuralStop
  // Tracks whether the floor actually widened the stop (as opposed to opts being passed but not
  // binding, e.g. a tiny mult on an already-wide structural stop). The degenerate-geometry guard
  // below is scoped to ONLY this case -- see its own comment for why.
  let atrFloorWidened = false
  if (opts?.atrStopFloorMult && opts.atrStopFloorMult > 0) {
    const atr = atr14(h4Candles)
    if (atr !== undefined && atr > 0) {
      const floorDistance = opts.atrStopFloorMult * atr
      if (floorDistance > Math.abs(structuralStop - entry)) {
        stop = direction === 'SHORT' ? entry + floorDistance : entry - floorDistance
        atrFloorWidened = true
      }
    }
  }

  const level = bos.level
  // Measured move, projected BEYOND the level (2026-08-03 fix): T1/T2 used to be
  // [level, 2*level - entrySwing.price] -- T1 was the level itself, a zero-projection round trip
  // back to the price the trade already broke through (a live 2026-08-03 USD/JPY alert priced T1
  // only 8.4 pips from entry against 34.5 pips of risk, R:R 0.24). Mirrors continuation.ts's
  // computeTargets in spirit (project the same distance the setup's own reference leg covered)
  // but the reference leg here is level<->entrySwing, not level<->opposing H4 swing, since the
  // doc's BOS/first-entry rule doesn't name a second swing to measure from. T1 is UNCHANGED by the
  // T2 fix below -- Round 12 already measured that pushing T1 itself further out drops win rate
  // (62% -> 46%), so this fix only touches T2.
  const leg = Math.abs(level - entrySwing.price)
  const t1 = direction === 'SHORT' ? level - leg : level + leg

  // T2 FIX (the T2-exit rescue was mathematically unreachable): the OLD T2 was `level +/- 1.5*leg`
  // -- the SAME leg, scaled from the SAME reference point (the level), by a fixed 1.5x. But R:R is
  // measured from ENTRY, not from the level, and entry sits roughly `leg` distance from the level
  // on the correct side (entry approx= entrySwing.price, and leg = |level - entrySwing.price| by
  // definition) -- so reward(T1) = |entry - t1| approx= 2*leg and reward(T2) = |entry - t2| approx=
  // 2.5*leg, a ratio of only ~1.25x REGARDLESS of the individual setup's geometry (real-signal
  // median measured 1.411x). validate-bos.ts's T2-exit rescue fires when the full [T1,T2] R:R check
  // fails but T2 ALONE clears both floors -- since rrT1 and rrT2 share the same `risk` denominator,
  // rr(T2)/rr(T1) = reward(T2)/reward(T1) exactly, so a ~1.25x reward ratio requires rrT1 >= 1.6 for
  // rrT2 to reach 2.0 -- already past the FULL check's own 1.0 floor. The rescue window was empty by
  // construction. Verified empirically against 100 real live-journal BOS signals: 0 rescues fired.
  //
  // Fix, in two tiers:
  //   1. PREFER real structure: the next confirmed swing of the target's own type (a swing low for
  //      a SHORT, swing high for a LONG) that already sits beyond T1 in the trade's direction -- a
  //      genuine prior support/resistance level price would have to travel through, not a blind
  //      projection. This is deliberately preferred over "just use a bigger multiplier" (which
  //      would work mathematically -- see the fallback below -- but Round 12 already showed that
  //      making a target arbitrarily harder to reach costs win rate for no offsetting reason; a
  //      real structural level at least has a reason to expect price might reach it).
  //   2. FALL BACK, only when no such swing exists yet, to a projection off T1's OWN reward from
  //      entry (not off `leg`): T2 = entry +/- T2_FALLBACK_REWARD_MULTIPLE * reward(T1). Because
  //      the shared `risk` denominator cancels in the ratio (see above), this GUARANTEES
  //      rr(T2) = T2_FALLBACK_REWARD_MULTIPLE * rr(T1) exactly, with no approximation -- unlike the
  //      old leg-based formula, it can't silently produce a sub-2x ratio depending on how close
  //      entry happens to sit to entrySwing.price for a given setup.
  const structuralT2 = nextStructuralTarget(h4Candles, t1, direction)
  const rewardT1 = Math.abs(entry - t1)
  const fallbackT2 = direction === 'SHORT' ? entry - T2_FALLBACK_REWARD_MULTIPLE * rewardT1 : entry + T2_FALLBACK_REWARD_MULTIPLE * rewardT1
  // Take whichever of the two sits FARTHER from entry. `nextStructuralTarget` only requires a swing
  // to be *somewhere* beyond T1, with no minimum distance -- so a swing sitting 1 pip past T1 would
  // make rr(T2) ~= rr(T1), reintroducing the exact sub-2x ratio defect this whole fix exists to
  // remove, and the T2 rescue would silently die again the same way it died in Round 12. Preferring
  // the farther of the two keeps a real structural level whenever structure genuinely IS the
  // farther target, and otherwise falls back to the guaranteed ratio -- so
  // rr(T2) >= T2_FALLBACK_REWARD_MULTIPLE * rr(T1) holds unconditionally.
  const t2 =
    structuralT2 === undefined
      ? fallbackT2
      : direction === 'SHORT'
        ? Math.min(structuralT2, fallbackT2)
        : Math.max(structuralT2, fallbackT2)
  const targets: [number, number] = [t1, t2]

  // DEGENERATE-GEOMETRY GUARD (the leg-vs-widened-stop defect): the ATR stop floor above widens
  // the STOP to defend against noise, but the target ladder above is still sized off `leg` -- the
  // post-break retracement's own (often tiny) size, unrelated to the pair's actual volatility. Real
  // live-journal tickets hit exactly this: risk 23.0p / T1 reward 0.5p, risk 33.8p / T1 reward
  // 1.2p, risk 38.9p / T1 reward 9.9p -- reward(T1)/risk ratios of roughly 0.02, 0.04, 0.25. All
  // three were correctly rejected downstream by checkRR's rrT1 >= 1.0 floor, so nothing broken ever
  // reached a live order -- but "T1 is 0.5 pips away" is not a real second reference point and
  // should never even be CONSTRUCTED, let alone handed to a caller as a signal to display:
  // confluence.ts surfaces the raw BosSetup as a scan signal before validate-bos-intraday.ts's gate
  // ever runs on it. Scoped to ONLY the case where the ATR floor actually widened the stop
  // (`atrFloorWidened`) -- this is specifically an ATR-floor/leg scale mismatch, not a general H4
  // tightening: H4 never sets atrStopFloorMult, so H4 callers see zero behavioral change from this
  // guard. 0.25 sits comfortably above the two clearly-degenerate real examples (~0.02, ~0.04) and
  // right at the edge of the third (~0.25) -- deliberately conservative so this only rejects setups
  // that are arithmetically closer to noise than to a real second reference point, leaving merely
  // "thin" targets (which checkRR's own, more lenient 1.0/2.0 floors are the correct place to
  // adjudicate) alone.
  if (atrFloorWidened) {
    const risk = Math.abs(entry - stop)
    if (risk > 0 && rewardT1 < MIN_T1_REWARD_TO_STOP_RATIO * risk) return undefined
  }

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
