import type Anthropic from '@anthropic-ai/sdk'
import { createKvLock, createKvStore, type KvLock, type KvStore } from './kv-store.js'
import { createRobinhoodReadClient, type RobinhoodReadClient } from './robinhood-read-client.js'

// ── Robinhood trade mirror: detect a partner's option fills, alert the owner ─────────────────────
//
// Built 2026-12-14. Goal: when the owner's partner fills an options trade in the partner's OWN
// Robinhood account, the bot should be able to copy it into the owner's Robinhood account.
//
// Robinhood sends no webhooks, and its MCP server only answers requests. So the "webhook" is a
// poll: /api/cron/robinhood-mirror reads the partner's option orders through a READ-ONLY client
// (robinhood-read-client.ts, which cannot send any order tool name) and journals every new fill.
//
// THIS MODULE NEVER PLACES AN ORDER IN EITHER ACCOUNT. A detected fill becomes:
//   1. a journal entry (`bot-trader:robinhood-mirror:signals`), with the raw order kept verbatim
//      so the field shapes can be checked against real captures (see the parsing note below), and
//   2. an email to the owner.
// Copying the trade into the owner's account goes through the existing options-trader chat:
// `mirror_get_source_fills` shows the fill, and `robinhood_place_order` /
// `robinhood_place_spread_order` builds the ticket. That path still enforces the live-money
// confirmation gate (live-confirm.ts: the owner's own next typed message must be "live"), the
// tiered risk cap, the concurrent-position cap, the required stop, and the 9:30-9:45 ET entry block.
// Nothing here weakens any of those. Fully automatic copying would mean removing the gate for this
// path, which is a decision for the owner, not something to slip in here.
//
// PARSING NOTE, honest status: get_option_orders' top-level wrapper `{data: {orders: [...]}}`, the
// `state` field, `chain_symbol`, and legs carrying `option_id`/`side`/`position_effect` were all
// observed live on the owner's account (robinhood.ts, 2026-08-06). Per-leg `strike_price` /
// `expiration_date` / `option_type` and the fill-price fields (`average_price`,
// `processed_premium`, `processed_quantity`) follow Robinhood's long-standing order shape but have
// NOT been seen on this MCP server yet. Every one of them is read defensively: a missing field
// leaves that value undefined and the alert still fires, saying what could not be read, rather
// than guessing. The first real fill in shadow mode is the verification; `rawOrder` is kept on
// each journal entry for exactly that.

export type LegSide = 'buy' | 'sell'

export interface MirrorLeg {
  optionId?: string
  side?: LegSide
  positionEffect?: string // 'open' | 'close'
  ratio: number
  expiration?: string // YYYY-MM-DD
  strike?: number
  optionType?: 'call' | 'put'
  /** OCC symbol, e.g. SPY261219C00600000. Undefined when a contract field was unreadable. */
  occSymbol?: string
}

export interface MirrorFill {
  orderId: string
  accountLast4: string
  chainSymbol?: string
  state: string
  /** Contracts actually filled (processed_quantity, falling back to quantity for a full fill). */
  filledQuantity?: number
  /** Per-share premium, best available reading. Multiply by 100 for dollars per contract. */
  pricePerShare?: number
  priceSource?: 'processed_premium' | 'average_price' | 'price'
  direction?: string // 'debit' | 'credit'
  orderType?: string
  legs: MirrorLeg[]
  /** Opening, closing, or a mix (a roll). */
  action: 'open' | 'close' | 'mixed' | 'unknown'
  filledAt?: string
}

export interface MirrorSignal {
  id: string
  detectedAt: string
  fill: MirrorFill
  /** Minutes between the fill and detection, when the fill time was readable. */
  ageMinutes?: number
  /** True when ageMinutes exceeds STALE_AFTER_MINUTES; copying it now is not the same trade. */
  stale: boolean
  suggestedTool:
    | 'robinhood_place_order'
    | 'robinhood_place_spread_order'
    | 'robinhood_close_position'
    | 'robinhood_close_spread_order'
    | 'manual'
  /** Unset until a send was attempted. A journaled signal with no email outcome is still owed one. */
  email?: { sent: boolean; reason?: string }
  rawOrder: unknown
}

interface MirrorState {
  initializedAt?: string
  /** orderId -> ISO time first seen. Rolling, capped at SEEN_CAP. */
  seen: Record<string, string>
}

export const STALE_AFTER_MINUTES = 15
const SEEN_CAP = 2000
const JOURNAL_CAP = 200
// A journaled signal whose alert was never attempted (the run died between journaling and sending)
// is sent by the next poll, but only while it is this recent; older ones are left as journal-only.
const UNSENT_ALERT_WINDOW_MINUTES = 60
// A fill partly done and then cancelled is still a real position. Count it by processed quantity.
const FILLED_STATES = new Set(['filled'])
const PARTIAL_TERMINAL_STATES = new Set(['cancelled', 'canceled', 'partially_filled_rest_cancelled'])

// ── Pure parsing ──────────────────────────────────────────────────────────────────────────────

function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

export function buildOccSymbol(underlying: string, expiration: string, optionType: 'call' | 'put', strike: number): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiration)
  if (!m || !/^[A-Z]+$/.test(underlying) || !(strike > 0)) return undefined
  const strikeDigits = String(Math.round(strike * 1000)).padStart(8, '0')
  if (strikeDigits.length !== 8) return undefined
  return `${underlying}${m[1].slice(2)}${m[2]}${m[3]}${optionType === 'call' ? 'C' : 'P'}${strikeDigits}`
}

function parseLeg(raw: Record<string, unknown>, chainSymbol: string | undefined): MirrorLeg {
  const side = str(raw.side)?.toLowerCase()
  const typeRaw = str(raw.option_type ?? raw.type)?.toLowerCase()
  const optionType = typeRaw === 'call' || typeRaw === 'put' ? typeRaw : undefined
  const expiration = str(raw.expiration_date)
  const strike = num(raw.strike_price)
  const leg: MirrorLeg = {
    optionId: str(raw.option_id),
    side: side === 'buy' || side === 'sell' ? side : undefined,
    positionEffect: str(raw.position_effect)?.toLowerCase(),
    ratio: num(raw.ratio_quantity) ?? 1,
    expiration,
    strike,
    optionType,
  }
  if (chainSymbol && expiration && optionType && strike !== undefined) {
    leg.occSymbol = buildOccSymbol(chainSymbol.toUpperCase(), expiration, optionType, strike)
  }
  return leg
}

/** Returns the order as a fill, or undefined when nothing has filled (yet). */
export function parseOptionOrderFill(order: Record<string, unknown>, accountNumber: string): MirrorFill | undefined {
  const orderId = str(order.id) ?? str(order.order_id)
  if (!orderId) return undefined
  const state = String(order.state ?? order.status ?? '').toLowerCase()
  const processedQty = num(order.processed_quantity)
  const qty = num(order.quantity)

  let filledQuantity: number | undefined
  if (FILLED_STATES.has(state)) filledQuantity = processedQty ?? qty
  else if (PARTIAL_TERMINAL_STATES.has(state) && processedQty !== undefined && processedQty > 0) filledQuantity = processedQty
  else return undefined

  const chainSymbol = str(order.chain_symbol)
  const rawLegs = Array.isArray(order.legs) ? (order.legs as Record<string, unknown>[]) : []
  const legs = rawLegs.map((l) => parseLeg(l, chainSymbol))

  // Price, best source first. processed_premium is total dollars for the whole fill, so dividing
  // by (contracts x 100) gives per-share premium directly. average_price and price are per-share
  // on Robinhood's order shape (see the parsing note at the top for verification status).
  let pricePerShare: number | undefined
  let priceSource: MirrorFill['priceSource']
  const premium = num(order.processed_premium)
  if (premium !== undefined && premium > 0 && filledQuantity && filledQuantity > 0) {
    pricePerShare = Math.round((premium / (filledQuantity * 100)) * 10_000) / 10_000
    priceSource = 'processed_premium'
  } else if (num(order.average_price) !== undefined) {
    pricePerShare = Math.abs(num(order.average_price)!)
    priceSource = 'average_price'
  } else if (num(order.price) !== undefined) {
    pricePerShare = Math.abs(num(order.price)!)
    priceSource = 'price'
  }

  const effects = new Set(legs.map((l) => l.positionEffect).filter(Boolean))
  const action: MirrorFill['action'] =
    effects.size === 0 ? 'unknown' : effects.size > 1 ? 'mixed' : effects.has('open') ? 'open' : effects.has('close') ? 'close' : 'unknown'

  return {
    orderId,
    accountLast4: accountNumber.slice(-4),
    chainSymbol,
    state,
    filledQuantity,
    pricePerShare,
    priceSource,
    direction: str(order.direction)?.toLowerCase(),
    orderType: str(order.type),
    legs,
    action,
    filledAt: str(order.last_transaction_at) ?? str(order.updated_at) ?? str(order.created_at),
  }
}

export function suggestedToolFor(fill: MirrorFill): MirrorSignal['suggestedTool'] {
  if (fill.legs.length === 0 || fill.legs.some((l) => !l.occSymbol)) return 'manual'
  if (fill.action === 'close') return fill.legs.length === 1 ? 'robinhood_close_position' : 'robinhood_close_spread_order'
  if (fill.action === 'open') return fill.legs.length === 1 ? 'robinhood_place_order' : 'robinhood_place_spread_order'
  return 'manual'
}

// ── Formatting ────────────────────────────────────────────────────────────────────────────────

function legLabel(l: MirrorLeg): string {
  const verb = `${l.side?.toUpperCase() ?? '?'} TO ${l.positionEffect?.toUpperCase() ?? '?'}`
  const contract =
    l.strike !== undefined && l.expiration && l.optionType
      ? `${l.expiration} $${l.strike} ${l.optionType.toUpperCase()}`
      : `contract unreadable (option_id ${l.optionId ?? 'missing'})`
  const ratio = l.ratio !== 1 ? ` x${l.ratio}` : ''
  return `${verb} ${contract}${ratio}${l.occSymbol ? ` [${l.occSymbol}]` : ''}`
}

export function describeFill(fill: MirrorFill): string {
  const qty = fill.filledQuantity !== undefined ? `${fill.filledQuantity}x` : '?x'
  const price =
    fill.pricePerShare !== undefined
      ? `@ $${fill.pricePerShare.toFixed(2)}/sh ($${(fill.pricePerShare * 100).toFixed(0)}/contract${fill.direction ? `, ${fill.direction}` : ''})`
      : '@ price unreadable'
  return `${qty} ${fill.chainSymbol ?? '?'} ${price} -- ${fill.legs.map(legLabel).join(' / ')}`
}

export function formatMirrorEmail(signals: MirrorSignal[], sourceLabel: string): { subject: string; text: string } {
  const first = signals[0].fill
  const subject =
    signals.length === 1
      ? `🔁 ${sourceLabel} ${first.action === 'close' ? 'closed' : first.action === 'open' ? 'opened' : 'filled'}: ${first.chainSymbol ?? 'option'} ${first.filledQuantity ?? '?'}x`
      : `🔁 ${sourceLabel}: ${signals.length} new option fills`
  const blocks = signals.map((s) => {
    const age = s.ageMinutes !== undefined ? `${s.ageMinutes} min ago` : 'fill time unreadable'
    const lines = [
      `${s.stale ? '⚠️ STALE ' : ''}${s.fill.action.toUpperCase()} -- ${describeFill(s.fill)}`,
      `Filled ${age} (account ····${s.fill.accountLast4}). Mirror id: ${s.id}`,
    ]
    if (s.stale) {
      lines.push(
        `This fill is over ${STALE_AFTER_MINUTES} minutes old. The price has likely moved; copying it now is a new trade at a new price, not the same one.`,
      )
    }
    lines.push(
      s.suggestedTool === 'manual'
        ? 'Could not read every contract detail. Check the order in Robinhood before acting on it.'
        : `To copy: open the Options Analyst chat and say "mirror ${s.id}". It builds a live ticket with ${s.suggestedTool}; nothing is placed until you reply "live".`,
    )
    return lines.join('\n')
  })
  const footer =
    '\n\nThe bot did NOT place any order. Your fill will differ from theirs: options spreads are wide and the price moves between their fill and yours.'
  return { subject, text: blocks.join('\n\n') + footer }
}

// ── The poll ──────────────────────────────────────────────────────────────────────────────────

export interface MirrorPollDeps {
  client: Pick<RobinhoodReadClient, 'call' | 'configured'>
  stateStore: KvStore<MirrorState>
  journalStore: KvStore<MirrorSignal[]>
  sendEmail: (digest: { subject: string; text: string }) => Promise<{ sent: boolean; reason?: string }>
  now: () => Date
  /** Optional: only watch accounts whose number ends with this. */
  accountFilter?: string
  sourceLabel: string
  /** Skip the market-hours guard (manual testing after the close). */
  ignoreMarketHours?: boolean
  /**
   * Serialises polls. The doorbell and the backstop cron can fire together; without this both
   * would read-modify-write the same state and journal (double alerts, lost entries) and both
   * could spend the same rotating refresh token, which can lock the partner's login out.
   */
  lock?: KvLock
}

export interface MirrorPollSummary {
  ok: boolean
  reason?: string
  /** Set when the poll returned without calling Robinhood at all. */
  skipped?: string
  accountsPolled: number
  ordersSeen: number
  baselined?: number
  newFills: MirrorSignal[]
  email?: { sent: boolean; reason?: string }
}

function extractList(raw: unknown, key: string): Record<string, unknown>[] {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const list = data?.[key]
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : []
}

// Mon-Fri 9:25-16:20 ET. Options trade 9:30-16:00, and a few index options (SPX, NDX) until
// 16:15; the margins catch a fill that lands right at either edge. Market holidays are NOT
// excluded: on a holiday the poll just finds nothing new, which is harmless.
export function isOptionsMarketWindow(now: Date): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  if (get('weekday') === 'Sat' || get('weekday') === 'Sun') return false
  const mins = (Number(get('hour')) % 24) * 60 + Number(get('minute'))
  return mins >= 9 * 60 + 25 && mins <= 16 * 60 + 20
}

export async function runMirrorPoll(deps: MirrorPollDeps): Promise<MirrorPollSummary> {
  if (!deps.client.configured()) {
    return { ok: false, reason: 'Mirror source not configured (ROBINHOOD_MIRROR_SOURCE_REFRESH_TOKEN unset).', accountsPolled: 0, ordersSeen: 0, newFills: [] }
  }
  const now = deps.now()
  if (!deps.ignoreMarketHours && !isOptionsMarketWindow(now)) {
    // Returns before any Robinhood call, so a pinger that fires around the clock costs one cheap
    // function invocation off-hours and nothing on Robinhood's side.
    return { ok: true, skipped: 'outside US options hours (Mon-Fri 9:25-16:20 ET)', accountsPolled: 0, ordersSeen: 0, newFills: [] }
  }

  const release = deps.lock ? await deps.lock.acquire() : async () => {}
  if (!release) {
    // The other poll is reading the same orders right now; it will alert on anything new.
    return { ok: true, skipped: 'another mirror poll is already running', accountsPolled: 0, ordersSeen: 0, newFills: [] }
  }
  try {
    return await pollLocked(deps, now)
  } finally {
    await release()
  }
}

async function pollLocked(deps: MirrorPollDeps, now: Date): Promise<MirrorPollSummary> {
  const accounts = extractList(await deps.client.call('get_accounts', {}), 'accounts')
    .map((a) => String(a.account_number ?? a.id ?? a.account_id ?? ''))
    .filter(Boolean)
    .filter((n) => !deps.accountFilter || n.endsWith(deps.accountFilter))
  if (accounts.length === 0) {
    return { ok: false, reason: 'No readable account on the mirror source login (or none matched the account filter).', accountsPolled: 0, ordersSeen: 0, newFills: [] }
  }

  const fills: { fill: MirrorFill; raw: Record<string, unknown> }[] = []
  let ordersSeen = 0
  for (const account of accounts) {
    const orders = extractList(await deps.client.call('get_option_orders', { account_number: account }), 'orders')
    ordersSeen += orders.length
    for (const o of orders) {
      const fill = parseOptionOrderFill(o, account)
      if (fill) fills.push({ fill, raw: o })
    }
  }

  const state = await deps.stateStore.load()
  const seen = { ...(state.seen ?? {}) }

  // First run ever: record what already exists without alerting. Otherwise the first poll would
  // email the partner's entire order history as if it had just happened.
  if (!state.initializedAt) {
    for (const { fill } of fills) seen[fill.orderId] = now.toISOString()
    await deps.stateStore.save({ initializedAt: now.toISOString(), seen })
    return { ok: true, accountsPolled: accounts.length, ordersSeen, baselined: fills.length, newFills: [] }
  }

  const journal = (await deps.journalStore.load()) ?? []
  const journaled = new Set(journal.map((s) => s.fill.orderId))
  const fresh = fills.filter(({ fill }) => !seen[fill.orderId] && !journaled.has(fill.orderId))
  const signals: MirrorSignal[] = fresh.map(({ fill, raw }) => {
    const filledMs = fill.filledAt ? Date.parse(fill.filledAt) : NaN
    const ageMinutes = Number.isFinite(filledMs) ? Math.max(0, Math.round((now.getTime() - filledMs) / 60_000)) : undefined
    return {
      id: `mir_${fill.orderId.slice(0, 8)}`,
      detectedAt: now.toISOString(),
      fill,
      ageMinutes,
      stale: ageMinutes === undefined || ageMinutes > STALE_AFTER_MINUTES,
      suggestedTool: suggestedToolFor(fill),
      rawOrder: raw,
    }
  })

  // Order matters, so a crash at any point loses nothing and repeats nothing:
  //   1. Journal first. A journaled order is never re-detected (the `journaled` check above), and
  //      a journaled signal with no email outcome is still owed its alert (step 3).
  //   2. Then mark seen.
  //   3. Then send one email for everything owed one, including signals a crashed run journaled
  //      but never sent, and record the outcome. A FAILED send is recorded, not retried, so a
  //      broken mail setup can't cause a repeat alert storm.
  let updated = signals.length > 0 ? [...signals, ...journal].slice(0, JOURNAL_CAP) : journal
  if (signals.length > 0) await deps.journalStore.save(updated)

  for (const s of signals) seen[s.fill.orderId] = now.toISOString()
  const trimmed = Object.fromEntries(
    Object.entries(seen)
      .sort((a, b) => b[1].localeCompare(a[1]))
      .slice(0, SEEN_CAP),
  )
  if (signals.length > 0) await deps.stateStore.save({ initializedAt: state.initializedAt, seen: trimmed })

  const owed = updated.filter(
    (s) => !s.email && now.getTime() - Date.parse(s.detectedAt) <= UNSENT_ALERT_WINDOW_MINUTES * 60_000,
  )
  let email: MirrorPollSummary['email']
  if (owed.length > 0) {
    email = await deps.sendEmail(formatMirrorEmail(owed, deps.sourceLabel))
    const owedIds = new Set(owed.map((s) => s.fill.orderId))
    updated = updated.map((s) => (owedIds.has(s.fill.orderId) ? { ...s, email } : s))
    await deps.journalStore.save(updated)
    for (const s of signals) s.email = email
  }

  return { ok: true, accountsPolled: accounts.length, ordersSeen, newFills: signals, email }
}

// ── Production wiring ─────────────────────────────────────────────────────────────────────────

export const MIRROR_SOURCE_REFRESH_TOKEN_ENV = 'ROBINHOOD_MIRROR_SOURCE_REFRESH_TOKEN'

export const mirrorStateStore = createKvStore<MirrorState>({
  redisKey: 'bot-trader:robinhood-mirror:state',
  fileName: 'bot-trader-robinhood-mirror-state.json',
  empty: { seen: {} },
  logLabel: 'robinhood-mirror-state',
})

// TTL comfortably above the endpoints' maxDuration (60s), so a killed run's lock expires on its own.
export const mirrorPollLock = createKvLock({
  redisKey: 'bot-trader:robinhood-mirror:lock',
  ttlMs: 90_000,
  logLabel: 'robinhood-mirror-lock',
})

export const mirrorJournalStore = createKvStore<MirrorSignal[]>({
  redisKey: 'bot-trader:robinhood-mirror:signals',
  fileName: 'bot-trader-robinhood-mirror-signals.json',
  empty: [],
  logLabel: 'robinhood-mirror-signals',
})

let sourceClient: RobinhoodReadClient | undefined
export function getMirrorSourceClient(): RobinhoodReadClient {
  sourceClient ??= createRobinhoodReadClient({
    label: 'mirror-source',
    refreshTokenEnvVar: MIRROR_SOURCE_REFRESH_TOKEN_ENV,
    clientIdEnvVar: 'ROBINHOOD_MIRROR_SOURCE_CLIENT_ID',
    // Distinct from robinhood.ts's `bot-trader:robinhood-token` / `-refresh-token` keys. Sharing
    // them would make the two logins overwrite each other's rotating refresh tokens.
    storeKeyPrefix: 'bot-trader:robinhood-mirror-source',
  })
  return sourceClient
}

export function mirrorSourceLabel(): string {
  return process.env.ROBINHOOD_MIRROR_SOURCE_LABEL || 'Mirror source'
}

// ── Chat tool (options-trader only) ───────────────────────────────────────────────────────────
// Read-only. Lets the Options Analyst see a detected fill when the owner says "mirror <id>", so the
// ticket it then builds with robinhood_place_order is grounded in the real fill, not in memory.

export function getMirrorTools(agentId: string): Anthropic.Tool[] | undefined {
  if (agentId !== 'options-trader' || !process.env[MIRROR_SOURCE_REFRESH_TOKEN_ENV]) return undefined
  return [
    {
      name: 'mirror_get_source_fills',
      description:
        "Read the option fills the trade mirror detected in the partner's Robinhood account (newest first). " +
        'Read-only: this never places, and nothing can be placed in the partner account from this app. Pass `id` ' +
        '(e.g. "mir_1a2b3c4d") to fetch one fill, as named in a mirror email. To copy a fill into the owner account, use ' +
        'robinhood_place_order (single leg) or robinhood_place_spread_order (multi-leg) with the OCC symbols shown; ' +
        "those tools still require the owner's own typed \"live\" to place, the tiered risk cap, and a stop.",
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Mirror id from the alert email, e.g. mir_1a2b3c4d.' },
          limit: { type: 'number', description: 'How many recent fills to return when no id is given (default 5, max 20).' },
        },
      },
    },
  ]
}

export async function executeMirrorTool(
  name: string,
  input: Record<string, unknown>,
  journalStore: KvStore<MirrorSignal[]> = mirrorJournalStore,
  now: () => Date = () => new Date(),
): Promise<{ content: string; is_error?: boolean }> {
  if (name !== 'mirror_get_source_fills') return { content: `Unknown mirror tool: ${name}`, is_error: true }
  const journal = (await journalStore.load()) ?? []
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  const limit = Math.min(20, Math.max(1, Number(input.limit) || 5))
  const picked = id ? journal.filter((s) => s.id === id) : journal.slice(0, limit)
  if (id && picked.length === 0) {
    return { content: `No mirror fill with id ${id}. Recent ids: ${journal.slice(0, 5).map((s) => s.id).join(', ') || 'none'}.`, is_error: true }
  }
  if (picked.length === 0) return { content: 'No partner fills have been detected yet.' }
  const nowMs = now().getTime()
  const lines = picked.map((s) => {
    const filledMs = s.fill.filledAt ? Date.parse(s.fill.filledAt) : NaN
    const ageNow = Number.isFinite(filledMs) ? `${Math.round((nowMs - filledMs) / 60_000)} min ago` : 'fill time unreadable'
    return [
      `${s.id}: ${s.fill.action.toUpperCase()} ${describeFill(s.fill)}`,
      `  filled ${ageNow} (detected ${s.ageMinutes ?? '?'} min after the fill); price source: ${s.fill.priceSource ?? 'none'}`,
      `  suggested tool: ${s.suggestedTool}${s.suggestedTool === 'manual' ? ' (contract details incomplete; do not build a ticket from this, ask the owner to check Robinhood)' : ''}`,
      `  The partner's quantity and price are reference only. Size the owner's position with the owner's own risk tier, ` +
        `price it from a fresh quote (their fill is ${ageNow} old), and set a stop: the partner order carries none.`,
    ].join('\n')
  })
  return { content: lines.join('\n\n') }
}

/** The same deps for both entry points (the scheduled poll and the doorbell webhook). */
export async function productionMirrorDeps(opts: { ignoreMarketHours?: boolean } = {}): Promise<MirrorPollDeps> {
  const { sendSignalEmail } = await import('./notify.js')
  return {
    client: getMirrorSourceClient(),
    stateStore: mirrorStateStore,
    journalStore: mirrorJournalStore,
    sendEmail: (digest) => sendSignalEmail(digest),
    now: () => new Date(),
    accountFilter: process.env.ROBINHOOD_MIRROR_SOURCE_ACCOUNT || undefined,
    sourceLabel: mirrorSourceLabel(),
    ignoreMarketHours: opts.ignoreMarketHours,
    lock: mirrorPollLock,
  }
}

/**
 * What the HTTP endpoints return: counts and status only. The doorbell's caller is an email
 * forwarder and the cron's is an outside pinger, both third-party services that may log responses,
 * so the partner's trade details (contracts, prices, account digits) stay out of it. The details
 * go to the owner by email and live in the journal.
 */
export function publicSummary(summary: MirrorPollSummary): Record<string, unknown> {
  return {
    ok: summary.ok,
    ...(summary.reason ? { reason: summary.reason } : {}),
    ...(summary.skipped ? { skipped: summary.skipped } : {}),
    accountsPolled: summary.accountsPolled,
    ordersSeen: summary.ordersSeen,
    ...(summary.baselined !== undefined ? { baselined: summary.baselined } : {}),
    newFills: summary.newFills.length,
    ...(summary.email ? { emailSent: summary.email.sent } : {}),
  }
}
