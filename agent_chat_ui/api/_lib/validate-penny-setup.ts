import type Anthropic from '@anthropic-ai/sdk'
import { rr, type Direction } from './penny-trade-math.js'
import { fetchEquityLastTradePrice } from './robinhood.js'

// The code-enforced gate for penny-stock-trader (2026-08-27), mirroring validate-setup.ts's role
// for forex: the model proposes a setup, this disposes of it. Deliberately much narrower than
// forex's gate -- there is no structure/zone/confluence/rejection-candle/news detector for
// equities in this codebase, and get_equity_price_book/get_equity_tradability (spread, halt
// status) have never been verified against a live schema capture the way get_equity_quotes has
// (see fetchEquityLastTradePrice in robinhood.ts, confirmed live 2026-08-06). So this gate checks
// exactly what can honestly be checked with verified data today: R:R geometry, and whether the
// proposed entry has drifted from the live price. Catalyst, spread, and tradability stay the
// model's job (01_SCREENING_FRAMEWORK.md steps 2-4) until those tools are verified and wrapped.

export interface PennySetupInput {
  symbol: string
  direction: Direction
  entry: number
  stop: number
  targets: number[]
}

export interface PennySetupResult {
  verdict: 'PASS' | 'FAIL'
  failures: string[]
  warnings: string[]
  computed: {
    rrValues: (number | null)[]
    rrT1: number | null
    rrLast: number | null
  }
  livePrice?: number
  priceDriftPct: number | null
}

// ── Constants (tune later, once real recommendations accumulate) ────────

const RR_T1_MIN = 1.0
const RR_LAST_MIN = 2.0
// Penny stocks routinely move double digits intraday (see 01_SCREENING_FRAMEWORK.md), so these
// are deliberately much wider than forex's fixed-pip drift tolerance -- a tight percentage would
// reject perfectly live setups on ordinary volatility. Starting point, not a measured threshold.
const DRIFT_WARN_PCT = 0.03
const DRIFT_FAIL_PCT = 0.1

// ── Pure checks (independently unit-testable, no I/O) ───────────────────

export function checkPennyRR(
  entry: number,
  stop: number,
  targets: number[],
  direction: Direction,
): { rrValues: (number | null)[]; failures: string[] } {
  const failures: string[] = []
  const rrValues = targets.map((t) => {
    try {
      return rr(entry, stop, t, direction)
    } catch {
      return null
    }
  })
  const rrT1 = rrValues[0] ?? null
  if (rrT1 === null || rrT1 < RR_T1_MIN) {
    failures.push(`rrT1 < ${RR_T1_MIN.toFixed(1)} (computed ${rrT1 === null ? 'invalid geometry' : rrT1.toFixed(3)}).`)
  }
  const lastRR = rrValues.length ? rrValues[rrValues.length - 1] : null
  if (lastRR === null || lastRR < RR_LAST_MIN) {
    failures.push(`rrLastTarget < ${RR_LAST_MIN.toFixed(1)} (computed ${lastRR === null ? 'invalid geometry' : lastRR.toFixed(3)}).`)
  }
  return { rrValues, failures }
}

export function checkPriceDrift(
  entry: number,
  livePrice: number | undefined,
): { failures: string[]; warnings: string[]; driftPct: number | null } {
  if (livePrice === undefined || !Number.isFinite(livePrice)) {
    return { failures: [], warnings: ['Could not fetch a live quote to check entry drift — proceeding on the proposed entry unverified.'], driftPct: null }
  }
  const driftPct = Math.abs(livePrice - entry) / entry
  if (driftPct > DRIFT_FAIL_PCT) {
    return {
      failures: [
        `Live price ($${livePrice}) has drifted ${(driftPct * 100).toFixed(1)}% from the proposed entry ($${entry}) — exceeds the ${(DRIFT_FAIL_PCT * 100).toFixed(0)}% fail threshold, this setup is stale.`,
      ],
      warnings: [],
      driftPct,
    }
  }
  if (driftPct > DRIFT_WARN_PCT) {
    return {
      failures: [],
      warnings: [`Live price has drifted ${(driftPct * 100).toFixed(1)}% from the proposed entry — verify this is still the setup you mean before acting.`],
      driftPct,
    }
  }
  return { failures: [], warnings: [], driftPct }
}

// ── Orchestrator ─────────────────────────────────────────────────────────

export interface ValidatePennySetupDeps {
  fetchLivePrice: (symbol: string) => Promise<number | undefined>
}

const defaultDeps: ValidatePennySetupDeps = {
  fetchLivePrice: fetchEquityLastTradePrice,
}

export async function validatePennySetup(input: PennySetupInput, deps: Partial<ValidatePennySetupDeps> = {}): Promise<PennySetupResult> {
  const d = { ...defaultDeps, ...deps }
  const failures: string[] = []
  const warnings: string[] = []

  const { rrValues, failures: rrFailures } = checkPennyRR(input.entry, input.stop, input.targets, input.direction)
  failures.push(...rrFailures)

  let livePrice: number | undefined
  try {
    livePrice = await d.fetchLivePrice(input.symbol)
  } catch (err) {
    warnings.push(`Live price fetch failed: ${err instanceof Error ? err.message : String(err)}`)
  }
  const drift = checkPriceDrift(input.entry, livePrice)
  failures.push(...drift.failures)
  warnings.push(...drift.warnings)

  return {
    verdict: failures.length === 0 ? 'PASS' : 'FAIL',
    failures,
    warnings,
    computed: {
      rrValues,
      rrT1: rrValues[0] ?? null,
      rrLast: rrValues.length ? rrValues[rrValues.length - 1] : null,
    },
    livePrice,
    priceDriftPct: drift.driftPct,
  }
}

// ── Tool surface (penny-stock-trader only, direct-call for preview/iteration) ──

export const VALIDATE_PENNY_SETUP_TOOLS: Anthropic.Tool[] = [
  {
    name: 'validate_penny_setup',
    description:
      'Preview the R:R and live-price-drift check for a proposed entry BEFORE committing to log_penny_recommendation ' +
      '-- same gate that entry-setting log_penny_recommendation calls internally. Does not persist anything.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Ticker, e.g. GME.' },
        direction: { type: 'string', enum: ['LONG', 'SHORT'] },
        entry: { type: 'number' },
        stop: { type: 'number' },
        targets: { type: 'array', items: { type: 'number' }, description: '[T1, T2, ...] in order. At least T1 required.' },
      },
      required: ['symbol', 'direction', 'entry', 'stop', 'targets'],
    },
  },
]

export async function executeValidatePennySetupTool(name: string, input: Record<string, unknown>): Promise<{ content: string; is_error?: boolean }> {
  if (name !== 'validate_penny_setup') return { content: `Unknown tool: ${name}`, is_error: true }
  try {
    const direction = input.direction as Direction
    if (direction !== 'LONG' && direction !== 'SHORT') {
      return { content: `INPUT_ERROR: Invalid direction: ${input.direction}. Must be LONG or SHORT.`, is_error: true }
    }
    const entry = Number(input.entry)
    const stop = Number(input.stop)
    const targets = ((input.targets as unknown[]) ?? []).map(Number)
    if (!Number.isFinite(entry) || !Number.isFinite(stop) || targets.length === 0 || !Number.isFinite(targets[0])) {
      return { content: 'INPUT_ERROR: entry, stop, and at least targets[0] must be numbers.', is_error: true }
    }
    const result = await validatePennySetup({ symbol: String(input.symbol).toUpperCase(), direction, entry, stop, targets })
    return { content: JSON.stringify(result) }
  } catch (err) {
    return { content: `validate_penny_setup error: ${err instanceof Error ? err.message : String(err)}`, is_error: true }
  }
}

const VALIDATE_PENNY_SETUP_AGENTS = new Set(['penny-stock-trader'])

export function getValidatePennySetupTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!VALIDATE_PENNY_SETUP_AGENTS.has(agentId)) return undefined
  return VALIDATE_PENNY_SETUP_TOOLS
}
