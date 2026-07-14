import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'
import { createKvStore } from './kv-store.js'
import { pips, rr, type Direction } from './trade-math.js'
import { validateSetup } from './validate-setup.js'
import { dualTimeLabel } from './clock.js'

config({ path: resolve(process.cwd(), '.env.local') })
config({ path: resolve(process.cwd(), '../.env') })

// ── Persistent recommendation state ─────────────────────────────────────
// Kills the amnesia bug from 2026-07-10: the agent recommended a GBP/USD long, that
// recommendation lived only in chat history, MAX_HISTORY_TURNS trimming erased it two hours
// later, and the agent then judged its own trade cold — misreading the entry time, mislogging
// the entry price, and fabricating a confluence score to explain a loss it had actually
// green-lit. This store makes every recommendation survive trimming and makes every number
// on it (R:R, realized pips) code-computed instead of narrated. See
// docs/forex-reliability-plan.md for the full forensics.

export type RecommendationStatus = 'watching' | 'triggered' | 'user_filled' | 'closed' | 'invalidated' | 'expired'

export interface TradeRecommendation {
  id: string
  pair: string
  direction: Direction
  status: RecommendationStatus
  zone: { lo: number; hi: number }
  entry: number | null
  stop: number
  targets: number[]
  confluenceScore: number
  confluenceFactors: { name: string; level: number }[]
  codeVerdict: string
  rrToT1: number
  createdAt: string
  events: { at: string; note: string }[]
  userFill?: { price: number; at: string }
  outcome?: { closePrice: number; pips: number; at: string }
  evaluation?: {
    mfePips: number
    maePips: number
    touchedFirst: 'stop' | 'target' | 'none'
    finalPips: number | null
    windowStart: string
    windowEnd: string
    evaluatedAt: string
  }
}

const OPEN_STATUSES: RecommendationStatus[] = ['watching', 'triggered', 'user_filled']

const store = createKvStore<TradeRecommendation[]>({
  redisKey: 'bot-trader:recommendations',
  fileName: 'bot-trader-recommendations.json',
  empty: [],
  logLabel: 'recommendations',
})

function newId(): string {
  return `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

// Watch-only recommendations have no entry yet — R:R is computed against the near edge of the
// zone (the price the zone would first be touched at), so a bad R:R is caught even before the
// zone is reached, not just at trigger time.
function provisionalEntry(direction: Direction, zone: { lo: number; hi: number }, entry: number | null): number {
  if (entry !== null) return entry
  return direction === 'LONG' ? zone.hi : zone.lo
}

async function findRecommendation(id: string): Promise<{ all: TradeRecommendation[]; index: number }> {
  const all = await store.load()
  const index = all.findIndex((r) => r.id === id)
  return { all, index }
}

// Exported for oanda.ts's oanda_place_order gate (requires a PASS recommendation before it will
// place an order) — imported dynamically there to avoid a static circular import, since this
// module already imports validate-setup.ts, which imports oanda.ts.
export async function getRecommendation(id: string): Promise<TradeRecommendation | undefined> {
  const { all, index } = await findRecommendation(id)
  return index === -1 ? undefined : all[index]
}

// Exported for evaluation.ts's evaluate_recommendation (writes MFE/MAE/touch-order back onto
// the record) and performance_report (reads every closed recommendation to aggregate).
export async function getAllRecommendations(): Promise<TradeRecommendation[]> {
  return store.load()
}

export async function setEvaluation(
  id: string,
  evaluation: NonNullable<TradeRecommendation['evaluation']>,
): Promise<TradeRecommendation | undefined> {
  const { all, index } = await findRecommendation(id)
  if (index === -1) return undefined
  all[index].evaluation = evaluation
  await store.save(all)
  return all[index]
}

// System-prompt injection: makes open recommendations visible to the model on every request,
// regardless of MAX_HISTORY_TURNS trimming. See buildSystemPrompt in claude.ts.
export async function formatOpenRecommendationsBlock(): Promise<string> {
  const all = await store.load()
  const open = all.filter((r) => OPEN_STATUSES.includes(r.status))
  if (open.length === 0) return ''
  const lines = open.map((r) => {
    const entryStr = r.entry !== null ? `@ ${r.entry}` : '(watching, not yet triggered)'
    const fillStr = r.userFill ? `user_filled @ ${r.userFill.price} (${dualTimeLabel(r.userFill.at)})` : r.status
    return `[${r.id}] ${r.pair} ${r.direction} — recommended ${dualTimeLabel(r.createdAt)} ${entryStr}, stop ${r.stop}, T1 ${r.targets[0] ?? 'n/a'}. Status: ${fillStr}.`
  })
  return `\n## OPEN RECOMMENDATIONS (server state — authoritative, survives history trimming)\n${lines.join('\n')}\n`
}

// ── Tool schemas ─────────────────────────────────────────────────────────

export const RECOMMENDATION_TOOLS: Anthropic.Tool[] = [
  {
    name: 'log_recommendation',
    description:
      "REQUIRED before telling the user a setup is enterable — a green-light without a logged recommendation is a " +
      'protocol violation, the record IS the ticket. Creates a persistent record (pair, direction, zone, entry, ' +
      'stop, targets, confluence) that survives conversation history trimming, so the agent can never again forget ' +
      "or misjudge its own call. " +
      'Leave entry unset for a watch-only zone price hasn\'t reached yet (status becomes "watching") — no ' +
      'structureClaim/rejectionCandleTime needed yet. Set entry for an actionable, enterable-now setup (status ' +
      'becomes "triggered") — this REQUIRES structureClaim and rejectionCandleTime too, because setting entry runs ' +
      'the full validate_setup gate internally (R:R, zone-factor score, the rejection candle itself, stop-beyond-' +
      'zone, session/news/distribution checks, all fetched and computed server-side). A FAIL from that gate rejects ' +
      'the whole call — the setup cannot be logged as triggered, which means it cannot be presented as enterable.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pair: { type: 'string', description: 'OANDA instrument code, e.g. GBP_USD.' },
        direction: { type: 'string', enum: ['LONG', 'SHORT'] },
        zone: {
          type: 'object',
          properties: { lo: { type: 'number' }, hi: { type: 'number' } },
          required: ['lo', 'hi'],
          description: 'The confluence zone this setup is anchored to.',
        },
        entry: { type: 'number', description: 'Recommended entry price. Omit for a watch-only zone not yet actionable.' },
        stop: { type: 'number', description: 'Invalidation level.' },
        targets: {
          type: 'array',
          items: { type: 'number' },
          description: '[T1, T2, T3] in order. At least T1 required.',
        },
        confluenceScore: { type: 'number', description: 'Your confluence score for this setup (0-5 scale).' },
        confluenceFactors: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, level: { type: 'number' } },
            required: ['name', 'level'],
          },
          description: 'Each confluence factor and the price level it sits at, e.g. {name: "fib 61.8%", level: 1.34105}.',
        },
        structureClaim: {
          type: 'string',
          description: 'REQUIRED when entry is set. Your H4/Daily structure read, e.g. "HH/HL" or "LH/LL".',
        },
        rejectionCandleTime: {
          type: 'string',
          description: 'REQUIRED when entry is set. ISO timestamp of the H1 candle you are claiming as the rejection trigger — fetched and checked in code, not taken on your word.',
        },
      },
      required: ['pair', 'direction', 'zone', 'stop', 'targets', 'confluenceScore', 'confluenceFactors'],
    },
  },
  {
    name: 'update_recommendation',
    description:
      'Update a recommendation\'s status or record the user\'s fill. Call this IMMEDIATELY when the user reports an ' +
      'entry ("I entered" / "I\'m in") — pass their stated price, then echo it back with a timezone and ask for ' +
      "correction if unsure. The fill timestamp is always the server clock, never inferred from the user's message.",
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'The recommendation ID, e.g. rec_1234567890_ab3de.' },
        status: {
          type: 'string',
          enum: ['watching', 'triggered', 'user_filled', 'invalidated', 'expired'],
          description: 'New status. Omit to leave status unchanged (e.g. when only appending a note). Ignored if fillPrice is set (that always sets user_filled).',
        },
        fillPrice: {
          type: 'number',
          description: "The user's stated fill price. Setting this sets status to user_filled.",
        },
        note: { type: 'string', description: 'What happened, for the append-only event log, e.g. "user confirmed entry at 1.3412".' },
      },
      required: ['id'],
    },
  },
  {
    name: 'close_recommendation',
    description:
      'Close a recommendation and record its outcome. Pips are computed server-side from the fill price (or the ' +
      'recommended entry, if the user never confirmed a fill) and the close price — never write a pip number into ' +
      'the journal by hand again.',
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'The recommendation ID.' },
        closePrice: { type: 'number', description: 'The price the position closed at.' },
        note: { type: 'string', description: 'Why it closed, for the event log, e.g. "stop hit" or "manual close, momentum faded".' },
      },
      required: ['id', 'closePrice'],
    },
  },
  {
    name: 'list_recommendations',
    description: 'List all open recommendations plus the most recent closed ones. Call at session start and whenever asked "what trades are we in?".',
    input_schema: {
      type: 'object' as const,
      properties: {
        closedLimit: { type: 'number', description: 'How many recent closed recommendations to include. Default 5.' },
      },
      required: [],
    },
  },
]

// ── Tool execution ──────────────────────────────────────────────────────

export interface ToolResult {
  content: string
  is_error?: boolean
}

const VALID_STATUSES: RecommendationStatus[] = ['watching', 'triggered', 'user_filled', 'closed', 'invalidated', 'expired']

export async function executeRecommendationTool(
  name: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  try {
    switch (name) {
      case 'log_recommendation': {
        const pair = String(input.pair).toUpperCase()
        const direction = input.direction as Direction
        if (direction !== 'LONG' && direction !== 'SHORT') {
          return { content: `Invalid direction: ${input.direction}. Must be LONG or SHORT.`, is_error: true }
        }
        const zoneInput = input.zone as { lo?: unknown; hi?: unknown } | undefined
        const zoneLo = Number(zoneInput?.lo)
        const zoneHi = Number(zoneInput?.hi)
        if (!Number.isFinite(zoneLo) || !Number.isFinite(zoneHi)) {
          return { content: 'zone.lo and zone.hi are required numbers.', is_error: true }
        }
        const zone = { lo: Math.min(zoneLo, zoneHi), hi: Math.max(zoneLo, zoneHi) }
        const entry = input.entry !== undefined && input.entry !== null ? Number(input.entry) : null
        if (entry !== null && !Number.isFinite(entry)) {
          return { content: `Invalid entry: ${input.entry}`, is_error: true }
        }
        const stop = Number(input.stop)
        if (!Number.isFinite(stop)) {
          return { content: 'stop is required and must be a number.', is_error: true }
        }
        const targets = ((input.targets as unknown[]) ?? []).map(Number)
        if (targets.length === 0 || !Number.isFinite(targets[0])) {
          return { content: 'targets must include at least T1.', is_error: true }
        }
        const confluenceScore = Number(input.confluenceScore)
        const confluenceFactors = (input.confluenceFactors as { name: string; level: number }[] | undefined) ?? []

        let rrToT1: number
        let codeVerdict = ''
        let gateNote = 'logged, watching'

        if (entry !== null) {
          // Actionable green-light: run the full code-enforced gate (validate_setup) internally.
          // A FAIL here rejects the whole log_recommendation call — nothing gets persisted, and
          // the model has nothing to point to as "the ticket" that would let it green-light this.
          const structureClaim = input.structureClaim !== undefined ? String(input.structureClaim) : ''
          const rejectionCandleTime = input.rejectionCandleTime !== undefined ? String(input.rejectionCandleTime) : ''
          if (!structureClaim || !rejectionCandleTime) {
            return {
              content: 'Recommendation rejected: structureClaim and rejectionCandleTime are required when entry is set — an actionable green-light must go through the full validate_setup gate.',
              is_error: true,
            }
          }
          const validation = await validateSetup({
            instrument: pair,
            direction,
            structureClaim,
            zone,
            factors: confluenceFactors,
            entry,
            stop,
            targets,
            rejectionCandleTime,
          })
          if (validation.verdict === 'FAIL') {
            return {
              content: `Recommendation rejected by validate_setup:\n${validation.failures.map((f) => `- ${f}`).join('\n')}`,
              is_error: true,
            }
          }
          rrToT1 = validation.computed.rrT1 ?? 0
          codeVerdict = 'PASS'
          gateNote = 'logged, triggered (validate_setup PASS)'
        } else {
          // Watch-only: no rejection candle exists yet to validate (price hasn't reached the
          // zone), so this gets a lighter provisional R:R check against the zone's near edge
          // instead of the full gate. The full gate runs when this is later triggered with a
          // real entry via a fresh log_recommendation call.
          const refEntry = provisionalEntry(direction, zone, entry)
          try {
            rrToT1 = rr(refEntry, stop, targets[0], direction)
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            return { content: `Recommendation rejected: ${message}`, is_error: true }
          }
        }

        const now = new Date().toISOString()
        const record: TradeRecommendation = {
          id: newId(),
          pair,
          direction,
          status: entry !== null ? 'triggered' : 'watching',
          zone,
          entry,
          stop,
          targets,
          confluenceScore,
          confluenceFactors,
          codeVerdict,
          rrToT1,
          createdAt: now,
          events: [{ at: now, note: gateNote }],
        }

        const all = await store.load()
        all.push(record)
        await store.save(all)
        return { content: JSON.stringify(record, null, 2) }
      }

      case 'update_recommendation': {
        const id = String(input.id)
        const { all, index } = await findRecommendation(id)
        if (index === -1) return { content: `No recommendation found with id ${id}.`, is_error: true }
        const record = all[index]
        const now = new Date().toISOString()

        if (input.fillPrice !== undefined) {
          const fillPrice = Number(input.fillPrice)
          if (!Number.isFinite(fillPrice)) return { content: `Invalid fillPrice: ${input.fillPrice}`, is_error: true }
          record.userFill = { price: fillPrice, at: now }
          record.status = 'user_filled'
        } else if (input.status !== undefined) {
          const status = String(input.status) as RecommendationStatus
          if (!VALID_STATUSES.includes(status)) {
            return { content: `Invalid status: ${status}. Must be one of ${VALID_STATUSES.join(', ')}.`, is_error: true }
          }
          record.status = status
        }

        const note = input.note !== undefined ? String(input.note) : `status -> ${record.status}`
        record.events.push({ at: now, note })

        all[index] = record
        await store.save(all)
        return { content: JSON.stringify(record, null, 2) }
      }

      case 'close_recommendation': {
        const id = String(input.id)
        const { all, index } = await findRecommendation(id)
        if (index === -1) return { content: `No recommendation found with id ${id}.`, is_error: true }
        const record = all[index]
        const closePrice = Number(input.closePrice)
        if (!Number.isFinite(closePrice)) return { content: `Invalid closePrice: ${input.closePrice}`, is_error: true }

        const fillPrice = record.userFill?.price ?? record.entry
        if (fillPrice === null || fillPrice === undefined) {
          return { content: `Cannot close ${id}: no fill price or entry recorded to compute pips from.`, is_error: true }
        }
        const realizedPips =
          record.direction === 'LONG' ? pips(record.pair, fillPrice, closePrice) : pips(record.pair, closePrice, fillPrice)

        const now = new Date().toISOString()
        record.status = 'closed'
        record.outcome = { closePrice, pips: realizedPips, at: now }
        record.events.push({
          at: now,
          note: input.note !== undefined ? String(input.note) : `closed @ ${closePrice} (${realizedPips} pips)`,
        })

        all[index] = record
        await store.save(all)
        return { content: JSON.stringify(record, null, 2) }
      }

      case 'list_recommendations': {
        const all = await store.load()
        const closedLimit = input.closedLimit !== undefined ? Number(input.closedLimit) : 5
        const open = all.filter((r) => OPEN_STATUSES.includes(r.status))
        const closed = all
          .filter((r) => r.status === 'closed')
          .sort((a, b) => (b.outcome?.at ?? '').localeCompare(a.outcome?.at ?? ''))
          .slice(0, closedLimit)
        return { content: JSON.stringify({ open, recentClosed: closed }, null, 2) }
      }

      default:
        return { content: `Unknown recommendation tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `Recommendation store error: ${message}`, is_error: true }
  }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

const RECOMMENDATION_AGENTS = new Set(['forex-trader'])

export function getRecommendationTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!RECOMMENDATION_AGENTS.has(agentId)) return undefined
  return RECOMMENDATION_TOOLS
}
