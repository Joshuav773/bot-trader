import type Anthropic from '@anthropic-ai/sdk'
import { createKvStore } from './kv-store.js'

// Persistent journal for edgar.ts's discovery tools (2026-08-31), mirroring penny-signals.ts's
// shape and purpose one-for-one (never lose a detected hit between manual checks) with one
// deliberate difference: dedup window is DAYS not hours -- see isDuplicateEdgarSignal below.

export interface EdgarSignal {
  id: string
  at: string
  kind: 'insider_cluster' | 'fresh_13d'
  ticker: string | null
  issuerName: string
  issuerCik: string
  // null when no live price was resolvable (common for thin OTC 13D subjects) -- never guessed.
  price: number | null
  summary: string
  // The full InsiderCluster or Fresh13D record from edgar.ts, kept opaque here to avoid a circular
  // import (edgar.ts already imports this file for the store/dedup functions).
  details: Record<string, unknown>
  notified: boolean
}

const MAX_SIGNALS = 500

const store = createKvStore<EdgarSignal[]>({
  redisKey: 'bot-trader:edgar-signals',
  fileName: 'bot-trader-edgar-signals.json',
  empty: [],
  logLabel: 'edgar-signals',
})

export async function loadEdgarSignals(): Promise<EdgarSignal[]> {
  return store.load()
}

export async function appendEdgarSignals(newOnes: EdgarSignal[]): Promise<void> {
  const all = await store.load()
  all.push(...newOnes)
  await store.save(all.slice(-MAX_SIGNALS))
}

export function newEdgarSignalId(): string {
  return `esig_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

// Dedup window is DAYS, not hours like penny-signals.ts's 6h -- an insider cluster building over a
// 15-day window, or a 13D filed once, is still the same story a week later; a short window would
// re-notify on every scan tick the way an hours-scale window would for a fast-decaying RVOL hit.
export function isDuplicateEdgarSignal(
  existing: EdgarSignal[],
  candidate: Pick<EdgarSignal, 'kind' | 'issuerCik'>,
  now: Date,
  withinDays = 7,
): boolean {
  const cutoff = now.getTime() - withinDays * 24 * 3600 * 1000
  return existing.some((s) => s.kind === candidate.kind && s.issuerCik === candidate.issuerCik && new Date(s.at).getTime() >= cutoff)
}

// ── Tool surface (penny-stock-trader only) ──────────────────────────────

export const EDGAR_SIGNALS_TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_recent_edgar_signals',
    description:
      'Read the persistent SEC EDGAR pre-catalyst journal -- insider-cluster buys and fresh Schedule 13D filings ' +
      'found by scan_insider_activity (live calls or, once enabled, a scheduled scan), price-filtered to ' +
      'penny-stock range. This is a REAL public-filing signal, never catalyst confirmation or a pattern match -- ' +
      'the underlying reason (why they bought, what the activist wants) is still yours to research.',
    input_schema: {
      type: 'object' as const,
      properties: {
        limit: { type: 'number', description: 'How many most-recent signals to return. Default 10.' },
        kind: { type: 'string', enum: ['insider_cluster', 'fresh_13d'], description: 'Optional filter by signal kind.' },
        ticker: { type: 'string', description: 'Optional ticker filter.' },
      },
      required: [],
    },
  },
]

export async function executeEdgarSignalsTool(name: string, input: Record<string, unknown>): Promise<{ content: string; is_error?: boolean }> {
  if (name !== 'get_recent_edgar_signals') return { content: `Unknown tool: ${name}`, is_error: true }
  try {
    const limit = input.limit !== undefined ? Number(input.limit) : 10
    const kind = input.kind !== undefined ? String(input.kind) : undefined
    const ticker = input.ticker !== undefined ? String(input.ticker).toUpperCase() : undefined
    const all = await loadEdgarSignals()
    const filtered = all
      .filter((s) => (kind ? s.kind === kind : true))
      .filter((s) => (ticker ? s.ticker === ticker : true))
      .slice(-limit)
      .reverse()
    return { content: JSON.stringify(filtered) }
  } catch (err) {
    return { content: `EDGAR signal journal error: ${err instanceof Error ? err.message : String(err)}`, is_error: true }
  }
}

const EDGAR_SIGNALS_AGENTS = new Set(['penny-stock-trader'])

export function getEdgarSignalsTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!EDGAR_SIGNALS_AGENTS.has(agentId)) return undefined
  return EDGAR_SIGNALS_TOOLS
}
