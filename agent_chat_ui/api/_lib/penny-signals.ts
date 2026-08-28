import type Anthropic from '@anthropic-ai/sdk'
import { createKvStore } from './kv-store.js'

// Persistent journal for the penny-stock scheduled scan (2026-08-27), mirroring signals.ts's
// forex journal one-for-one in *purpose* (never lose a detected setup between manual checks —
// the same incident class forex's journal was built to prevent) but NOT in *shape*: forex's
// StoredSignal assumes a fixed pair universe and mechanically-detected chart patterns (BOS,
// break-retest) from bos.ts/continuation.ts. Neither assumption holds for equities yet --
// there is no bull-flag/ABCD/float-rotation DETECTOR in this codebase (03_PATTERN_LIBRARY.md's
// nine setups are prose for a human/model to eyeball against a chart, not mechanized code), and
// the scan universe is "whatever Robinhood's own run_scan returns", not a fixed list. So what
// this journal can honestly record is narrower than forex's: a symbol that cleared the NUMERIC
// screen in 01_SCREENING_FRAMEWORK.md (price/RVOL/float/premarket-volume), not "pattern X
// detected". Catalyst and pattern-match (steps 3 and 6 of the framework) still require a human
// or the model looking at the name in chat -- this journal's job is only to make sure a numeric
// hit is never silently missed between checks, the same motivating problem forex's journal solved.

export interface PennyNumericCandidate {
  id: string
  at: string
  symbol: string
  price: number
  pctChangeOnDay: number
  rvol: number
  // null when Robinhood's scan result didn't carry the field -- never guessed.
  float: number | null
  premarketVolume: number | null
  // Which numeric_scanner_criteria thresholds (01_SCREENING_FRAMEWORK.md) this candidate cleared,
  // for a human skimming the journal without re-deriving it from the raw numbers above.
  clearedFilters: string[]
  notified: boolean
}

const MAX_SIGNALS = 500

const store = createKvStore<PennyNumericCandidate[]>({
  redisKey: 'bot-trader:penny-signals',
  fileName: 'bot-trader-penny-signals.json',
  empty: [],
  logLabel: 'penny-signals',
})

export async function loadPennySignals(): Promise<PennyNumericCandidate[]> {
  return store.load()
}

export async function appendPennySignals(newOnes: PennyNumericCandidate[]): Promise<void> {
  const all = await store.load()
  all.push(...newOnes)
  await store.save(all.slice(-MAX_SIGNALS))
}

export function newPennySignalId(): string {
  return `psig_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

// Duplicate suppression: the same symbol shouldn't re-notify every scan tick while it's still
// sitting in the same price band. Tolerance is a PERCENTAGE of price (2%), not a fixed pip
// distance like forex's isDuplicateSignal -- penny stocks span cents to tens of dollars, so an
// absolute tolerance would be meaningless at either end of that range.
export function isDuplicatePennySignal(
  existing: PennyNumericCandidate[],
  candidate: Pick<PennyNumericCandidate, 'symbol' | 'price'>,
  now: Date,
  withinHours = 6,
  tolerancePct = 0.02,
): boolean {
  const cutoff = now.getTime() - withinHours * 3600 * 1000
  return existing.some(
    (s) =>
      s.symbol === candidate.symbol &&
      Math.abs(s.price - candidate.price) <= candidate.price * tolerancePct &&
      new Date(s.at).getTime() >= cutoff,
  )
}

// ── Tool surface (penny-stock-trader only) ──────────────────────────────

export const PENNY_SIGNALS_TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_recent_penny_signals',
    description:
      'Read the persistent penny-stock scan journal -- every symbol that cleared the numeric screen ' +
      '(price/RVOL/float/premarket-volume, per 01_SCREENING_FRAMEWORK.md) via the scheduled scan, whether or not a ' +
      'notification went out. This records NUMERIC hits only -- catalyst and pattern-match (the framework\'s steps ' +
      '3 and 6) are not mechanically detected, so a journaled symbol is a lead to run through the rest of the gate ' +
      'stack yourself, not a pre-confirmed candidate.',
    input_schema: {
      type: 'object' as const,
      properties: {
        limit: { type: 'number', description: 'How many most-recent signals to return. Default 10.' },
        symbol: { type: 'string', description: 'Optional ticker filter, e.g. GME.' },
      },
      required: [],
    },
  },
]

export async function executePennySignalsTool(
  name: string,
  input: Record<string, unknown>,
): Promise<{ content: string; is_error?: boolean }> {
  if (name !== 'get_recent_penny_signals') return { content: `Unknown tool: ${name}`, is_error: true }
  try {
    const limit = input.limit !== undefined ? Number(input.limit) : 10
    const symbol = input.symbol !== undefined ? String(input.symbol).toUpperCase() : undefined
    const all = await loadPennySignals()
    const filtered = (symbol ? all.filter((s) => s.symbol === symbol) : all).slice(-limit).reverse()
    return { content: JSON.stringify(filtered) }
  } catch (err) {
    return { content: `Penny signal journal error: ${err instanceof Error ? err.message : String(err)}`, is_error: true }
  }
}

const PENNY_SIGNALS_AGENTS = new Set(['penny-stock-trader'])

export function getPennySignalsTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!PENNY_SIGNALS_AGENTS.has(agentId)) return undefined
  return PENNY_SIGNALS_TOOLS
}
