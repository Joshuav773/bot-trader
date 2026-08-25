import { createHash, randomBytes } from 'crypto'
import { createKvStore } from './kv-store.js'

// Confirmation mechanism for real-money order placement (2026-08-03, redesigned to a one-word
// confirmation 2026-08-11). An LLM agent proposing trades inside a tool-use loop cannot be
// trusted to self-gate a "place the order" step -- it can always find text somewhere in its own
// context (a tool result, a prior turn, its own persona) that looks like consent. The only
// channel the model cannot write to is the human's own next typed message. So: the server issues
// a ticket describing the exact order, tells the user to reply with a single word ("live" or
// "practice"), and the order tool only proceeds when that word is found -- exactly, nothing else
// -- in the user's most recently typed message.
//
// WHY A CODE ORIGINALLY, AND WHY A BARE WORD IS STILL SAFE NOW:
// The original design (2026-08-03) issued a random six-character code (`LIVE-7F3K9Q`) instead of
// a fixed word. The owner found the code confusing, so this redesign replaces it with a plain
// "live" / "practice" reply. Read carefully before "simplifying" this further: the randomness of
// the old code was NEVER the load-bearing protection -- the check that the confirmation appears
// verbatim in `ctx.userMessage` (the raw text the human typed this turn, a channel the model
// cannot write to) is, and that property holds exactly as well for a fixed word as for a random
// one. Binding to hashed order params was never enough by itself either: the model can read a
// code (or a word) straight out of its own tool result and echo it back on its very next loop
// iteration, so the human-typed-this-turn channel is what actually stops it, no matter what the
// confirmation string is.
//
// What randomness *did* buy, and what replaces it now that the word is fixed and guessable:
// "live" and "practice" are common English words -- a user asking "what's the live price on
// NVDA?" must NOT be read as authorization for a pending order. Three narrower rules replace the
// protection randomness used to provide, and none of them may be loosened:
//   1. EXACT match only. `normalizeConfirmWord` requires the ENTIRE user message, after trimming
//      whitespace and lowercasing, to equal "live" or "practice" -- not merely contain it. A
//      message that happens to mention the word amid other text does not confirm anything. Do
//      not change this to a substring/`includes` check; that reintroduces exactly the accidental-
//      confirmation risk randomness used to avoid.
//   2. A short freshness window. `TICKET_TTL_MS` (2 minutes) bounds how long a ticket answers to
//      a bare word -- short enough that an old, forgotten ticket from earlier in a long session
//      can't be woken up by an unrelated later "live".
//   3. Single-pending-only. A bare word carries no identifying information -- it cannot say WHICH
//      order it confirms. If more than one ticket is currently pending (unexpired, unconsumed),
//      `verifyConfirmation` refuses everything with `ambiguous_multiple_pending` rather than
//      guessing from the caller-supplied order params, because those params come from the same
//      untrusted model loop this whole module exists to constrain -- letting the model's own
//      choice of params disambiguate between two pending tickets would let it pick whichever one
//      it wants confirmed. Do not scope this check by matching params first; it must stay global.
//
// The order-param hash (`hashOrderParams`) is still carried on every ticket and still checked on
// every verification -- the user no longer carries it (there is nothing to type but the word),
// but the server must still confirm the order it is about to place is byte-identical to the one
// it displayed, so a quantity or price that drifted between display and placement is caught
// (`param_mismatch`) rather than silently waved through under the ticket's word.
//
// This module is intentionally self-contained: it knows nothing about Tradier/Alpaca/OANDA/
// Robinhood request shapes beyond the generic OrderParams below, and does not wire itself into
// any order path -- callers (the actual order tools) call issueTicket/verifyConfirmation/
// consumeTicket directly.

export type ConfirmWord = 'live' | 'practice'

export interface PendingTicket {
  id: string // internal correlator only -- never shown to the user, never typed back
  paramHash: string // sha256 hex of canonical order params
  ticketText: string // rendered summary, for re-display on mismatch
  account: string
  word: ConfirmWord
  issuedAt: number
  expiresAt: number
  consumedAt?: number
}

export const TICKET_TTL_MS = 2 * 60 * 1000

export interface OrderParams {
  account: string
  symbol: string
  qty: number
  side: string
  type: string
  limit_price?: number
  stop_loss_price: number
  take_profit_price: number
  // Multi-leg spread orders only (robinhood_place_spread_order / robinhood_close_spread_order).
  // Undefined for every single-leg call, which keeps this purely additive -- canonicalOrderParams
  // below folds these into the hash when present and treats them as null (same convention as
  // limit_price) when absent, so an existing single-leg ticket's hash is unaffected in kind, only
  // in that two more (null) keys now sit alongside the ones that were already there. Single-leg
  // callers still pass real numbers for stop_loss_price/take_profit_price as before -- a spread
  // order has no per-order stop/target (its risk is already bounded by construction), so its
  // caller passes 0 for both; those two fields are simply never read on the legs-rendering path in
  // renderTicket below.
  legs?: { symbol: string; side: string; qty: number }[]
  netPrice?: number
}

// Deliberately NOT part of OrderParams / the hash: free-text fields like a model-supplied
// "rationale" are not risk-bearing, and hashing them would invalidate a still-valid ticket the
// moment the model rewords a sentence describing the same trade.

// Audit trail / pending-ticket cap -- this is a short-lived confirmation queue, not durable
// storage. 50 pending tickets is generous headroom over anything a real trading session issues
// inside a 2-minute TTL window.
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
    net_price: p.netPrice === undefined ? null : Number(p.netPrice),
    // Legs are sorted (by symbol, then side) before stringifying so the hash is stable regardless
    // of the array construction order a caller happens to build them in -- same stability property
    // canonicalOrderParams already guarantees for object key order via the sort in hashOrderParams.
    legs:
      p.legs === undefined
        ? null
        : JSON.stringify(
            [...p.legs]
              .map((l) => ({ symbol: String(l.symbol), side: String(l.side), qty: Number(l.qty) }))
              .sort((a, b) => (a.symbol === b.symbol ? a.side.localeCompare(b.side) : a.symbol.localeCompare(b.symbol))),
          ),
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

/** Internal correlator id for a ticket row. Never displayed, never typed back by anyone. */
function generateTicketId(): string {
  return randomBytes(16).toString('hex')
}

// Exact-match only, by design (see the module header). Trims surrounding whitespace and
// lowercases, then requires the WHOLE message to equal "live" or "practice" -- a message that
// merely contains the word ("go live", "what's the live price on NVDA?", "live trading") returns
// undefined, same as a completely unrelated message. Fails closed on undefined/null/empty.
export function normalizeConfirmWord(msg: string | undefined | null): ConfirmWord | undefined {
  if (!msg) return undefined
  const normalized = msg.trim().toLowerCase()
  if (normalized === 'live') return 'live'
  if (normalized === 'practice') return 'practice'
  return undefined
}

export interface RenderTicketArgs {
  word: ConfirmWord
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
  // Multi-leg spread rendering. When `legs` is present, renderTicket branches to a per-leg table
  // plus net debit/credit and max loss/profit/breakevens instead of the single stop-loss/
  // take-profit lines above -- a defined-risk combo has no per-order stop, its risk is already
  // bounded by construction. stopLossPrice/takeProfitPrice are still required on the type (kept
  // that way to avoid loosening the existing single-leg contract) but are never read on this path;
  // callers building a spread ticket pass 0 for both.
  legs?: { symbol: string; side: string; qty: number }[]
  strategyType?: string
  netDebit?: number | null
  netCredit?: number | null
  maxProfit?: number | null
  breakevens?: number[]
}

function money(n: number): string {
  return `$${n.toFixed(2)}`
}

function renderSpreadTicket(args: RenderTicketArgs): string {
  const legLines = (args.legs ?? []).map((l) => `  ${l.side.toUpperCase()} ${l.qty} ${l.symbol}`).join('\n')
  const priceLine =
    args.netDebit !== undefined && args.netDebit !== null
      ? `Net debit:       ${money(args.netDebit)}/share (paid)`
      : args.netCredit !== undefined && args.netCredit !== null
        ? `Net credit:      ${money(args.netCredit)}/share (received)`
        : 'Net price:       n/a'
  const profitLine = args.maxProfit !== undefined && args.maxProfit !== null ? money(args.maxProfit) : 'not bounded/computable'
  const breakevenLine = args.breakevens && args.breakevens.length > 0 ? args.breakevens.map(money).join(', ') : 'n/a'

  return [
    '🔴 REAL MONEY — NOT PLACED',
    '',
    `Reply with the single word "${args.word}" to confirm this order. A longer reply that merely ` +
      `mentions "${args.word}" -- or any other word -- will NOT confirm it.`,
    '',
    `Account:         ${args.account}`,
    `Strategy:        ${args.strategyType ?? 'spread'} (${args.symbol})`,
    `Legs (x${args.qty}):`,
    legLines,
    priceLine,
    `Max loss:        ${money(args.dollarRisk)} (${args.riskPctOfEquity.toFixed(2)}% of equity, tier cap ${args.riskTierCapPct.toFixed(2)}%)`,
    `Max profit:      ${profitLine}`,
    `Breakeven(s):    ${breakevenLine}`,
    '',
    `This order risks ${money(args.dollarRisk)} of real money -- this IS the position's maximum possible loss by ` +
      'construction (not a stop level; defined-risk combo orders carry no protective stop and none is placed).',
    '',
    'You (the model) CANNOT satisfy this confirmation yourself -- it only clears when the user\'s ' +
      `very next message is EXACTLY the word "${args.word}" and nothing else. Show this ticket to ` +
      'the user verbatim and STOP your turn. Do not call the order tool again until the user has ' +
      'replied.',
  ].join('\n')
}

// Plain-text ticket, pure function. There is no code to lead with anymore, so the confirmation
// instruction itself goes near the top -- that is the one line the user must act on, and the SSE
// preview surfaced to the user can truncate long tool results.
export function renderTicket(args: RenderTicketArgs): string {
  if (args.legs !== undefined) return renderSpreadTicket(args)

  const entryLine =
    args.type.toLowerCase() === 'limit' && args.limitPrice !== undefined
      ? `${money(args.limitPrice)} (limit)`
      : args.entryPriceEstimate !== undefined
        ? `~${money(args.entryPriceEstimate)} (market, estimated)`
        : 'market (no estimate available)'

  const costLine = args.estimatedCost !== undefined ? money(args.estimatedCost) : 'n/a'

  return [
    '🔴 REAL MONEY — NOT PLACED',
    '',
    `Reply with the single word "${args.word}" to confirm this order. A longer reply that merely ` +
      `mentions "${args.word}" -- or any other word -- will NOT confirm it.`,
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
    'You (the model) CANNOT satisfy this confirmation yourself -- it only clears when the user\'s ' +
      `very next message is EXACTLY the word "${args.word}" and nothing else. Show this ticket to ` +
      'the user verbatim and STOP your turn. Do not call the order tool again until the user has ' +
      'replied.',
  ].join('\n')
}

function pruneAndCap(list: PendingTicket[], now: number): PendingTicket[] {
  return list.filter((t) => t.expiresAt >= now).slice(-MAX_TICKETS)
}

export async function issueTicket(args: {
  params: OrderParams
  ticketText: string
  word: ConfirmWord
}): Promise<PendingTicket> {
  const now = Date.now()
  const ticket: PendingTicket = {
    id: generateTicketId(),
    paramHash: hashOrderParams(args.params),
    ticketText: args.ticketText,
    account: args.params.account,
    word: args.word,
    issuedAt: now,
    expiresAt: now + TICKET_TTL_MS,
  }
  const list = await store.load()
  list.push(ticket)
  await store.save(pruneAndCap(list, now))
  return ticket
}

export type VerifyFailureReason =
  | 'none_pending' // no ticket exists anywhere that could authorize this order
  | 'expired'
  | 'consumed'
  | 'param_mismatch' // the sole pending ticket doesn't match the order params supplied now
  | 'wrong_word' // the user's message isn't exactly the required word (or a caller bug mismatched the ticket's own word)
  | 'ambiguous_multiple_pending' // more than one ticket pending -- a bare word can't disambiguate

// No token/id is supplied by the caller anymore -- there is nothing left for the user to carry
// but the word itself. So "the ticket" being confirmed is located structurally:
//   1. If more than one ticket is currently pending (unexpired, unconsumed) ANYWHERE in the
//      store, refuse immediately with `ambiguous_multiple_pending` -- before even looking at the
//      params this call supplied. This is deliberate: the params come from the same untrusted
//      model loop this module constrains, so using them to pick between two pending tickets would
//      let the model pick whichever one it wants confirmed. See the module header.
//   2. If exactly one ticket is pending, that's the candidate -- verify the order params supplied
//      now hash to the same value as the ticket's (`param_mismatch` on drift), then verify the
//      user's message is exactly the required word (`wrong_word` otherwise; also checked against
//      the ticket's own `word` as a second, redundant guard against a caller passing the wrong
//      environment's word).
//   3. If nothing is pending, look for the most recently issued ticket whose params match this
//      exact order (regardless of status) to explain *why* -- 'expired' or 'consumed' -- so those
//      reasons stay meaningful and specific rather than lumped into a generic "nothing pending".
//      No matching ticket at all (ever issued, or already pruned out of the store) -> 'none_pending'.
export async function verifyConfirmation(args: {
  params: OrderParams
  userMessage: string | undefined
  word: ConfirmWord
}): Promise<{ ok: true; ticket: PendingTicket } | { ok: false; reason: VerifyFailureReason; ticket?: PendingTicket }> {
  const list = await store.load()
  const now = Date.now()
  const pending = list.filter((t) => t.expiresAt >= now && t.consumedAt === undefined)

  if (pending.length > 1) {
    return { ok: false, reason: 'ambiguous_multiple_pending' }
  }

  if (pending.length === 1) {
    const ticket = pending[0]

    if (hashOrderParams(args.params) !== ticket.paramHash) {
      return { ok: false, reason: 'param_mismatch', ticket }
    }

    const typedWord = normalizeConfirmWord(args.userMessage)
    if (typedWord !== args.word || ticket.word !== args.word) {
      return { ok: false, reason: 'wrong_word', ticket }
    }

    return { ok: true, ticket }
  }

  // Nothing currently pending. If a dead (expired or consumed) ticket exists for this exact
  // order, report why specifically rather than the generic "nothing pending" -- expired takes
  // precedence when a ticket is somehow both (e.g. consumeTicket called on an already-expired
  // ticket), matching this module's original precedence.
  const paramHash = hashOrderParams(args.params)
  const matchingDead = list
    .filter((t) => t.paramHash === paramHash)
    .sort((a, b) => b.issuedAt - a.issuedAt)[0]

  if (matchingDead) {
    const reason: VerifyFailureReason = now > matchingDead.expiresAt ? 'expired' : 'consumed'
    return { ok: false, reason, ticket: matchingDead }
  }

  return { ok: false, reason: 'none_pending' }
}

// Marks the ticket consumed and persists it. Callers must invoke this BEFORE the broker POST --
// never after -- so a mid-flight crash between "verified" and "order placed" can't leave a
// replayable confirmation sitting in the store.
export async function consumeTicket(id: string): Promise<void> {
  const now = Date.now()
  const list = await store.load()
  const updated = list.map((t) => (t.id === id ? { ...t, consumedAt: now } : t))
  await store.save(pruneAndCap(updated, now))
}

// Ticket issuance (chat request N) and redemption (chat request N+1, a separate HTTP request)
// never share process memory on Vercel. Without Redis, createKvStore falls back to a /tmp file
// that does not survive a serverless cold start between those two requests, so live confirmation
// would break permanently -- silently, not loudly. Callers must check this and refuse with an
// explicit message rather than let confirmation quietly become unenforceable.
export function liveStorageReady(): boolean {
  return !!process.env.REDIS_URL
}
