import type Anthropic from '@anthropic-ai/sdk'
import { createKvStore } from './kv-store.js'
import { realized, type Direction } from './penny-trade-math.js'
import { validatePennySetup } from './validate-penny-setup.js'
import { dualTimeLabel } from './clock.js'

// Persistent recommendation store for penny-stock-trader (2026-08-27), mirroring
// recommendations.ts's role for forex: a trade proposal must survive MAX_HISTORY_TURNS trimming
// and every number on a closed trade must be code-computed, never hand-typed by the model. This
// is the exact failure class forex's store was built to prevent (2026-07-10: a recommendation
// lived only in chat history, got trimmed, and was re-judged from memory with a fabricated
// score) -- applied here proactively rather than after an incident, since penny-stock-trader now
// places real orders on the same live account options-trader does.
//
// Deliberately narrower than recommendations.ts: no zone/confluence-score/structure fields (no
// equities structure detector exists), and entryType is free text naming one of
// 03_PATTERN_LIBRARY.md's nine setups rather than a closed enum re-detected server-side (unlike
// forex's "bos"/"break_retest", there is no mechanical pattern detector to re-check against).

export type PennyRecommendationStatus = 'watching' | 'triggered' | 'user_filled' | 'closed' | 'invalidated'
export type PennyTradingEnvironment = 'paper' | 'live'

export interface PennyRecommendation {
  id: string
  symbol: string
  direction: Direction
  // Free text naming one of 03_PATTERN_LIBRARY.md's nine setups (e.g. "bull_flag",
  // "gap_and_go") -- not re-detected server-side, unlike forex's entryType, because no equities
  // pattern detector exists in this codebase. Required when entry is set (mirrors
  // 01_SCREENING_FRAMEWORK.md's "no catalyst, no trade idea" — a green-light must name its setup).
  entryType?: string
  // Which broker this recommendation targets -- REQUIRED, unlike forex's optional `environment`
  // (added later there, to legacy-scoped records). penny-stock-trader has two brokers live
  // simultaneously from day one (Alpaca paper + Robinhood live, both the shared accounts
  // options-trader also trades on), so there is no implicit default to fall back on.
  environment: PennyTradingEnvironment
  status: PennyRecommendationStatus
  entry: number | null
  stop: number
  targets: number[]
  // The specific, checkable catalyst (01_SCREENING_FRAMEWORK.md step 3). REQUIRED when entry is
  // set -- enforced in code the same way structureClaim/rejectionCandleTime are for forex's
  // "reversal" entryType, not just by prompt instruction.
  catalyst?: string
  codeVerdict: string
  rrToT1: number | null
  createdAt: string
  events: { at: string; note: string }[]
  userFill?: { price: number; at: string }
  outcome?: { closePrice: number; realizedDollars: number; realizedR: number; at: string }
}

const OPEN_STATUSES: PennyRecommendationStatus[] = ['watching', 'triggered', 'user_filled']

const store = createKvStore<PennyRecommendation[]>({
  redisKey: 'bot-trader:penny-recommendations',
  fileName: 'bot-trader-penny-recommendations.json',
  empty: [],
  logLabel: 'penny-recommendations',
})

function newRecommendationId(): string {
  return `prec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

async function findRecommendation(id: string): Promise<{ all: PennyRecommendation[]; index: number }> {
  const all = await store.load()
  const index = all.findIndex((r) => r.id === id)
  return { all, index }
}

export async function formatOpenPennyRecommendationsBlock(): Promise<string> {
  const all = await store.load()
  const open = all.filter((r) => OPEN_STATUSES.includes(r.status))
  if (open.length === 0) return ''
  const lines = open.map((r) => {
    const entryStr = r.entry !== null ? `@ $${r.entry}` : '(watching, not yet triggered)'
    const fillStr = r.userFill ? `filled @ $${r.userFill.price} (${dualTimeLabel(r.userFill.at)})` : r.status
    return `[${r.id}] ${r.symbol} ${r.direction} (${r.environment}) — recommended ${dualTimeLabel(r.createdAt)} ${entryStr}, stop $${r.stop}, T1 $${r.targets[0] ?? 'n/a'}. Status: ${fillStr}.`
  })
  return `\n## OPEN PENNY-STOCK RECOMMENDATIONS (server state — authoritative, survives history trimming)\n${lines.join('\n')}\n`
}

// ── Tool schemas ─────────────────────────────────────────────────────────

export const PENNY_RECOMMENDATION_TOOLS: Anthropic.Tool[] = [
  {
    name: 'log_penny_recommendation',
    description:
      'Persist a penny-stock trade recommendation. REQUIRED before proposing that a setup is enterable (practice or ' +
      'live) — the record IS the ticket. Omit entry for a watch-only symbol (status "watching"). Setting entry runs ' +
      'validate_penny_setup internally (R:R geometry + live-price drift) and REJECTS the whole call on FAIL — ' +
      'nothing is persisted for a setup that fails the gate. EXCEPTION: if the user is ALREADY IN the trade, set ' +
      'fillPrice instead — the position is reality and must be recorded regardless of what the gate says; the gate ' +
      'still runs and its verdict is stored as advisory context, but never blocks recording an existing position.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Ticker, e.g. GME.' },
        direction: { type: 'string', enum: ['LONG', 'SHORT'] },
        environment: {
          type: 'string',
          enum: ['paper', 'live'],
          description: 'Which broker this targets — "paper" (Alpaca) or "live" (Robinhood, real money). Always ask "live or practice?" before setting this to "live".',
        },
        entry: { type: 'number', description: 'Recommended entry price. Omit for a watch-only symbol not yet actionable.' },
        entryType: {
          type: 'string',
          description: 'Which named setup from 03_PATTERN_LIBRARY.md this is (e.g. "bull_flag", "gap_and_go", "float_rotation"). REQUIRED when entry is set.',
        },
        catalyst: {
          type: 'string',
          description: 'The specific, checkable catalyst (01_SCREENING_FRAMEWORK.md step 3). REQUIRED when entry is set — "no catalyst, no trade idea".',
        },
        fillPrice: {
          type: 'number',
          description: "The user's ACTUAL fill price when they are already in the trade (status becomes user_filled). Never rejected on gate FAIL — an open position must always be tracked.",
        },
        stop: { type: 'number', description: 'Invalidation level.' },
        targets: { type: 'array', items: { type: 'number' }, description: '[T1, T2, ...] in order. At least T1 required.' },
      },
      required: ['symbol', 'direction', 'environment', 'stop', 'targets'],
    },
  },
  {
    name: 'update_penny_recommendation',
    description: 'Update a recommendation\'s status or record the user\'s fill. Call IMMEDIATELY when the user reports an entry.',
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'The recommendation ID, e.g. prec_1234567890_ab3de.' },
        status: {
          type: 'string',
          enum: ['watching', 'triggered', 'user_filled', 'invalidated'],
          description: 'New status. Omit to leave unchanged. Ignored if fillPrice is set (that always sets user_filled).',
        },
        fillPrice: { type: 'number', description: "The user's stated fill price. Setting this sets status to user_filled." },
        note: { type: 'string', description: 'What happened, for the append-only event log.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'close_penny_recommendation',
    description:
      'Close a recommendation and record its outcome. Realized $/share and R-multiple are computed server-side from ' +
      'the recorded fill (or recommended entry) and the original stop — never hand-write these numbers.',
    input_schema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'The recommendation ID.' },
        closePrice: { type: 'number', description: 'The price the position closed at.' },
        note: { type: 'string', description: 'Why it closed, e.g. "stop hit" or "manual close at target".' },
      },
      required: ['id', 'closePrice'],
    },
  },
  {
    name: 'list_penny_recommendations',
    description: 'List all open recommendations plus the most recent closed ones. Call at session start and whenever asked what positions/watches are open.',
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

const VALID_STATUSES: PennyRecommendationStatus[] = ['watching', 'triggered', 'user_filled', 'closed', 'invalidated']

// Distinguishes a caller-side malformed/missing-field problem from the CODE-ENFORCED GATE saying
// no to a well-formed candidate -- same convention as recommendations.ts's inputError, adopted
// from the start here rather than added after an audit finding.
function inputError(message: string): ToolResult {
  return { content: `INPUT_ERROR: ${message}`, is_error: true }
}

export async function executePennyRecommendationTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case 'log_penny_recommendation': {
        const symbol = String(input.symbol ?? '').toUpperCase()
        if (!symbol) return inputError('symbol is required.')

        const direction = input.direction as Direction
        if (direction !== 'LONG' && direction !== 'SHORT') {
          return inputError(`Invalid direction: ${input.direction}. Must be LONG or SHORT.`)
        }

        const environment = input.environment as PennyTradingEnvironment
        if (environment !== 'paper' && environment !== 'live') {
          return inputError(`Invalid environment: ${input.environment}. Must be "paper" or "live".`)
        }

        const entry = input.entry !== undefined && input.entry !== null ? Number(input.entry) : null
        if (entry !== null && !Number.isFinite(entry)) return inputError(`Invalid entry: ${input.entry}`)

        const stop = Number(input.stop)
        if (!Number.isFinite(stop)) return inputError('stop is required and must be a number.')

        const targets = ((input.targets as unknown[]) ?? []).map(Number)
        if (targets.length === 0 || !Number.isFinite(targets[0])) return inputError('targets must include at least T1.')

        const fillPrice = input.fillPrice !== undefined && input.fillPrice !== null ? Number(input.fillPrice) : null
        if (fillPrice !== null && !Number.isFinite(fillPrice)) return inputError(`Invalid fillPrice: ${input.fillPrice}`)

        const entryType = input.entryType !== undefined ? String(input.entryType) : undefined
        const catalyst = input.catalyst !== undefined ? String(input.catalyst) : undefined

        // "No catalyst, no trade idea" (01_SCREENING_FRAMEWORK.md) enforced in code for any NEW
        // entry (not fillPrice recording, which must always succeed regardless).
        if (entry !== null && fillPrice === null) {
          if (!entryType) return inputError('entryType is required when entry is set (which 03_PATTERN_LIBRARY.md setup this is).')
          if (!catalyst) return inputError('catalyst is required when entry is set — "no catalyst, no trade idea".')
        }

        let codeVerdict = 'not run (watch-only, no entry set)'
        let rrToT1: number | null = null
        if (entry !== null) {
          const gateResult = await validatePennySetup({ symbol, direction, entry, stop, targets })
          codeVerdict = gateResult.verdict
          rrToT1 = gateResult.computed.rrT1
          // Gate REJECTS only a brand-new entry proposal. fillPrice recording of an already-open
          // position must never be blocked — the position exists whether or not the gate approves
          // of it in hindsight; a FAILed gate on an open position means "manage carefully", never
          // "there is no record of this trade" (the exact 2026-07-10-shaped failure this store
          // exists to prevent).
          if (gateResult.verdict === 'FAIL' && fillPrice === null) {
            return {
              content: `Setup REJECTED by validate_penny_setup: ${gateResult.failures.join(' ')} Nothing was persisted.`,
              is_error: true,
            }
          }
        }

        const now = new Date().toISOString()
        const record: PennyRecommendation = {
          id: newRecommendationId(),
          symbol,
          direction,
          entryType,
          environment,
          status: fillPrice !== null ? 'user_filled' : entry !== null ? 'triggered' : 'watching',
          entry,
          stop,
          targets,
          catalyst,
          codeVerdict,
          rrToT1,
          createdAt: now,
          events: [{ at: now, note: fillPrice !== null ? `filled @ $${fillPrice}` : entry !== null ? 'logged (triggered)' : 'logged (watching)' }],
          ...(fillPrice !== null ? { userFill: { price: fillPrice, at: now } } : {}),
        }

        const all = await store.load()
        all.push(record)
        await store.save(all)
        return { content: JSON.stringify(record) }
      }

      case 'update_penny_recommendation': {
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
          const status = String(input.status) as PennyRecommendationStatus
          if (!VALID_STATUSES.includes(status)) {
            return { content: `Invalid status: ${status}. Must be one of ${VALID_STATUSES.join(', ')}.`, is_error: true }
          }
          record.status = status
        }

        const note = input.note !== undefined ? String(input.note) : `status -> ${record.status}`
        record.events.push({ at: now, note })

        all[index] = record
        await store.save(all)
        return { content: JSON.stringify(record) }
      }

      case 'close_penny_recommendation': {
        const id = String(input.id)
        const { all, index } = await findRecommendation(id)
        if (index === -1) return { content: `No recommendation found with id ${id}.`, is_error: true }
        const record = all[index]
        const closePrice = Number(input.closePrice)
        if (!Number.isFinite(closePrice)) return { content: `Invalid closePrice: ${input.closePrice}`, is_error: true }

        const fillPrice = record.userFill?.price ?? record.entry
        if (fillPrice === null || fillPrice === undefined) {
          return { content: `Cannot close ${id}: no fill price or entry recorded to compute realized R from.`, is_error: true }
        }
        const { dollars, r } = realized(fillPrice, record.stop, closePrice, record.direction)

        const now = new Date().toISOString()
        record.status = 'closed'
        record.outcome = { closePrice, realizedDollars: dollars, realizedR: r, at: now }
        record.events.push({
          at: now,
          note: input.note !== undefined ? String(input.note) : `closed @ $${closePrice} (${dollars >= 0 ? '+' : ''}$${dollars}/share, ${r >= 0 ? '+' : ''}${r}R)`,
        })

        all[index] = record
        await store.save(all)
        return { content: JSON.stringify(record) }
      }

      case 'list_penny_recommendations': {
        const all = await store.load()
        const closedLimit = input.closedLimit !== undefined ? Number(input.closedLimit) : 5
        const open = all.filter((r) => OPEN_STATUSES.includes(r.status))
        const closed = all
          .filter((r) => r.status === 'closed')
          .sort((a, b) => (b.outcome?.at ?? '').localeCompare(a.outcome?.at ?? ''))
          .slice(0, closedLimit)
        return { content: JSON.stringify({ open, recentClosed: closed }) }
      }

      default:
        return { content: `Unknown recommendation tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `Penny recommendation store error: ${message}`, is_error: true }
  }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

const PENNY_RECOMMENDATION_AGENTS = new Set(['penny-stock-trader'])

export function getPennyRecommendationTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!PENNY_RECOMMENDATION_AGENTS.has(agentId)) return undefined
  return PENNY_RECOMMENDATION_TOOLS
}
