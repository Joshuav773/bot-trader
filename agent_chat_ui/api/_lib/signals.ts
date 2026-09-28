import type Anthropic from '@anthropic-ai/sdk'
import { createKvStore } from './kv-store.js'
import { pipSize } from './trade-math.js'
import type { Fitness, SessionName } from './trading-sessions.js'

// Persistent signal journal (2026-07-16). Every notable signal the scheduled scan detects gets
// recorded here whether or not anyone was watching — the raw material for backtesting signal
// quality later ("what did the system see, and when?") and the audit trail for every
// notification sent. This exists because the XAU/USD break-retest on 2026-07-16 was detected,
// gate-PASSed, and then lost: it fired between manual scans and left no trace anywhere until a
// human happened to re-scan 2.5 hours later, past its tradeable window.

export type SignalKind = 'break_retest' | 'at_zone' | 'bos' | 'bos_intraday'

export interface StoredSignal {
  id: string
  at: string
  pair: string
  kind: SignalKind
  direction: 'LONG' | 'SHORT'
  // The signal's anchoring price level (broken level for break_retest, zone low for at_zone) —
  // also the dedupe key, so the same physical setup doesn't re-notify every scan interval.
  level: number
  summary: string
  sessionFitness: Fitness
  activeSessions: SessionName[]
  // The full detected setup, verbatim from the scanner — enough to replay/backtest later.
  details: Record<string, unknown>
  notified: boolean
  // Result of running the same R:R floors the real entry gates enforce (checkRR in
  // validate-setup.ts), evaluated at signal-extraction time (2026-07-27). Added after a
  // bos_intraday alert was emailed for a USD_CAD LONG (entry 1.410125, stop 1.40975, targets
  // [1.41027, 1.41059] — rrT1 0.387 against a 1.0 floor, rrLast 1.240 against a 2.0 floor) that
  // the real gate (validate-bos-intraday.ts) would have FAILed outright — the user was emailed a
  // trade the system would have refused to place. Optional: only populated for entry-type kinds
  // ('bos', 'bos_intraday', 'break_retest'); 'at_zone' is a watch-only staging alert and is left
  // unfiltered, so it carries no notifyGate.
  //
  // USAGE CHANGED 2026-09-26 (scheduled-scan.ts's tier split): `passes: false` no longer means
  // "withheld from the email" — it means "lands in the email's Tier 2, below-R:R-floor section
  // instead of Tier 1." rrT1/rrLast/reason are exactly what Tier 2's copy renders so the email
  // carries real numbers, not a vague adjective. Still never fed to the auto-executor and never
  // usable to place a live order (oanda_place_order still requires a genuine PASS).
  notifyGate?: {
    passes: boolean
    rrT1: number | null
    rrLast: number | null
    // Mirrors validate-bos.ts's T2-exit rescue: only ever true for kind 'bos' (the only entry
    // type that gate applies to — see validate-bos-intraday.ts/validate-continuation.ts, which
    // deliberately do not port it).
    rescuedViaT2?: boolean
    reason?: string
  }
}

// Rolling cap: the journal is an audit trail and backtest feed, not unbounded storage. 500
// signals at the observed detection rate is months of history.
const MAX_SIGNALS = 500

const store = createKvStore<StoredSignal[]>({
  redisKey: 'bot-trader:signals',
  fileName: 'bot-trader-signals.json',
  empty: [],
  logLabel: 'signals',
})

export async function loadSignals(): Promise<StoredSignal[]> {
  return store.load()
}

export async function appendSignals(newSignals: StoredSignal[]): Promise<void> {
  const all = await store.load()
  all.push(...newSignals)
  await store.save(all.slice(-MAX_SIGNALS))
}

export function newSignalId(): string {
  return `sig_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

// Duplicate suppression: the same physical setup (same pair, same kind, anchored within 15 pips
// of the same level) must not re-notify on every scan tick — a 30-minute cron inside a
// break-retest's ~3-hour freshness window would otherwise send ~6 copies of one signal.
export function isDuplicateSignal(
  existing: StoredSignal[],
  candidate: Pick<StoredSignal, 'pair' | 'kind' | 'level'>,
  now: Date,
  withinHours = 6,
): boolean {
  const cutoff = now.getTime() - withinHours * 3600 * 1000
  const tolerance = 15 * pipSize(candidate.pair)
  return existing.some(
    (s) =>
      s.pair === candidate.pair &&
      s.kind === candidate.kind &&
      Math.abs(s.level - candidate.level) <= tolerance &&
      new Date(s.at).getTime() >= cutoff,
  )
}

// ── Tool surface (forex-trader only) ─────────────────────────────────────

export const SIGNALS_TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_recent_signals',
    description:
      'Read the persistent signal journal — every notable setup the scheduled session-aware scan has detected ' +
      '(break-retest continuations, at-zone rejections), whether or not a notification went out. Use it to answer ' +
      '"what did the system catch while we were away?" and to reconcile a notification email with its underlying setup.',
    input_schema: {
      type: 'object' as const,
      properties: {
        limit: { type: 'number', description: 'How many most-recent signals to return. Default 10.' },
        pair: { type: 'string', description: 'Optional OANDA instrument filter, e.g. XAU_USD.' },
      },
      required: [],
    },
  },
]

export async function executeSignalsTool(
  name: string,
  input: Record<string, unknown>,
): Promise<{ content: string; is_error?: boolean }> {
  if (name !== 'get_recent_signals') return { content: `Unknown tool: ${name}`, is_error: true }
  try {
    const limit = input.limit !== undefined ? Number(input.limit) : 10
    const pair = input.pair !== undefined ? String(input.pair).toUpperCase() : undefined
    const all = await loadSignals()
    const filtered = (pair ? all.filter((s) => s.pair === pair) : all).slice(-limit).reverse()
    return { content: JSON.stringify(filtered) }
  } catch (err) {
    return { content: `Signal journal error: ${err instanceof Error ? err.message : String(err)}`, is_error: true }
  }
}

const SIGNALS_AGENTS = new Set(['forex-trader'])

export function getSignalsTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!SIGNALS_AGENTS.has(agentId)) return undefined
  return SIGNALS_TOOLS
}
