// The Three-Phase Framework, as code. See agents/forex-trader/context/SESSION_PLAYBOOK.md
// "Post-News Entry Rule — The Three-Phase Framework": origin was the 2026-07-02 NFP loss
// (-$78.84) — entries were placed 2hr after the spike peak, mid-correction, fighting mean
// reversion. "The move peaked" was mistaken for "the move finished." This module makes the
// three-phase read (and Phase-3 exhaustion confirmation) mechanical instead of prose the model
// can talk itself past.

import { findSwingHighs, findSwingLows, type OhlcCandle } from './swings.js'
import type { CalendarEvent } from './forexfactory.js'

export type NewsPhase = 'IMPULSE' | 'CORRECTION' | 'CONTINUATION_WINDOW' | 'EXPIRED'

// Doc timings (SESSION_PLAYBOOK.md):
//   Phase 1 IMPULSE      0–~90 min after release   The spike. Do NOT chase.
//   Phase 2 CORRECTION   ~90 min–3 hr              Unwind. Do NOT enter — fighting mean reversion.
//   Phase 3 CONTINUATION only if confirmed          "usually 2–3hr after the peak" per the doc.
// The doc leaves Phase 3's upper edge open ("only if confirmed"); this module reuses the
// system's existing news-hold-window convention (validate-setup.ts's NEWS_HOLD_WINDOW_HOURS,
// itself "the midpoint of the plan's ~12-14h hold window") as CONTINUATION_WINDOW's outer edge,
// so a single news event has one consistent "still relevant" horizon across the codebase rather
// than a second, independently-tuned number. Beyond that, the event is stale enough that any
// remaining move is no longer meaningfully "the news move" — EXPIRED.
export const IMPULSE_END_MIN = 90
export const CORRECTION_END_MIN = 180 // 3 hr
export const CONTINUATION_WINDOW_END_HOURS = 13 // matches validate-setup.ts NEWS_HOLD_WINDOW_HOURS

export function classifyNewsPhase(event: { date: string }, now: Date): { phase: NewsPhase; minutesSinceRelease: number } {
  const releaseTime = new Date(event.date).getTime()
  const minutesSinceRelease = (now.getTime() - releaseTime) / 60000

  // Event hasn't happened yet: not a phase read at all. The existing pre-event 30-min no-entry
  // gate (validate-setup.ts's checkNews) already owns "too close to an upcoming release" — this
  // module only classifies the AFTER side, so future events are reported EXPIRED (out of scope
  // for this framework) with the negative minute count intact for the caller to inspect.
  if (minutesSinceRelease < 0) {
    return { phase: 'EXPIRED', minutesSinceRelease }
  }
  if (minutesSinceRelease <= IMPULSE_END_MIN) {
    return { phase: 'IMPULSE', minutesSinceRelease }
  }
  if (minutesSinceRelease <= CORRECTION_END_MIN) {
    return { phase: 'CORRECTION', minutesSinceRelease }
  }
  if (minutesSinceRelease <= CONTINUATION_WINDOW_END_HOURS * 60) {
    return { phase: 'CONTINUATION_WINDOW', minutesSinceRelease }
  }
  return { phase: 'EXPIRED', minutesSinceRelease }
}

// The rejection-candle shape check mirrors validate-setup.ts's checkRejectionCandle exactly
// (wick >= 1.5x body, closing back in the trade's favor) — this module doesn't re-derive its own
// threshold, it matches the codebase's one existing gate so "confirmed" means the same thing in
// both places.
const REJECTION_WICK_MULTIPLE = 1.5

// Doc's three required confirmations before entering Phase 3 (SESSION_PLAYBOOK.md):
//   1. Price reached a genuine HTF (H4/Daily) demand/supply zone
//   2. H1 rejection candle CLOSED at that zone
//   3. A higher-low (longs) / lower-high (shorts) is forming — corrective micro-structure broken
export function checkPhase3Exhaustion(
  direction: 'LONG' | 'SHORT',
  h1Candles: OhlcCandle[],
  zone: { lo: number; hi: number },
): { confirmed: boolean; missing: string[] } {
  const missing: string[] = []
  const lo = Math.min(zone.lo, zone.hi)
  const hi = Math.max(zone.lo, zone.hi)

  // (a) price reached the zone: some completed candle's range overlaps it.
  const zoneTouches = h1Candles.filter((c) => c.low <= hi && c.high >= lo)
  if (zoneTouches.length === 0) {
    missing.push('price_reached_zone')
  }

  // (b) H1 rejection candle CLOSED at the zone: among the candles that touched the zone, at
  // least one closes back in `direction`'s favor with wick >= 1.5x body — the same shape rule
  // validate-setup.ts's checkRejectionCandle applies, so "rejection candle" means one thing
  // across the codebase.
  const hasRejectionClose = zoneTouches.some((c) => {
    const body = Math.abs(c.close - c.open)
    if (direction === 'LONG') {
      const lowerWick = Math.min(c.open, c.close) - c.low
      return lowerWick >= REJECTION_WICK_MULTIPLE * body && c.close > c.open
    }
    const upperWick = c.high - Math.max(c.open, c.close)
    return upperWick >= REJECTION_WICK_MULTIPLE * body && c.close < c.open
  })
  if (!hasRejectionClose) {
    missing.push('rejection_candle_closed_at_zone')
  }

  // (c) corrective micro-structure broken: a higher-low (LONG) / lower-high (SHORT) forming.
  // lookaround=1 on H1, not the codebase's standard 5-bar (lookaround=2) fractal used everywhere
  // else (swings.ts's distribution guard, zone-origin derivation): those checks read HTF/H4
  // structure, which needs the stricter confirmation to avoid noise. This check is reading
  // MICRO-structure on H1 within a news correction that, by definition, only started 90min-3hr
  // ago — a 2-sided-lookaround-2 fractal often can't form yet inside that short a window, and
  // the doc's ask ("a higher-low is forming") is explicitly about the earliest visible sign of
  // exhaustion, not a fully-confirmed HTF swing. lookaround=1 is the same relaxation
  // swings.ts's deriveProvisionalSwingOriginZone already uses for "freshest swing, real evidence
  // even if not final."
  const MICRO_LOOKAROUND = 1
  if (direction === 'LONG') {
    const lows = findSwingLows(h1Candles, MICRO_LOOKAROUND)
    const higherLowForming = lows.length >= 2 && lows[lows.length - 1].price > lows[lows.length - 2].price
    if (!higherLowForming) missing.push('higher_low_forming')
  } else {
    const highs = findSwingHighs(h1Candles, MICRO_LOOKAROUND)
    const lowerHighForming = highs.length >= 2 && highs[highs.length - 1].price < highs[highs.length - 2].price
    if (!lowerHighForming) missing.push('lower_high_forming')
  }

  return { confirmed: missing.length === 0, missing }
}

// Scans high-impact events for the pair's currencies over the CONTINUATION_WINDOW horizon (13h
// — the system's existing hold-window convention, same as classifyNewsPhase) and blocks entries
// while the freshest one sits in IMPULSE or CORRECTION. CONTINUATION_WINDOW and EXPIRED are not
// blocked here — Phase-3 exhaustion (checkPhase3Exhaustion above) is a separate, explicit check
// the gate integration runs at entry time, not folded into this scan.
export function newsPhaseGuard(
  events: CalendarEvent[],
  currencies: string[],
  now: Date,
): { blocked: boolean; phase?: NewsPhase; reason?: string } {
  const upperCurrencies = currencies.map((c) => c.toUpperCase())
  const candidates = events
    .filter((e) => upperCurrencies.includes((e.country ?? '').toUpperCase()))
    .filter((e) => (e.impact ?? '').toLowerCase() === 'high')
    .map((e) => ({ event: e, classification: classifyNewsPhase(e, now) }))
    // Only past releases within the 13h horizon are relevant to this guard; classifyNewsPhase
    // reports future events as EXPIRED with negative minutes, which the filter below excludes.
    .filter((c) => c.classification.minutesSinceRelease >= 0 && c.classification.phase !== 'EXPIRED')
    // Freshest release first (smallest minutesSinceRelease).
    .sort((a, b) => a.classification.minutesSinceRelease - b.classification.minutesSinceRelease)

  if (candidates.length === 0) return { blocked: false }

  const freshest = candidates[0]
  if (freshest.classification.phase === 'IMPULSE') {
    return {
      blocked: true,
      phase: 'IMPULSE',
      reason:
        `Phase 1 IMPULSE: "${freshest.event.title}" (${freshest.event.country}) released ` +
        `${freshest.classification.minutesSinceRelease.toFixed(0)} min ago. The spike. Do NOT chase.`,
    }
  }
  if (freshest.classification.phase === 'CORRECTION') {
    return {
      blocked: true,
      phase: 'CORRECTION',
      reason:
        `Phase 2 CORRECTION: "${freshest.event.title}" (${freshest.event.country}) released ` +
        `${freshest.classification.minutesSinceRelease.toFixed(0)} min ago. Market unwinds the overshoot; price drifts back. ` +
        `Do NOT enter here — this is fighting mean reversion. The peak is NOT the finish.`,
    }
  }
  return { blocked: false, phase: freshest.classification.phase }
}
