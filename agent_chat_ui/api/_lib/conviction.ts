import type { OhlcCandle } from './swings.js'
import { pipSize, type Direction } from './trade-math.js'
import { donchian, isBearishEngulfing, isBullishEngulfing, isEveningStar, isMorningStar, isTweezerBottom, isTweezerTop, sma } from './indicators.js'
import { ichimoku, weeklyPivots } from './levels.js'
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
// it earns sizing teeth only if the pending stratification measurement shows high-conviction
// setups actually outperform. Pure module, no I/O; every rule documents its convention because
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

// Ichimoku bias (03 §1): price above cloud = bullish, below = bearish, inside = no vote either way
// (counted as evaluated-but-disagreeing only when it points the OTHER way; INSIDE_CLOUD counts as
// not agreeing — a person reads "inside the cloud" as absent confirmation, not as opposition).
function ichimokuVote(h4: OhlcCandle[], direction: Direction): Confirmation | undefined {
  const reading = ichimoku(h4)
  if (!reading) return undefined
  const agrees = direction === 'LONG' ? reading.bias === 'BULLISH' : reading.bias === 'BEARISH'
  return { name: 'Ichimoku cloud bias', agrees }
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

  push(maVote(h4, setup.direction))
  push(ichimokuVote(h4, setup.direction))
  push(pivotVote(pair, h4, now, setup.direction, setup.entry))
  push(donchianVote(h4, setup.direction))
  push(candleVote(pair, h1, setup.direction))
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
