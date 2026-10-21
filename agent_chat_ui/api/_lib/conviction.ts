import type { OhlcCandle } from './swings.js'
import { pipSize, type Direction } from './trade-math.js'
import {
  donchian,
  isBearishEngulfing,
  isBearishVariation,
  isBullishEngulfing,
  isBullishVariation,
  isEveningStar,
  isMorningStar,
  isTweezerBottom,
  isTweezerTop,
  sma,
} from './indicators.js'
import { findChannel, ichimoku, levelFactorsNearZone, weeklyPivots, type IchimokuReading } from './levels.js'
import type { HarmonicPattern } from './harmonics.js'
import type { Fitness } from './trading-sessions.js'

// The conviction layer (2026-07-17): grades a detected setup by how many INDEPENDENT tools from
// the knowledge base agree with it — the "more confirmations = stronger analysis" principle the
// whole source curriculum is built on, applied the way a human expert actually uses it: one
// proven trigger produces the trade, the other tools grade it. Until this layer existed,
// indicators.ts (candlestick patterns, Donchian) and levels.ts (Ichimoku, weekly pivots) were
// built, tested, and imported by NOTHING — the audit that prompted this file.
//
// HARD DESIGN RULE: conviction NEVER gates. The one time a knowledge-base tool was wired as a
// binary veto (SMA 66/85 on BOS, measured 2026-07-17) it raised win rate and CUT expectancy
// −64% by excluding the biggest winners. Conviction is presentation/priority grading only, and
// it NEVER earns sizing teeth: the stratification measurement this comment used to call "pending"
// was RUN on 2026-10-01 (~3.3yr, 11 pairs, 5,412 raw detections / 2,215 after the 10-pip drift
// gate) and the answer is NO. At an idealized fill, win rate does rise with score and avg R rises
// noisily with it. At a REALISTIC fill, expectancy is negative in nearly every bucket and has no
// rising trend (combined scores 0-1..6: -0.160 / -0.063 / +0.015 / -0.066 / -0.111 / -0.042R).
// The decisive case is bos_intraday (n=1,350, largest clean subset): win rate climbs cleanly
// 52.9 -> 64.1 -> 67.7 -> 69.3 -> 71.8 -> 81.8% while avg R stays negative in EVERY bucket
// (-0.101 to -0.130R) -- this module's own -64% warning above, reproduced on a far larger sample
// by the very score it computes. Also: the 2026-07-18 note's "100% win at score 4-5" was 17 and
// 4 trades; at n=135/n=38 those buckets are 69.6%/81.6%. Conviction orders a scan. It must never
// size a position, and a high score is not a reason to hold longer or act with more urgency.
// Pure module, no I/O; every rule documents its convention because
// the source docs describe these tools for humans, not as exact algorithms.

export interface Confirmation {
  name: string
  agrees: boolean
}

export interface ConvictionGrade {
  score: number // confirmations that agree
  max: number // confirmations that could be evaluated (insufficient-data checks are excluded)
  confirmations: Confirmation[]
}

export interface GradeExtras {
  sessionFitness?: Fitness
  // The scanner's own harmonic read (price inside a D-completion zone), passed through when
  // already computed there — avoids re-deriving patterns twice per scan.
  harmonic?: HarmonicPattern
  // Zone bounds for the levelFactorsNearZone vote (levels.ts §1 Ichimoku base line as dynamic S/R
  // + §4 weekly pivots). Optional because `setup` below only carries a single entry price, not a
  // zone — BOS and break-retest (the only two entry types conviction currently grades) trigger off
  // a broken level/structure point, not a demand/supply band. CONVENTION CHOICE: we deliberately do
  // NOT synthesize a zone from `entry` (e.g. a fixed-pip box around it) — that would silently
  // invent structure the setup itself never claimed, exactly the failure mode this task was warned
  // against ("Do NOT invent a zone silently"). Until a caller has a genuine zone (e.g. a future
  // PRZ/reversal-path caller), this vote is simply excluded from the grade — `max` stays honest
  // rather than padded with a fabricated input.
  zone?: { lo: number; hi: number }
}

const PIVOT_TOLERANCE_PIPS = 15

// SMA 66/85 momentum as a scored vote (01_FUNDAMENTALS §2): both MAs below price = bullish
// momentum. As a VETO this measurably destroyed BOS's edge; as one vote among several it simply
// records whether momentum context agrees.
function maVote(h4: OhlcCandle[], direction: Direction): Confirmation | undefined {
  const closes = h4.map((c) => c.close)
  const s66 = sma(closes, 66)
  const s85 = sma(closes, 85)
  if (s66 === undefined || s85 === undefined) return undefined
  const last = closes[closes.length - 1]
  const agrees = direction === 'LONG' ? s66 < last && s85 < last : s66 > last && s85 > last
  return { name: 'MA momentum (SMA 66/85)', agrees }
}

// Ichimoku bias (03 §1 rule 1): price above cloud = bullish, below = bearish, inside = no vote
// either way (counted as evaluated-but-disagreeing only when it points the OTHER way; INSIDE_CLOUD
// counts as not agreeing — a person reads "inside the cloud" as absent confirmation, not as
// opposition). Takes an already-computed reading (see gradeSetup) rather than the raw h4 array —
// ichimokuCrossVote below needs the identical reading, so gradeSetup computes it once and shares it
// rather than this function re-deriving it from candles a second time.
function ichimokuVote(reading: IchimokuReading | undefined, direction: Direction): Confirmation | undefined {
  if (!reading) return undefined
  const agrees = direction === 'LONG' ? reading.bias === 'BULLISH' : reading.bias === 'BEARISH'
  return { name: 'Ichimoku cloud bias', agrees }
}

// Ichimoku Tenkan/Kijun cross (03_ADVANCED_TECHNIQUES.md §1 rule 2: "Entry signal: Conversion line
// (red) crosses Base line (blue) in direction of bias"). This is a distinct doc rule from
// ichimokuVote above (rule 1, cloud position) — the doc numbers them as two separate conditions
// ("BOTH conditions must be true before placing a trade" per rule 3), so they vote independently
// here rather than being collapsed into one Confirmation.
//
// IMPORTANT — this is NOT a re-enablement of the standalone Ichimoku-cross entry signal that was
// measured and REJECTED (2026-07-21 Round 9 swarm, `backtest-ichimoku-standalone.mts`): 1418 raw /
// 1290 gated trades, +0.002R raw / -0.015R gated, 30.0% win rate against a 28.6% fixed-2.5R-target
// breakeven line — the cross used AS THE TRIGGER turned out to be close to a coin flip converted
// into R-multiples that cancel out, not a real edge. That measurement was for the cross driving
// entry decisions by itself. Here it is one vote among several grading a setup ALREADY triggered by
// BOS/break-retest — exactly the "never trade on any single indicator alone" framing the source
// doc states in its own intro line, and the non-gating design this whole file's header exists to
// enforce. Do not read this vote's presence as walking back that rejection.
function ichimokuCrossVote(reading: IchimokuReading | undefined, direction: Direction): Confirmation | undefined {
  if (!reading) return undefined
  const agrees = direction === 'LONG' ? reading.conversionAboveBase : !reading.conversionAboveBase
  return { name: 'Ichimoku Tenkan/Kijun cross', agrees }
}

// Weekly floor pivot backing the entry (03 §4): for a LONG, a pivot level at or just below entry
// is a floor-trader support level underneath the trade; mirrored for SHORT. Proximity band is a
// documented convention (max of 15 pips / the pair's pip scale), not from the doc's text.
function pivotVote(pair: string, h4: OhlcCandle[], now: Date, direction: Direction, entry: number): Confirmation | undefined {
  const p = weeklyPivots(h4, now)
  if (!p) return undefined
  const tol = PIVOT_TOLERANCE_PIPS * pipSize(pair)
  const levels = [p.p, p.r1, p.r2, p.r3, p.s1, p.s2, p.s3]
  const agrees =
    direction === 'LONG'
      ? levels.some((l) => l <= entry && entry - l <= tol)
      : levels.some((l) => l >= entry && l - entry <= tol)
  return { name: 'Weekly pivot backing entry', agrees }
}

// Donchian-55 breakout agreement (03 §2): last completed close beyond the 55-candle channel
// computed over the candles BEFORE it (excluding itself, so the close is measured against the
// prior range, not a range it already stretched).
function donchianVote(h4: OhlcCandle[], direction: Direction): Confirmation | undefined {
  if (h4.length < 56) return undefined
  const channel = donchian(h4.slice(0, -1), 55)
  if (!channel) return undefined
  const last = h4[h4.length - 1]
  const agrees = direction === 'LONG' ? last.close > channel.upper : last.close < channel.lower
  return { name: 'Donchian-55 breakout', agrees }
}

// Candlestick pattern on the recent H1 tape (03 §3 naked-chart signals + 01 §9): any of the six
// documented patterns in the setup's direction within the last three closed H1 candles.
function candleVote(pair: string, h1: OhlcCandle[], direction: Direction): Confirmation | undefined {
  if (h1.length < 3) return undefined
  const [c1, c2, c3] = h1.slice(-3)
  const size = pipSize(pair)
  const agrees =
    direction === 'LONG'
      ? isBullishEngulfing(c3, c2) || isMorningStar(c1, c2, c3) || isTweezerBottom(c2, c3, 5, size)
      : isBearishEngulfing(c3, c2) || isEveningStar(c1, c2, c3) || isTweezerTop(c2, c3, 5, size)
  return { name: 'Candlestick pattern (H1)', agrees }
}

// Bullish/Bearish Variation confirmation (01_FUNDAMENTALS.md sec 9, "Candle Confirmation at PRZ":
// "Bullish variation: bullish candle closes above prior bearish candle open -> buyers confirmed",
// mirrored for bearish). This is a pure 2-candle read — unlike candleVote's morning/evening star
// (needs a 3rd reference candle) or tweezer (needs matching wicks, so it borrows candleVote's
// 3-candle window for consistency with those), variation only needs the last TWO closed H1
// candles, so this checks that pair directly rather than reusing candleVote's window.
function variationVote(h1: OhlcCandle[], direction: Direction): Confirmation | undefined {
  if (h1.length < 2) return undefined
  const prior = h1[h1.length - 2]
  const candle = h1[h1.length - 1]
  const agrees = direction === 'LONG' ? isBullishVariation(candle, prior) : isBearishVariation(candle, prior)
  return { name: 'Variation candle (H1)', agrees }
}

// Channel breakout agreement (03_ADVANCED_TECHNIQUES.md §5): the doc's only two directional
// breakout rules are "Ascending channel bearish breakdown below lower line" and "Descending
// channel bullish breakout above upper line" — breakouts trade OPPOSITE the channel's own slope.
// Sideways channels ("either direction") aren't modeled here — findChannel's own signature only
// distinguishes 'ascending' | 'descending', with no sideways case to request. The doc's Key Insight
// ("the more times price touches a channel boundary, the stronger the eventual breakout... a
// 3-touch channel boundary breaking is a high-conviction signal") is exactly a conviction-grading
// statement, so this only agrees when the channel is CONFIRMED (findChannel's `touches >= 3`, not
// just the founding 2 points) AND the last close has actually broken the opposite boundary.
//
// CONVENTION CHOICE (tolerance): reuses the same 15-pip band as pivotVote — the doc gives no
// numeric touch tolerance, and findChannel's own signature takes a plain price `tolerance` the
// caller must supply (pair-agnostic by design, see levels.ts).
//
// NOTE on `undefined`: findChannel collapses "not enough swing data" and "the swing geometry
// exists but slopes the wrong way for this direction" into a single `undefined` return by its own
// documented contract ("it is not this function's job to report the opposite channel exists
// instead") — so this vote cannot distinguish "no data" from "wrong-way channel" either, and
// correctly treats both as not-evaluable (excluded from `max`) rather than guessing which one it
// was.
const CHANNEL_TOLERANCE_PIPS = 15
function channelVote(pair: string, h4: OhlcCandle[], direction: Direction): Confirmation | undefined {
  const tol = CHANNEL_TOLERANCE_PIPS * pipSize(pair)
  const channelDirection = direction === 'LONG' ? 'descending' : 'ascending'
  const channel = findChannel(h4, channelDirection, tol)
  if (!channel) return undefined
  const lastIndex = h4.length - 1
  const last = h4[lastIndex]
  const upperAtLast = channel.upper.slope * lastIndex + channel.upper.intercept
  const lowerAtLast = channel.lower.slope * lastIndex + channel.lower.intercept
  const brokeOut = direction === 'LONG' ? last.close > upperAtLast : last.close < lowerAtLast
  return { name: 'Channel breakout (3-touch)', agrees: channel.confirmed && brokeOut }
}

// Level confluence in zone (levels.ts §1 Ichimoku base line as dynamic S/R + §4 weekly pivots —
// `levelFactorsNearZone`, the function's own header names this "that integration surface" that
// nothing had wired until now). Agrees when at least one weekly pivot or the Ichimoku base line
// lands inside the caller-supplied zone — real external structure backing the zone, the same
// "independent tool agrees" principle every other vote in this file applies. Requires
// extras.zone (see GradeExtras.zone doc) — without a real zone this is excluded from the grade
// entirely rather than guessing one. Also excluded when neither pivots nor the Ichimoku reading
// resolved (both genuinely absent, not just "found nothing in the zone") — two independent
// insufficient-data paths that must both degrade to undefined, never to a false "disagrees".
function levelFactorsVote(
  pair: string,
  h4: OhlcCandle[],
  now: Date,
  zone: { lo: number; hi: number } | undefined,
  ichimokuReading: IchimokuReading | undefined,
): Confirmation | undefined {
  if (!zone) return undefined
  const pivots = weeklyPivots(h4, now)
  if (!pivots && !ichimokuReading) return undefined
  const factors = levelFactorsNearZone(pair, zone, { pivots, ichimokuBaseline: ichimokuReading?.base })
  return { name: 'Level confluence in zone (pivot/Ichimoku)', agrees: factors.length > 0 }
}

export function gradeSetup(
  pair: string,
  h4: OhlcCandle[],
  h1: OhlcCandle[],
  setup: { direction: Direction; entry: number },
  now: Date,
  extras: GradeExtras = {},
): ConvictionGrade {
  const votes: Confirmation[] = []
  const push = (v: Confirmation | undefined) => {
    if (v) votes.push(v)
  }

  // Computed once and shared by both Ichimoku votes (cloud bias + Tenkan/Kijun cross) — same
  // underlying reading, no reason to re-derive it from h4 twice per grade.
  const ichimokuReading = ichimoku(h4)

  push(maVote(h4, setup.direction))
  push(ichimokuVote(ichimokuReading, setup.direction))
  push(ichimokuCrossVote(ichimokuReading, setup.direction))
  push(pivotVote(pair, h4, now, setup.direction, setup.entry))
  push(donchianVote(h4, setup.direction))
  push(candleVote(pair, h1, setup.direction))
  push(variationVote(h1, setup.direction))
  push(channelVote(pair, h4, setup.direction))
  push(levelFactorsVote(pair, h4, now, extras.zone, ichimokuReading))
  if (extras.sessionFitness) {
    votes.push({ name: 'Session fitness BEST', agrees: extras.sessionFitness === 'BEST' })
  }
  if (extras.harmonic) {
    votes.push({ name: `Harmonic ${extras.harmonic.name} D-zone`, agrees: extras.harmonic.direction === setup.direction })
  }

  return {
    score: votes.filter((v) => v.agrees).length,
    max: votes.length,
    confirmations: votes,
  }
}

// Compact human line for scan reasons / signal summaries / emails — token-frugal by design:
// "conviction 4/6 (MA momentum, Ichimoku, Donchian-55, Session BEST)".
export function formatConviction(grade: ConvictionGrade): string {
  const agreeing = grade.confirmations.filter((c) => c.agrees).map((c) => c.name)
  return `conviction ${grade.score}/${grade.max}${agreeing.length ? ` (${agreeing.join(', ')})` : ''}`
}
