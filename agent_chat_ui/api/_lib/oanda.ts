import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'

config({ path: resolve(process.cwd(), '.env.local') })
config({ path: resolve(process.cwd(), '../.env') })

// ── Config ───────────────────────────────────────────────────────────────
// Two distinct OANDA accounts:
//   - LIVE (OANDA_API_KEY / OANDA_ACCOUNT_ID): the user's real-money account, always on the live
//     host. Always used for market data (price/candles) regardless of trading env, since that's
//     the real broker feed.
//   - PAPER (OANDA_PAPER_API_KEY / OANDA_PAPER_ACCOUNT_ID, always the practice host): a practice
//     account for risk-free order placement.
// OANDA_TRADING_ENV selects which account the order-placement + position-tracking tools target —
// 'practice' (default) or 'live'. Defaults to practice so the agent never touches real money
// unless the user explicitly sets OANDA_TRADING_ENV=live, mirroring the Alpaca paper-only guard.

const PRACTICE_BASE = 'https://api-fxpractice.oanda.com'
const LIVE_BASE = 'https://api-fxtrade.oanda.com'

interface TradingCreds {
  base: string
  token: string
  accountId: string
  label: 'PRACTICE' | 'LIVE'
}

function tradingEnv(): 'practice' | 'live' {
  return process.env.OANDA_TRADING_ENV === 'live' ? 'live' : 'practice'
}

function tradingCreds(): TradingCreds {
  if (tradingEnv() === 'live') {
    const token = process.env.OANDA_API_KEY
    const accountId = process.env.OANDA_ACCOUNT_ID
    if (!token || !accountId) throw new Error('OANDA_API_KEY and OANDA_ACCOUNT_ID must be set for live trading')
    return { base: LIVE_BASE, token, accountId, label: 'LIVE' }
  }
  const token = process.env.OANDA_PAPER_API_KEY
  const accountId = process.env.OANDA_PAPER_ACCOUNT_ID
  if (!token || !accountId) throw new Error('OANDA_PAPER_API_KEY and OANDA_PAPER_ACCOUNT_ID must be set for paper trading')
  return { base: PRACTICE_BASE, token, accountId, label: 'PRACTICE' }
}

function hasTradingCreds(): boolean {
  return tradingEnv() === 'live'
    ? !!process.env.OANDA_API_KEY && !!process.env.OANDA_ACCOUNT_ID
    : !!process.env.OANDA_PAPER_API_KEY && !!process.env.OANDA_PAPER_ACCOUNT_ID
}

function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    accept: 'application/json',
  }
}

async function oandaFetch(
  base: string,
  path: string,
  token: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  const res = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: authHeaders(token),
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`OANDA ${res.status}: ${text}`)
  }
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// ── Tool schemas ─────────────────────────────────────────────────────────
// Split into data tools (always live, gated on OANDA_API_KEY/OANDA_ACCOUNT_ID) and trading tools
// (account state + order placement, gated on whichever account OANDA_TRADING_ENV points at).

export const OANDA_DATA_TOOLS: Anthropic.Tool[] = [
  {
    name: 'oanda_get_price',
    description:
      'Get live bid/ask pricing for one or more FX instruments from OANDA. Use this to confirm current ' +
      'market price and spread before calling a trade or sizing an entry.',
    input_schema: {
      type: 'object' as const,
      properties: {
        instruments: {
          type: 'string',
          description: 'Comma-separated OANDA instrument codes, e.g. "EUR_USD,USD_JPY,AUD_JPY".',
        },
      },
      required: ['instruments'],
    },
  },
  {
    name: 'oanda_get_candles',
    description:
      'Get OHLC candle data for an FX instrument from OANDA — the live chart data feed. Use this for ' +
      'structure, fib, and confluence-zone analysis across any timeframe in the WSA framework.',
    input_schema: {
      type: 'object' as const,
      properties: {
        instrument: { type: 'string', description: 'OANDA instrument code, e.g. "EUR_USD".' },
        granularity: {
          type: 'string',
          description:
            'Candle granularity: S5,S10,S15,S30,M1,M5,M15,M30,H1,H2,H3,H4,H6,H8,H12,D,W,M. ' +
            'Map timeframe hierarchy: D/H4 for bias and fibs, H1 for S/D zones, M5/M15 for entry confirmation.',
        },
        count: { type: 'number', description: 'Number of candles to return (default 100, max 5000).' },
      },
      required: ['instrument', 'granularity'],
    },
  },
  {
    name: 'fetch_live_price',
    description:
      'Fetch current bid/ask plus the last 100 H4, H1, and M15 candles for an FX pair in one call — the ' +
      'full data set needed before every analysis, same feed as the broker chart. Call this automatically ' +
      'before every single analysis — no need to ask the user first, it is read-only.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pair: { type: 'string', description: 'OANDA instrument code, e.g. "USD_JPY".' },
      },
      required: ['pair'],
    },
  },
]

export function OANDA_TRADING_TOOLS(): Anthropic.Tool[] {
  const envLabel = tradingEnv().toUpperCase()
  return [
    {
      name: 'oanda_get_account_summary',
      description:
        `Get the OANDA account snapshot: balance, NAV, unrealized P&L, margin used/available. Targets the ` +
        `${envLabel} account (set by OANDA_TRADING_ENV). Call this to check capital before sizing a trade, same role ` +
        'as alpaca_get_account on the options side.',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    },
    {
      name: 'oanda_get_open_trades',
      description:
        `List currently open trades in the ${envLabel} OANDA account, including per-trade unrealized P&L. ` +
        'Use to check exposure before adding a new position.',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    },
    {
      name: 'oanda_get_trade_history',
      description:
        `List closed (filled and exited) trades from the ${envLabel} OANDA account, with realized P&L. ` +
        'Use this to reconcile fills against TRADE_JOURNAL.md — confirm pips/result match what was logged, ' +
        'and pull in any trades placed manually that haven\'t been journaled yet.',
      input_schema: {
        type: 'object' as const,
        properties: {
          count: { type: 'number', description: 'Max closed trades to return (default 50).' },
        },
        required: [],
      },
    },
    {
      name: 'oanda_place_order',
      description:
        `Open a NEW FX position on the ${envLabel} OANDA account (set by OANDA_TRADING_ENV). ONLY call this AFTER ` +
        'the user has explicitly approved the trade. Never call on your own initiative — propose the trade in plain ' +
        'text first and wait for confirmation. To CLOSE an existing trade, use oanda_close_trade instead.\n\n' +
        'EVERY entry requires stop_loss_price and take_profit_price. Submits a MARKET or LIMIT order with the stop ' +
        'loss and take profit attached on fill (OANDA stopLossOnFill / takeProfitOnFill) — both exits are live the ' +
        'moment the entry fills, no separate bracket step needed.',
      input_schema: {
        type: 'object' as const,
        properties: {
          instrument: { type: 'string', description: 'OANDA instrument code, e.g. "EUR_USD".' },
          units: {
            type: 'number',
            description: 'Position size in units. Positive = long (buy), negative = short (sell). e.g. 1000 or -1000.',
          },
          type: {
            type: 'string',
            enum: ['MARKET', 'LIMIT'],
            description: 'Order type. Default "MARKET". Use "LIMIT" with price set for a pending entry.',
          },
          price: { type: 'number', description: 'Required for LIMIT orders — the entry price.' },
          stop_loss_price: {
            type: 'number',
            description:
              'REQUIRED on every entry. Your invalidation level. For longs (units > 0): must be BELOW entry. ' +
              'For shorts (units < 0): must be ABOVE entry.',
          },
          take_profit_price: {
            type: 'number',
            description:
              'REQUIRED on every entry. Your target level. For longs (units > 0): must be ABOVE entry. ' +
              'For shorts (units < 0): must be BELOW entry.',
          },
          rationale: {
            type: 'string',
            description: 'One-sentence summary of why this trade was approved (embedded in clientExtensions).',
          },
        },
        required: ['instrument', 'units', 'stop_loss_price', 'take_profit_price', 'rationale'],
      },
    },
    {
      name: 'oanda_cancel_order',
      description: `Cancel a pending (not-yet-filled) order by its OANDA order ID, on the ${envLabel} account.`,
      input_schema: {
        type: 'object' as const,
        properties: {
          order_id: { type: 'string', description: 'OANDA order ID.' },
        },
        required: ['order_id'],
      },
    },
    {
      name: 'oanda_close_trade',
      description: `Close an open trade (full or partial) by its OANDA trade ID, on the ${envLabel} account.`,
      input_schema: {
        type: 'object' as const,
        properties: {
          trade_id: { type: 'string', description: 'OANDA trade ID (from oanda_get_open_trades).' },
          units: { type: 'number', description: 'Optional partial-close size. Omit to close the full trade.' },
        },
        required: ['trade_id'],
      },
    },
  ]
}

// ── fetch_live_price ────────────────────────────────────────────────────
// Bundles pricing + H4/H1/M15 candles in one call. Always uses the LIVE OANDA_API_KEY/OANDA_ACCOUNT_ID
// on the live host — market data always comes from the real account regardless of which account
// (practice/live) order placement targets.

async function fetchLivePrice(pair: string): Promise<Record<string, unknown>> {
  const token = process.env.OANDA_API_KEY
  const accountId = process.env.OANDA_ACCOUNT_ID
  if (!token || !accountId) throw new Error('OANDA_API_KEY and OANDA_ACCOUNT_ID must be set')

  const instrument = pair.toUpperCase()
  const base = LIVE_BASE
  const candleUrl = (granularity: string) =>
    `/v3/instruments/${encodeURIComponent(instrument)}/candles?count=100&granularity=${granularity}&price=BA`

  const [pricing, h4, h1, m15] = await Promise.all([
    oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/pricing?instruments=${encodeURIComponent(instrument)}`, token),
    oandaFetch(base, candleUrl('H4'), token),
    oandaFetch(base, candleUrl('H1'), token),
    oandaFetch(base, candleUrl('M15'), token),
  ])

  return {
    pair: instrument,
    price: pricing,
    candles: { H4: h4, H1: h1, M15: m15 },
  }
}

// ── Tool execution ───────────────────────────────────────────────────────

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeOandaTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case 'oanda_get_price': {
        const accountId = process.env.OANDA_ACCOUNT_ID
        const token = process.env.OANDA_API_KEY
        if (!accountId || !token) throw new Error('OANDA_API_KEY and OANDA_ACCOUNT_ID must be set')
        const instruments = String(input.instruments).toUpperCase()
        const data = await oandaFetch(
          LIVE_BASE,
          `/v3/accounts/${encodeURIComponent(accountId)}/pricing?instruments=${encodeURIComponent(instruments)}`,
          token,
        )
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'oanda_get_candles': {
        const token = process.env.OANDA_API_KEY
        if (!token) throw new Error('OANDA_API_KEY must be set')
        const instrument = String(input.instrument).toUpperCase()
        const granularity = String(input.granularity).toUpperCase()
        const count = (input.count as number) ?? 100
        const data = await oandaFetch(
          LIVE_BASE,
          `/v3/instruments/${encodeURIComponent(instrument)}/candles?granularity=${encodeURIComponent(granularity)}&count=${count}&price=BA`,
          token,
        )
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'fetch_live_price': {
        const data = await fetchLivePrice(String(input.pair))
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'oanda_get_account_summary': {
        const { base, token, accountId } = tradingCreds()
        const data = await oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/summary`, token)
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'oanda_get_open_trades': {
        const { base, token, accountId } = tradingCreds()
        const data = await oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/openTrades`, token)
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'oanda_get_trade_history': {
        const { base, token, accountId } = tradingCreds()
        const count = (input.count as number) ?? 50
        const data = await oandaFetch(
          base,
          `/v3/accounts/${encodeURIComponent(accountId)}/trades?state=CLOSED&count=${count}`,
          token,
        )
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'oanda_place_order': {
        return await placeOrder(input)
      }
      case 'oanda_cancel_order': {
        const { base, token, accountId } = tradingCreds()
        await oandaFetch(
          base,
          `/v3/accounts/${encodeURIComponent(accountId)}/orders/${encodeURIComponent(String(input.order_id))}/cancel`,
          token,
        )
        return { content: `Canceled order ${input.order_id} (${tradingEnv()} account)` }
      }
      case 'oanda_close_trade': {
        const { base, token, accountId } = tradingCreds()
        const units = input.units !== undefined ? Number(input.units) : undefined
        const path = `/v3/accounts/${encodeURIComponent(accountId)}/trades/${encodeURIComponent(String(input.trade_id))}/close`
        const res = await fetch(`${base}${path}`, {
          method: 'PUT',
          headers: authHeaders(token),
          body: JSON.stringify(units !== undefined ? { units: String(units) } : { units: 'ALL' }),
        })
        const text = await res.text()
        if (!res.ok) throw new Error(`OANDA ${res.status}: ${text}`)
        return { content: text || `Trade ${input.trade_id} closed (${tradingEnv()} account).` }
      }
      default:
        return { content: `Unknown OANDA tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `OANDA error: ${message}`, is_error: true }
  }
}

// ── Order placement (with safety check) ────────────────────────────────

async function placeOrder(input: Record<string, unknown>): Promise<ToolResult> {
  const instrument = String(input.instrument).toUpperCase()
  const units = Number(input.units)
  const type = (input.type as string) ?? 'MARKET'
  const price = input.price !== undefined ? Number(input.price) : undefined
  const stopLossPrice = input.stop_loss_price !== undefined ? Number(input.stop_loss_price) : undefined
  const takeProfitPrice = input.take_profit_price !== undefined ? Number(input.take_profit_price) : undefined
  const rationale = (input.rationale as string) ?? 'no rationale'

  if (!Number.isFinite(units) || units === 0) {
    return { content: `Invalid units: ${input.units}. Must be a non-zero number (positive = long, negative = short).`, is_error: true }
  }
  if (stopLossPrice === undefined) {
    return { content: 'Trade rejected: stop_loss_price is required on every entry. Define your invalidation before placing.', is_error: true }
  }
  if (takeProfitPrice === undefined) {
    return { content: 'Trade rejected: take_profit_price is required on every entry. Define your target before placing.', is_error: true }
  }
  if (type === 'LIMIT' && price === undefined) {
    return { content: 'Trade rejected: price is required for LIMIT orders.', is_error: true }
  }

  const isLong = units > 0
  const entry = price
  if (entry !== undefined) {
    if (isLong) {
      if (stopLossPrice >= entry) {
        return { content: `Trade rejected: stop_loss_price (${stopLossPrice}) must be BELOW entry (${entry}) for a long.`, is_error: true }
      }
      if (takeProfitPrice <= entry) {
        return { content: `Trade rejected: take_profit_price (${takeProfitPrice}) must be ABOVE entry (${entry}) for a long.`, is_error: true }
      }
    } else {
      if (stopLossPrice <= entry) {
        return { content: `Trade rejected: stop_loss_price (${stopLossPrice}) must be ABOVE entry (${entry}) for a short.`, is_error: true }
      }
      if (takeProfitPrice >= entry) {
        return { content: `Trade rejected: take_profit_price (${takeProfitPrice}) must be BELOW entry (${entry}) for a short.`, is_error: true }
      }
    }
  }

  const { base, token, accountId, label } = tradingCreds()
  const clientExtensions = {
    comment: rationale.slice(0, 200),
    tag: 'bot-trader',
  }

  const orderBody: Record<string, unknown> = {
    order: {
      type,
      instrument,
      units: String(units),
      timeInForce: type === 'LIMIT' ? 'GTC' : 'FOK',
      ...(price !== undefined ? { price: String(price) } : {}),
      stopLossOnFill: { price: String(stopLossPrice) },
      takeProfitOnFill: { price: String(takeProfitPrice) },
      clientExtensions,
    },
  }

  const data = await oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/orders`, token, orderBody)
  return { content: `Order submitted (${label}). ${JSON.stringify(data, null, 2)}` }
}

// ── Per-agent tool gating ────────────────────────────────────────────────

const OANDA_AGENTS = new Set(['forex-trader'])

export function getOandaTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!OANDA_AGENTS.has(agentId)) return undefined
  if (!process.env.OANDA_API_KEY || !process.env.OANDA_ACCOUNT_ID) return undefined
  return hasTradingCreds() ? [...OANDA_DATA_TOOLS, ...OANDA_TRADING_TOOLS()] : OANDA_DATA_TOOLS
}
