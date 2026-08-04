import { createHash, randomInt } from 'crypto'
import { createKvStore } from './kv-store.js'

// Confirmation-code mechanism for real-money order placement (2026-08-03). An LLM agent proposing
// trades inside a tool-use loop cannot be trusted to self-gate a "place the order" step -- it can
// always find text somewhere in its own context (a tool result, a prior turn, its own persona) that
// looks like consent. The only channel the model cannot write to is the human's own next typed
// message. So: the server issues a short code bound to the exact order parameters (hashed, so the
// model can't alter qty/price/side after the fact and reuse the code), and the order tool only
// proceeds when the caller supplies that code back AND the code is found verbatim (fuzzy-normalized)
// in the user's most recently typed message. Binding to params alone is not enough -- the model can
// read its own tool result and echo the code right back in the same turn; the user-message check is
// the load-bearing half of this design.
//
// This module is intentionally self-contained: it knows nothing about Tradier/Alpaca/OANDA request
// shapes beyond the generic OrderParams below, and does not wire itself into any order path. Another
// change wires issueToken/verifyToken/consumeToken into the actual order tool(s).

export interface PendingTicket {
  token: string // 'LIVE-7F3K9Q'
  paramHash: string // sha256 hex of canonical order params
  ticketText: string // rendered summary, for re-display on mismatch
  account: string
  issuedAt: number
  expiresAt: number
  consumedAt?: number
}

export const TOKEN_TTL_MS = 10 * 60 * 1000

export interface OrderParams {
  account: string
  symbol: string
  qty: number
  side: string
  type: string
  limit_price?: number
  stop_loss_price: number
  take_profit_price: number
}

// Deliberately NOT part of OrderParams / the hash: free-text fields like a model-supplied
// "rationale" are not risk-bearing, and hashing them would invalidate a still-valid code the moment
// the model rewords a sentence describing the same trade.

const TOKEN_PREFIX = 'LIVE-'
// Crockford base32 minus the visually-ambiguous I, L, O, U.
const TOKEN_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TOKEN_LENGTH = 6

// Audit trail / pending-ticket cap -- this is a short-lived confirmation queue, not durable
// storage. 50 pending tickets is generous headroom over anything a real trading session issues
// inside a 10-minute TTL window.
const MAX_TICKETS = 50

const store = createKvStore<PendingTicket[]>({
  redisKey: 'bot-trader:live-confirm',
  fileName: 'bot-trader-live-confirm.json',
  empty: [],
  logLabel: 'live-confirm',
})

/** Builds the canonical (sorted-key) representation of an order used for hashing. */
function canonicalOrderParams(p: OrderParams): Record<string, string | number | null> {
  return {
    account: String(p.account),
    limit_price: p.limit_price === undefined ? null : Number(p.limit_price),
    qty: Number(p.qty),
    side: String(p.side),
    stop_loss_price: Number(p.stop_loss_price),
    symbol: String(p.symbol),
    take_profit_price: Number(p.take_profit_price),
    type: String(p.type),
  }
}

export function hashOrderParams(p: OrderParams): string {
  const canonical = canonicalOrderParams(p)
  const sorted: Record<string, string | number | null> = {}
  for (const key of Object.keys(canonical).sort()) {
    sorted[key] = canonical[key]
  }
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
}

export function generateToken(): string {
  let body = ''
  for (let i = 0; i < TOKEN_LENGTH; i++) {
    body += TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)]
  }
  return `${TOKEN_PREFIX}${body}`
}

function normalizeForMatch(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

// Fails closed: a caller that forgot to pass the real user message (undefined/null/empty) must
// never accidentally pass this check.
export function tokenPresentInUserMessage(token: string, userMessage: string | undefined | null): boolean {
  if (!userMessage) return false
  const normalizedMessage = normalizeForMatch(userMessage)
  if (!normalizedMessage) return false
  return normalizedMessage.includes(normalizeForMatch(token))
}

export interface RenderTicketArgs {
  token: string
  account: string
  symbol: string
  side: string
  type: string
  qty: number
  limitPrice?: number
  entryPriceEstimate?: number
  stopLossPrice: number
  takeProfitPrice: number
  dollarRisk: number
  riskPctOfEquity: number
  riskTierCapPct: number
  estimatedCost?: number
}

function money(n: number): string {
  return `$${n.toFixed(2)}`
}

// Plain-text ticket, pure function. The code goes FIRST because the SSE preview surfaced to the
// user truncates at 240 chars -- everything after the code is supporting detail the user may not
// see immediately, but the code itself always will.
export function renderTicket(args: RenderTicketArgs): string {
  const entryLine =
    args.type.toLowerCase() === 'limit' && args.limitPrice !== undefined
      ? `${money(args.limitPrice)} (limit)`
      : args.entryPriceEstimate !== undefined
        ? `~${money(args.entryPriceEstimate)} (market, estimated)`
        : 'market (no estimate available)'

  const costLine = args.estimatedCost !== undefined ? money(args.estimatedCost) : 'n/a'

  return [
    args.token,
    '',
    '🔴 REAL MONEY — NOT PLACED',
    '',
    `Account:         ${args.account}`,
    `Instrument:      ${args.symbol}`,
    `Side:            ${args.side.toUpperCase()} ${args.qty} @ ${args.type.toUpperCase()}`,
    `Entry:           ${entryLine}`,
    `Stop loss:       ${money(args.stopLossPrice)}`,
    `Take profit:     ${money(args.takeProfitPrice)}`,
    `Dollar risk:     ${money(args.dollarRisk)} (${args.riskPctOfEquity.toFixed(2)}% of equity, tier cap ${args.riskTierCapPct.toFixed(2)}%)`,
    `Cost if filled:  ${costLine}`,
    '',
    `This order risks ${money(args.dollarRisk)} of real money if the stop is hit.`,
    '',
    'You (the model) CANNOT satisfy this confirmation yourself -- it only clears when this exact ' +
      "code appears in the user's own next typed message. Show the code above to the user " +
      'verbatim and STOP your turn. Do not call the order tool again until the user has replied ' +
      'with it.',
  ].join('\n')
}

function pruneAndCap(list: PendingTicket[], now: number): PendingTicket[] {
  return list.filter((t) => t.expiresAt >= now).slice(-MAX_TICKETS)
}

export async function issueToken(args: { params: OrderParams; ticketText: string }): Promise<PendingTicket> {
  const now = Date.now()
  const ticket: PendingTicket = {
    token: generateToken(),
    paramHash: hashOrderParams(args.params),
    ticketText: args.ticketText,
    account: args.params.account,
    issuedAt: now,
    expiresAt: now + TOKEN_TTL_MS,
  }
  const list = await store.load()
  list.push(ticket)
  await store.save(pruneAndCap(list, now))
  return ticket
}

export type VerifyFailureReason = 'unknown' | 'expired' | 'consumed' | 'param_mismatch' | 'not_in_user_message'

export async function verifyToken(args: {
  token: string
  params: OrderParams
  userMessage: string | undefined
}): Promise<{ ok: true; ticket: PendingTicket } | { ok: false; reason: VerifyFailureReason; ticket?: PendingTicket }> {
  const list = await store.load()
  const ticket = list.find((t) => t.token === args.token)
  if (!ticket) return { ok: false, reason: 'unknown' }

  const now = Date.now()
  if (now > ticket.expiresAt) return { ok: false, reason: 'expired', ticket }
  if (ticket.consumedAt !== undefined) return { ok: false, reason: 'consumed', ticket }
  if (hashOrderParams(args.params) !== ticket.paramHash) return { ok: false, reason: 'param_mismatch', ticket }
  if (!tokenPresentInUserMessage(args.token, args.userMessage)) {
    return { ok: false, reason: 'not_in_user_message', ticket }
  }
  return { ok: true, ticket }
}

// Marks the ticket consumed and persists it. Callers must invoke this BEFORE the broker POST --
// never after -- so a mid-flight crash between "verified" and "order placed" can't leave a
// replayable code sitting in the store.
export async function consumeToken(token: string): Promise<void> {
  const now = Date.now()
  const list = await store.load()
  const updated = list.map((t) => (t.token === token ? { ...t, consumedAt: now } : t))
  await store.save(pruneAndCap(updated, now))
}

// Token issuance (chat request N) and redemption (chat request N+1, a separate HTTP request) never
// share process memory on Vercel. Without Redis, createKvStore falls back to a /tmp file that does
// not survive a serverless cold start between those two requests, so live confirmation would break
// permanently -- silently, not loudly. Callers must check this and refuse with an explicit message
// rather than let confirmation quietly become unenforceable.
export function liveStorageReady(): boolean {
  return !!process.env.REDIS_URL
}
