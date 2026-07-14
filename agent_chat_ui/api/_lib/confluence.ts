import type Anthropic from '@anthropic-ai/sdk'
import { pips, pipSize, rr, type Direction } from './trade-math.js'
import { fetchCandles, fetchPrice, type Candle } from './oanda.js'
import { fetchCalendar } from './forexfactory.js'
import { activeSessions, isFridayCutoff, nextBestSession, pairSessionFitness, type Fitness, type SessionName } from './trading-sessions.js'
import { findSwingHighs, findSwingLows, isDistributing, type SwingPoint } from './swings.js'
import { checkNews, checkRejectionCandle } from './validate-setup.js'

// Mechanical confluence scanner — a second opinion the model can't out-talk. Ports the fractal
// swing -> structure -> zone -> fib/trendline/wick-S-R -> rejection-candle pipeline prototyped
// and verified live against OANDA on 2026-07-13 (confluence_scan.py, scan_v2.py). Output shape
// mirrors validate_setup's input shape closely on purpose, so a scan result flows straight into
// the gate without reshaping. See docs/forex-reliability-plan.md, Phase 3.
//
// Zone-origin rule (non-negotiable): a zone is ALWAYS anchored at the origin candle of the most
// recent swing low (longs) / swing high (shorts) — a real H4 demand/supply base — never at an
// intermediate fib level of the latest micro-leg. This is the fix for the 2026-07-10 killer: the
// agent's zone (1.34000-1.34180) was a fib pullback level near a descending swing-high sequence,
// not a genuine demand base (which sat down at ~1.338).

const FIB_RATIOS = [0.382, 0.5, 0.618, 0.786, 0.886]
const MIN_SCORE = 2
const STOP_BUFFER_PIPS = 5

export type ScanVerdict = 'NO_TRADE' | 'MARKUP_ONLY' | 'AT_ZONE' | 'SETUP_WATCH'

export interface PairScanResult {
  pair: string
  mid: number
  structure: 'BULLISH' | 'BEARISH' | 'CONSOLIDATION' | 'INSUFFICIENT'
  direction?: Direction
  sessionFitness: Fitness
  activeSessions: SessionName[]
  nextBestSession?: { session: SessionName; startsInHours: number; startUtc: number }
  zone?: { lo: number; hi: number }
  factors: { name: string; level: number }[]
  score: number
  distanceToZonePips?: number
  atZoneNow: boolean
  rejectionCandle?: { pass: boolean; reason?: string }
  distributionWarning?: string
  computed?: { entry: number; stop: number; t1: number; riskPips: number; t1Pips: number; rrT1: number | null }
  nextHighImpactNews?: { inHours: number; currency: string; title: string }
  verdict: ScanVerdict
  reasons: string[]
  error?: string
}

function fibLevels(legStart: number, legEnd: number): { ratio: number; price: number }[] {
  const diff = legEnd - legStart
  return FIB_RATIOS.map((ratio) => ({ ratio, price: legEnd - diff * ratio }))
}

function trendlineProjection(p1: SwingPoint, p2: SwingPoint, atIndex: number): number | undefined {
  if (p2.index === p1.index) return undefined
  const slope = (p2.price - p1.price) / (p2.index - p1.index)
  return p1.price + slope * (atIndex - p1.index)
}

export interface ScanDeps {
  fetchCandles: typeof fetchCandles
  fetchCalendar: typeof fetchCalendar
  fetchPrice: typeof fetchPrice
  now: Date
}

const defaultDeps: ScanDeps = { fetchCandles, fetchCalendar, fetchPrice, now: new Date() }

export async function scanPair(pair: string, deps: Partial<ScanDeps> = {}): Promise<PairScanResult> {
  const d = { ...defaultDeps, ...deps }
  const instrument = pair.toUpperCase()

  const [h4, h1, { bid, ask }] = await Promise.all([
    d.fetchCandles(instrument, 'H4', { count: 150 }),
    d.fetchCandles(instrument, 'H1', { count: 10 }),
    d.fetchPrice(instrument),
  ])
  const mid = (bid + ask) / 2

  const active = activeSessions(d.now)
  const sessionFitness = pairSessionFitness(instrument, active)
  const nextBest = sessionFitness !== 'BEST' ? nextBestSession(instrument, d.now) : undefined

  const result = scanPairFromCandles(instrument, h4, h1, mid, sessionFitness, active, nextBest)

  // News (best-effort; a failure here degrades to no news info, doesn't block the scan)
  try {
    const events = await d.fetchCalendar('this')
    const currencies = instrument.split('_')
    const { warnings } = checkNews(events, currencies, d.now)
    if (warnings.length) result.reasons.push(...warnings)
    // surface the single nearest high-impact event on either currency, for display
    const upcoming = events
      .filter((e) => currencies.includes((e.country ?? '').toUpperCase()) && (e.impact ?? '').toLowerCase() === 'high')
      .map((e) => ({ e, t: new Date(e.date).getTime() }))
      .filter((x) => Number.isFinite(x.t) && x.t > d.now.getTime())
      .sort((a, b) => a.t - b.t)[0]
    if (upcoming) {
      result.nextHighImpactNews = {
        inHours: Math.round(((upcoming.t - d.now.getTime()) / 3600000) * 10) / 10,
        currency: upcoming.e.country,
        title: upcoming.e.title,
      }
    }
  } catch {
    // best-effort
  }

  return result
}

// Pure core (candles already fetched) — independently unit-testable, no I/O.
export function scanPairFromCandles(
  pair: string,
  h4: Candle[],
  h1: Candle[],
  mid: number,
  sessionFitness: Fitness,
  active: SessionName[],
  nextBest: { session: SessionName; startsInHours: number; startUtc: number } | undefined,
): PairScanResult {
  const base: PairScanResult = {
    pair,
    mid,
    structure: 'INSUFFICIENT',
    sessionFitness,
    activeSessions: active,
    ...(nextBest ? { nextBestSession: nextBest } : {}),
    factors: [],
    score: 0,
    atZoneNow: false,
    verdict: 'NO_TRADE',
    reasons: [],
  }

  if (sessionFitness === 'AVOID') {
    base.reasons.push(`Session fitness AVOID during [${active.join(', ')}] — markup only, no new entries.`)
  }
  if (isFridayCutoff(new Date())) {
    base.reasons.push('Friday cutoff: no new entries at or after 18:00 UTC.')
  }

  const swingHighs = findSwingHighs(h4)
  const swingLows = findSwingLows(h4)
  if (swingHighs.length < 2 || swingLows.length < 2) {
    base.reasons.push('STRUCTURE: insufficient fractal swing data on H4.')
    base.verdict = sessionFitness === 'AVOID' ? 'MARKUP_ONLY' : 'NO_TRADE'
    return base
  }

  const [h1f, h2f] = swingHighs.slice(-2)
  const [l1f, l2f] = swingLows.slice(-2)
  const bullish = h2f.price > h1f.price && l2f.price > l1f.price
  const bearish = h2f.price < h1f.price && l2f.price < l1f.price
  base.structure = bullish ? 'BULLISH' : bearish ? 'BEARISH' : 'CONSOLIDATION'

  if (base.structure === 'CONSOLIDATION') {
    base.reasons.push('STRUCTURE: no HH/HL or LH/LL on H4 — hard block (Step 1 of the confluence protocol).')
    base.verdict = sessionFitness === 'AVOID' ? 'MARKUP_ONLY' : 'NO_TRADE'
    return base
  }

  const direction: Direction = base.structure === 'BULLISH' ? 'LONG' : 'SHORT'
  base.direction = direction

  // Zone-origin rule: anchor at the origin candle of the most recent swing low (LONG) / high
  // (SHORT) — the real demand/supply base, never an intermediate fib level of the latest leg.
  let zoneLo: number
  let zoneHi: number
  let legLo: number
  let legHi: number
  let opposing: number
  if (direction === 'LONG') {
    const originIdx = l2f.index
    const origin = h4[originIdx]
    zoneLo = Math.min(l2f.price, origin.open, origin.close)
    zoneHi = Math.max(origin.open, origin.close)
    legLo = l2f.price
    legHi = h2f.price
    opposing = h2f.price // T1 candidate = last swing high
  } else {
    const originIdx = h2f.index
    const origin = h4[originIdx]
    zoneHi = Math.max(h2f.price, origin.open, origin.close)
    zoneLo = Math.min(origin.open, origin.close)
    legHi = h2f.price
    legLo = l2f.price
    opposing = l2f.price // T1 candidate = last swing low
  }
  base.zone = { lo: zoneLo, hi: zoneHi }

  const tol = mid * 0.0015 // zone-matching tolerance, generous enough for H4 granularity

  // Factor 1: wick S/R re-test (prior swing re-tests the same level as the current one)
  if (direction === 'LONG' && Math.abs(l1f.price - l2f.price) <= tol * 3) {
    base.factors.push({ name: 'Wick S/R re-test', level: l1f.price })
  } else if (direction === 'SHORT' && Math.abs(h1f.price - h2f.price) <= tol * 3) {
    base.factors.push({ name: 'Wick S/R re-test', level: h1f.price })
  }

  // Factor 2: the S/D zone itself, anchored at a real swing origin (not narrated, structurally
  // guaranteed by construction above).
  base.factors.push({ name: 'S/D zone at swing origin', level: direction === 'LONG' ? zoneLo : zoneHi })

  // Factor 3: fib retracement landing INSIDE the zone (first match only)
  for (const { ratio, price } of fibLevels(legLo, legHi)) {
    if (price >= zoneLo && price <= zoneHi) {
      base.factors.push({ name: `Fibonacci ${(ratio * 100).toFixed(1)}% PRZ`, level: price })
      break
    }
  }

  // Factor 4: trendline from the last two swing lows (LONG) / highs (SHORT), projected to now,
  // landing INSIDE the zone.
  const lastIdx = h4.length - 1
  const projected =
    direction === 'LONG' ? trendlineProjection(l1f, l2f, lastIdx) : trendlineProjection(h1f, h2f, lastIdx)
  if (projected !== undefined && projected >= zoneLo && projected <= zoneHi) {
    base.factors.push({ name: 'Trendline projection', level: projected })
  }

  base.score = base.factors.length
  if (base.score < MIN_SCORE) {
    base.reasons.push(`CONFLUENCE: only ${base.score} factor(s) inside the zone — below the minimum of ${MIN_SCORE}.`)
  }

  // Distribution/accumulation guard
  if (isDistributing(h4, direction, mid)) {
    const msg =
      direction === 'LONG'
        ? 'DISTRIBUTION: 3 successively lower H4 swing highs with price in the top quarter of its recent range.'
        : 'ACCUMULATION: 3 successively higher H4 swing lows with price in the bottom quarter of its recent range.'
    base.distributionWarning = msg
    base.reasons.push(msg)
  }

  // R:R feasibility, computed not narrated — entry at the zone edge, stop a small buffer beyond
  // the zone extreme, target the opposing swing point.
  const pipSizeBuffer = STOP_BUFFER_PIPS * pipSize(pair)
  const entry = direction === 'LONG' ? zoneHi : zoneLo
  const zoneExtreme = direction === 'LONG' ? zoneLo : zoneHi
  const stop = direction === 'LONG' ? zoneExtreme - pipSizeBuffer : zoneExtreme + pipSizeBuffer
  let rrT1: number | null = null
  try {
    rrT1 = rr(entry, stop, opposing, direction)
  } catch {
    rrT1 = null
  }
  const riskPips = Math.abs(pips(pair, stop, entry))
  const t1Pips = Math.abs(pips(pair, entry, opposing))
  base.computed = { entry, stop, t1: opposing, riskPips, t1Pips, rrT1 }
  if (rrT1 === null || rrT1 < 1.0) {
    base.reasons.push(`R:R: computed rr(T1) = ${rrT1 === null ? 'invalid geometry' : rrT1.toFixed(2)} < 1.0 — hard block.`)
  }

  const distanceToZonePips = direction === 'LONG' ? pips(pair, mid, zoneHi) : pips(pair, zoneLo, mid)
  base.distanceToZonePips = distanceToZonePips
  base.atZoneNow = zoneLo <= mid && mid <= zoneHi

  if (base.atZoneNow && h1.length >= 2) {
    const last = h1[h1.length - 1]
    const prior = h1[h1.length - 2]
    base.rejectionCandle = checkRejectionCandle(last, prior, direction)
  }

  const hasBlocks = base.reasons.some((r) => /^(STRUCTURE|CONFLUENCE|R:R|DISTRIBUTION|ACCUMULATION|Session fitness AVOID|Friday cutoff)/.test(r))

  if (sessionFitness === 'AVOID') {
    base.verdict = 'MARKUP_ONLY'
  } else if (hasBlocks) {
    base.verdict = 'NO_TRADE'
  } else if (base.atZoneNow) {
    base.verdict = 'AT_ZONE'
  } else {
    base.verdict = 'SETUP_WATCH'
  }

  return base
}

// ── Tool schema ──────────────────────────────────────────────────────────

export const CONFLUENCE_TOOLS: Anthropic.Tool[] = [
  {
    name: 'run_confluence_scan',
    description:
      'Mechanically scan pairs for the 5-step confluence protocol: H4 structure, a zone anchored at a real swing ' +
      'origin (never an intermediate fib level), confluence factors actually inside that zone, session fitness, ' +
      'news proximity, and the distribution/accumulation guard. Morning scans MUST call this FIRST and present its ' +
      'results as the baseline — you may argue a pair UP from its mechanical score only by naming a specific factor ' +
      'and level the validator will later check, and you may NEVER present a pair the scan scored below 2 as ' +
      'enterable. A scan that returns mostly NO_TRADE/MARKUP_ONLY is the expected, healthy output on a quiet day — ' +
      'say so plainly rather than manufacturing a setup.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pairs: {
          type: 'array',
          items: { type: 'string' },
          description: 'OANDA instrument codes to scan, e.g. ["GBP_USD", "EUR_USD", "USD_JPY"]. Defaults to the standard 8-pair watchlist if omitted.',
        },
      },
      required: [],
    },
  },
]

const DEFAULT_PAIRS = ['GBP_USD', 'EUR_USD', 'GBP_JPY', 'EUR_JPY', 'USD_CHF', 'XAU_USD', 'USD_JPY', 'USD_CAD']

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeConfluenceTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name !== 'run_confluence_scan') return { content: `Unknown tool: ${name}`, is_error: true }
  try {
    const pairs = ((input.pairs as string[] | undefined) ?? DEFAULT_PAIRS).map((p) => p.toUpperCase())
    const results = await Promise.all(
      pairs.map(async (p) => {
        try {
          return await scanPair(p)
        } catch (err) {
          return { pair: p, error: err instanceof Error ? err.message : String(err) } as PairScanResult
        }
      }),
    )
    // Session-aware ordering: BEST-fitness pairs first, then OK, then AVOID (markup-only) last.
    const order: Record<Fitness, number> = { BEST: 0, OK: 1, AVOID: 2 }
    results.sort((a, b) => (order[a.sessionFitness] ?? 1) - (order[b.sessionFitness] ?? 1))
    return { content: JSON.stringify(results, null, 2) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `run_confluence_scan error: ${message}`, is_error: true }
  }
}

const CONFLUENCE_AGENTS = new Set(['forex-trader'])

export function getConfluenceTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!CONFLUENCE_AGENTS.has(agentId)) return undefined
  return CONFLUENCE_TOOLS
}
