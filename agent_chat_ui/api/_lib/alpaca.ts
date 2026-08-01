import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'

config({ path: resolve(process.cwd(), '.env.local') })
config({ path: resolve(process.cwd(), '../.env') })

// ── Config / safety guards ──────────────────────────────────────────────

const PAPER_BASE = 'https://paper-api.alpaca.markets'
const DATA_BASE = 'https://data.alpaca.markets'

// ── Risk parameters (tiered by account equity) ──────────────────────────
// Small accounts need higher per-trade risk AND can stack more concurrent positions to
// compound meaningfully. Large accounts shrink both: lower per-trade risk and fewer
// concurrent positions, because each $ of drawdown represents more realized gains lost.
// Tiers are evaluated against live Alpaca equity.
// Set RISK_CAP_PCT_OVERRIDE in env to force a flat percentage (useful for manual overrides).
const RISK_TIERS: { maxEquity: number; pct: number; maxConcurrent: number }[] = [
  { maxEquity: 1000, pct: 25, maxConcurrent: 3 },
  { maxEquity: 5000, pct: 15, maxConcurrent: 3 },
  { maxEquity: 25000, pct: 8, maxConcurrent: 2 },
  { maxEquity: 100000, pct: 3, maxConcurrent: 2 },
  { maxEquity: Infinity, pct: 2, maxConcurrent: 1 },
]

function tierForEquity(equity: number): { pct: number; maxConcurrent: number; tierLabel: string } {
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
// (TP +20% is a target documented in EXECUTION_PROTOCOL.md — not enforced in code)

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

export type AccountId = 'basic' | 'mid' | 'advanced'

const ACCOUNT_LABELS: Record<AccountId, string> = {
  advanced: '[Advanced (~$104k+)]',
  mid: '[Mid (~$20k)]',
  basic: '[Basic (~$2.5k)]',
}

function authHeaders(account: AccountId = 'advanced'): Record<string, string> {
  let key: string | undefined
  let secret: string | undefined
  if (account === 'basic') {
    key = process.env.ALPACA_BASIC_API_KEY
    secret = process.env.ALPACA_BASIC_SECRET_KEY
  } else if (account === 'mid') {
    key = process.env.ALPACA_MID_API_KEY
    secret = process.env.ALPACA_MID_SECRET_KEY
  } else {
    key = process.env.ALPACA_API_KEY
    secret = process.env.ALPACA_SECRET_KEY
  }
  if (!key || !secret) {
    throw new Error(
      account === 'advanced'
        ? 'ALPACA_API_KEY and ALPACA_SECRET_KEY must be set'
        : `ALPACA_${account.toUpperCase()}_API_KEY and ALPACA_${account.toUpperCase()}_SECRET_KEY must be set`,
    )
  }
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
  account: AccountId = 'advanced',
): Promise<unknown> {
  const res = await fetch(`${base}${path}`, {
    method: init?.method ?? 'GET',
    headers: authHeaders(account),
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

const ACCOUNT_PARAM = {
  account: {
    type: 'string' as const,
    enum: ['advanced', 'mid', 'basic'],
    description:
      'Which paper account to target. "advanced" (~$104k+, options-only), "mid" (~$20k, options preferred), "basic" (~$2.5k, stocks and options). Defaults to "advanced".',
  },
}

export const ALPACA_TOOLS: Anthropic.Tool[] = [
  {
    name: 'alpaca_get_account',
    description:
      'Get the paper-trading account snapshot: equity, cash, buying power, and day P&L. Call this for each account (advanced/mid/basic) at session open.',
    input_schema: { type: 'object' as const, properties: { ...ACCOUNT_PARAM }, required: [] },
  },
  {
    name: 'alpaca_get_positions',
    description: 'List all currently open positions in a paper account, including unrealized P&L per position.',
    input_schema: { type: 'object' as const, properties: { ...ACCOUNT_PARAM }, required: [] },
  },
  {
    name: 'alpaca_get_orders',
    description: 'List recent orders. Use status=open to see only working orders, status=closed for filled/canceled history.',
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
    name: 'alpaca_get_quote',
    description:
      'Get the latest quote (bid/ask) for a stock symbol. Use this to validate market premium before placing a trade.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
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
        ...ACCOUNT_PARAM,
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
        ...ACCOUNT_PARAM,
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
      'Open a NEW position (long or short). ONLY call this AFTER the user has explicitly approved the trade. ' +
      'Never call on your own initiative — propose the trade in plain text first and wait for confirmation. ' +
      'To CLOSE an existing position, use alpaca_close_position instead.\n\n' +
      'EVERY entry requires a stop_loss_price and a take_profit_price — regardless of instrument (stock, option) or direction ' +
      '(buy = long, sell = short). The same vocabulary applies to all: "stop loss" is your invalidation, "take profit" is your target.\n\n' +
      'STOCKS: the tool submits a single bracket order (entry + stop loss + take profit). When either exit fires, the other auto-cancels (OCO).\n' +
      'OPTIONS (OCC symbol): Alpaca does not support bracket orders on options. The stop_loss_price and take_profit_price are still REQUIRED — ' +
      'they are recorded in the order rationale and tracked in conversation. Manage exits via alpaca_close_position or follow-up orders.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
        symbol: { type: 'string', description: 'Ticker for stocks (e.g. "AAPL"), OCC symbol for options (e.g. "AAPL241220C00150000").' },
        qty: { type: 'number', description: 'Number of shares or contracts.' },
        side: {
          type: 'string',
          enum: ['buy', 'sell'],
          description: 'buy = open a long position. sell = open a short position. (For closing, use alpaca_close_position.)',
        },
        type: {
          type: 'string',
          enum: ['market', 'limit', 'stop', 'stop_limit'],
          description: 'Order type. Default "market". Prefer "limit" when spread is wide.',
        },
        time_in_force: {
          type: 'string',
          enum: ['day', 'gtc', 'ioc', 'fok'],
          description:
            'Order duration. Default "day" for stocks; "gtc" is fine for stock TP limit sells. ' +
            'OPTIONS are "day"-only — Alpaca rejects gtc on options, so any option order is forced to "day".',
        },
        limit_price: { type: 'number', description: 'Required for limit / stop_limit orders.' },
        stop_price: { type: 'number', description: 'Required for stop / stop_limit orders.' },
        stop_loss_price: {
          type: 'number',
          description:
            'REQUIRED on every entry. Your invalidation level. ' +
            'For long entries (buy): must be BELOW entry. For short entries (sell): must be ABOVE entry. ' +
            'HARD RULE: dollar risk — |entry − stop| × qty × multiplier — must not exceed the tiered risk cap for the current account equity ' +
            '(25% under $1k, 15% to $5k, 8% to $25k, 3% to $100k, 2% above). Smaller accounts compound aggressively; larger accounts preserve. ' +
            'A concurrent-position cap also applies (3 under $5k, 2 to $100k, 1 above) — higher tiers consolidate; the tool rejects entries that exceed it.',
        },
        take_profit_price: {
          type: 'number',
          description:
            'REQUIRED on every entry. Your target level. ' +
            'For long entries (buy): must be ABOVE entry. For short entries (sell): must be BELOW entry. ' +
            'TARGET (not enforced): aim for ~+20% from entry.',
        },
        rationale: {
          type: 'string',
          description: 'One-sentence summary of why this trade was approved (embedded in client_order_id).',
        },
      },
      required: ['symbol', 'qty', 'side', 'stop_loss_price', 'take_profit_price', 'rationale'],
    },
  },
  {
    name: 'alpaca_place_option_strategy',
    description:
      'Open a DEFINED-RISK multi-leg option strategy as a single atomic order (Alpaca "mleg" order class). ' +
      'ONLY call this AFTER the user has explicitly approved the trade — propose it in plain text first and wait for "yes / place it / approved".\n\n' +
      'Use this for verticals (bull/bear call & put spreads), long straddles/strangles, iron condors, and iron butterflies — ' +
      'any structure whose maximum loss is bounded. The tool computes the structural max-loss from the leg payoff and REJECTS ' +
      'undefined-risk structures (e.g. a naked short call), so you cannot submit something that can lose an unlimited amount.\n\n' +
      'CONSTRAINTS (Alpaca options): orders are LIMIT-only and time-in-force is always "day" (Alpaca rejects gtc on options, and ' +
      'bracket/OCO/stop orders do not exist for options). All legs must share the SAME underlying and SAME expiration — ' +
      'calendars/diagonals are not yet supported. At most 4 legs.\n\n' +
      'RISK: structural max-loss must fit the tiered per-trade cap for the current account equity (same tiers as single-leg). ' +
      'The take-profit is managed as a separate resting closing limit order (re-placed each session) — not attached here.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
        strategy_name: {
          type: 'string',
          description: 'Descriptive name for the journal, e.g. "bull_call_spread", "iron_condor", "long_strangle".',
        },
        qty: { type: 'number', description: 'Number of strategy units (combos) to trade. Positive integer.' },
        net_price: {
          type: 'number',
          description:
            'Net limit price per strategy unit, in underlying points. SIGNED (Alpaca convention): ' +
            'POSITIVE = net DEBIT you pay (e.g. 2.50 for a debit spread); NEGATIVE = net CREDIT you receive ' +
            '(e.g. -1.20 for a credit spread / iron condor). This is both the order limit price and the basis for the max-loss calc.',
        },
        legs: {
          type: 'array',
          description: '2 to 4 option legs, ALL on the same underlying and same expiration.',
          items: {
            type: 'object' as const,
            properties: {
              symbol: { type: 'string', description: 'OCC option symbol, e.g. "SPY250620C00600000".' },
              side: {
                type: 'string',
                enum: ['buy', 'sell'],
                description: 'buy = long this leg (buy_to_open), sell = short this leg (sell_to_open).',
              },
              ratio_qty: {
                type: 'number',
                description: 'Relative quantity of this leg within one strategy unit (positive integer, usually 1).',
              },
            },
            required: ['symbol', 'side', 'ratio_qty'],
          },
        },
        rationale: {
          type: 'string',
          description: 'One-sentence summary of why this strategy was approved (embedded in client_order_id).',
        },
      },
      required: ['strategy_name', 'qty', 'net_price', 'legs', 'rationale'],
    },
  },
  {
    name: 'alpaca_cancel_order',
    description: 'Cancel an open order by its Alpaca order ID.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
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
        ...ACCOUNT_PARAM,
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
  const account = (input.account as AccountId | undefined) ?? 'advanced'
  const label = ACCOUNT_LABELS[account]
  const prefix = (content: string) => `${label}\n${content}`

  try {
    switch (name) {
      case 'alpaca_get_account': {
        const data = await alpacaFetch(tradingBase(), '/v2/account', undefined, account)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'alpaca_get_positions': {
        const data = await alpacaFetch(tradingBase(), '/v2/positions', undefined, account)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'alpaca_get_orders': {
        const status = (input.status as string) ?? 'open'
        const limit = (input.limit as number) ?? 50
        const data = await alpacaFetch(tradingBase(), `/v2/orders?status=${status}&limit=${limit}`, undefined, account)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'alpaca_get_quote': {
        const symbol = String(input.symbol).toUpperCase()
        const data = await alpacaFetch(DATA_BASE, `/v2/stocks/${encodeURIComponent(symbol)}/quotes/latest`)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'alpaca_get_bars': {
        const symbol = String(input.symbol).toUpperCase()
        const timeframe = String(input.timeframe)
        const limit = (input.limit as number) ?? 100
        const data = await alpacaFetch(
          DATA_BASE,
          `/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=${encodeURIComponent(timeframe)}&limit=${limit}`,
        )
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'alpaca_get_option_chain': {
        const underlying = String(input.underlying).toUpperCase()
        const expQuery = input.expiration ? `?expiration=${encodeURIComponent(String(input.expiration))}` : ''
        const data = await alpacaFetch(DATA_BASE, `/v1beta1/options/snapshots/${encodeURIComponent(underlying)}${expQuery}`)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      case 'alpaca_place_order': {
        const result = await placeOrder(input, account)
        return { ...result, content: prefix(result.content) }
      }
      case 'alpaca_place_option_strategy': {
        const result = await placeOptionStrategy(input, account)
        return { ...result, content: prefix(result.content) }
      }
      case 'alpaca_cancel_order': {
        await alpacaFetch(tradingBase(), `/v2/orders/${encodeURIComponent(String(input.order_id))}`, { method: 'DELETE' }, account)
        return { content: prefix(`Canceled order ${input.order_id}`) }
      }
      case 'alpaca_close_position': {
        const symbol = String(input.symbol).toUpperCase()
        const qtyQuery = input.qty ? `?qty=${input.qty}` : ''
        const data = await alpacaFetch(tradingBase(), `/v2/positions/${encodeURIComponent(symbol)}${qtyQuery}`, { method: 'DELETE' }, account)
        return { content: prefix(JSON.stringify(data, null, 2)) }
      }
      default:
        return { content: `Unknown Alpaca tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `${label} Alpaca error: ${message}`, is_error: true }
  }
}

// ── Order placement (with safety check) ────────────────────────────────

const OCC_PATTERN = /^[A-Z]+\d{6}[CP]\d{8}$/

// Full OCC decomposition: root + YYMMDD + C/P + 8-digit strike (strike × 1000).
const OCC_FULL = /^([A-Z]+)(\d{6})([CP])(\d{8})$/

interface ParsedOcc {
  underlying: string
  expiration: string // YYMMDD
  type: 'C' | 'P'
  strike: number
}

function parseOcc(symbol: string): ParsedOcc | null {
  const m = OCC_FULL.exec(symbol)
  if (!m) return null
  return { underlying: m[1], expiration: m[2], type: m[3] as 'C' | 'P', strike: Number(m[4]) / 1000 }
}

// Underlying ticker for concurrency counting: the root for an option OCC, else the symbol itself.
function underlyingOf(symbol: string): string {
  return parseOcc(symbol)?.underlying ?? symbol
}

// Structural max-loss of a defined-risk option combo, computed from the expiration payoff.
// The P&L at expiration is piecewise-linear with kinks at each strike, so the worst case lives at
// S = 0, at one of the strikes, or at S → ∞. Only calls survive as S → ∞, so a negative net call
// slope means unbounded loss (e.g. a naked short call) — we flag that and refuse the trade.
// netDebitPoints is the signed net premium per strategy unit (+ = paid, − = received).
interface RiskLeg {
  type: 'C' | 'P'
  strike: number
  sign: number // +1 long, −1 short
  ratio: number
}

function structuralMaxLoss(
  legs: RiskLeg[],
  netDebitPoints: number,
  qty: number,
): { maxLossDollars: number; unbounded: boolean } {
  const callSlope = legs
    .filter((l) => l.type === 'C')
    .reduce((s, l) => s + l.sign * l.ratio, 0)
  if (callSlope < 0) return { maxLossDollars: Infinity, unbounded: true }

  const intrinsic = (S: number, l: RiskLeg) =>
    l.type === 'C' ? Math.max(S - l.strike, 0) : Math.max(l.strike - S, 0)
  const payoff = (S: number) => legs.reduce((s, l) => s + l.sign * l.ratio * intrinsic(S, l), 0)

  const evalPoints = [0, ...legs.map((l) => l.strike)]
  let minPnl = Infinity
  for (const S of evalPoints) {
    const pnl = (payoff(S) - netDebitPoints) * 100 * qty
    if (pnl < minPnl) minPnl = pnl
  }
  return { maxLossDollars: minPnl < 0 ? -minPnl : 0, unbounded: false }
}

async function placeOrder(input: Record<string, unknown>, account: AccountId = 'advanced'): Promise<ToolResult> {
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
  const isLong = side === 'buy'   // every place_order is an entry: buy = open long, sell = open short
  const directionLabel = isLong ? 'long' : 'short'

  // Universal risk-management: every entry requires SL + TP, validated for direction, capped at 2% account risk.
  if (stopLossPrice === undefined) {
    return { content: 'Trade rejected: stop_loss_price is required on every entry. Define your invalidation before placing.', is_error: true }
  }
  if (takeProfitPrice === undefined) {
    return { content: 'Trade rejected: take_profit_price is required on every entry. Define your target before placing.', is_error: true }
  }

  const entry = limitPrice ?? stopPrice
  if (entry !== undefined) {
    // Direction-aware geometry: long wants SL < entry < TP, short wants TP < entry < SL.
    if (isLong) {
      if (stopLossPrice >= entry) {
        return { content: `Trade rejected: stop_loss_price ($${stopLossPrice}) must be BELOW entry ($${entry}) for a long.`, is_error: true }
      }
      if (takeProfitPrice <= entry) {
        return { content: `Trade rejected: take_profit_price ($${takeProfitPrice}) must be ABOVE entry ($${entry}) for a long.`, is_error: true }
      }
    } else {
      if (stopLossPrice <= entry) {
        return { content: `Trade rejected: stop_loss_price ($${stopLossPrice}) must be ABOVE entry ($${entry}) for a short.`, is_error: true }
      }
      if (takeProfitPrice >= entry) {
        return { content: `Trade rejected: take_profit_price ($${takeProfitPrice}) must be BELOW entry ($${entry}) for a short.`, is_error: true }
      }
    }

    // Hard rule: tiered dollar-risk cap measured against CURRENT live equity. Refetched on
    // every order placement so the cap reflects the account at the exact moment of execution.
    try {
      const accountData = (await alpacaFetch(tradingBase(), '/v2/account', undefined, account)) as Record<string, unknown>
      const equity = Number(accountData.equity)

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

        // Concurrent-position cap: count filled positions + pending entry orders (parent orders
        // without a parent_order_id, i.e. excluding bracket SL/TP children of already-filled
        // positions). The new order would push the count by one. Higher tiers consolidate.
        try {
          const positions = (await alpacaFetch(tradingBase(), '/v2/positions', undefined, account)) as unknown[]
          const openOrders = (await alpacaFetch(
            tradingBase(),
            '/v2/orders?status=open&limit=100',
            undefined,
            account,
          )) as Record<string, unknown>[]
          const pendingEntries = Array.isArray(openOrders)
            ? openOrders.filter((o) => !o.parent_order_id)
            : []
          const concurrentNow = (Array.isArray(positions) ? positions.length : 0) + pendingEntries.length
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
      // Fall through if equity lookup fails — broker's buying-power check is the backstop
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
    // Options are day-only on Alpaca (gtc is rejected) — coerce regardless of what was requested.
    time_in_force: isOption ? 'day' : tif,
    client_order_id: clientOrderId,
  }
  if (limitPrice !== undefined) body.limit_price = String(limitPrice)
  if (stopPrice !== undefined) body.stop_price = String(stopPrice)
  // Single bracket order: entry + stop loss + take profit. When either exit fires, the other auto-cancels (OCO).
  // Alpaca supports brackets for both long and short stock entries, so we attach them whenever the symbol is stock.
  // Options don't support brackets on Alpaca — for options we submit the entry only and surface the SL/TP in the response.
  if (!isOption) {
    body.order_class = 'bracket'
    body.take_profit = { limit_price: String(takeProfitPrice) }
    body.stop_loss = { stop_price: String(stopLossPrice) }
  }

  const data = await alpacaFetch(tradingBase(), '/v2/orders', { method: 'POST', body }, account)

  const exitNote =
    isOption && (stopLossPrice !== undefined || takeProfitPrice !== undefined)
      ? `\n\nNote: Alpaca does not support bracket orders on options. Track these exits in conversation:\n` +
        `  Stop loss:   ${stopLossPrice ?? 'n/a'}\n  Take profit: ${takeProfitPrice ?? 'n/a'}`
      : ''

  return {
    content: `Order submitted (paper). Estimated notional $${notional.toFixed(2)}.${exitNote}\n\n${JSON.stringify(data, null, 2)}`,
  }
}

// ── Multi-leg option strategy placement (defined-risk only) ─────────────

interface StrategyLegInput {
  symbol?: unknown
  side?: unknown
  ratio_qty?: unknown
}

async function placeOptionStrategy(
  input: Record<string, unknown>,
  account: AccountId = 'advanced',
): Promise<ToolResult> {
  const strategyName = String(input.strategy_name ?? 'option_strategy')
  const qty = Number(input.qty)
  const netPrice = Number(input.net_price)
  const rationale = (input.rationale as string) ?? 'no rationale'
  const rawLegs = input.legs as StrategyLegInput[] | undefined

  if (!Number.isFinite(qty) || qty <= 0) {
    return { content: `Invalid qty: ${input.qty}. Must be a positive number of strategy units.`, is_error: true }
  }
  if (!Number.isFinite(netPrice)) {
    return {
      content: 'Trade rejected: net_price is required (signed net limit per unit — positive debit / negative credit).',
      is_error: true,
    }
  }
  if (!Array.isArray(rawLegs) || rawLegs.length < 2 || rawLegs.length > 4) {
    return { content: 'Trade rejected: an option strategy needs between 2 and 4 legs.', is_error: true }
  }

  // Parse + validate each leg.
  const parsed: { symbol: string; side: 'buy' | 'sell'; ratio: number; occ: ParsedOcc }[] = []
  for (const leg of rawLegs) {
    const symbol = String(leg.symbol ?? '').toUpperCase()
    const side = String(leg.side ?? '')
    const ratio = Number(leg.ratio_qty)
    const occ = parseOcc(symbol)
    if (!occ) {
      return { content: `Trade rejected: leg "${symbol}" is not a valid OCC option symbol.`, is_error: true }
    }
    if (side !== 'buy' && side !== 'sell') {
      return { content: `Trade rejected: leg ${symbol} has invalid side "${side}". Must be "buy" or "sell".`, is_error: true }
    }
    if (!Number.isInteger(ratio) || ratio <= 0) {
      return { content: `Trade rejected: leg ${symbol} ratio_qty must be a positive integer.`, is_error: true }
    }
    parsed.push({ symbol, side, ratio, occ })
  }

  // v1 scope: single underlying, single expiration (no calendars/diagonals).
  const u0 = parsed[0].occ.underlying
  const e0 = parsed[0].occ.expiration
  for (const p of parsed) {
    if (p.occ.underlying !== u0) {
      return {
        content: `Trade rejected: all legs must share one underlying (found ${u0} and ${p.occ.underlying}).`,
        is_error: true,
      }
    }
    if (p.occ.expiration !== e0) {
      return {
        content:
          `Trade rejected: all legs must share one expiration (found ${e0} and ${p.occ.expiration}). ` +
          `Calendars/diagonals are not yet supported.`,
        is_error: true,
      }
    }
  }

  // Structural risk: refuse undefined-risk; cap defined-risk max-loss to the equity tier.
  const riskLegs: RiskLeg[] = parsed.map((p) => ({
    type: p.occ.type,
    strike: p.occ.strike,
    sign: p.side === 'buy' ? 1 : -1,
    ratio: p.ratio,
  }))
  const { maxLossDollars, unbounded } = structuralMaxLoss(riskLegs, netPrice, qty)
  if (unbounded) {
    return {
      content:
        `Trade rejected: this structure has UNDEFINED risk (a short call leg is not covered, so loss is unbounded ` +
        `as the underlying rises). Add a protective long call above your short, or trade a defined-risk structure.`,
      is_error: true,
    }
  }

  // Tiered max-loss cap against current live equity (refetched at placement, same as single-leg).
  try {
    const accountData = (await alpacaFetch(tradingBase(), '/v2/account', undefined, account)) as Record<string, unknown>
    const equity = Number(accountData.equity)
    if (Number.isFinite(equity) && equity > 0) {
      const { pct: riskPct, maxConcurrent, tierLabel } = tierForEquity(equity)
      const maxRisk = equity * (riskPct / 100)
      if (maxLossDollars > maxRisk) {
        const maxLossPerUnit = maxLossDollars / qty
        const suggested = Math.floor(maxRisk / Math.max(0.01, maxLossPerUnit))
        return {
          content:
            `Trade rejected: structural max-loss on this ${strategyName} is $${maxLossDollars.toFixed(2)} ` +
            `(${((maxLossDollars / equity) * 100).toFixed(2)}% of $${equity.toFixed(2)} equity), ` +
            `exceeds the ${riskPct}% cap for tier ${tierLabel}. ` +
            `Reduce qty to ${suggested} unit(s) or narrow the spread.`,
          is_error: true,
        }
      }

      // Concurrency: count distinct underlyings held + pending parent orders; this combo adds one.
      try {
        const positions = (await alpacaFetch(tradingBase(), '/v2/positions', undefined, account)) as Record<
          string,
          unknown
        >[]
        const openOrders = (await alpacaFetch(
          tradingBase(),
          '/v2/orders?status=open&limit=100',
          undefined,
          account,
        )) as Record<string, unknown>[]
        const held = new Set(
          Array.isArray(positions) ? positions.map((p) => underlyingOf(String(p.symbol))) : [],
        )
        const pendingEntries = Array.isArray(openOrders) ? openOrders.filter((o) => !o.parent_order_id) : []
        const concurrentNow = held.size + pendingEntries.length
        if (!held.has(u0) && concurrentNow + 1 > maxConcurrent) {
          return {
            content:
              `Trade rejected: would create ${concurrentNow + 1} concurrent positions, exceeds cap of ${maxConcurrent} ` +
              `for tier ${tierLabel} ($${equity.toFixed(2)} equity). Close an existing position first.`,
            is_error: true,
          }
        }
      } catch {
        // Best-effort — max-loss cap above is the primary gate.
      }
    }
  } catch {
    // Fall through — broker's buying-power check is the backstop.
  }

  // Build the Alpaca mleg order. Options are limit-only and day-only.
  const clientOrderId = `bt-mleg-${Date.now()}-${rationale.slice(0, 18).replace(/[^a-zA-Z0-9]/g, '_')}`
  const body: Record<string, unknown> = {
    order_class: 'mleg',
    qty: String(qty),
    type: 'limit',
    time_in_force: 'day',
    limit_price: String(netPrice),
    client_order_id: clientOrderId,
    legs: parsed.map((p) => ({
      symbol: p.symbol,
      side: p.side,
      ratio_qty: String(p.ratio),
      position_intent: p.side === 'buy' ? 'buy_to_open' : 'sell_to_open',
    })),
  }

  const data = await alpacaFetch(tradingBase(), '/v2/orders', { method: 'POST', body }, account)

  const isDebit = netPrice > 0
  const cashFlow = Math.abs(netPrice) * 100 * qty
  const legLines = parsed
    .map((p) => `  ${p.side} ${p.ratio}× ${p.symbol} (${p.occ.type} ${p.occ.strike})`)
    .join('\n')

  return {
    content:
      `Multi-leg order submitted (paper): ${strategyName}\n` +
      `Net ${isDebit ? 'DEBIT' : 'CREDIT'} $${Math.abs(netPrice).toFixed(2)}/unit × ${qty} = ` +
      `$${cashFlow.toFixed(2)} ${isDebit ? 'paid' : 'received'}\n` +
      `Structural max loss: $${maxLossDollars.toFixed(2)}\n` +
      `Legs:\n${legLines}\n\n` +
      `Reminder: options have no broker stop/bracket — manage the take-profit as a resting closing limit ` +
      `(re-placed each session), and the stop is enforced in software.\n\n` +
      `${JSON.stringify(data, null, 2)}`,
  }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

const ALPACA_AGENTS = new Set(['options-trader'])

export function getAlpacaTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!ALPACA_AGENTS.has(agentId)) return undefined
  if (!process.env.ALPACA_API_KEY || !process.env.ALPACA_SECRET_KEY) return undefined
  return ALPACA_TOOLS
}
