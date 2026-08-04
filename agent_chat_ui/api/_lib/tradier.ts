import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'

config({ path: resolve(process.cwd(), '.env.local') })
config({ path: resolve(process.cwd(), '../.env') })

// ── Config / safety guards ──────────────────────────────────────────────

const SANDBOX_BASE = 'https://sandbox.tradier.com'

// ── Risk parameters (tiered by account equity) ──────────────────────────
// Small accounts need higher per-trade risk AND can stack more concurrent positions to
// compound meaningfully. Large accounts shrink both: lower per-trade risk and fewer
// concurrent positions, because each $ of drawdown represents more realized gains lost.
// Tiers are evaluated against live Tradier equity (balances.total_equity).
// Set RISK_CAP_PCT_OVERRIDE in env to force a flat percentage (useful for manual overrides).
const RISK_TIERS: { maxEquity: number; pct: number; maxConcurrent: number }[] = [
  { maxEquity: 1000, pct: 25, maxConcurrent: 3 },
  { maxEquity: 5000, pct: 15, maxConcurrent: 3 },
  { maxEquity: 25000, pct: 8, maxConcurrent: 2 },
  { maxEquity: 100000, pct: 3, maxConcurrent: 2 },
  { maxEquity: Infinity, pct: 2, maxConcurrent: 1 },
]

export function tierForEquity(equity: number): { pct: number; maxConcurrent: number; tierLabel: string } {
  const override = process.env.RISK_CAP_PCT_OVERRIDE
  let overridePct: number | undefined
  if (override) {
    const n = Number.parseFloat(override)
    if (Number.isFinite(n) && n > 0 && n <= 100) overridePct = n
  }
  for (let i = 0; i < RISK_TIERS.length; i++) {
    const tier = RISK_TIERS[i]
    if (equity <= tier.maxEquity) {
      const lower = i === 0 ? 0 : RISK_TIERS[i - 1].maxEquity
      const upper = tier.maxEquity === Infinity ? '+' : `$${tier.maxEquity.toLocaleString()}`
      return {
        pct: overridePct ?? tier.pct,
        maxConcurrent: tier.maxConcurrent,
        tierLabel: overridePct ? `override(${overridePct}%)` : `$${lower.toLocaleString()}–${upper}`,
      }
    }
  }
  return { pct: overridePct ?? 2, maxConcurrent: 1, tierLabel: 'fallback' }
}

// All risk calculations operate on the CURRENT account equity at the moment of order placement.
// The tier cap auto-shrinks with losses (lose 20%, the next trade's cap shrinks by 20%), so a
// separate drawdown circuit breaker isn't needed — ruin is mathematically limited.

function tradingBase(): string {
  const url = process.env.TRADIER_BASE_URL || SANDBOX_BASE
  // Hard guard: refuse anything that isn't the sandbox endpoint. This migration has no
  // live-trading code path at all.
  if (!url.includes('sandbox.tradier.com')) {
    throw new Error(
      `Refusing to use non-sandbox Tradier endpoint: ${url}. ` +
        `Set TRADIER_BASE_URL=${SANDBOX_BASE} — live trading is out of scope for this integration.`,
    )
  }
  return url
}

export type AccountId = 'basic' | 'mid' | 'advanced'

// Sandbox starting equity does NOT match the old Alpaca paper balances — these labels are
// intentionally balance-free until the first live balances fetch confirms real sandbox
// numbers (see docs/tradier-migration-plan.md §3). Update once known so they don't lie to
// the model.
const ACCOUNT_LABELS: Record<AccountId, string> = {
  advanced: '[Advanced (sandbox — preservation tier)]',
  mid: '[Mid (sandbox — transition tier)]',
  basic: '[Basic (sandbox — growth tier)]',
}

function authHeaders(account: AccountId = 'advanced'): { token: string; accountId: string } {
  let token: string | undefined
  let accountId: string | undefined
  if (account === 'basic') {
    token = process.env.TRADIER_BASIC_API_KEY
    accountId = process.env.TRADIER_BASIC_ACCOUNT_ID
  } else if (account === 'mid') {
    token = process.env.TRADIER_MID_API_KEY
    accountId = process.env.TRADIER_MID_ACCOUNT_ID
  } else {
    token = process.env.TRADIER_API_KEY
    accountId = process.env.TRADIER_ACCOUNT_ID
  }
  if (!token || !accountId) {
    throw new Error(
      account === 'advanced'
        ? 'TRADIER_API_KEY and TRADIER_ACCOUNT_ID must be set'
        : `TRADIER_${account.toUpperCase()}_API_KEY and TRADIER_${account.toUpperCase()}_ACCOUNT_ID must be set`,
    )
  }
  return { token, accountId }
}

// ── Response-shape helpers (Tradier quirks) ─────────────────────────────
// List endpoints return a bare object instead of an array when there's exactly one item
// (positions.position, orders.order, quotes.quote, options.option, expirations.date), and
// the literal string "null" instead of [] / JSON null when there are zero items. One
// normalizer, used on every list read.
export function asArray<T>(x: unknown): T[] {
  if (Array.isArray(x)) return x as T[]
  if (x === undefined || x === null || x === 'null') return []
  return [x as T]
}

async function tradierFetch(
  path: string,
  init: { method?: string; params?: Record<string, string | number | boolean | undefined>; form?: URLSearchParams } = {},
  account: AccountId = 'advanced',
): Promise<unknown> {
  const { token } = authHeaders(account)
  let url = `${tradingBase()}${path}`
  if (init.params) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(init.params)) {
      if (v !== undefined) qs.set(k, String(v))
    }
    const qsStr = qs.toString()
    if (qsStr) url += (url.includes('?') ? '&' : '?') + qsStr
  }
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(init.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    ...(init.form ? { body: init.form.toString() } : {}),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Tradier ${res.status}: ${text}`)
  }
  if (!text) return {}
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return text
  }
  // Order failures can come back as HTTP 200 with an errors envelope:
  // {"errors":{"error":"..."}} where error is a string or an array of strings.
  if (data && typeof data === 'object' && 'errors' in (data as Record<string, unknown>)) {
    const errors = (data as Record<string, unknown>).errors as unknown
    const inner =
      errors && typeof errors === 'object' && 'error' in (errors as Record<string, unknown>)
        ? (errors as Record<string, unknown>).error
        : errors
    const message = Array.isArray(inner) ? inner.join('; ') : String(inner)
    throw new Error(`Tradier order error: ${message}`)
  }
  return data
}

// ── Tool schemas (passed to Claude) ─────────────────────────────────────

const ACCOUNT_PARAM = {
  account: {
    type: 'string' as const,
    enum: ['advanced', 'mid', 'basic'],
    description:
      'Which sandbox account to target. "advanced" (preservation tier, tightest risk cap), "mid" (transition tier), ' +
      '"basic" (growth tier, most aggressive sizing). All three trade stocks and options. Defaults to "advanced".',
  },
}

export const TRADIER_TOOLS: Anthropic.Tool[] = [
  {
    name: 'tradier_get_account',
    description:
      'Get the sandbox account balances snapshot: total equity, cash, margin, day P&L. Call this for each account (advanced/mid/basic) at session open.',
    input_schema: { type: 'object' as const, properties: { ...ACCOUNT_PARAM }, required: [] },
  },
  {
    name: 'tradier_get_positions',
    description: 'List all currently open positions in a sandbox account, including cost basis and quantity (negative = short).',
    input_schema: { type: 'object' as const, properties: { ...ACCOUNT_PARAM }, required: [] },
  },
  {
    name: 'tradier_get_orders',
    description: 'List recent orders (including OTOCO tickets with their legs). Use status=open to see only working orders, status=closed for filled/canceled/expired history.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
        status: {
          type: 'string',
          enum: ['open', 'closed', 'all'],
          description: 'Order status filter. Defaults to "open".',
        },
        limit: { type: 'number', description: 'Max orders to return (default 50).' },
      },
      required: [],
    },
  },
  {
    name: 'tradier_get_quote',
    description:
      'Get the latest quote (bid/ask/last) for a stock or OCC option symbol. Use this to validate market premium before placing a trade. Sandbox quotes are 15-minute delayed.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Stock ticker (e.g. AAPL, SPY) or OCC option symbol.' },
      },
      required: ['symbol'],
    },
  },
  {
    name: 'tradier_get_bars',
    description: 'Get price bars for a stock symbol over a recent time window. Use for chart pattern analysis.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Stock ticker.' },
        timeframe: {
          type: 'string',
          enum: ['1min', '5min', '15min', 'daily', 'weekly', 'monthly'],
          description: '1min/5min/15min use intraday timesales; daily/weekly/monthly use end-of-day history.',
        },
        start: { type: 'string', description: 'Optional start date. "YYYY-MM-DD" for daily/weekly/monthly, "YYYY-MM-DD HH:MM" (US/Eastern) for intraday. Defaults to a sensible recent window.' },
        end: { type: 'string', description: 'Optional end date, same format as start. Defaults to now.' },
      },
      required: ['symbol', 'timeframe'],
    },
  },
  {
    name: 'tradier_get_expirations',
    description: 'List available option expiration dates for an underlying symbol. Use to pick an expiry deliberately before pulling a chain.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Underlying stock symbol, e.g. AAPL.' },
      },
      required: ['symbol'],
    },
  },
  {
    name: 'tradier_get_option_chain',
    description:
      'Get the option chain for an underlying symbol and expiration, with Greeks. If expiration is omitted, auto-picks the nearest one and states which it chose. ' +
      'To keep results compact, only strikes within strike_window of the underlying price are returned (a full chain can be 700+ contracts).',
    input_schema: {
      type: 'object' as const,
      properties: {
        underlying: { type: 'string', description: 'Underlying stock symbol, e.g. AAPL.' },
        expiration: { type: 'string', description: 'Optional ISO date (YYYY-MM-DD). Defaults to the nearest available expiration.' },
        strike_window: { type: 'number', description: 'Number of strikes on each side of the underlying price to include. Default 12.' },
      },
      required: ['underlying'],
    },
  },
  {
    name: 'tradier_place_order',
    description:
      'Open a NEW position (long or short) as a single OTOCO ticket — entry + take-profit + stop-loss attached atomically, for BOTH stocks and options. ' +
      'When either exit fills, the other cancels automatically. ONLY call this AFTER the user has explicitly approved the trade. ' +
      'Never call on your own initiative — propose the trade in plain text first and wait for confirmation. ' +
      'To CLOSE an existing position, use tradier_close_position instead.\n\n' +
      'EVERY entry requires a stop_loss_price and a take_profit_price — regardless of instrument (stock, option) or direction (buy = long, sell = short). ' +
      'OPTIONS ARE LONG-ONLY: selling to open a single-leg option (side="sell" on an OCC symbol) is rejected outright — undefined-risk short premium, ' +
      'no multileg/spread support yet. Stocks may be long or short. ' +
      'The tool validates SL/TP direction, checks the tiered dollar-risk cap against live equity, checks the concurrent-position cap — for a market entry ' +
      'this resolves a live quote as a pre-fill reference price so the caps still apply, and rejects the order outright if no reference price can be ' +
      'resolved — previews the order (preview=true) before placing it for real, and surfaces any broker-side rejection as an error.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
        symbol: { type: 'string', description: 'Ticker for stocks (e.g. "AAPL"), OCC symbol for options (e.g. "AAPL241220C00150000").' },
        qty: { type: 'number', description: 'Number of shares or contracts.' },
        side: {
          type: 'string',
          enum: ['buy', 'sell'],
          description: 'buy = open a long position. sell = open a short position. (For closing, use tradier_close_position.)',
        },
        type: {
          type: 'string',
          enum: ['market', 'limit'],
          description: 'Entry order type (OTOCO leg 0 only — the exit legs are always limit/stop). Default "market". Prefer "limit" when spread is wide.',
        },
        limit_price: { type: 'number', description: 'Required when type is "limit". The entry price.' },
        stop_loss_price: {
          type: 'number',
          description:
            'REQUIRED on every entry. Your invalidation level, attached as the OTOCO stop leg. ' +
            'For long entries (buy): must be BELOW entry. For short entries (sell): must be ABOVE entry. ' +
            'HARD RULE: dollar risk — |entry − stop| × qty × multiplier — must not exceed the tiered risk cap for the current account equity ' +
            '(25% under $1k, 15% to $5k, 8% to $25k, 3% to $100k, 2% above). Smaller accounts compound aggressively; larger accounts preserve. ' +
            'A concurrent-position cap also applies (3 under $5k, 2 to $100k, 1 above) — the tool rejects entries that exceed it. ' +
            'On a market entry (no ahead-of-fill price), the tool fetches a live quote to use as a pre-fill reference price so these checks still ' +
            'run — the order is rejected outright if no reference price can be resolved, rather than placed ungated.',
        },
        take_profit_price: {
          type: 'number',
          description:
            'REQUIRED on every entry. Your target level, attached as the OTOCO limit leg. ' +
            'For long entries (buy): must be ABOVE entry. For short entries (sell): must be BELOW entry.',
        },
        rationale: {
          type: 'string',
          description: 'One-sentence summary of why this trade was approved (embedded in the order tag).',
        },
      },
      required: ['symbol', 'qty', 'side', 'stop_loss_price', 'take_profit_price', 'rationale'],
    },
  },
  {
    name: 'tradier_cancel_order',
    description: 'Cancel an open order (or OTOCO ticket) by its Tradier order ID. Canceling the parent cancels all of its legs.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
        order_id: { type: 'string', description: 'Tradier order ID.' },
      },
      required: ['order_id'],
    },
  },
  {
    name: 'tradier_close_position',
    description: 'Market-close an open position by symbol (or OCC option symbol). Looks up the position to determine long/short and closes in the correct direction.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
        symbol: { type: 'string', description: 'Ticker or OCC option symbol.' },
        qty: { type: 'number', description: 'Optional partial close size. Defaults to the full position.' },
      },
      required: ['symbol'],
    },
  },
]

// ── Tool execution ──────────────────────────────────────────────────────

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeTradierTool(
  name: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const account = (input.account as AccountId | undefined) ?? 'advanced'
  const label = ACCOUNT_LABELS[account]
  const prefix = (content: string) => `${label}\n${content}`

  try {
    switch (name) {
      case 'tradier_get_account': {
        const { accountId } = authHeaders(account)
        const data = await tradierFetch(`/v1/accounts/${accountId}/balances`, {}, account)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'tradier_get_positions': {
        const { accountId } = authHeaders(account)
        const data = await tradierFetch(`/v1/accounts/${accountId}/positions`, {}, account)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'tradier_get_orders': {
        const { accountId } = authHeaders(account)
        const statusFilter = (input.status as string) ?? 'open'
        const limit = (input.limit as number) ?? 50
        const data = (await tradierFetch(`/v1/accounts/${accountId}/orders`, {}, account)) as Record<string, unknown>
        const orders = asArray<Record<string, unknown>>((data.orders as Record<string, unknown>)?.order)
        const OPEN_STATUSES = new Set(['open', 'pending', 'partially_filled'])
        const CLOSED_STATUSES = new Set(['filled', 'canceled', 'rejected', 'expired'])
        const filtered =
          statusFilter === 'all'
            ? orders
            : orders.filter((o) => (statusFilter === 'open' ? OPEN_STATUSES : CLOSED_STATUSES).has(String(o.status)))
        return { content: prefix(JSON.stringify(filtered.slice(0, limit), null, 2)) }
      }
      case 'tradier_get_quote': {
        const symbol = String(input.symbol).toUpperCase()
        const data = await tradierFetch('/v1/markets/quotes', { params: { symbols: symbol } }, 'advanced')
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'tradier_get_bars': {
        const data = await getBars(input)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'tradier_get_expirations': {
        const symbol = String(input.symbol).toUpperCase()
        const dates = await getExpirations(symbol)
        return { content: prefix(`Expirations for ${symbol}: ${dates.join(', ') || '(none)'}`) }
      }
      case 'tradier_get_option_chain': {
        const content = await getOptionChain(input)
        return { content: prefix(content) }
      }
      case 'tradier_place_order': {
        const result = await placeOrder(input, account)
        return { ...result, content: prefix(result.content) }
      }
      case 'tradier_cancel_order': {
        const { accountId } = authHeaders(account)
        await tradierFetch(`/v1/accounts/${accountId}/orders/${encodeURIComponent(String(input.order_id))}`, { method: 'DELETE' }, account)
        return { content: prefix(`Canceled order ${input.order_id}`) }
      }
      case 'tradier_close_position': {
        const result = await closePosition(input, account)
        return { ...result, content: prefix(result.content) }
      }
      default:
        return { content: `Unknown Tradier tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `${label} Tradier error: ${message}`, is_error: true }
  }
}

// ── Market data helpers ─────────────────────────────────────────────────
// Market data isn't account-scoped — any valid sandbox token works — so these always use
// the "advanced" credentials regardless of what the tool's account param requested, same
// as the old alpaca.ts always read market data with its default account.

const TIMESALES_INTERVALS = new Set(['1min', '5min', '15min'])
const HISTORY_INTERVALS = new Set(['daily', 'weekly', 'monthly'])

async function getBars(input: Record<string, unknown>): Promise<unknown> {
  const symbol = String(input.symbol).toUpperCase()
  const timeframe = String(input.timeframe)
  const now = new Date()
  const fmtDate = (d: Date) => d.toISOString().slice(0, 10)
  const fmtDateTime = (d: Date) => `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`

  if (TIMESALES_INTERVALS.has(timeframe)) {
    const start = input.start ? String(input.start) : fmtDateTime(new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000))
    const end = input.end ? String(input.end) : fmtDateTime(now)
    return tradierFetch('/v1/markets/timesales', { params: { symbol, interval: timeframe, start, end } }, 'advanced')
  }
  if (HISTORY_INTERVALS.has(timeframe)) {
    const daysBack = timeframe === 'daily' ? 150 : timeframe === 'weekly' ? 700 : 3000
    const start = input.start ? String(input.start) : fmtDate(new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000))
    const end = input.end ? String(input.end) : fmtDate(now)
    return tradierFetch('/v1/markets/history', { params: { symbol, interval: timeframe, start, end } }, 'advanced')
  }
  throw new Error(`Invalid timeframe: ${timeframe}. Must be one of 1min, 5min, 15min, daily, weekly, monthly.`)
}

async function getExpirations(symbol: string): Promise<string[]> {
  const data = (await tradierFetch(
    '/v1/markets/options/expirations',
    { params: { symbol, includeAllRoots: true } },
    'advanced',
  )) as Record<string, unknown>
  return asArray<string>((data.expirations as Record<string, unknown>)?.date).sort()
}

async function getOptionChain(input: Record<string, unknown>): Promise<string> {
  const underlying = String(input.underlying).toUpperCase()
  const strikeWindow = Number(input.strike_window ?? 12)

  let expiration = input.expiration ? String(input.expiration) : undefined
  if (!expiration) {
    const dates = await getExpirations(underlying)
    if (!dates.length) return `No expirations found for ${underlying}.`
    expiration = dates[0]
  }

  const quoteData = (await tradierFetch('/v1/markets/quotes', { params: { symbols: underlying } }, 'advanced')) as Record<string, unknown>
  const quotes = asArray<Record<string, unknown>>((quoteData.quotes as Record<string, unknown>)?.quote)
  const lastPrice = quotes[0] ? Number(quotes[0].last ?? quotes[0].ask ?? quotes[0].bid) : undefined

  const chainData = (await tradierFetch(
    '/v1/markets/options/chains',
    { params: { symbol: underlying, expiration, greeks: true } },
    'advanced',
  )) as Record<string, unknown>
  const options = asArray<Record<string, unknown>>((chainData.options as Record<string, unknown>)?.option)

  let filtered = options
  if (Number.isFinite(lastPrice) && options.length) {
    const strikes = [...new Set(options.map((o) => Number(o.strike)))].sort((a, b) => a - b)
    const nearestIdx = strikes.reduce(
      (bestIdx, s, i) => (Math.abs(s - (lastPrice as number)) < Math.abs(strikes[bestIdx] - (lastPrice as number)) ? i : bestIdx),
      0,
    )
    const loStrike = strikes[Math.max(0, nearestIdx - strikeWindow)]
    const hiStrike = strikes[Math.min(strikes.length - 1, nearestIdx + strikeWindow)]
    filtered = options.filter((o) => Number(o.strike) >= loStrike && Number(o.strike) <= hiStrike)
  }

  const lines = filtered
    .sort((a, b) => Number(a.strike) - Number(b.strike) || String(a.option_type).localeCompare(String(b.option_type)))
    .map((o) => {
      const greeks = (o.greeks as Record<string, unknown>) ?? {}
      return `${o.symbol} | strike ${o.strike} ${o.option_type} | bid ${o.bid} ask ${o.ask} last ${o.last} | vol ${o.volume} oi ${o.open_interest} | delta ${greeks.delta ?? 'n/a'} theta ${greeks.theta ?? 'n/a'} iv ${greeks.mid_iv ?? greeks.smv_vol ?? 'n/a'}`
    })
    .join('\n')

  return (
    `Option chain for ${underlying}, expiration ${expiration}${lastPrice !== undefined ? ` (underlying last $${lastPrice})` : ''}, ` +
    `${filtered.length}/${options.length} contracts shown (±${strikeWindow} strikes):\n${lines || '(no contracts)'}`
  )
}

// ── Order placement (with safety checks) ────────────────────────────────

const OCC_PATTERN = /^[A-Z]+\d{6}[CP]\d{8}$/

export function sanitizeTag(rationale: string): string {
  return rationale.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 255)
}

export function buildOtocoForm(params: {
  symbol: string
  isOption: boolean
  qty: number
  entrySide: string
  exitSide: string
  entryType: 'market' | 'limit'
  entryPrice?: number
  takeProfitPrice: number
  stopLossPrice: number
  tag: string
  preview: boolean
}): URLSearchParams {
  const form = new URLSearchParams()
  form.set('class', 'otoco')
  if (params.preview) form.set('preview', 'true')
  const symField = params.isOption ? 'option_symbol' : 'symbol'

  form.set(`${symField}[0]`, params.symbol)
  form.set('side[0]', params.entrySide)
  form.set('quantity[0]', String(params.qty))
  form.set('type[0]', params.entryType)
  if (params.entryType === 'limit' && params.entryPrice !== undefined) {
    form.set('price[0]', String(params.entryPrice))
  }
  form.set('duration[0]', 'gtc')

  form.set(`${symField}[1]`, params.symbol)
  form.set('side[1]', params.exitSide)
  form.set('quantity[1]', String(params.qty))
  form.set('type[1]', 'limit')
  form.set('price[1]', String(params.takeProfitPrice))
  form.set('duration[1]', 'gtc')

  form.set(`${symField}[2]`, params.symbol)
  form.set('side[2]', params.exitSide)
  form.set('quantity[2]', String(params.qty))
  form.set('type[2]', 'stop')
  form.set('stop[2]', String(params.stopLossPrice))
  form.set('duration[2]', 'gtc')

  form.set('tag', params.tag)
  return form
}

async function placeOrder(input: Record<string, unknown>, account: AccountId = 'advanced'): Promise<ToolResult> {
  const symbol = String(input.symbol).toUpperCase()
  const qty = Number(input.qty)
  const side = String(input.side)
  const type = ((input.type as string) ?? 'market') as string
  const limitPrice = input.limit_price !== undefined ? Number(input.limit_price) : undefined
  const stopLossPrice = input.stop_loss_price !== undefined ? Number(input.stop_loss_price) : undefined
  const takeProfitPrice = input.take_profit_price !== undefined ? Number(input.take_profit_price) : undefined
  const rationale = (input.rationale as string) ?? 'no rationale'

  if (!Number.isFinite(qty) || qty <= 0) {
    return { content: `Invalid qty: ${input.qty}`, is_error: true }
  }
  if (side !== 'buy' && side !== 'sell') {
    return { content: `Invalid side: ${side}. Must be "buy" or "sell".`, is_error: true }
  }
  if (type !== 'market' && type !== 'limit') {
    return { content: `Invalid type: ${type}. OTOCO entries must be "market" or "limit".`, is_error: true }
  }
  if (type === 'limit' && limitPrice === undefined) {
    return { content: 'limit_price is required when type is "limit".', is_error: true }
  }
  if (stopLossPrice === undefined) {
    return { content: 'Trade rejected: stop_loss_price is required on every entry. Define your invalidation before placing.', is_error: true }
  }
  if (takeProfitPrice === undefined) {
    return { content: 'Trade rejected: take_profit_price is required on every entry. Define your target before placing.', is_error: true }
  }

  const isOption = OCC_PATTERN.test(symbol)
  const isLong = side === 'buy'
  const directionLabel = isLong ? 'long' : 'short'

  // Naked short premium (sell_to_open on a single option leg) has unbounded max loss — the
  // stop-loss leg is a resting order on the broker, not a guarantee, and a gap through it
  // (earnings, a halt, overnight news) can lose far more than the tiered cap below assumes
  // the trade is capable of losing. Defined-risk short exposure needs a spread (multileg
  // order class), which this integration does not build yet — reject rather than let the
  // dollar-risk math below silently understate the real exposure.
  if (isOption && !isLong) {
    return {
      content:
        `Trade rejected: selling to open a single-leg option (${symbol}) is undefined-risk — max loss is unbounded if price ` +
        `gaps through the stop, which the dollar-risk cap below does not account for. This integration only supports long ` +
        `options (buy_to_open) plus long/short stock. Defined-risk short option exposure requires a spread via the multileg ` +
        `order class, which is not yet implemented here.`,
      is_error: true,
    }
  }

  // Reference price for geometry + risk gating. A limit entry supplies this directly. A market
  // entry has no ahead-of-fill price, so previously `entry` was `undefined` here and the ENTIRE
  // gating block below (geometry, dollar-risk cap, concurrency cap) was skipped outright — the
  // default order path (type defaults to 'market') was completely ungated. Fetch a live quote
  // as a pre-fill stand-in so a market entry gates exactly like a limit entry does; if no usable
  // price comes back, fail safe (reject) rather than size/gate the order on a guess.
  let entry: number | undefined
  const isQuoteReference = limitPrice === undefined
  if (!isQuoteReference) {
    entry = limitPrice
  } else {
    try {
      const quoteData = (await tradierFetch('/v1/markets/quotes', { params: { symbols: symbol } }, account)) as Record<string, unknown>
      const quotes = asArray<Record<string, unknown>>((quoteData.quotes as Record<string, unknown>)?.quote)
      const quotePrice = quotes[0] ? Number(quotes[0].last ?? quotes[0].ask ?? quotes[0].bid) : undefined
      if (Number.isFinite(quotePrice)) entry = quotePrice
    } catch {
      // entry stays undefined — the fail-safe check right below rejects the order
    }
  }
  if (entry === undefined || !Number.isFinite(entry)) {
    return {
      content:
        `Trade rejected: this is a market entry with no supplied limit_price, and the dollar-risk cap could not be ` +
        `evaluated without a reference price — the live quote fetch for ${symbol} failed or returned no usable price. ` +
        `Retry, or supply a limit_price so the order can be gated on a known price.`,
      is_error: true,
    }
  }
  const referenceLabel = isQuoteReference ? 'reference price (quote-derived, not the guaranteed fill)' : 'entry'

  // Direction-aware geometry: long wants SL < entry < TP, short wants TP < entry < SL. `entry`
  // is always resolved by this point (supplied limit_price, or a live-quote stand-in above), so
  // this now runs for every order — market entries no longer skip it.
  if (isLong) {
    if (stopLossPrice >= entry) {
      return { content: `Trade rejected: stop_loss_price ($${stopLossPrice}) must be BELOW ${referenceLabel} ($${entry}) for a long.`, is_error: true }
    }
    if (takeProfitPrice <= entry) {
      return { content: `Trade rejected: take_profit_price ($${takeProfitPrice}) must be ABOVE ${referenceLabel} ($${entry}) for a long.`, is_error: true }
    }
  } else {
    if (stopLossPrice <= entry) {
      return { content: `Trade rejected: stop_loss_price ($${stopLossPrice}) must be ABOVE ${referenceLabel} ($${entry}) for a short.`, is_error: true }
    }
    if (takeProfitPrice >= entry) {
      return { content: `Trade rejected: take_profit_price ($${takeProfitPrice}) must be BELOW ${referenceLabel} ($${entry}) for a short.`, is_error: true }
    }
  }

  // Hard rule: tiered dollar-risk cap measured against CURRENT live equity. Refetched on
  // every order placement so the cap reflects the account at the exact moment of execution.
  // Runs unconditionally now that `entry` is always resolved above.
  const { accountId } = authHeaders(account)
  try {
    const balancesData = (await tradierFetch(`/v1/accounts/${accountId}/balances`, {}, account)) as Record<string, unknown>
    const balances = (balancesData.balances as Record<string, unknown>) ?? {}
    const equity = Number(balances.total_equity)

    if (Number.isFinite(equity) && equity > 0) {
      const { pct: riskPct, maxConcurrent, tierLabel } = tierForEquity(equity)
      const stopMultiplier = isOption ? 100 : 1
      const stopDistance = Math.abs(entry - stopLossPrice)
      const dollarRisk = stopDistance * qty * stopMultiplier
      const maxRisk = equity * (riskPct / 100)
      if (dollarRisk > maxRisk) {
        return {
          content:
            `Trade rejected: dollar risk on this ${directionLabel} ${isOption ? 'option' : 'stock'} entry is $${dollarRisk.toFixed(2)} ` +
            `(${((dollarRisk / equity) * 100).toFixed(2)}% of $${equity.toFixed(2)} equity), ` +
            `exceeds the ${riskPct}% cap for tier ${tierLabel}. ` +
            `Lower qty or tighten the stop. Suggested max qty at this stop = ` +
            `${Math.floor(maxRisk / Math.max(0.01, stopDistance * stopMultiplier))}.`,
          is_error: true,
        }
      }

      // Concurrent-position cap: Tradier's orders list returns whole tickets with legs
      // nested inside, so pending entries = open top-level orders — no parent-order
      // filtering needed (unlike Alpaca's separate bracket children).
      try {
        const positionsData = (await tradierFetch(`/v1/accounts/${accountId}/positions`, {}, account)) as Record<string, unknown>
        const positions = asArray((positionsData.positions as Record<string, unknown>)?.position)
        const ordersData = (await tradierFetch(`/v1/accounts/${accountId}/orders`, {}, account)) as Record<string, unknown>
        const orders = asArray<Record<string, unknown>>((ordersData.orders as Record<string, unknown>)?.order)
        const pendingEntries = orders.filter((o) => ['open', 'pending', 'partially_filled'].includes(String(o.status)))
        const concurrentNow = positions.length + pendingEntries.length
        if (concurrentNow + 1 > maxConcurrent) {
          return {
            content:
              `Trade rejected: would create ${concurrentNow + 1} concurrent positions, exceeds cap of ${maxConcurrent} for tier ${tierLabel} ` +
              `($${equity.toFixed(2)} equity). Higher tiers prioritize consolidation over stacking — ` +
              `close an existing position before opening a new one, or wait for a pending entry to fill or cancel.`,
            is_error: true,
          }
        }
      } catch {
        // Fall through if positions/orders lookup fails — risk cap above is the primary gate
      }
    }
  } catch {
    // Fall through if equity lookup fails — broker's own order-preview check is the backstop
  }

  const entrySide = isOption ? (isLong ? 'buy_to_open' : 'sell_to_open') : isLong ? 'buy' : 'sell_short'
  const exitSide = isOption ? (isLong ? 'sell_to_close' : 'buy_to_close') : isLong ? 'sell' : 'buy_to_cover'
  const tag = sanitizeTag(rationale)

  const formParams = {
    symbol,
    isOption,
    qty,
    entrySide,
    exitSide,
    entryType: type as 'market' | 'limit',
    entryPrice: limitPrice,
    takeProfitPrice,
    stopLossPrice,
    tag,
  }

  // Preview first (validates without placing); a rejected preview throws inside tradierFetch
  // and propagates up to executeTradierTool's catch block as an is_error result.
  await tradierFetch(`/v1/accounts/${accountId}/orders`, { method: 'POST', form: buildOtocoForm({ ...formParams, preview: true }) }, account)

  const data = await tradierFetch(
    `/v1/accounts/${accountId}/orders`,
    { method: 'POST', form: buildOtocoForm({ ...formParams, preview: false }) },
    account,
  )

  return {
    content:
      `OTOCO order submitted (sandbox). Entry ${directionLabel} ${qty}x ${symbol} ${type}` +
      `${limitPrice !== undefined ? ` @ $${limitPrice}` : ''}, TP $${takeProfitPrice}, SL $${stopLossPrice}.\n\n${JSON.stringify(data, null, 2)}`,
  }
}

async function closePosition(input: Record<string, unknown>, account: AccountId): Promise<ToolResult> {
  const symbol = String(input.symbol).toUpperCase()
  const { accountId } = authHeaders(account)
  const positionsData = (await tradierFetch(`/v1/accounts/${accountId}/positions`, {}, account)) as Record<string, unknown>
  const positions = asArray<Record<string, unknown>>((positionsData.positions as Record<string, unknown>)?.position)
  const position = positions.find((p) => String(p.symbol).toUpperCase() === symbol)
  if (!position) {
    return { content: `No open position found for ${symbol}.`, is_error: true }
  }

  const positionQty = Number(position.quantity)
  const isShort = positionQty < 0
  const isOption = OCC_PATTERN.test(symbol)
  const closeQty = input.qty !== undefined ? Number(input.qty) : Math.abs(positionQty)
  const side = isOption ? (isShort ? 'buy_to_close' : 'sell_to_close') : isShort ? 'buy_to_cover' : 'sell'

  const form = new URLSearchParams()
  form.set('class', isOption ? 'option' : 'equity')
  form.set(isOption ? 'option_symbol' : 'symbol', symbol)
  form.set('side', side)
  form.set('quantity', String(closeQty))
  form.set('type', 'market')
  form.set('duration', 'gtc')

  const data = await tradierFetch(`/v1/accounts/${accountId}/orders`, { method: 'POST', form }, account)
  return { content: `Closing ${closeQty}x ${symbol} (${side}).\n\n${JSON.stringify(data, null, 2)}` }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

const TRADIER_AGENTS = new Set(['options-trader'])

export function getTradierTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!TRADIER_AGENTS.has(agentId)) return undefined
  if (!process.env.TRADIER_API_KEY || !process.env.TRADIER_ACCOUNT_ID) return undefined
  return TRADIER_TOOLS
}
