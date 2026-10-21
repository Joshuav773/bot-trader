import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'
import { createKvStore } from './kv-store.js'
import { pips, rr, type Direction } from './trade-math.js'
import { validateSetup } from './validate-setup.js'
import { validateBreakRetest } from './validate-continuation.js'
import { validateBos } from './validate-bos.js'
import { validateBosIntraday } from './validate-bos-intraday.js'
import { disciplineGate, hasOpenPositionOnPair, matchesTradingEnvironment, type TradingEnvironment } from './discipline.js'
import { checkZoneReachability } from './swings.js'
import { fetchCandles, fetchOpenTradeInstruments, tradingEnv } from './oanda.js'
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
  // Which OANDA account (practice vs live, OANDA_TRADING_ENV) this recommendation was logged
  // under. Added 2026-08-11 (audit finding, defect 2): the session-discipline gate below counts
  // trades/losses PER DAY with no account awareness, so AUTO_PAPER_EXECUTE's unattended practice
  // fills were silently spending the same daily quota meant to protect a human's LIVE account — a
  // legitimate live setup could be refused with "3 trades today" purely because the paper
  // forward-tester already used them. Optional because records logged before this field existed
  // have no value here — see discipline.ts's matchesTradingEnvironment for how those are treated
  // (matched against BOTH scopes, not excluded from either — the safe direction for a guard that
  // can only ever refuse).
  environment?: TradingEnvironment
  // Which gate this recommendation went through: 'reversal' (validate-setup.ts, the default),
  // 'break_retest' (validate-continuation.ts), 'bos' (validate-bos.ts), or 'bos_intraday'
  // (validate-bos-intraday.ts, added 2026-07-23 — the H1 variant, backtest-validated but not yet
  // realistic-fill tested, see confluence.ts's bosSetupIntraday doc). Absent on records predating
  // 2026-07-16.
  entryType?: 'reversal' | 'break_retest' | 'bos' | 'bos_intraday'
  status: RecommendationStatus
  // Optional as of 2026-08-11 (audit finding, defect 1): only "reversal" is anchored to a real
  // demand/supply base — validate_setup's zone-factor score, the watch-only reachability check,
  // and provisionalEntry's near-edge R:R all read it. "bos"/"bos_intraday"/"break_retest" sit at a
  // post-break counter-swing or a broken level, never a base (the gate branches below already said
  // as much in comments before this fix existed) — there's nothing honest to put here for those
  // types. Before this fix, zone.lo/hi was hard-required for EVERY entryType, so
  // auto-execute.ts's BOS candidates (which never had a zone to send) always hit "zone.lo and
  // zone.hi are required numbers" and AUTO_PAPER_EXECUTE could never place a single trade —
  // indistinguishable from a quiet market unless you read the reason string.
  zone?: { lo: number; hi: number }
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
      'Persist a trade recommendation. REQUIRED before telling the user any setup is enterable — the record IS the ' +
      'ticket. Omit entry for a watch-only zone (status "watching"). NEW ENTRIES, each independently re-detected ' +
      'and gated server-side, rejecting on mismatch — quote BOTH numbers below every time, never just the bigger ' +
      'one (current as of the 2026-08-05/2026-09-10 fill-price + ATR-floor corrections; re-verify against the ' +
      'system prompt\'s measured-hierarchy section before quoting from memory, these move between backtest rounds): ' +
      'entryType "bos" (H4, from the scan\'s bosSetup field) — backtest-positive at an IDEALIZED signal-price fill ' +
      '(+1.269R/294 trades, 45.9% win, all 11 pairs positive), but at a REALISTIC fill (the real, structurally-' +
      'stale price this detector actually obtains) it is only +0.064R/180 trades/27.2% win and that entire positive ' +
      'total is ONE pair (AUD_JPY); ex-AUD_JPY it is net negative — never call this "the entry type with a proven ' +
      'edge" without both numbers. "bos_intraday" (H1, current 3.0x ATR stop floor, from the scan\'s ' +
      'bosSetupIntraday field) — idealized +0.2704R/131 trades/42.0% win, realistic-fill +0.1610R/96 trades/37.5% ' +
      'win: the only type positive at BOTH fills, but still concentrated (top 2 of 11 pairs supply ~86% of the ' +
      'total) — disclose the pair-breadth, not just the headline number. "break_retest" (from the scan\'s ' +
      'breakRetest field) — idealized-fill only, +0.1317R/505 trades gated; NO realistic-fill measurement exists ' +
      'for this type, so its honest tradeable expectancy is UNKNOWN, not positive — present as marginal/unproven, ' +
      'never as an edge. A gate-PASSing bos/bos_intraday/break_retest signal must never be demoted because an ' +
      'unrelated confluence-zone score for the same pair reads low — they are independent mechanisms (the ' +
      '2026-09-24 USD/CHF incident: a PASSing break_retest was verbally discarded as "0/5 NO TRADE, context only" ' +
      'minutes after passing this gate). Reversal-type entries are DISABLED as of 2026-07-17 (measured negative ' +
      'in three independent evaluations, most recently -0.458R/52 trades) — reversal zones may only be staged as ' +
      'watches. EXCEPTION: if the user is ALREADY IN the trade, set fillPrice — the position is reality and must ' +
      'be recorded no matter what the gate thinks of it; the gate result is stored as advisory context (a FAILed ' +
      'gate on an open trade means "manage by structure", never "dump the position"). THIS EXCEPTION APPLIES TO ' +
      'EVERY MANUALLY-REPORTED TRADE, not just ones this system suggested — a setup the user found themselves, ' +
      'took on their own broker, or acted on from a signal-journal email all count. Call it THE MOMENT the user ' +
      'reports entering, every time, with no exceptions for "it was a quick trade" or "I already wrote it in the ' +
      'journal." Verified 2026-10-01: this store held only 3 closed-outcome records (1 win, 2 losses) while ' +
      'TRADE_JOURNAL.md recorded 3 wins — two real wins (GBP/JPY bos +90.8 pips, USD/JPY bos_intraday +22.0 pips) ' +
      'existed ONLY as markdown prose and were invisible to performance_report()/MIN_TRACK_RECORD (the gate that ' +
      'decides whether real-money orders are even allowed) because fillPrice was never called for them. ' +
      'TRADE_JOURNAL.md is NOT a substitute for this call — it is a different store the live-money gate cannot ' +
      'read. A trade recorded only in the journal does not exist as far as this app\'s risk management is ' +
      'concerned. See close_recommendation\'s description for the matching requirement on the exit side.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pair: { type: 'string', description: 'OANDA instrument code, e.g. GBP_USD.' },
        direction: { type: 'string', enum: ['LONG', 'SHORT'] },
        zone: {
          type: 'object',
          properties: { lo: { type: 'number' }, hi: { type: 'number' } },
          required: ['lo', 'hi'],
          description:
            'The confluence zone this setup is anchored to. REQUIRED for entryType "reversal" (the default). ' +
            'OMIT entirely for "bos" / "bos_intraday" / "break_retest" — those sit at a post-break counter-swing ' +
            'or a broken level, never a demand/supply base, so there is nothing honest to put here.',
        },
        entry: { type: 'number', description: 'Recommended entry price. Omit for a watch-only zone not yet actionable.' },
        entryType: {
          type: 'string',
          enum: ['reversal', 'break_retest', 'bos', 'bos_intraday'],
          description:
            'Which entry mechanism this is. "reversal" (default): pullback to a demand/supply zone — gated by validate_setup. "break_retest": level break -> retest -> confirmation continuation, from the scan\'s breakRetest field. "bos": H4 first-entry after a break of structure, from the scan\'s bosSetup field. "bos_intraday": the same detection on H1, from the scan\'s bosSetupIntraday field. All non-default types are gated by independent server-side re-detection — use the detected setup\'s exact numbers.',
        },
        fillPrice: {
          type: 'number',
          description:
            "The user's ACTUAL fill price when they are already in the trade (status becomes user_filled). Use this to record an existing live position — the call never rejects on gate FAIL in this mode, because an open position must always be tracked.",
        },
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
          description: 'REQUIRED when entry is set. Timestamp of the H1 candle you are claiming as the rejection trigger — copy the candle line\'s timeLocal verbatim including its zone suffix (e.g. "2026-07-14 09:00EDT"); ISO UTC also accepted. Fetched and checked in code, not taken on your word.',
        },
      },
      required: ['pair', 'direction', 'stop', 'targets', 'confluenceScore', 'confluenceFactors'],
    },
  },
  {
    name: 'update_recommendation',
    description:
      'Update a recommendation\'s status or record the user\'s fill. Call IMMEDIATELY when the user reports an entry ' +
      '("I entered" / "I\'m in") with their stated price; the fill timestamp is the server clock, never inferred.',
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
      'Close a recommendation and record its outcome. Realized pips are computed server-side from the recorded fill ' +
      '(or recommended entry) and the close price — never hand-write pip numbers. CALL THIS THE MOMENT the user ' +
      'reports exiting ANY trade with an open recommendation record (log_recommendation\'s fillPrice path included ' +
      '— a manually-taken trade recorded there is still open until this is called). performance_report() and the ' +
      'live-money track-record gate (MIN_TRACK_RECORD, evaluation.ts) aggregate ONLY closed recommendations from ' +
      'this store — a position that is filled-but-never-closed here is permanently invisible to both, exactly as ' +
      'invisible as one that was never logged at all. Writing the outcome into TRADE_JOURNAL.md is additional, not ' +
      'instead of this call.',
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

// INPUT_ERROR marks a caller-side malformed/missing-field problem (bad direction, a non-numeric
// stop, a zone omitted where one is actually required, ...) as distinct from every OTHER is_error
// return in log_recommendation, which represents the CODE-ENFORCED GATE saying no to a
// well-formed candidate (thin R:R, the session-discipline lock, a FAILed detector re-check, ...).
// Audit finding, 2026-08-11: before this existed, both looked identical to a caller — when
// auto-execute.ts's BOS candidates hit the (then-unconditional) "zone.lo and zone.hi are required
// numbers" check, its own reason string could not tell that apart from a genuine market/strategy
// refusal, so the bug read as routine "no setups qualified today" for the entire time
// AUTO_PAPER_EXECUTE was live. Every genuine gate-rejection message in this function already names
// itself ("Recommendation rejected by the BOS gate", "...by the session-discipline gate", etc.) —
// this only tags the mechanical parse failures that happen before any gate logic runs at all.
function inputError(message: string): ToolResult {
  return { content: `INPUT_ERROR: ${message}`, is_error: true }
}

// I/O injected the same way validate-setup.ts injects its `deps` (fetchCandles/fetchCalendar/
// fetchPrice) — real implementation is the default, tests override without touching the network.
// A static import of fetchOpenTradeInstruments from oanda.ts is safe here (no new circularity):
// this module already statically imports fetchCandles from oanda.ts above, and oanda.ts only
// ever reaches back into this module via a *dynamic* import (getRecommendation, see its comment)
// specifically to avoid the cycle — that asymmetry is unaffected by adding one more named import
// in the same, already-existing direction.
export interface RecommendationDeps {
  getOpenTradeInstruments: () => Promise<Set<string>>
}

const defaultDeps: RecommendationDeps = {
  getOpenTradeInstruments: fetchOpenTradeInstruments,
}

export async function executeRecommendationTool(
  name: string,
  input: Record<string, unknown>,
  deps: Partial<RecommendationDeps> = {},
): Promise<ToolResult> {
  const d = { ...defaultDeps, ...deps }
  try {
    switch (name) {
      case 'log_recommendation': {
        const pair = String(input.pair).toUpperCase()
        const direction = input.direction as Direction
        if (direction !== 'LONG' && direction !== 'SHORT') {
          return inputError(`Invalid direction: ${input.direction}. Must be LONG or SHORT.`)
        }
        const entryType = (input.entryType as 'reversal' | 'break_retest' | 'bos' | 'bos_intraday' | undefined) ?? 'reversal'
        if (entryType !== 'reversal' && entryType !== 'break_retest' && entryType !== 'bos' && entryType !== 'bos_intraday') {
          return inputError(`Invalid entryType: ${input.entryType}. Must be "reversal", "break_retest", "bos", or "bos_intraday".`)
        }

        // ZONE (audit finding, 2026-08-11, defect 1 — see the TradeRecommendation.zone doc above
        // for the full incident writeup): required only for entryType "reversal", where it's the
        // actual demand/supply base the setup is anchored to. Optional for everything else — if
        // given anyway it's validated and stored like before, but omitting it for
        // "bos"/"bos_intraday"/"break_retest" is not an error.
        const zoneInput = input.zone as { lo?: unknown; hi?: unknown } | undefined
        let zone: { lo: number; hi: number } | undefined
        if (zoneInput !== undefined && zoneInput !== null) {
          const zoneLo = Number(zoneInput.lo)
          const zoneHi = Number(zoneInput.hi)
          if (!Number.isFinite(zoneLo) || !Number.isFinite(zoneHi)) {
            return inputError('zone.lo and zone.hi are required numbers.')
          }
          zone = { lo: Math.min(zoneLo, zoneHi), hi: Math.max(zoneLo, zoneHi) }
        } else if (entryType === 'reversal') {
          return inputError('zone is required for entryType "reversal" (the demand/supply base this setup is anchored to).')
        }

        const entry = input.entry !== undefined && input.entry !== null ? Number(input.entry) : null
        if (entry !== null && !Number.isFinite(entry)) {
          return inputError(`Invalid entry: ${input.entry}`)
        }
        const stop = Number(input.stop)
        if (!Number.isFinite(stop)) {
          return inputError('stop is required and must be a number.')
        }
        const targets = ((input.targets as unknown[]) ?? []).map(Number)
        if (targets.length === 0 || !Number.isFinite(targets[0])) {
          return inputError('targets must include at least T1.')
        }
        // Mutable record-time view of targets -- normally identical to the parsed `targets`, but
        // the BOS T2-rescue path (below) narrows this to [T2] only, since a rescued setup never
        // cleared T1 as a reachable exit and persisting the original pair would misrepresent it.
        let recordTargets = targets
        // confluenceScore defaults to 0 (not NaN) when genuinely omitted, mirroring
        // confluenceFactors' existing default to []. Audit finding, 2026-08-11: `Number(undefined)`
        // is NaN, and nothing downstream ever validated it, so a NaN previously landed silently in
        // the stored record and in evaluation.ts's performance-report score breakdown (a stray
        // "NaN" bucket). auto-execute.ts's BOS candidates never had a confluence score to send
        // either -- that rubric is zone-factor-specific, the same reasoning as zone above -- so
        // this is the same class of bug as defect 1, just non-fatal instead of a hard rejection. A
        // *present but invalid* value still errors, same as every other numeric field here — only
        // a genuinely omitted score gets the default.
        const confluenceScoreRaw = input.confluenceScore
        const confluenceScore = confluenceScoreRaw === undefined || confluenceScoreRaw === null ? 0 : Number(confluenceScoreRaw)
        if (!Number.isFinite(confluenceScore)) {
          return inputError(`Invalid confluenceScore: ${confluenceScoreRaw}`)
        }
        const confluenceFactors = (input.confluenceFactors as { name: string; level: number }[] | undefined) ?? []

        const fillPrice = input.fillPrice !== undefined && input.fillPrice !== null ? Number(input.fillPrice) : null
        if (fillPrice !== null && !Number.isFinite(fillPrice)) {
          return inputError(`Invalid fillPrice: ${input.fillPrice}`)
        }
        if (entryType !== 'reversal' && entry === null && fillPrice === null) {
          return inputError(
            `A ${entryType} recommendation is an immediate entry signal, not a watch zone — it requires entry (or fillPrice for an existing position).`,
          )
        }

        // Which OANDA account this would actually trade against right now (OANDA_TRADING_ENV,
        // read via oanda.ts's tradingEnv()) -- stamped at log time. Used both to scope the
        // session-discipline gate below (defect 2, audit finding 2026-08-11: practice and live
        // must never share a daily loss/trade quota) and stored on the record so a later
        // reconciliation always knows which account a fill actually belongs to.
        const environment: TradingEnvironment = tradingEnv()

        // Reversal entry green-lights DISABLED (2026-07-17): the reversal entry type measured
        // negative in three independent evaluations across two days — the original walk-forward
        // (−0.496R/31), the post-timeframe-fix re-run, and the cost-corrected shootout
        // (−0.458R/52, 23% win rate). Per the standing rule (nothing negative stays enterable),
        // it can no longer be green-lit. Watch-only zone staging (entry omitted) and recording an
        // already-executed position (fillPrice) are unaffected — this blocks NEW reversal entries
        // only. validate_setup remains callable for analysis.
        if (entryType === 'reversal' && entry !== null && fillPrice === null) {
          return {
            content:
              'Recommendation rejected: reversal-type entry green-lights are disabled (measured negative in three independent evaluations, most recently −0.458R over 52 trades with real spread costs, 2026-07-17). Stage the zone as a watch (omit entry), or use entryType "bos" (+0.219R cost-corrected, the only entry type with a measured post-cost edge) / "bos_intraday" (H1 variant, +0.954R multi-year backtest-validated but not yet realistic-fill tested — disclose that) / "break_retest" (≈breakeven after costs — flag that) for setups their detectors verify.',
            is_error: true,
          }
        }

        // Session-discipline gate (discipline.ts, 2026-07-16): "2 losses = stop for the day" and
        // the 3-trades/day cap move from prose (04_PSYCHOLOGY / SESSION_PLAYBOOK) into code.
        // Applies to NEW entries only — recording an already-filled position (fillPrice) is
        // reality-tracking and must never be blocked, and staging a watch zone is not a trade.
        if (entry !== null && fillPrice === null) {
          const existing = await store.load()
          const today = new Date().toISOString().slice(0, 10)
          // Defect 2 (audit finding, 2026-08-11): scope the open-trade count to THIS trade's
          // account too — an unattended AUTO_PAPER_EXECUTE practice fill must never spend a live
          // setup's daily quota, or vice versa. disciplineGate does the equivalent scoping
          // internally for the closed-trade counters when passed the same `environment`.
          // matchesTradingEnvironment treats pre-fix records (no `environment` field) as
          // belonging to BOTH scopes — see its doc comment in discipline.ts for why that, not
          // exclusion, is the safe default for a guard that can only ever refuse.
          const openToday = existing.filter(
            (r) =>
              matchesTradingEnvironment(r, environment) &&
              (r.status === 'triggered' || r.status === 'user_filled') &&
              r.createdAt.slice(0, 10) === today,
          ).length
          const gate = disciplineGate(existing, new Date(), openToday, environment)
          if (gate.locked) {
            return { content: `Recommendation rejected by the session-discipline gate: ${gate.reason}`, is_error: true }
          }

          // Duplicate-position guard (02_CONFLUENCE_STRATEGY.md:329, "Do not average into losing
          // positions" — see hasOpenPositionOnPair in discipline.ts for the day-to-day
          // "any open position" CONVENTION CHOICE this makes). Same scope as the gate immediately
          // above: NEW entries only, never fillPrice recording or watch-only staging.
          //
          // FAIL-SAFE DIRECTION (deliberately the opposite of the discipline gate above): if the
          // open-trades lookup itself fails (network/API error), we do NOT block the entry. An
          // OANDA outage must never become a de facto trading halt for an otherwise-valid setup —
          // that would turn a conservative risk guard into an availability dependency. This
          // mirrors the watch-only reachability check further down (fetchCandles failure degrades
          // to an unchecked note, never a rejection), not the discipline gate above (which BLOCKS
          // on its own missing/bad data because its inputs come from this app's own store, not a
          // third-party API — a store read failure there is a real bug to surface, not routine
          // upstream flakiness to absorb).
          try {
            const openInstruments = await d.getOpenTradeInstruments()
            if (hasOpenPositionOnPair(openInstruments, pair)) {
              return {
                content:
                  `Recommendation rejected: an open position already exists on ${pair} ` +
                  `(02_CONFLUENCE_STRATEGY.md: "Do not average into losing positions"). Close or manage the ` +
                  `existing position before opening a new one on this pair.`,
                is_error: true,
              }
            }
          } catch (err) {
            console.warn(
              `[duplicate-position-guard] open-trades lookup failed, skipping check (fail-open): ${err instanceof Error ? err.message : String(err)}`,
            )
          }
        }

        let rrToT1: number
        let codeVerdict = ''
        let gateNote = 'logged, watching'

        if (fillPrice !== null) {
          // The user is ALREADY IN this trade. Reality outranks the gate: the record must exist
          // no matter what validate_setup thinks, or the open position becomes invisible to the
          // system — exactly what happened on 2026-07-15, when a live EUR/USD fill could never
          // be persisted (the gate kept rejecting it), so there was no anchored management plan,
          // the model flip-flopped hold/close/hold within minutes, and a later turn re-judged
          // the trade from a trimmed history with fabricated numbers. The gate still runs when
          // the claim inputs are present, but as ADVISORY context recorded on the record.
          try {
            rrToT1 = rr(fillPrice, stop, targets[0], direction)
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            return { content: `Recommendation rejected: ${message} (check stop/target sides against the fill).`, is_error: true }
          }
          const structureClaim = input.structureClaim !== undefined ? String(input.structureClaim) : ''
          const rejectionCandleTime = input.rejectionCandleTime !== undefined ? String(input.rejectionCandleTime) : ''
          // zone is now optional (defect 1) — the advisory validate_setup call below needs a real
          // one to score against, so it only runs when all three inputs are present. A fillPrice
          // record for a non-reversal entryType (e.g. an already-filled BOS trade) legitimately has
          // no zone, and that's fine: it just falls to the "without gate inputs" branch below.
          if (structureClaim && rejectionCandleTime && zone) {
            try {
              const validation = await validateSetup({
                instrument: pair,
                direction,
                structureClaim,
                zone,
                factors: confluenceFactors,
                entry: fillPrice,
                stop,
                targets,
                rejectionCandleTime,
              })
              codeVerdict = `${validation.verdict} (advisory — recorded live fill)`
              gateNote =
                validation.verdict === 'PASS'
                  ? 'logged, user_filled (validate_setup PASS)'
                  : `logged, user_filled DESPITE gate FAIL (advisory): ${validation.failures.join(' | ')}`
            } catch (err) {
              codeVerdict = 'UNVALIDATED (gate errored)'
              gateNote = `logged, user_filled; gate errored: ${err instanceof Error ? err.message : String(err)}`
            }
          } else {
            // This is the correct, intended outcome for a manually-reported trade with no zone/
            // structure claim to check — not a failure mode to engineer around. Verified 2026-10-01
            // against the live store: rec_1790871841540_isjg9 (Trade #10, EUR/USD break_retest,
            // +30 pips) carries exactly `codeVerdict: "UNVALIDATED (live fill recorded without
            // structure claim)"` and a real `outcome.pips` after close_recommendation — proof this
            // path persists a manual fill end-to-end and makes it visible to performance_report().
            // Compare Trades #8 (GBP/JPY) and #9 (USD/JPY), also manually taken, which never called
            // log_recommendation with fillPrice at all and so have NO record here whatsoever — the
            // bug this comment exists to prevent a recurrence of is "no call," not "this verdict."
            codeVerdict = 'UNVALIDATED (live fill recorded without structure claim)'
            gateNote = 'logged, user_filled without gate inputs'
          }
        } else if (entry !== null && entryType === 'bos') {
          // BOS first-entry green-light: gated by independent server-side re-detection
          // (validate-bos.ts) — same reject-on-FAIL contract as the other gates. Zone checks
          // don't apply: a BOS entry sits at a post-break counter-swing, not a demand/supply base.
          const validation = await validateBos({ instrument: pair, direction, entry, stop, targets })
          if (validation.verdict === 'FAIL') {
            return {
              content: `Recommendation rejected by the BOS gate:\n${validation.failures.map((f) => `- ${f}`).join('\n')}`,
              is_error: true,
            }
          }
          rrToT1 = validation.computed.rrT1 ?? 0
          codeVerdict = 'PASS'
          if (validation.rescuedViaT2 && targets.length >= 2) {
            recordTargets = [targets[1]]
            gateNote = 'logged, triggered (BOS gate PASS -- rescued via T2, T1 R:R too thin; ticket is T2-only)'
          } else {
            gateNote = 'logged, triggered (BOS gate PASS)'
          }
        } else if (entry !== null && entryType === 'bos_intraday') {
          // Intraday BOS first-entry green-light: gated by independent server-side re-detection
          // off H1 candles (validate-bos-intraday.ts). No T2 rescue, no HTF-structure filter —
          // both were deliberately left out of that gate because they're unmeasured (rescue) or
          // measured negative (HTF filter, Round 6) at this timeframe. Same reject-on-FAIL
          // contract as every other gate.
          const validation = await validateBosIntraday({ instrument: pair, direction, entry, stop, targets })
          if (validation.verdict === 'FAIL') {
            return {
              content: `Recommendation rejected by the intraday BOS gate:\n${validation.failures.map((f) => `- ${f}`).join('\n')}`,
              is_error: true,
            }
          }
          rrToT1 = validation.computed.rrT1 ?? 0
          codeVerdict = 'PASS'
          gateNote = 'logged, triggered (intraday BOS gate PASS — unvalidated for realistic fills, see entryType doc)'
        } else if (entry !== null && entryType === 'break_retest') {
          // Break-retest continuation green-light: gated by independent server-side re-detection
          // (validate-continuation.ts) instead of the zone checks — a zone-origin test would
          // always reject a continuation entry, which by definition sits at a broken level, not
          // at a base. Same reject-on-FAIL contract as the reversal gate.
          const validation = await validateBreakRetest({
            instrument: pair,
            direction,
            entry,
            stop,
            targets,
          })
          if (validation.verdict === 'FAIL') {
            return {
              content: `Recommendation rejected by the break-retest gate:\n${validation.failures.map((f) => `- ${f}`).join('\n')}`,
              is_error: true,
            }
          }
          rrToT1 = validation.computed.rrT1 ?? 0
          codeVerdict = 'PASS'
          gateNote = 'logged, triggered (break-retest gate PASS)'
        } else if (entry !== null) {
          // Actionable green-light: run the full code-enforced gate (validate_setup) internally.
          // A FAIL here rejects the whole log_recommendation call — nothing gets persisted, and
          // the model has nothing to point to as "the ticket" that would let it green-light this.
          // Reaching this branch means entryType is 'reversal' (bos/bos_intraday/break_retest are
          // all handled in the branches above), so the zone-required check earlier in this
          // function already guarantees `zone` is set here — the narrowing check below is a
          // defensive fail-safe, not an expected path, so TS can prove it and a future refactor
          // that breaks the invariant fails loudly instead of shipping `zone: undefined` into a
          // gate that assumes a real one.
          if (!zone) {
            return inputError('zone is required for entryType "reversal".')
          }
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
          // real entry via a fresh log_recommendation call. Same invariant/narrowing note as the
          // actionable-entry branch above: reaching here means entryType is 'reversal', so `zone`
          // is guaranteed set by the earlier zone-required check — this is a defensive fail-safe.
          if (!zone) {
            return inputError('zone is required for entryType "reversal".')
          }
          const refEntry = provisionalEntry(direction, zone, entry)
          try {
            rrToT1 = rr(refEntry, stop, targets[0], direction)
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            return { content: `Recommendation rejected: ${message}`, is_error: true }
          }
          // Reachability gate for staged watches (2026-07-15 GBP/JPY): a watch zone price can
          // only reach by breaking the structure the direction depends on is not a watch — it's
          // a different trade pretending to be this one. Reject it here so it can never be
          // presented as "staged and logged". Data outage degrades to a warning note, not a block.
          try {
            const h4 = await fetchCandles(pair, 'H4', { count: 100 })
            const reach = checkZoneReachability(h4, zone, direction)
            if (!reach.reachable) {
              return { content: `Recommendation rejected: ${reach.reason}`, is_error: true }
            }
          } catch (err) {
            gateNote = `logged, watching (reachability unchecked — candle fetch failed: ${err instanceof Error ? err.message : String(err)})`
          }
        }

        const now = new Date().toISOString()
        const record: TradeRecommendation = {
          id: newId(),
          pair,
          direction,
          environment,
          entryType,
          status: fillPrice !== null ? 'user_filled' : entry !== null ? 'triggered' : 'watching',
          zone,
          entry,
          stop,
          targets: recordTargets,
          confluenceScore,
          confluenceFactors,
          codeVerdict,
          rrToT1,
          createdAt: now,
          events: [{ at: now, note: gateNote }],
          ...(fillPrice !== null ? { userFill: { price: fillPrice, at: now } } : {}),
        }

        const all = await store.load()
        all.push(record)
        await store.save(all)
        return { content: JSON.stringify(record) }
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
        return { content: JSON.stringify(record) }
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
        return { content: JSON.stringify(record) }
      }

      case 'list_recommendations': {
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
    return { content: `Recommendation store error: ${message}`, is_error: true }
  }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

const RECOMMENDATION_AGENTS = new Set(['forex-trader'])

export function getRecommendationTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!RECOMMENDATION_AGENTS.has(agentId)) return undefined
  return RECOMMENDATION_TOOLS
}
