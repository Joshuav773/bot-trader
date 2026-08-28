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
  advanced: '[📄 PAPER — Alpaca advanced (~$111.5k)]',
  mid: '[📄 PAPER — Alpaca mid (~$25.4k)]',
  basic: '[📄 PAPER — Alpaca basic (~$2.75k)]',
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
    name: 'alpaca_get_sector_performance',
    description:
      'Ranks the 11 SPDR sector ETFs (XLK Technology, XLF Financials, XLE Energy, XLV Health Care, XLY Consumer ' +
      'Discretionary, XLP Consumer Staples, XLI Industrials, XLB Materials, XLC Communication Services, XLU Utilities, ' +
      'XLRE Real Estate) by real % price change over a recent lookback window, hottest to coldest. Computed server-side ' +
      'from actual daily OHLCV bars — never estimate or guess which sector is "hot" or "cold" from memory or training ' +
      'data, always call this first. Use the ranking to steer candidate sourcing: prefer call candidates from ' +
      'top-ranked (hot) sectors and put candidates from bottom-ranked (cold) sectors — a soft preference for prioritizing ' +
      'among names that already clear the rest of a screen, not a hard reject on its own.',
    input_schema: {
      type: 'object' as const,
      properties: {
        ...ACCOUNT_PARAM,
        lookback_days: {
          type: 'number',
          description: 'Number of trading days to measure % change over. Default 5 (one trading week). Max 30.',
        },
      },
      required: [],
    },
  },
  {
    name: 'alpaca_place_order',
    description:
      'Open a NEW position (long or short). ONLY call this AFTER the user has explicitly approved the trade. ' +
      'Never call on your own initiative — propose the trade in plain text first and wait for confirmation. ' +
      'To CLOSE an existing position, use alpaca_close_position instead.\n\n' +
      'EVERY entry requires a stop_loss_price and a take_profit_price — regardless of instrument (stock, option) or direction ' +
      '(buy = long, sell = short). The same vocabulary applies to all: "stop loss" is your invalidation, "take profit" is your target. ' +
      'The one exception is type "trailing_stop" (see below), which is its own stop and has no fixed target.\n\n' +
      'STOCKS: the tool submits a single bracket order (entry + stop loss + take profit). When either exit fires, the other auto-cancels (OCO).\n' +
      'OPTIONS (OCC symbol): Alpaca does not support bracket orders on options. The stop_loss_price and take_profit_price are still REQUIRED — ' +
      'they are recorded in the order rationale and tracked in conversation. Manage exits via alpaca_close_position or follow-up orders.\n\n' +
      'TRAILING STOP (stocks only, an ADDITIONAL type alongside bracket — bracket stays the default): set type "trailing_stop" plus exactly ' +
      'one of trail_percent / trail_price. There is no fixed stop_loss_price or take_profit_price — the trail itself is the stop, and it has no ' +
      'target by construction. Dollar risk is still gated: the tool derives an effective stop distance from the trail amount against a live ' +
      'reference price and applies the same tiered risk cap and concurrent-position cap as every other entry. Not available for options.\n\n' +
      'MARKET orders (no limit_price, no stop_price) have no ahead-of-fill price either: the tool fetches a live quote as a pre-fill reference ' +
      'price so the same geometry check, tiered risk cap, and concurrent-position cap still run — the order is rejected outright if no usable ' +
      'reference price can be resolved, rather than placed ungated.',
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
          enum: ['market', 'limit', 'stop', 'stop_limit', 'trailing_stop'],
          description:
            'Order type. Default "market". Prefer "limit" when spread is wide. "trailing_stop" (stocks only) is an ADDITIONAL type ' +
            'alongside the bracket order — it trails a moving stop behind the high-water mark instead of a fixed stop/target pair; ' +
            'set exactly one of trail_percent / trail_price when using it.',
        },
        time_in_force: {
          type: 'string',
          enum: ['day', 'gtc', 'ioc', 'fok'],
          description: 'Order duration. Default "day" for stocks. For options TP limit sells, always use "gtc".',
        },
        limit_price: { type: 'number', description: 'Required for limit / stop_limit orders.' },
        stop_price: { type: 'number', description: 'Required for stop / stop_limit orders.' },
        trail_percent: {
          type: 'number',
          description:
            'For type "trailing_stop" ONLY (stocks only, not options). Trail distance as a percent of price — e.g. 5 means the stop trails ' +
            '5% behind the high-water mark for a long (or low-water mark for a short). Set EXACTLY ONE of trail_percent / trail_price, never both.',
        },
        trail_price: {
          type: 'number',
          description:
            'For type "trailing_stop" ONLY (stocks only, not options). Trail distance as a fixed dollar amount — e.g. 2.50. ' +
            'Set EXACTLY ONE of trail_percent / trail_price, never both.',
        },
        stop_loss_price: {
          type: 'number',
          description:
            'REQUIRED on every entry EXCEPT type "trailing_stop" — a trailing stop IS the stop, so no separate fixed invalidation level ' +
            'is set here. Your invalidation level. ' +
            'For long entries (buy): must be BELOW entry. For short entries (sell): must be ABOVE entry. ' +
            'HARD RULE: dollar risk — |entry − stop| × qty × multiplier — must not exceed the tiered risk cap for the current account equity ' +
            '(25% under $1k, 15% to $5k, 8% to $25k, 3% to $100k, 2% above). Smaller accounts compound aggressively; larger accounts preserve. ' +
            'A concurrent-position cap also applies (3 under $5k, 2 to $100k, 1 above) — higher tiers consolidate; the tool rejects entries that exceed it. ' +
            'For "trailing_stop", this same dollar-risk cap is derived from trail_percent/trail_price against a live reference price instead.',
        },
        take_profit_price: {
          type: 'number',
          description:
            'REQUIRED on every entry EXCEPT type "trailing_stop" — a trailing stop has no fixed target by construction; the trail defines the exit. ' +
            'Your target level. ' +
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
      case 'alpaca_get_sector_performance': {
        const rawLookback = Number(input.lookback_days)
        const lookbackDays = Number.isFinite(rawLookback) ? Math.min(Math.max(Math.trunc(rawLookback), 1), 30) : 5
        const barsBySymbol = await fetchSectorBars(lookbackDays)
        const ranked = rankSectorBars(barsBySymbol)
        return { content: prefix(formatSectorPerformance(ranked, lookbackDays)) }
      }
      case 'alpaca_place_order': {
        const result = await placeOrder(input, account)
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

// ── Sector performance (deterministic — never narrated by the model) ──────
// Mirrors the codebase-wide convention (trade-math.ts, confluence.ts, option-spreads.ts): the
// model reads a server-computed ranking, it never estimates "which sector is hot" itself.

export const SECTOR_ETFS: { symbol: string; sector: string }[] = [
  { symbol: 'XLK', sector: 'Technology' },
  { symbol: 'XLF', sector: 'Financials' },
  { symbol: 'XLE', sector: 'Energy' },
  { symbol: 'XLV', sector: 'Health Care' },
  { symbol: 'XLY', sector: 'Consumer Discretionary' },
  { symbol: 'XLP', sector: 'Consumer Staples' },
  { symbol: 'XLI', sector: 'Industrials' },
  { symbol: 'XLB', sector: 'Materials' },
  { symbol: 'XLC', sector: 'Communication Services' },
  { symbol: 'XLU', sector: 'Utilities' },
  { symbol: 'XLRE', sector: 'Real Estate' },
]

interface SectorBar {
  c: number
}

export interface SectorRank {
  symbol: string
  sector: string
  pctChange: number | null
  barsUsed: number
}

// Pure — takes already-fetched bars, computes % change from the oldest to the newest close per
// symbol, and sorts hottest to coldest. A symbol with fewer than 2 bars (new listing, data gap,
// bad response) gets pctChange: null and sorts to the bottom rather than being guessed at.
export function rankSectorBars(barsBySymbol: Record<string, SectorBar[]>): SectorRank[] {
  const ranked = SECTOR_ETFS.map(({ symbol, sector }): SectorRank => {
    const bars = barsBySymbol[symbol] ?? []
    if (bars.length < 2) return { symbol, sector, pctChange: null, barsUsed: bars.length }
    const first = bars[0].c
    const last = bars[bars.length - 1].c
    if (!(first > 0)) return { symbol, sector, pctChange: null, barsUsed: bars.length }
    return { symbol, sector, pctChange: ((last - first) / first) * 100, barsUsed: bars.length }
  })
  ranked.sort((a, b) => {
    if (a.pctChange === null && b.pctChange === null) return 0
    if (a.pctChange === null) return 1
    if (b.pctChange === null) return -1
    return b.pctChange - a.pctChange
  })
  return ranked
}

export function formatSectorPerformance(ranked: SectorRank[], lookbackDays: number): string {
  const lines = ranked.map((r, i) => {
    const pct = r.pctChange === null ? 'N/A (insufficient bars)' : `${r.pctChange >= 0 ? '+' : ''}${r.pctChange.toFixed(2)}%`
    return `${i + 1}. ${r.symbol.padEnd(5)} ${r.sector.padEnd(24)} ${pct}`
  })
  return (
    `Sector performance (${lookbackDays}-trading-day % change, hottest to coldest):\n${lines.join('\n')}\n\n` +
    `Prefer call candidates from sectors near the top, put candidates from sectors near the bottom.`
  )
}

// Fetches all 11 sector ETFs in ONE batched request (Alpaca's multi-symbol bars endpoint) rather
// than 11 round trips. lookbackDays+1 bars requested so a % change can be computed from the close
// just before the window to the latest close (lookbackDays of actual price movement).
async function fetchSectorBars(lookbackDays: number): Promise<Record<string, SectorBar[]>> {
  const symbols = SECTOR_ETFS.map((s) => s.symbol).join(',')
  const data = (await alpacaFetch(
    DATA_BASE,
    `/v2/stocks/bars?symbols=${encodeURIComponent(symbols)}&timeframe=1Day&limit=${lookbackDays + 1}`,
  )) as { bars?: Record<string, SectorBar[]> }
  return data.bars ?? {}
}

// ── Order placement (with safety check) ────────────────────────────────

const OCC_PATTERN = /^[A-Z]+\d{6}[CP]\d{8}$/

// Best-effort last-quote fetch. Shared by two callers: the trailing-stop risk gate below (needs a
// reference price to turn a trail_percent/trail_price into a stop distance it can size against)
// and the notional readout near the end of placeOrder (cosmetic — a failure there just means the
// estimated-notional line reads $0.00). Returns undefined on any failure; callers decide whether
// that's fatal.
async function fetchReferencePrice(symbol: string, isOption: boolean): Promise<number | undefined> {
  try {
    const quoteEndpoint = isOption
      ? `/v1beta1/options/snapshots/${encodeURIComponent(symbol.slice(0, symbol.search(/\d/)))}`
      : `/v2/stocks/${encodeURIComponent(symbol)}/quotes/latest`
    const quote = (await alpacaFetch(DATA_BASE, quoteEndpoint)) as Record<string, unknown>
    const q = (quote.quote as Record<string, unknown>) ?? {}
    return (q.ap as number) ?? (q.bp as number) ?? undefined
  } catch {
    return undefined
  }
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
  const trailPercent = input.trail_percent !== undefined ? Number(input.trail_percent) : undefined
  const trailPrice = input.trail_price !== undefined ? Number(input.trail_price) : undefined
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
  const isTrailingStop = type === 'trailing_stop'

  // Trailing stop is a stock-only order type on Alpaca, and there's no bracket-style exit concept
  // to fall back to for options anyway (Alpaca doesn't support brackets on options either). Reject
  // up front instead of letting it fail opaquely at the broker.
  if (isTrailingStop && isOption) {
    return {
      content:
        `Trade rejected: type "trailing_stop" is stocks-only. ${symbol} is an option (OCC symbol) — ` +
        `use a bracket entry (the default) or manage exits manually via alpaca_close_position.`,
      is_error: true,
    }
  }
  if (isTrailingStop) {
    const hasTrailPercent = trailPercent !== undefined
    const hasTrailPrice = trailPrice !== undefined
    if (hasTrailPercent === hasTrailPrice) {
      return {
        content:
          `Trade rejected: type "trailing_stop" requires EXACTLY ONE of trail_percent or trail_price ` +
          `(got ${hasTrailPercent && hasTrailPrice ? 'both' : 'neither'}).`,
        is_error: true,
      }
    }
  }

  // Universal risk-management: every entry requires SL + TP, validated for direction, capped at
  // the tiered account risk — EXCEPT type "trailing_stop", which IS its own stop (no separate
  // fixed invalidation level to also require) and has no fixed target by construction (the trail
  // defines the exit). Every other order type is unaffected by this exception.
  if (!isTrailingStop && stopLossPrice === undefined) {
    return { content: 'Trade rejected: stop_loss_price is required on every entry. Define your invalidation before placing.', is_error: true }
  }
  if (!isTrailingStop && takeProfitPrice === undefined) {
    return { content: 'Trade rejected: take_profit_price is required on every entry. Define your target before placing.', is_error: true }
  }

  let entry = limitPrice ?? stopPrice

  // Reference price + stop distance for the risk-cap/concurrency-cap block just below. A
  // limit/stop entry derives both from the caller-supplied entry price and stop_loss_price
  // (distance = |entry - stop_loss_price|). Two order shapes supply neither price up front and
  // used to leave `entry` undefined here, which silently skipped the ENTIRE geometry + risk-cap
  // + concurrency block below:
  //   - "trailing_stop" — no limit_price/stop_price and no stop_loss_price, by design (the trail
  //     itself is the stop). Fixed earlier by deriving a stop distance from the trail amount
  //     against a live reference price.
  //   - a plain "market" order (no limit_price, no stop_price — the default order type) — this
  //     one placed COMPLETELY UNGATED: no dollar-risk cap, no concurrency cap, not even the
  //     direction geometry check on stop_loss_price/take_profit_price, since there was no entry
  //     to check them against. Left unfixed deliberately back when Alpaca was "just the paper
  //     broker" next to a separate live one. That reasoning no longer holds: Alpaca is now the
  //     ONLY paper environment, it is the sole proving ground for the track record that gates
  //     live trading (evaluation.ts's hasPositiveTrackRecord), and auto-execute.ts places market
  //     orders here unattended. Closed the same way Tradier/Robinhood's identical market-order
  //     gap was closed: resolve a live quote as a pre-fill reference price, and if none comes
  //     back, fail closed (reject) rather than place ungated.
  let riskReferencePrice: number | undefined
  let riskStopDistance: number | undefined
  let fetchedReferencePrice: number | undefined
  let isQuoteReference = false

  if (isTrailingStop) {
    fetchedReferencePrice = await fetchReferencePrice(symbol, isOption)
    if (fetchedReferencePrice === undefined) {
      return {
        content:
          `Trade rejected: type "trailing_stop" requires a reference price to gate dollar risk, and the live quote fetch for ${symbol} ` +
          `failed or returned no usable price. Retry, or place a bracket entry with an explicit stop_loss_price instead.`,
        is_error: true,
      }
    }
    riskReferencePrice = fetchedReferencePrice
    if (trailPrice !== undefined) {
      riskStopDistance = trailPrice
    } else if (trailPercent !== undefined) {
      riskStopDistance = riskReferencePrice * (trailPercent / 100)
    }
    // No further `else`: the exactly-one-of check above already guarantees one of the two branches set it.
  } else {
    if (entry === undefined) {
      isQuoteReference = true
      fetchedReferencePrice = await fetchReferencePrice(symbol, isOption)
      if (fetchedReferencePrice === undefined) {
        return {
          content:
            `Trade rejected: this is a market entry with no supplied limit_price/stop_price, and the dollar-risk cap could not be ` +
            `evaluated without a reference price — the live quote fetch for ${symbol} failed or returned no usable price. ` +
            `Retry, or supply a limit_price so the order can be gated on a known price.`,
          is_error: true,
        }
      }
      entry = fetchedReferencePrice
    }

    if (stopLossPrice === undefined || takeProfitPrice === undefined) {
      // Unreachable in practice — the required checks above already rejected a non-trailing entry
      // missing either field — but keeps this block's types honest instead of asserting.
      return { content: 'Trade rejected: stop_loss_price and take_profit_price are required.', is_error: true }
    }
    const referenceLabel = isQuoteReference ? 'reference price (quote-derived, not the guaranteed fill)' : 'entry'
    // Direction-aware geometry: long wants SL < entry < TP, short wants TP < entry < SL.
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
    riskReferencePrice = entry
    riskStopDistance = Math.abs(entry - stopLossPrice)
  }

  if (riskReferencePrice !== undefined && riskStopDistance !== undefined) {
    // Hard rule: tiered dollar-risk cap measured against CURRENT live equity. Refetched on
    // every order placement so the cap reflects the account at the exact moment of execution.
    try {
      const accountData = (await alpacaFetch(tradingBase(), '/v2/account', undefined, account)) as Record<string, unknown>
      const equity = Number(accountData.equity)

      if (Number.isFinite(equity) && equity > 0) {
        const { pct: riskPct, maxConcurrent, tierLabel } = tierForEquity(equity)
        const stopMultiplier = isOption ? 100 : 1
        const dollarRisk = riskStopDistance * qty * stopMultiplier
        const maxRisk = equity * (riskPct / 100)
        if (dollarRisk > maxRisk) {
          return {
            content:
              `Trade rejected: dollar risk on this ${directionLabel} ${isOption ? 'option' : 'stock'} entry is $${dollarRisk.toFixed(2)} ` +
              `(${((dollarRisk / equity) * 100).toFixed(2)}% of $${equity.toFixed(2)} equity), ` +
              `exceeds the ${riskPct}% cap for tier ${tierLabel}. ` +
              `Lower qty or tighten the stop${isTrailingStop ? ' (trail_percent / trail_price)' : ''}. Suggested max qty at this stop = ` +
              `${Math.floor(maxRisk / Math.max(0.01, riskStopDistance * stopMultiplier))}.`,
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

  // Best-effort notional readout. Reuses the quote already fetched above for a trailing-stop's or
  // a market order's risk gate instead of hitting the endpoint a second time.
  let estimatedPrice = limitPrice ?? stopPrice ?? fetchedReferencePrice
  if (estimatedPrice === undefined) {
    estimatedPrice = await fetchReferencePrice(symbol, isOption)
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
  if (isTrailingStop) {
    // Alpaca will not accept a trailing_stop parent with bracket stop_loss/take_profit child legs
    // attached — the trail itself IS the exit, there's nothing to bracket.
    if (trailPrice !== undefined) body.trail_price = String(trailPrice)
    else if (trailPercent !== undefined) body.trail_percent = String(trailPercent)
  } else if (!isOption) {
    // Single bracket order: entry + stop loss + take profit. When either exit fires, the other auto-cancels (OCO).
    // Alpaca supports brackets for both long and short stock entries, so we attach them whenever the symbol is stock.
    // Options don't support brackets on Alpaca — for options we submit the entry only and surface the SL/TP in the response.
    body.order_class = 'bracket'
    body.take_profit = { limit_price: String(takeProfitPrice) }
    body.stop_loss = { stop_price: String(stopLossPrice) }
  }

  const data = await alpacaFetch(tradingBase(), '/v2/orders', { method: 'POST', body }, account)

  const exitNote =
    isTrailingStop
      ? `\n\nTrailing stop: ${trailPrice !== undefined ? `$${trailPrice} trail` : `${trailPercent}% trail`} from reference price ` +
        `$${riskReferencePrice?.toFixed(2) ?? 'n/a'}. No fixed take-profit — the trail defines the exit.`
      : isOption && (stopLossPrice !== undefined || takeProfitPrice !== undefined)
        ? `\n\nNote: Alpaca does not support bracket orders on options. Track these exits in conversation:\n` +
          `  Stop loss:   ${stopLossPrice ?? 'n/a'}\n  Take profit: ${takeProfitPrice ?? 'n/a'}`
        : ''

  return {
    content: `Order submitted (paper). Estimated notional $${notional.toFixed(2)}.${exitNote}\n\n${JSON.stringify(data, null, 2)}`,
  }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

// penny-stock-trader added 2026-08-27 (paper equity execution, mirroring options-trader's dual-
// broker path) -- by explicit owner choice it reuses the SAME 'advanced' paper account
// options-trader already trades on (no dedicated ALPACA_PENNY_* credentials), so paper trades from
// both personas share one account/ledger. The account param defaults to 'advanced' when omitted;
// penny-stock-trader's persona is instructed to never pass account: 'mid'/'basic' -- those remain
// options-trader's dedicated tiers.
const ALPACA_AGENTS = new Set(['options-trader', 'penny-stock-trader'])

export function getAlpacaTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!ALPACA_AGENTS.has(agentId)) return undefined
  if (!process.env.ALPACA_API_KEY || !process.env.ALPACA_SECRET_KEY) return undefined
  return ALPACA_TOOLS
}
