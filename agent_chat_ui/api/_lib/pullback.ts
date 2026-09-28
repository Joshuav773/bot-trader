// ============================================================================================
// STATUS: MEASURED AND REJECTED (2026-09-27). NOT WIRED INTO THE SCAN. DO NOT ENABLE.
//
// Built to capture a real missed trade (GBP/USD 2026-09-23, a shallow H1 pullback inside a
// confirmed H4 downtrend that ran +32 pips) and to fix the one structural gap bos.ts has: BOS
// yields ONE entry per break, while ~3.93 counter-trend swings exist per event. Repeatability works
// -- this fires many times per trend, verified structurally and by test -- and the frequency is
// enormous: 41-118 gated trades/month across 11 pairs, versus the shipped system's ~7.
//
// It still does not pay, and it fails in BOTH possible target regimes, which is why it is rejected
// rather than iterated further. Measured ~3yr, 11 pairs, cost-corrected, H4-trend/H1-entry:
//
//   v1, T1 parked AT the impulse extreme (the degenerate-T1 defect bos.ts fixed in Round 12):
//     median intended rrT1 0.96, 51% of setups under 1.0. Win rate 52.8% -- and still negative at
//     every retracement setting on both fill arms (Arm A -0.13 to -0.25R, Arm D -0.34 to -0.50R),
//     0-1 of 11 pairs positive. High win rate, reward too thin to clear spread.
//
//   v2, corrected measured-move projection (T1 one full impulse leg BEYOND the bounce extreme):
//     the defect is genuinely fixed -- median intended rrT1 rises to 2.99-4.01 -- but win rate
//     COLLAPSES to 15.6-19.3%. At a median 3:1 the breakeven win rate is ~25%. Arm A is essentially
//     flat (-0.0045R over 2676 trades at the 50% ceiling); Arm D is clearly negative (-0.20 to
//     -0.24R, 1-2 of 11 pairs positive, portfolio maxDD 367-765R).
//
// The conclusion is about the SETUP, not the arithmetic: a shallow pullback in this system's terms
// does not reliably extend a full impulse leg, so close targets lose to spread and far targets are
// not reached. Arm A landing at breakeven means detection is not random -- it is real structure with
// no exploitable margin once execution is priced in, the same wall Round 13 hit for BOS.
//
// Kept in the repo, tested, and documented rather than deleted, per this codebase's convention for
// measured-and-rejected work (PRZ ladder, reversal entries, the six Round 9 frequency ideas).
// Re-measure before enabling; do not wire it into confluence.ts on the strength of its frequency.
//
// One open, separately-measurable observation: the real GBP/USD 2026-09-23 confirmation candle FAILS
// continuation.ts's checkConfirmation (4.1-pip upper wick against a 12.2-pip body; the rule needs
// wick >= body), so that specific profitable trade would not have alerted even with this detector
// enabled. A "grind lower" confirmation variant is a distinct idea worth its own measurement round.
// ============================================================================================
// Pullback-continuation detection — pure functions, no I/O.
//
// Every existing detector fires ONCE per trend. detectBos (bos.ts) needs an uptrend's Higher Low to
// break; in an already-established downtrend no Higher Low remains, so it fires once per structural
// break and findFirstEntryAfterBos yields exactly one entry (the first counter-swing after the
// break) — never the 2nd, 3rd, or Nth pullback while the trend runs for days. findBreakRetest
// (continuation.ts) needs a two-H4-close break of a level, then a retest of that same price — a
// different, also single-shot shape. Result: ~7 alerts/month across 11 pairs.
//
// This module is the missing repeatable entry: once a higher-timeframe trend is confirmed, ANY
// shallow counter-trend bounce that rejects can be a continuation entry — and unlike BOS, nothing
// here is anchored to a single structural EVENT, so it can fire on every qualifying pullback within
// one trend, not just the first (see REPEATABILITY below).
//
// GROUND TRUTH (2026-09-23 GBP/USD) — verified live against OANDA (fetchCandles) before writing any
// of this, not assumed from the brief:
//   H4/H1 structureDirection: SHORT (confirmed bearish — Lower High + Lower Low). H1 impulse: a
//   confirmed swing high at 06:00 (1.332275) down to the leg's own low at 10:00 (1.327750, see
//   IMPULSE-END SEARCH below for why this isn't itself a "confirmed swing"). Bounce to a Lower High
//   of 1.32963 at 11:00 — a ~42% retracement of that leg (the live numbers put this a couple of
//   points under the ~44% the trade was read at by hand; same ballpark, not a discrepancy). Price
//   then ran to 1.324775 by 15:00, well past where this module's T1/T2 ladder (below) would sit.
//
//   DISCLOSURE, found by calling the real function against the real candles, not assumed: the 11:00
//   candle — and every later candle through 15:00, checked against ITS OWN immediately-preceding
//   candle — does NOT pass continuation.ts's checkConfirmation (imported, not reimplemented) when
//   checked against 1.32963 as the level. Upper wick 4.1 pips vs a 12.2-pip body (wick must be >=
//   body); engulfing misses the prior candle's own body-top by roughly half a pip, and the same
//   near-miss repeats on the following candles through 15:00. This was a smooth, orderly grind
//   lower, not a sharp V-shaped rejection candle — checkConfirmation's wick-or-engulf convention,
//   built for a retest-and-reject at a break-retest level, is a poor shape match for this specific
//   real instance even though every structural fact above it (bearish H4 structure, a shallow
//   retracement, a resumed downtrend) checks out exactly as read. checkConfirmation is reused here
//   completely UNMODIFIED regardless (the brief: "reuse the same shape rules rather than inventing
//   new ones") — this is a disclosed, measured gap, not something silently patched around. See
//   __tests__/pullback.test.ts's ground-truth case for how this is tested (a fixture matching the
//   same structural facts, with the confirmation candle's shape adjusted to actually clear the same,
//   unmodified checkConfirmation the live candle does not).

import { pipSize, type Direction } from './trade-math.js'
import { findSwingHighs, findSwingLows, structureDirection, type OhlcCandle, type SwingPoint } from './swings.js'
import { checkConfirmation } from './continuation.js'

export interface PullbackSetup {
  direction: Direction
  entry: number
  stop: number
  targets: [number, number]
  impulseStart: SwingPoint
  impulseEnd: { index: number; time: string; price: number }
  bounceExtreme: SwingPoint
  retracementPct: number
  confirmation: { type: string; pass: boolean }
}

export interface PullbackOptions {
  // Step 3 of the brief: the counter-trend bounce must retrace no more than this fraction of the
  // impulse leg it's correcting. Overridable so the retracement/frequency curve can be swept
  // (measured at 38.2/50/61.8/78.6% — see the measurement report) without editing this file.
  maxRetracementPct?: number
}

// T2's projection multiple, as a multiple of the impulse leg measured from the bounce extreme. 1.5
// mirrors continuation.ts's computeTargets rather than being independently derived, so it is a
// convention inherited on purpose and flagged as a sweep candidate, not a measured optimum.
export const T2_PROJECTION_MULTIPLE = 1.5

// DEFAULT retracement ceiling (step 3): a bounce that gives back more than half the impulse it's
// correcting reads as a candidate reversal, not a shallow continuation pullback — the same
// "possible reversal, not a continuation" line the brief draws. Exported + documented, swept (not
// asserted optimal) in the measurement round.
export const DEFAULT_MAX_RETRACEMENT_PCT = 0.5

// Bounce-extreme fractal width — deliberately TIGHTER (a 3-bar fractal, both sides relaxed to 1)
// than the repo's structural-swing default of 2 (a 5-bar fractal). Confirmed against the GBP/USD
// 2026-09-23 case above: the repo default fails to flag the 11:00 bounce high at all, because the
// candle 2 bars to its LEFT (09:00) wicks intrabar above it while still being part of the down-leg
// — lookaround=2 requires that left candle to have a LOWER high, which it doesn't. lookaround=1
// clears that stray wick while still requiring one real candle of confirmation on each side. Not
// used for impulseStart (below) — that reference point is older and doesn't trade freshness against
// noise the same way.
export const PULLBACK_LOOKAROUND = 1

// Stop buffer beyond the bounce extreme — same 2-pip precedent as bos.ts's STOP_BUFFER_PIPS (there,
// measured to beat a 5-pip buffer on expectancy, trade count, AND drawdown). This module has no
// sweep of its own yet, so it borrows the already-measured value rather than guessing a fresh one.
export const STOP_BUFFER_PIPS = 2

// FRESHNESS (bar-count): same ENTRY_FRESHNESS_WINDOW/FRESHNESS_WINDOW convention as
// bos.ts/continuation.ts — a live-entry signal, not a history report, so the confirmation candle
// must be one of the last FRESHNESS_WINDOW completed candles.
const FRESHNESS_WINDOW = 3

// REAL-TIME FRESHNESS BOUND — this repo has been bitten twice by array-index-only freshness
// (bos.ts, 2026-07-20: a Friday swing still reads "fresh" Monday because candles don't print over
// the weekend; continuation.ts, 2026-07-24: the same gap, ported over). Own copy here, matching
// both modules' existing convention of each detector keeping its own copy rather than importing a
// shared private helper (continuation.ts's confirmationTooStale is its own copy of bos.ts's
// entryTooStale, not an import of it). Timeframe-derived (the smallest positive gap between
// consecutive candles) so this binds correctly whether ltfCandles is H1 (H4-trend config) or M15
// (H1-trend config) — a no-op mid-week, only binds across a weekend gap.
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
  return lastMs - entryMs > FRESHNESS_WINDOW * intervalMs
}

// The most recent swing in `swings` whose index is strictly before `beforeIndex` — used to find the
// confirmed, older swing that started the current impulse leg (a swing high for SHORT, a swing low
// for LONG), searching backward from "now" exactly like bos.ts's mostRecentHigherLow/
// mostRecentLowerHigh do.
function mostRecentBefore(swings: SwingPoint[], beforeIndex: number): SwingPoint | undefined {
  for (let i = swings.length - 1; i >= 0; i--) {
    if (swings[i].index < beforeIndex) return swings[i]
  }
  return undefined
}

// REPEATABILITY (the point of this module, vs. bos.ts's single-shot design): nothing here is
// anchored to one structural EVENT. `bounceExtreme`/`impulseStart`/`impulseEnd` are all re-derived
// fresh from whatever ltfCandles the caller passes on every call — as a trend runs for days and
// throws off pullback after pullback, each call against a later window naturally picks up the
// freshest relaxed swing as `bounceExtreme`, pairs it with whichever confirmed swing precedes it,
// and re-measures the leg between them. There is no persisted "first entry" to keep returning.
function findPullbackForDirection(
  pair: string,
  ltf: OhlcCandle[],
  direction: Direction,
  opts?: PullbackOptions,
): PullbackSetup | undefined {
  const maxRetracement = opts?.maxRetracementPct ?? DEFAULT_MAX_RETRACEMENT_PCT

  // Step 2 (impulse leg) + the bounce extreme, both on the LOWER timeframe per the brief.
  // SHORT: bounceExtreme is a swing HIGH (a candidate Lower High); impulseStart is the older,
  // confirmed swing HIGH the down-leg fell from (same type as bounceExtreme, just less freshness-
  // sensitive so it keeps the repo's normal confirmed fractal). LONG mirrors with lows.
  const relaxed = direction === 'SHORT' ? findSwingHighs(ltf, PULLBACK_LOOKAROUND, PULLBACK_LOOKAROUND) : findSwingLows(ltf, PULLBACK_LOOKAROUND, PULLBACK_LOOKAROUND)
  if (relaxed.length === 0) return undefined
  const bounceExtreme = relaxed[relaxed.length - 1]

  const confirmed = direction === 'SHORT' ? findSwingHighs(ltf) : findSwingLows(ltf)
  const impulseStart = mostRecentBefore(confirmed, bounceExtreme.index)
  if (!impulseStart) return undefined

  // IMPULSE-END SEARCH: the leg's own extreme between impulseStart and bounceExtreme (exclusive of
  // both), NOT a separately-confirmed swing. A still-grinding trend routinely has no confirmed
  // bilateral swing at its most recent extreme at all — verified against the GBP/USD case above:
  // every candidate low between 07:00 and 10:00 gets undercut by the very next candle before two
  // confirming bars can print (10:00's own low undercuts 09:00's; 11:00's undercuts 10:00's), so
  // there is no confirmed swing low anywhere near "the impulse's own low" while the leg is still
  // live. Requiring one here would make this detector fire almost never on exactly the ordinary
  // case it exists to catch — a trend that hasn't paused long enough to leave a textbook fractal.
  let impulseEndIdx = -1
  let impulseEndPrice = direction === 'SHORT' ? Infinity : -Infinity
  for (let idx = impulseStart.index + 1; idx < bounceExtreme.index; idx++) {
    const v = direction === 'SHORT' ? ltf[idx].low : ltf[idx].high
    if (direction === 'SHORT' ? v < impulseEndPrice : v > impulseEndPrice) {
      impulseEndPrice = v
      impulseEndIdx = idx
    }
  }
  if (impulseEndIdx === -1) return undefined // no candles between start and bounce -- no real leg

  const impulseSize = direction === 'SHORT' ? impulseStart.price - impulseEndPrice : impulseEndPrice - impulseStart.price
  if (impulseSize <= 0) return undefined // degenerate: not a real leg in the trend direction

  // Step 3: retracement depth.
  const retracementPct =
    direction === 'SHORT' ? (bounceExtreme.price - impulseEndPrice) / impulseSize : (impulseEndPrice - bounceExtreme.price) / impulseSize
  if (!(retracementPct > 0 && retracementPct <= maxRetracement)) return undefined

  // Step 4: rejection/confirmation candle. Same 2-candle convention as continuation.ts's
  // findConfirmation: try the bounce-extreme candle itself (vs its own prior candle), else the
  // candle immediately after (vs the bounce-extreme candle) -- checkConfirmation imported and
  // called completely unmodified (see file header's disclosure on the GBP/USD ground-truth case).
  const candidates = [bounceExtreme.index, bounceExtreme.index + 1]
  let confirmedIdx = -1
  let confirmation: { type: string; pass: boolean } | undefined
  for (const idx of candidates) {
    if (idx <= 0 || idx >= ltf.length) continue
    const res = checkConfirmation(ltf[idx], ltf[idx - 1], bounceExtreme.price, direction)
    if (res.pass) {
      confirmedIdx = idx
      confirmation = res
      break
    }
  }
  if (confirmedIdx === -1 || !confirmation) return undefined

  // Step 5: freshness (bar-count, then real-elapsed-time).
  const freshCutoff = ltf.length - FRESHNESS_WINDOW
  if (confirmedIdx < freshCutoff) return undefined
  if (entryTooStale(ltf, ltf[confirmedIdx].time)) return undefined

  // Step 7: geometry.
  const entry = ltf[confirmedIdx].close
  const buffer = STOP_BUFFER_PIPS * pipSize(pair)
  const stop = direction === 'SHORT' ? bounceExtreme.price + buffer : bounceExtreme.price - buffer

  // Targets: T1 at the prior swing extreme the impulse made (impulseEnd itself); T2 a measured-move
  // projection -- one more leg-length of the same size beyond T1. This is a different ladder shape
  // than continuation.ts's computeTargets (which projects T1 itself one leg BEYOND its reference
  // level) -- here T1 is a level price already exists at (no projection needed), and T2 is the
  // first genuinely-projected target. See file header: in the GBP/USD ground-truth numbers T1 sits
  // only ~2.5 pips from entry (a real, disclosed thinness this module does not guard against beyond
  // the wrong-side check below -- bos.ts hit the same "T1 degenerate" lesson in its own history and
  // fixed it by projecting T1 itself; this module follows the brief's literal instruction instead
  // and lets the measurement round report whether that's a systemic problem or a one-off).
  // MEASURED-MOVE PROJECTION (corrected 2026-09-27 after the first version measured NEGATIVE at every
  // retracement setting on both fill arms, 0-1 of 11 pairs positive). The original ladder put T1 AT
  // impulseEnd -- the prior swing extreme the impulse made. That is the identical degenerate-T1 defect
  // bos.ts carried until 2026-08-04: a target parked on a level the trade has already nearly reached,
  // rather than a projection beyond it. The diagnostic was unambiguous: median intended rrT1 was 0.96
  // with 51% of setups under 1.0 and 27% under 0.5, so a 53-60% win rate still lost money after spread.
  // A T2-only probe on the same population came back near-breakeven (+0.001R, 5/11 positive), which is
  // the tell that the targets, not the detection, were what was broken.
  //
  // Corrected ladder projects the impulse leg BEYOND the bounce extreme, mirroring continuation.ts's
  // computeTargets (which projects past the broken level, never at it):
  //   SHORT: T1 = bounceExtreme - impulseSize,  T2 = bounceExtreme - T2_PROJECTION_MULTIPLE*impulseSize
  // Verified by hand against the GBP/USD 2026-09-23 ground truth before being written:
  //   impulse 37.3 pips, entry 1.32800, stop 1.32983 (risk 18.3) -> T1 1.32590 (R:R 1.15),
  //   T2 1.32404 (R:R 2.17); that session's actual low was 1.324775, so T1 HIT. Under the old ladder
  //   the same setup priced T1 ~2.5 pips from entry and could never clear the 1.0 floor.
  const t1 = direction === 'SHORT' ? bounceExtreme.price - impulseSize : bounceExtreme.price + impulseSize
  const t2 =
    direction === 'SHORT'
      ? bounceExtreme.price - T2_PROJECTION_MULTIPLE * impulseSize
      : bounceExtreme.price + T2_PROJECTION_MULTIPLE * impulseSize
  const targets: [number, number] = [t1, t2]

  // Geometry guard, same convention as bos.ts/continuation.ts: a stop/target on the wrong side of
  // entry is not a soft warning, it's a setup that shouldn't be reported at all.
  if (direction === 'SHORT' && !(stop > entry && targets.every((tg) => tg < entry))) return undefined
  if (direction === 'LONG' && !(stop < entry && targets.every((tg) => tg > entry))) return undefined

  return { direction, entry, stop, targets, impulseStart, impulseEnd: { index: impulseEndIdx, time: ltf[impulseEndIdx].time, price: impulseEndPrice }, bounceExtreme, retracementPct, confirmation }
}

// Step 1 (trend filter) + public entry point. structureDirection can only ever agree with ONE
// direction at a time (or neither), so there's no ordering/tie question the way bos.ts's
// pickMoreRecentBreak has to resolve — at most one of the two branches below can ever run past its
// own structureDirection check.
export function findPullbackContinuation(
  pair: string,
  htfCandles: OhlcCandle[],
  ltfCandles: OhlcCandle[],
  opts?: PullbackOptions,
): PullbackSetup | undefined {
  const direction = structureDirection(htfCandles)
  if (direction === 'SHORT') return findPullbackForDirection(pair, ltfCandles, 'SHORT', opts)
  if (direction === 'LONG') return findPullbackForDirection(pair, ltfCandles, 'LONG', opts)
  return undefined
}
