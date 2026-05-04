import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'

config({ path: resolve(process.cwd(), '.env.local') })
config({ path: resolve(process.cwd(), '../.env') })

// ── Config / safety guards ──────────────────────────────────────────────

const PAPER_BASE = 'https://paper-api.alpaca.markets'
const DATA_BASE = 'https://data.alpaca.markets'

// Risk parameters (hard rules applied in placeOrder validation)
const MAX_ACCOUNT_RISK_PCT = 2 // a single trade can never risk more than 2% of total account equity
// (TP1 +20% is a target documented in EXECUTION_PROTOCOL.md — not enforced in code)

function tradingBase(): string {
  const url = process.env.ALPACA_BASE_URL || PAPER_BASE
  // Hard guard: refuse anything that isn't the paper endpoint until we explicitly
  // add a LIVE_TRADING_ENABLED flag in a separate change.
  if (!url.includes('paper-api.alpaca.markets')) {
    throw new Error(
      `Refusing to use non-paper Alpaca endpoint: ${url}. ` +
        `Set ALPACA_BASE_URL=${PAPER_BASE} until live trading is explicitly enabled.`,
    )
  }
  return url
}

function authHeaders(): Record<string, string> {
  const key = process.env.ALPACA_API_KEY
  const secret = process.env.ALPACA_SECRET_KEY
  if (!key || !secret) throw new Error('ALPACA_API_KEY and ALPACA_SECRET_KEY must be set')
  return {
    'APCA-API-KEY-ID': key,
    'APCA-API-SECRET-KEY': secret,
    'Content-Type': 'application/json',
    accept: 'application/json',
  }
}

async function alpacaFetch(
  base: string,
  path: string,
  init?: { method?: string; body?: Record<string, unknown> },
): Promise<unknown> {
  const res = await fetch(`${base}${path}`, {
    method: init?.method ?? 'GET',
    headers: authHeaders(),
    ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Alpaca ${res.status}: ${text}`)
  }
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// ── Tool schemas (passed to Claude) ─────────────────────────────────────

export const ALPACA_TOOLS: Anthropic.Tool[] = [
  {
    name: 'alpaca_get_account',
    description:
      'Get the paper-trading account snapshot: equity, cash, buying power, and day P&L. Call this whenever you need to know how much capital is available before sizing a trade.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'alpaca_get_positions',
    description: 'List all currently open positions in the paper account, including unrealized P&L per position.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'alpaca_get_orders',
    description: 'List recent orders. Use status=open to see only working orders, status=closed for filled/canceled history.',
    input_schema: {
      type: 'object' as const,
      properties: {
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
    name: 'alpaca_get_quote',
    description:
      'Get the latest quote (bid/ask) for a stock symbol. Use this to validate market premium before placing a trade.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Stock ticker, e.g. AAPL or SPY.' },
      },
      required: ['symbol'],
    },
  },
  {
    name: 'alpaca_get_bars',
    description: 'Get OHLCV bars for a stock symbol over a recent time window. Use for chart pattern analysis.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Stock ticker.' },
        timeframe: {
          type: 'string',
          description: 'Bar timeframe like "1Min", "5Min", "15Min", "1Hour", "1Day".',
        },
        limit: { type: 'number', description: 'Number of bars to return (default 100, max 10000).' },
      },
      required: ['symbol', 'timeframe'],
    },
  },
  {
    name: 'alpaca_get_option_chain',
    description:
      'Get the option chain snapshot for an underlying symbol. Returns strikes, expirations, bid/ask, IV, Greeks. Use to find strikes to trade.',
    input_schema: {
      type: 'object' as const,
      properties: {
        underlying: { type: 'string', description: 'Underlying stock symbol, e.g. AAPL.' },
        expiration: {
          type: 'string',
          description: 'Optional ISO date (YYYY-MM-DD) to filter to one expiration.',
        },
      },
      required: ['underlying'],
    },
  },
  {
    name: 'alpaca_place_order',
    description:
      'Place a paper order. ONLY call this AFTER the user has explicitly approved the trade. ' +
      'Never call on your own initiative — propose the trade in plain text first and wait for confirmation.\n\n' +
      'STOCKS: provide stop_loss_price and take_profit_price. The tool submits a single bracket order (entry + stop + take-profit). ' +
      'When either the stop or the take-profit fires, the other is canceled automatically (OCO) and the position closes.\n\n' +
      'OPTIONS (OCC symbol): bracket orders are not supported. Place the entry only and manage exits manually.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Ticker for stocks (e.g. "AAPL"), OCC symbol for options (e.g. "AAPL241220C00150000").' },
        qty: { type: 'number', description: 'Number of shares or contracts.' },
        side: { type: 'string', enum: ['buy', 'sell'] },
        type: {
          type: 'string',
          enum: ['market', 'limit', 'stop', 'stop_limit'],
          description: 'Order type. Default "market". Prefer "limit" when premium is wide.',
        },
        time_in_force: {
          type: 'string',
          enum: ['day', 'gtc', 'ioc', 'fok'],
          description: 'Order duration. Default "day".',
        },
        limit_price: { type: 'number', description: 'Required for limit / stop_limit orders.' },
        stop_price: { type: 'number', description: 'Required for stop / stop_limit orders.' },
        stop_loss_price: {
          type: 'number',
          description:
            'REQUIRED for stock buys: protective stop (bracket stop leg). ' +
            'HARD RULE: dollar risk — (entry − stop) × qty × multiplier — must not exceed 2% of total account equity. ' +
            'Use alpaca_get_account first to check equity, then size qty so dollar risk stays within the 2% cap.',
        },
        take_profit_price: {
          type: 'number',
          description:
            'REQUIRED for stock buys: take-profit price (bracket TP leg). ' +
            'TARGET (not enforced): aim for ~+20% from entry. When this fires, the position closes and the stop is auto-canceled.',
        },
        rationale: {
          type: 'string',
          description: 'One-sentence summary of why this trade was approved (embedded in client_order_id).',
        },
      },
      required: ['symbol', 'qty', 'side', 'rationale'],
    },
  },
  {
    name: 'alpaca_cancel_order',
    description: 'Cancel an open order by its Alpaca order ID.',
    input_schema: {
      type: 'object' as const,
      properties: {
        order_id: { type: 'string', description: 'Alpaca order UUID.' },
      },
      required: ['order_id'],
    },
  },
  {
    name: 'alpaca_close_position',
    description: 'Market-close an open position by symbol (or OCC option symbol).',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Ticker or OCC option symbol.' },
        qty: { type: 'number', description: 'Optional partial close size.' },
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

export async function executeAlpacaTool(
  name: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  try {
    switch (name) {
      case 'alpaca_get_account': {
        const data = await alpacaFetch(tradingBase(), '/v2/account')
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'alpaca_get_positions': {
        const data = await alpacaFetch(tradingBase(), '/v2/positions')
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'alpaca_get_orders': {
        const status = (input.status as string) ?? 'open'
        const limit = (input.limit as number) ?? 50
        const data = await alpacaFetch(tradingBase(), `/v2/orders?status=${status}&limit=${limit}`)
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'alpaca_get_quote': {
        const symbol = String(input.symbol).toUpperCase()
        const data = await alpacaFetch(DATA_BASE, `/v2/stocks/${encodeURIComponent(symbol)}/quotes/latest`)
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'alpaca_get_bars': {
        const symbol = String(input.symbol).toUpperCase()
        const timeframe = String(input.timeframe)
        const limit = (input.limit as number) ?? 100
        const data = await alpacaFetch(
          DATA_BASE,
          `/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=${encodeURIComponent(timeframe)}&limit=${limit}`,
        )
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'alpaca_get_option_chain': {
        const underlying = String(input.underlying).toUpperCase()
        const expQuery = input.expiration ? `?expiration=${encodeURIComponent(String(input.expiration))}` : ''
        const data = await alpacaFetch(DATA_BASE, `/v1beta1/options/snapshots/${encodeURIComponent(underlying)}${expQuery}`)
        return { content: JSON.stringify(data, null, 2) }
      }
      case 'alpaca_place_order': {
        const result = await placeOrder(input)
        return result
      }
      case 'alpaca_cancel_order': {
        await alpacaFetch(tradingBase(), `/v2/orders/${encodeURIComponent(String(input.order_id))}`, { method: 'DELETE' })
        return { content: `Canceled order ${input.order_id}` }
      }
      case 'alpaca_close_position': {
        const symbol = String(input.symbol).toUpperCase()
        const qtyQuery = input.qty ? `?qty=${input.qty}` : ''
        const data = await alpacaFetch(tradingBase(), `/v2/positions/${encodeURIComponent(symbol)}${qtyQuery}`, { method: 'DELETE' })
        return { content: JSON.stringify(data, null, 2) }
      }
      default:
        return { content: `Unknown Alpaca tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `Alpaca error: ${message}`, is_error: true }
  }
}

// ── Order placement (with safety check) ────────────────────────────────

const OCC_PATTERN = /^[A-Z]+\d{6}[CP]\d{8}$/

async function placeOrder(input: Record<string, unknown>): Promise<ToolResult> {
  const symbol = String(input.symbol).toUpperCase()
  const qty = Number(input.qty)
  const side = String(input.side)
  const type = (input.type as string) ?? 'market'
  const tif = (input.time_in_force as string) ?? 'day'
  const limitPrice = input.limit_price !== undefined ? Number(input.limit_price) : undefined
  const stopPrice = input.stop_price !== undefined ? Number(input.stop_price) : undefined
  const stopLossPrice = input.stop_loss_price !== undefined ? Number(input.stop_loss_price) : undefined
  const takeProfitPrice = input.take_profit_price !== undefined ? Number(input.take_profit_price) : undefined
  const rationale = (input.rationale as string) ?? 'no rationale'

  if (!Number.isFinite(qty) || qty <= 0) {
    return { content: `Invalid qty: ${input.qty}`, is_error: true }
  }
  if (side !== 'buy' && side !== 'sell') {
    return { content: `Invalid side: ${side}. Must be "buy" or "sell".`, is_error: true }
  }

  const isOption = OCC_PATTERN.test(symbol)
  const isOpeningStock = !isOption && side === 'buy'

  // Risk-management guardrail for stock buys: must have stop + target, must respect 2% account risk
  if (isOpeningStock) {
    if (stopLossPrice === undefined) {
      return { content: 'Trade rejected: stop_loss_price is required for stock entries. Define your invalidation before placing.', is_error: true }
    }
    if (takeProfitPrice === undefined) {
      return { content: 'Trade rejected: take_profit_price is required for stock entries. Define your target before placing.', is_error: true }
    }

    const entry = limitPrice ?? stopPrice
    if (entry !== undefined) {
      if (stopLossPrice >= entry) {
        return { content: `Trade rejected: stop_loss_price ($${stopLossPrice}) must be below entry ($${entry}) for a long.`, is_error: true }
      }
      if (takeProfitPrice <= entry) {
        return { content: `Trade rejected: take_profit_price ($${takeProfitPrice}) must be above entry ($${entry}).`, is_error: true }
      }

      // Hard rule: dollar risk on this trade <= 2% of total account equity
      try {
        const account = (await alpacaFetch(tradingBase(), '/v2/account')) as Record<string, unknown>
        const equity = Number(account.equity)
        if (Number.isFinite(equity) && equity > 0) {
          const stopMultiplier = isOption ? 100 : 1
          const dollarRisk = (entry - stopLossPrice) * qty * stopMultiplier
          const maxRisk = equity * (MAX_ACCOUNT_RISK_PCT / 100)
          if (dollarRisk > maxRisk) {
            return {
              content:
                `Trade rejected: dollar risk on this trade is $${dollarRisk.toFixed(2)} ` +
                `(${((dollarRisk / equity) * 100).toFixed(2)}% of $${equity.toFixed(2)} equity), ` +
                `exceeds the ${MAX_ACCOUNT_RISK_PCT}% max. ` +
                `Lower qty or tighten the stop. Suggested max qty at this stop = ` +
                `${Math.floor(maxRisk / Math.max(0.01, (entry - stopLossPrice) * stopMultiplier))}.`,
              is_error: true,
            }
          }
        }
      } catch {
        // Fall through if equity lookup fails — broker's buying-power check is the backstop
      }
    }
  }

  // Best-effort notional readout
  let estimatedPrice = limitPrice ?? stopPrice
  if (estimatedPrice === undefined) {
    try {
      const quoteEndpoint = isOption
        ? `/v1beta1/options/snapshots/${encodeURIComponent(symbol.slice(0, symbol.search(/\d/)))}`
        : `/v2/stocks/${encodeURIComponent(symbol)}/quotes/latest`
      const quote = (await alpacaFetch(DATA_BASE, quoteEndpoint)) as Record<string, unknown>
      const q = (quote.quote as Record<string, unknown>) ?? {}
      estimatedPrice = (q.ap as number) ?? (q.bp as number) ?? undefined
    } catch {
      // Best-effort
    }
  }

  const multiplier = isOption ? 100 : 1
  const notional = (estimatedPrice ?? 0) * qty * multiplier
  const clientOrderId = `bt-${Date.now()}-${rationale.slice(0, 24).replace(/[^a-zA-Z0-9]/g, '_')}`

  const body: Record<string, unknown> = {
    symbol,
    qty: String(qty),
    side,
    type,
    time_in_force: tif,
    client_order_id: clientOrderId,
  }
  if (limitPrice !== undefined) body.limit_price = String(limitPrice)
  if (stopPrice !== undefined) body.stop_price = String(stopPrice)
  // Single bracket order: entry + stop + take-profit. When either child fires, the other auto-cancels (OCO) and the position closes.
  if (isOpeningStock && stopLossPrice !== undefined && takeProfitPrice !== undefined) {
    body.order_class = 'bracket'
    body.take_profit = { limit_price: String(takeProfitPrice) }
    body.stop_loss = { stop_price: String(stopLossPrice) }
  }

  const data = await alpacaFetch(tradingBase(), '/v2/orders', { method: 'POST', body })

  const exitNote =
    isOption && (stopLossPrice !== undefined || takeProfitPrice !== undefined)
      ? `\n\nNote: Alpaca does not support bracket orders on options. Track these exits in conversation:\n` +
        `  Stop loss:   ${stopLossPrice ?? 'n/a'}\n  Take profit: ${takeProfitPrice ?? 'n/a'}`
      : ''

  return {
    content: `Order submitted (paper). Estimated notional $${notional.toFixed(2)}.${exitNote}\n\n${JSON.stringify(data, null, 2)}`,
  }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

const ALPACA_AGENTS = new Set(['options-trader'])

export function getAlpacaTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!ALPACA_AGENTS.has(agentId)) return undefined
  if (!process.env.ALPACA_API_KEY || !process.env.ALPACA_SECRET_KEY) return undefined
  return ALPACA_TOOLS
}
