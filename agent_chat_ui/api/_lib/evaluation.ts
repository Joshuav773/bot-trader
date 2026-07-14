import type Anthropic from '@anthropic-ai/sdk'
import { pips } from './trade-math.js'
import { fetchCandles, type Candle } from './oanda.js'
import { activeSessions, type SessionName } from './trading-sessions.js'
import { getAllRecommendations, getRecommendation, setEvaluation, type TradeRecommendation } from './recommendations.js'

// Honest outcome tracking — every recommendation gets a broker-truth outcome, automatically, so
// expectancy becomes a number instead of a story. See docs/forex-reliability-plan.md, Phase 4.

export interface EvaluationResult {
  mfePips: number
  maePips: number
  touchedFirst: 'stop' | 'target' | 'none'
  finalPips: number | null
}

// Pure core: walks candles between fill and now/close, tracking the best (MFE) and worst (MAE)
// price reached and which of stop/T1 was touched first. A single candle whose range spans BOTH
// stop and target is a real ambiguity OHLC data can't resolve — this conservatively assumes the
// adverse outcome (stop) happened first, documented rather than silently guessed either way.
export function evaluateFromCandles(
  record: Pick<TradeRecommendation, 'pair' | 'direction' | 'entry' | 'stop' | 'targets' | 'userFill'>,
  candles: Candle[],
  closePrice?: number,
): EvaluationResult {
  const fillPrice = record.userFill?.price ?? record.entry
  if (fillPrice === null || fillPrice === undefined) {
    throw new Error('Cannot evaluate a recommendation with no fill price or entry recorded.')
  }
  const { direction, pair, stop } = record
  const t1 = record.targets[0]

  let mfePrice = fillPrice
  let maePrice = fillPrice
  let touchedFirst: 'stop' | 'target' | 'none' = 'none'

  for (const c of candles) {
    if (direction === 'LONG') {
      if (c.high > mfePrice) mfePrice = c.high
      if (c.low < maePrice) maePrice = c.low
    } else {
      if (c.low < mfePrice) mfePrice = c.low
      if (c.high > maePrice) maePrice = c.high
    }

    if (touchedFirst === 'none') {
      const hitStop = direction === 'LONG' ? c.low <= stop : c.high >= stop
      const hitTarget = t1 !== undefined && (direction === 'LONG' ? c.high >= t1 : c.low <= t1)
      if (hitStop) touchedFirst = 'stop' // covers the both-in-one-candle case too (conservative)
      else if (hitTarget) touchedFirst = 'target'
    }
  }

  const mfePips = Math.abs(pips(pair, fillPrice, mfePrice))
  const maePips = Math.abs(pips(pair, fillPrice, maePrice))
  const finalPips =
    closePrice !== undefined
      ? direction === 'LONG'
        ? pips(pair, fillPrice, closePrice)
        : pips(pair, closePrice, fillPrice)
      : null

  return { mfePips, maePips, touchedFirst, finalPips }
}

export interface EvaluateDeps {
  fetchCandles: typeof fetchCandles
  now: Date
}

const defaultEvaluateDeps: EvaluateDeps = { fetchCandles, now: new Date() }

export async function evaluateRecommendation(
  id: string,
  deps: Partial<EvaluateDeps> = {},
): Promise<{ content: string; is_error?: boolean }> {
  const d = { ...defaultEvaluateDeps, ...deps }
  const record = await getRecommendation(id)
  if (!record) return { content: `No recommendation found with id ${id}.`, is_error: true }
  const fillPrice = record.userFill?.price ?? record.entry
  if (fillPrice === null || fillPrice === undefined) {
    return { content: `Cannot evaluate ${id}: no fill price or entry recorded.`, is_error: true }
  }

  const windowStart = record.userFill?.at ?? record.createdAt
  const windowEnd = record.outcome?.at ?? d.now.toISOString()

  try {
    const candles = await d.fetchCandles(record.pair, 'H1', { from: windowStart, to: windowEnd })
    const result = evaluateFromCandles(record, candles, record.outcome?.closePrice)
    const evaluation = { ...result, windowStart, windowEnd, evaluatedAt: d.now.toISOString() }
    const updated = await setEvaluation(id, evaluation)
    return { content: JSON.stringify(updated, null, 2) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `evaluate_recommendation error: ${message}`, is_error: true }
  }
}

// ── performance_report ──────────────────────────────────────────────────

export interface GroupStats {
  count: number
  wins: number
  winRate: number
  expectancyR: number
}

export interface PerformanceReport {
  count: number
  wins: number
  losses: number
  winRate: number
  avgR: number
  expectancyR: number
  maxDrawdownR: number
  byPair: Record<string, GroupStats>
  bySession: Record<string, GroupStats>
  byScore: Record<string, GroupStats>
}

function riskPipsFor(record: TradeRecommendation): number | null {
  const fillPrice = record.userFill?.price ?? record.entry
  if (fillPrice === null || fillPrice === undefined) return null
  const risk = Math.abs(pips(record.pair, fillPrice, record.stop))
  return risk > 0 ? risk : null
}

function groupStats(records: { r: number }[]): GroupStats {
  const count = records.length
  const wins = records.filter((x) => x.r > 0).length
  const winRate = count ? wins / count : 0
  const expectancyR = count ? records.reduce((sum, x) => sum + x.r, 0) / count : 0
  return { count, wins, winRate: round(winRate, 4), expectancyR: round(expectancyR, 4) }
}

function round(n: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

function sessionLabelAt(at: string): string {
  const sessions = activeSessions(new Date(at))
  return sessions.length ? (sessions as SessionName[]).join('+') : 'none'
}

// Peak-to-trough drawdown on the cumulative-R equity curve, given R values in chronological
// (close-time) order. Pure and independently testable.
export function maxDrawdownFromRSequence(rValues: number[]): number {
  let cumulative = 0
  let peak = 0
  let maxDrawdown = 0
  for (const r of rValues) {
    cumulative += r
    if (cumulative > peak) peak = cumulative
    const drawdown = peak - cumulative
    if (drawdown > maxDrawdown) maxDrawdown = drawdown
  }
  return maxDrawdown
}

export async function performanceReport(): Promise<PerformanceReport> {
  const all = await getAllRecommendations()
  const closed = all.filter((r) => r.status === 'closed' && r.outcome)

  const withR = closed
    .map((r) => {
      const riskPips = riskPipsFor(r)
      if (riskPips === null || !r.outcome) return null
      const at = r.outcome.at
      return { r: r.outcome.pips / riskPips, pair: r.pair, session: sessionLabelAt(at), score: String(r.confluenceScore), at }
    })
    .filter((x): x is { r: number; pair: string; session: string; score: string; at: string } => x !== null)
    .sort((a, b) => a.at.localeCompare(b.at))

  const count = withR.length
  const wins = withR.filter((x) => x.r > 0).length
  const losses = count - wins
  const winRate = count ? wins / count : 0
  const avgR = count ? withR.reduce((sum, x) => sum + x.r, 0) / count : 0

  const winRs = withR.filter((x) => x.r > 0).map((x) => x.r)
  const lossRs = withR.filter((x) => x.r <= 0).map((x) => x.r)
  const avgWinR = winRs.length ? winRs.reduce((a, b) => a + b, 0) / winRs.length : 0
  const avgLossR = lossRs.length ? lossRs.reduce((a, b) => a + b, 0) / lossRs.length : 0
  const expectancyR = winRate * avgWinR + (1 - winRate) * avgLossR

  // Max drawdown: peak-to-trough on the cumulative-R equity curve, in chronological order.
  const maxDrawdownR = maxDrawdownFromRSequence(withR.map((x) => x.r))

  const byPair: Record<string, GroupStats> = {}
  for (const pair of new Set(withR.map((x) => x.pair))) {
    byPair[pair] = groupStats(withR.filter((x) => x.pair === pair))
  }
  const bySession: Record<string, GroupStats> = {}
  for (const session of new Set(withR.map((x) => x.session))) {
    bySession[session] = groupStats(withR.filter((x) => x.session === session))
  }
  const byScore: Record<string, GroupStats> = {}
  for (const score of new Set(withR.map((x) => x.score))) {
    byScore[score] = groupStats(withR.filter((x) => x.score === score))
  }

  return {
    count,
    wins,
    losses,
    winRate: round(winRate, 4),
    avgR: round(avgR, 4),
    expectancyR: round(expectancyR, 4),
    maxDrawdownR: round(maxDrawdownR, 4),
    byPair,
    bySession,
    byScore,
  }
}

export const MIN_TRACK_RECORD = 20

// True when there's enough closed history AND it shows positive expectancy — the live-trading
// gate (enforced in oanda.ts's placeOrder when OANDA_TRADING_ENV=live) reads this directly.
export async function hasPositiveTrackRecord(): Promise<{ ok: boolean; report: PerformanceReport }> {
  const report = await performanceReport()
  return { ok: report.count >= MIN_TRACK_RECORD && report.expectancyR > 0, report }
}

// ── Tool schemas ─────────────────────────────────────────────────────────

export const EVALUATION_TOOLS: Anthropic.Tool[] = [
  {
    name: 'evaluate_recommendation',
    description:
      'Compute the broker-truth outcome of a recommendation from real OANDA candles: MFE/MAE in pips, whether ' +
      'the stop or target was touched first, and final pips if closed. Writes the result onto the record. Call ' +
      'this on any closed recommendation before writing its TRADE_JOURNAL.md entry, and periodically on open ones ' +
      'to track how a live idea is actually behaving.',
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'The recommendation ID.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'performance_report',
    description:
      'Aggregate every closed recommendation into count, win rate, average R, expectancy (in R), max drawdown ' +
      '(in R), and a breakdown by pair/session/confluence score. This replaces narrative weekly reviews — the ' +
      "journal's weekly template should be filled from this, not from memory or vibes.",
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
]

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeEvaluationTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case 'evaluate_recommendation':
        return await evaluateRecommendation(String(input.id))
      case 'performance_report': {
        const report = await performanceReport()
        return { content: JSON.stringify(report, null, 2) }
      }
      default:
        return { content: `Unknown tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `Evaluation error: ${message}`, is_error: true }
  }
}

const EVALUATION_AGENTS = new Set(['forex-trader'])

export function getEvaluationTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!EVALUATION_AGENTS.has(agentId)) return undefined
  return EVALUATION_TOOLS
}
