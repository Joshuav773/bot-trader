import { createKvStore } from './kv-store.js'

// Token usage and estimated cost, per chat reply. Every Messages API response reports what it
// used; until this existed the app threw that away, so nobody could say what a conversation cost,
// whether the prompt cache was working, or which agent was expensive. One record is written per
// user turn (all tool-loop calls of that turn summed), and the totals are also shown under the
// reply in the chat UI and summarised by GET /api/usage.

export interface TokenUsage {
  /** Uncached input tokens (the API's input_tokens excludes cache reads and writes). */
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWrite5mTokens: number
  cacheWrite1hTokens: number
  /** Number of Messages API calls in the turn (1 + one per tool-loop round trip). */
  apiCalls: number
}

export function emptyUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, apiCalls: 0 }
}

/** The usage object as the SDK returns it on a final message; fields can be null. */
export interface ApiUsage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number } | null
}

export function addApiUsage(acc: TokenUsage, u: ApiUsage): TokenUsage {
  // The per-TTL breakdown is preferred; older responses only carry the total, which is counted
  // as a 5-minute write (the cheaper rate, so an estimate can only err low, never inflate).
  const write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0
  const write5m = u.cache_creation ? u.cache_creation.ephemeral_5m_input_tokens : (u.cache_creation_input_tokens ?? 0)
  return {
    inputTokens: acc.inputTokens + (u.input_tokens ?? 0),
    outputTokens: acc.outputTokens + (u.output_tokens ?? 0),
    cacheReadTokens: acc.cacheReadTokens + (u.cache_read_input_tokens ?? 0),
    cacheWrite5mTokens: acc.cacheWrite5mTokens + write5m,
    cacheWrite1hTokens: acc.cacheWrite1hTokens + write1h,
    apiCalls: acc.apiCalls + 1,
  }
}

export function sumUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWrite5mTokens: a.cacheWrite5mTokens + b.cacheWrite5mTokens,
    cacheWrite1hTokens: a.cacheWrite1hTokens + b.cacheWrite1hTokens,
    apiCalls: a.apiCalls + b.apiCalls,
  }
}

// List prices in USD per million tokens (December 2026). Cache writes are priced at the standard
// multiples of the input rate: 1.25x for a 5-minute entry, 2x for a 1-hour entry. These are
// estimates for comparing conversations and spotting waste, not a bill: they ignore discounts,
// credits and any pricing change after this table was written. A model not listed gets no cost.
interface Price {
  input: number
  output: number
  cacheRead: number
}
const PRICES: Record<string, Price> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
}

export function estimateCostUsd(model: string, u: TokenUsage): number | null {
  const p = PRICES[model]
  if (!p) return null
  const perToken = (rate: number) => rate / 1_000_000
  const cost =
    u.inputTokens * perToken(p.input) +
    u.outputTokens * perToken(p.output) +
    u.cacheReadTokens * perToken(p.cacheRead) +
    u.cacheWrite5mTokens * perToken(p.input * 1.25) +
    u.cacheWrite1hTokens * perToken(p.input * 2)
  return Math.round(cost * 1_000_000) / 1_000_000
}

/** Share of all input tokens that were read from the cache (0-1), or null with no input. */
export function cacheHitRate(u: TokenUsage): number | null {
  const total = u.inputTokens + u.cacheReadTokens + u.cacheWrite5mTokens + u.cacheWrite1hTokens
  return total > 0 ? u.cacheReadTokens / total : null
}

// ── Rolling store ───────────────────────────────────────────────────────

export interface UsageRecord extends TokenUsage {
  at: string
  sessionId: string
  agentId: string
  model: string
  costUsd: number | null
}

// A few months of turns at this app's volume; the store is for spotting trends, not accounting.
const MAX_RECORDS = 3000

const store = createKvStore<UsageRecord[]>({
  redisKey: 'bot-trader:usage',
  fileName: 'bot-trader-usage.json',
  empty: [],
  logLabel: 'usage',
})

export async function recordUsage(record: UsageRecord): Promise<void> {
  const all = await store.load()
  all.push(record)
  await store.save(all.slice(-MAX_RECORDS))
}

export async function loadUsage(): Promise<UsageRecord[]> {
  return store.load()
}

export interface UsageBucket extends TokenUsage {
  turns: number
  costUsd: number
  /** Turns whose model has no price entry, so costUsd undercounts by their share. */
  unpricedTurns: number
  cacheHitRate: number | null
  avgCostPerTurnUsd: number | null
}

function bucketOf(records: UsageRecord[]): UsageBucket {
  let u = emptyUsage()
  let cost = 0
  let unpriced = 0
  for (const r of records) {
    u = sumUsage(u, r)
    if (r.costUsd === null) unpriced++
    else cost += r.costUsd
  }
  const priced = records.length - unpriced
  return {
    ...u,
    turns: records.length,
    costUsd: Math.round(cost * 10000) / 10000,
    unpricedTurns: unpriced,
    cacheHitRate: cacheHitRate(u),
    avgCostPerTurnUsd: priced > 0 ? Math.round((cost / priced) * 10000) / 10000 : null,
  }
}

function groupBy(records: UsageRecord[], key: (r: UsageRecord) => string): Record<string, UsageBucket> {
  const groups = new Map<string, UsageRecord[]>()
  for (const r of records) {
    const k = key(r)
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  return Object.fromEntries([...groups].map(([k, rs]) => [k, bucketOf(rs)]))
}

export interface UsageSummary {
  sinceDays: number
  from: string | null
  total: UsageBucket
  byAgent: Record<string, UsageBucket>
  byModel: Record<string, UsageBucket>
  /** UTC calendar day -> bucket */
  byDay: Record<string, UsageBucket>
  /** The most expensive conversations in the window, for finding what to trim. */
  topConversations: { sessionId: string; agentId: string; turns: number; costUsd: number }[]
}

export function summarizeUsage(records: UsageRecord[], sinceDays: number, now = new Date()): UsageSummary {
  const cutoff = now.getTime() - sinceDays * 86_400_000
  const inWindow = records.filter((r) => Date.parse(r.at) >= cutoff)
  const byConversation = groupBy(inWindow, (r) => r.sessionId)
  const agentOf = new Map(inWindow.map((r) => [r.sessionId, r.agentId]))
  return {
    sinceDays,
    from: inWindow[0]?.at ?? null,
    total: bucketOf(inWindow),
    byAgent: groupBy(inWindow, (r) => r.agentId),
    byModel: groupBy(inWindow, (r) => r.model),
    byDay: groupBy(inWindow, (r) => r.at.slice(0, 10)),
    topConversations: Object.entries(byConversation)
      .map(([sessionId, b]) => ({ sessionId, agentId: agentOf.get(sessionId) ?? '', turns: b.turns, costUsd: b.costUsd }))
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 10),
  }
}

/** The compact form shown under a reply in the chat UI and stored on its display message. */
export interface ReplyUsage {
  model: string
  /** All input tokens: uncached + cache reads + cache writes. */
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  apiCalls: number
  costUsd: number | null
}

export function replyUsage(model: string, u: TokenUsage): ReplyUsage {
  return {
    model,
    inputTokens: u.inputTokens + u.cacheReadTokens + u.cacheWrite5mTokens + u.cacheWrite1hTokens,
    cacheReadTokens: u.cacheReadTokens,
    outputTokens: u.outputTokens,
    apiCalls: u.apiCalls,
    costUsd: estimateCostUsd(model, u),
  }
}
