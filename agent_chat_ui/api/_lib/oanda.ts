import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'
import { readFileSync, writeFileSync, existsSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { createClient, type RedisClientType } from 'redis'
import { localTimestampLabel, userTimeZone } from './clock.js'
import { pips } from './trade-math.js'
// computeUnits is pure sizing math (auto-execute.ts). Checked for a circular import before adding
// this: auto-execute.ts only imports `Direction` from trade-math.ts (which imports nothing) --
// oanda.ts -> auto-execute.ts is a new edge, not a cycle, so (unlike the recommendations.js /
// evaluation.js dynamic imports elsewhere in this file, which exist specifically because THOSE
// really are circular) a normal static import is safe here.
import { computeUnits } from './auto-execute.js'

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

export function tradingEnv(): 'practice' | 'live' {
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

// ── Internal Price Alert System ──────────────────────────────────────────
// OANDA has no native push alerts. We store watch-levels here after every scan.
// fetch_live_price checks them on every call and surfaces any that price has
// crossed — so the agent notifies "your zone was hit, look for the candle now"
// without the user needing to set manual TradingView alerts.

export interface PriceAlert {
  id: string
  pair: string
  price: number
  direction: 'drops_to' | 'rises_to'
  label: string
  setAt: string
}

const ALERTS_REDIS_KEY = 'bot-trader:price-alerts'
const ALERTS_FILE_PATH = resolve(tmpdir(), 'bot-trader-price-alerts.json')
const useAlertRedis = !!process.env.REDIS_URL

let _alertRedisClient: RedisClientType | null = null

async function alertRedisClient(): Promise<RedisClientType> {
  if (_alertRedisClient && _alertRedisClient.isOpen) return _alertRedisClient
  const client = createClient({
    url: process.env.REDIS_URL,
    socket: {
      tls: process.env.REDIS_URL?.startsWith('rediss://') ? true : undefined,
      reconnectStrategy: (retries) => (retries > 3 ? new Error('Redis reconnect limit') : 200),
    },
  }) as RedisClientType
  client.on('error', (err) => console.error('[price-alerts] redis error:', err))
  await client.connect()
  _alertRedisClient = client
  return client
}

function readAlertsFile(): PriceAlert[] {
  if (!existsSync(ALERTS_FILE_PATH)) return []
  try {
    const raw = readFileSync(ALERTS_FILE_PATH, 'utf-8')
    return raw.trim() ? (JSON.parse(raw) as PriceAlert[]) : []
  } catch (err) {
    const backup = `${ALERTS_FILE_PATH}.corrupt.${Date.now()}`
    try { renameSync(ALERTS_FILE_PATH, backup) } catch { /* ignore */ }
    console.error('[price-alerts] corrupt file backed up:', err)
    return []
  }
}

function writeAlertsFile(alerts: PriceAlert[]): void {
  try {
    const tmp = `${ALERTS_FILE_PATH}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(alerts))
    renameSync(tmp, ALERTS_FILE_PATH)
  } catch (err) {
    console.error('[price-alerts] failed to save:', err)
  }
}

async function loadAlerts(): Promise<PriceAlert[]> {
  if (useAlertRedis) {
    const client = await alertRedisClient()
    const raw = await client.get(ALERTS_REDIS_KEY)
    // RedisClientType's bare (ungenerified) form widens GET's reply type to `string | {}` --
    // a real Redis GET can only ever return a string or null, so this is a type-checker
    // artifact, not a runtime possibility. Narrow explicitly rather than casting past it.
    if (!raw || typeof raw !== 'string') return []
    try { return JSON.parse(raw) as PriceAlert[] } catch { return [] }
  }
  return readAlertsFile()
}

async function saveAlerts(alerts: PriceAlert[]): Promise<void> {
  if (useAlertRedis) {
    const client = await alertRedisClient()
    await client.set(ALERTS_REDIS_KEY, JSON.stringify(alerts))
    return
  }
  writeAlertsFile(alerts)
}

function newAlertId(): string {
  return `alert_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
}

async function checkAlerts(pair: string, bidPrice: number): Promise<PriceAlert[]> {
  const all = await loadAlerts()
  const upper = pair.toUpperCase()
  const triggered: PriceAlert[] = []
  const remaining: PriceAlert[] = []
  for (const a of all) {
    if (a.pair.toUpperCase() !== upper) { remaining.push(a); continue }
    const hit =
      (a.direction === 'drops_to' && bidPrice <= a.price) ||
      (a.direction === 'rises_to' && bidPrice >= a.price)
    if (hit) triggered.push(a)
    else remaining.push(a)
  }
  if (triggered.length > 0) await saveAlerts(remaining)
  return triggered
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
      'structure, fib, and confluence-zone analysis across any timeframe in the confluence framework.',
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

export const OANDA_ALERT_TOOLS: Anthropic.Tool[] = [
  {
    name: 'set_price_alert',
    description:
      'Store a price watch-level that auto-fires the next time fetch_live_price sees price cross it. ' +
      'Call this after EVERY scan where you identify a confluence zone — for long/buy setups use ' +
      '"drops_to" at the TOP of the demand zone (price needs to fall into it); for short/sell setups ' +
      'use "rises_to" at the BOTTOM of the supply zone (price needs to rise into it). ' +
      'The alert auto-removes itself once triggered and appears prominently in fetch_live_price output. ' +
      'This replaces manual TradingView alert setup — the user does not need to touch anything.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pair: { type: 'string', description: 'OANDA instrument code, e.g. "EUR_USD".' },
        price: { type: 'number', description: 'The exact price level to watch.' },
        direction: {
          type: 'string',
          enum: ['drops_to', 'rises_to'],
          description:
            '"drops_to" = alert when bid falls to or below this price (buy/demand zone setup). ' +
            '"rises_to" = alert when ask rises to or above this price (sell/supply zone setup).',
        },
        label: {
          type: 'string',
          description: 'Short human-readable description shown when the alert fires, e.g. "EUR/USD H4 Demand Zone top — long watch at 1.0850".',
        },
      },
      required: ['pair', 'price', 'direction', 'label'],
    },
  },
  {
    name: 'get_price_alerts',
    description: 'List all currently active (untriggered) price alerts. Use to review what levels are set and avoid duplicates before a new scan.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pair: { type: 'string', description: 'Optional — filter to only this pair\'s alerts.' },
      },
      required: [],
    },
  },
  {
    name: 'clear_price_alerts',
    description: 'Remove price alerts. Pass a pair to clear only that pair, or omit to clear all active alerts.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pair: { type: 'string', description: 'Optional — only clear alerts for this pair. Omit to clear all.' },
      },
      required: [],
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
        'as robinhood_get_account on the options side.',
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
      name: 'oanda_calculate_position_size',
      description:
        `Calculate a risk-based position size for a proposed FX entry against the ${envLabel} account's ` +
        'current balance. READ-ONLY -- places nothing, requires no confirmation. TRADE_OUTPUT_FORMAT.md:83 ' +
        'mandates risking no more than 1-2% of account balance per trade, and TRADE_JOURNAL.md:26 says ' +
        '"size by RISK, not lots" -- call this instead of hand-computing units. Returns the suggested ' +
        'units (signed: positive = long, negative = short), the implied home-currency risk amount, the ' +
        'account balance/currency, and the stop distance in pips. Returns is_error on any data gap ' +
        '(never fabricates a number) -- pair with oanda_get_account_summary if you need the raw balance too.',
      input_schema: {
        type: 'object' as const,
        properties: {
          instrument: { type: 'string', description: 'OANDA instrument code, e.g. "EUR_USD".' },
          entry: { type: 'number', description: 'Proposed entry price.' },
          stop: { type: 'number', description: 'Proposed stop-loss price.' },
          risk_pct: {
            type: 'number',
            description: 'Percent of account balance to risk (default 1). TRADE_OUTPUT_FORMAT.md:83 caps this range at 1-2%.',
          },
        },
        required: ['instrument', 'entry', 'stop'],
      },
    },
    {
      name: 'oanda_place_order',
      description:
        `Open a NEW FX position on the ${envLabel} OANDA account — ONLY after the user explicitly approved the ` +
        'proposed trade (to close a trade, use oanda_close_trade). Every entry requires stop_loss_price + ' +
        'take_profit_price (attached on fill) AND a recommendation_id whose validate_setup gate PASSed; unlogged or ' +
        'already-closed setups are refused.',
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
          recommendation_id: {
            type: 'string',
            description:
              'REQUIRED. The id from the log_recommendation call whose validate_setup gate PASSed for this exact setup, e.g. rec_1234567890_ab3de.',
          },
        },
        required: ['instrument', 'units', 'stop_loss_price', 'take_profit_price', 'rationale', 'recommendation_id'],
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

// ── Candle fetch (direct, for validate-setup.ts) ────────────────────────
// Parses OANDA's raw v3 candle response (mid = average of bid/ask OHLC) into a clean shape.
// Exported for direct use by validate-setup.ts's rejection-candle and distribution-guard
// checks — those need real parsed numbers to run code-side checks, not a tool_use round trip.
// Always uses the LIVE market-data credentials, same as every other price/candle read in this
// file, regardless of which account order placement targets.

export interface Candle {
  time: string
  complete: boolean
  volume: number
  open: number
  high: number
  low: number
  close: number
}

interface RawOandaCandle {
  time: string
  complete: boolean
  volume: number
  bid?: { o: string; h: string; l: string; c: string }
  ask?: { o: string; h: string; l: string; c: string }
}

function mid(a: string | undefined, b: string | undefined): number {
  const an = a !== undefined ? Number(a) : undefined
  const bn = b !== undefined ? Number(b) : undefined
  if (an !== undefined && bn !== undefined) return (an + bn) / 2
  return an ?? bn ?? NaN
}

export async function fetchCandles(
  instrument: string,
  granularity: string,
  opts?: { count?: number; from?: string; to?: string },
): Promise<Candle[]> {
  const token = process.env.OANDA_API_KEY
  if (!token) throw new Error('OANDA_API_KEY must be set')

  const params = new URLSearchParams({ granularity: granularity.toUpperCase(), price: 'BA' })
  if (opts?.from) params.set('from', opts.from)
  if (opts?.to) params.set('to', opts.to)
  // OANDA rejects count+from+to together (over-specified range), but count IS valid alongside a
  // single from OR to bound (e.g. "count candles ending at `to`") — only drop count when both
  // from and to are given. Previously dropped count whenever either was set, which silently
  // capped paginated fetches (scripts/backtest-multiyear.mts) to OANDA's ~500-candle default.
  if (opts?.count !== undefined && !(opts?.from && opts?.to)) params.set('count', String(opts.count))

  const data = (await oandaFetch(
    LIVE_BASE,
    `/v3/instruments/${encodeURIComponent(instrument.toUpperCase())}/candles?${params.toString()}`,
    token,
  )) as { candles?: RawOandaCandle[] }

  return (data.candles ?? []).map((c) => ({
    time: c.time,
    complete: c.complete,
    volume: c.volume,
    open: mid(c.bid?.o, c.ask?.o),
    high: mid(c.bid?.h, c.ask?.h),
    low: mid(c.bid?.l, c.ask?.l),
    close: mid(c.bid?.c, c.ask?.c),
  }))
}

// Exported for direct use by validate-setup.ts's spread readout (best-effort, not a gating check).
export async function fetchPrice(instrument: string): Promise<{ bid: number; ask: number }> {
  const token = process.env.OANDA_API_KEY
  const accountId = process.env.OANDA_ACCOUNT_ID
  if (!token || !accountId) throw new Error('OANDA_API_KEY and OANDA_ACCOUNT_ID must be set')
  const data = (await oandaFetch(
    LIVE_BASE,
    `/v3/accounts/${encodeURIComponent(accountId)}/pricing?instruments=${encodeURIComponent(instrument.toUpperCase())}`,
    token,
  )) as { prices?: Array<{ bids?: Array<{ price: string }>; asks?: Array<{ price: string }> }> }
  const p = data.prices?.[0]
  const bid = parseFloat(p?.bids?.[0]?.price ?? 'NaN')
  const ask = parseFloat(p?.asks?.[0]?.price ?? 'NaN')
  return { bid, ask }
}

// ── Compact candle rendering ────────────────────────────────────────────
// Raw OANDA candle JSON pretty-printed runs ~345 chars per candle (bid+ask nested objects,
// 2-space indent); the same candle as one whitespace-separated line of mid prices is ~55 chars.
// Measured on a real 100-candle H4 payload: 34.5K chars -> 5.5K chars (-84%), and a bundled
// fetch_live_price (3 granularities) drops from ~27K tokens to ~4K. Token cost was the single
// biggest per-request driver for the forex agent, and structure/confluence analysis only ever
// used the mid values anyway.

interface RawMidCandle {
  time: string
  complete: boolean
  volume: number
  mid?: { o: string; h: string; l: string; c: string }
}

function renderCandleLines(granularity: string, raw: unknown): string {
  const candles = ((raw as { candles?: RawMidCandle[] }).candles ?? []).filter((c) => c.mid)
  if (candles.length === 0) return `${granularity}: no candles returned`
  const lines = candles.map((c) => {
    const m = c.mid!
    // User-zone wall clock, not the raw UTC ISO — candle timestamps are the single biggest
    // time input the model reads, and it narrates whatever zone its inputs are in. The
    // explicit zone suffix keeps each label unambiguous and round-trippable
    // (see clock.parseLabeledTime).
    return `${localTimestampLabel(c.time)} ${m.o} ${m.h} ${m.l} ${m.c} ${c.volume}${c.complete ? '' : ' *'}`
  })
  return `${granularity} candles (${candles.length}, oldest→newest, columns: timeLocal open high low close volume, times in the user's zone ${userTimeZone()}, * = still forming):\n${lines.join('\n')}`
}

function candleUrlFor(instrument: string, granularity: string, count: number): string {
  return `/v3/instruments/${encodeURIComponent(instrument)}/candles?count=${count}&granularity=${encodeURIComponent(granularity)}&price=M`
}

// ── fetch_live_price ────────────────────────────────────────────────────
// Bundles pricing + H4/H1/M15 candles in one call. Always uses the LIVE OANDA_API_KEY/OANDA_ACCOUNT_ID
// on the live host — market data always comes from the real account regardless of which account
// (practice/live) order placement targets. Returns a compact text rendering, not raw JSON.

async function fetchLivePrice(pair: string): Promise<string> {
  const token = process.env.OANDA_API_KEY
  const accountId = process.env.OANDA_ACCOUNT_ID
  if (!token || !accountId) throw new Error('OANDA_API_KEY and OANDA_ACCOUNT_ID must be set')

  const instrument = pair.toUpperCase()
  const base = LIVE_BASE

  const [pricing, h4, h1, m15] = await Promise.all([
    oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/pricing?instruments=${encodeURIComponent(instrument)}`, token),
    oandaFetch(base, candleUrlFor(instrument, 'H4', 100), token),
    oandaFetch(base, candleUrlFor(instrument, 'H1', 100), token),
    oandaFetch(base, candleUrlFor(instrument, 'M15', 100), token),
  ])

  const priceObj = pricing as {
    prices?: Array<{ time?: string; bids?: Array<{ price: string }>; asks?: Array<{ price: string }> }>
  }
  const p = priceObj.prices?.[0]
  const bid = parseFloat(p?.bids?.[0]?.price ?? 'NaN')
  const ask = parseFloat(p?.asks?.[0]?.price ?? 'NaN')
  const priceLine = Number.isFinite(bid)
    ? `${instrument}  bid ${bid}  ask ${ask}  @ ${p?.time?.slice(0, 19) ?? 'n/a'}Z`
    : `${instrument}  live pricing unavailable`

  const sections = [priceLine]

  // Check if any stored price alerts have been triggered by the current bid
  try {
    if (Number.isFinite(bid) && bid > 0) {
      const triggered = await checkAlerts(instrument, bid)
      if (triggered.length > 0) {
        const alertLines = triggered.map(
          (a) => `- "${a.label}" (${a.direction} ${a.price}, set ${a.setAt}) — current bid ${bid}`,
        )
        sections.push(
          `⚠️ ALERTS_TRIGGERED — price has entered your watch zone(s):\n${alertLines.join('\n')}\n` +
            'Switch to the 1-hour chart and wait for an H1 candle to fully close as a rejection signal before entering.',
        )
      }
    }
  } catch {
    // alert check is best-effort — don't let it break price fetch
  }

  sections.push(renderCandleLines('H4', h4), renderCandleLines('H1', h1), renderCandleLines('M15', m15))
  return sections.join('\n\n')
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
        const data = (await oandaFetch(
          LIVE_BASE,
          `/v3/accounts/${encodeURIComponent(accountId)}/pricing?instruments=${encodeURIComponent(instruments)}`,
          token,
        )) as { prices?: Array<{ instrument?: string; time?: string; bids?: Array<{ price: string }>; asks?: Array<{ price: string }> }> }
        const lines = (data.prices ?? []).map(
          (p) => `${p.instrument}  bid ${p.bids?.[0]?.price ?? 'n/a'}  ask ${p.asks?.[0]?.price ?? 'n/a'}  @ ${p.time?.slice(0, 19) ?? 'n/a'}Z`,
        )
        return { content: lines.join('\n') || 'No pricing returned.' }
      }
      case 'oanda_get_candles': {
        const token = process.env.OANDA_API_KEY
        if (!token) throw new Error('OANDA_API_KEY must be set')
        const instrument = String(input.instrument).toUpperCase()
        const granularity = String(input.granularity).toUpperCase()
        const count = (input.count as number) ?? 100
        const data = await oandaFetch(LIVE_BASE, candleUrlFor(instrument, granularity, count), token)
        return { content: `${instrument}\n${renderCandleLines(granularity, data)}` }
      }
      case 'fetch_live_price': {
        return { content: await fetchLivePrice(String(input.pair)) }
      }
      case 'oanda_get_account_summary': {
        const { base, token, accountId } = tradingCreds()
        const data = await oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/summary`, token)
        return { content: JSON.stringify(data) }
      }
      case 'oanda_get_open_trades': {
        const { base, token, accountId } = tradingCreds()
        const data = await oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/openTrades`, token)
        return { content: JSON.stringify(data) }
      }
      case 'oanda_get_trade_history': {
        const { base, token, accountId } = tradingCreds()
        const count = (input.count as number) ?? 50
        const data = await oandaFetch(
          base,
          `/v3/accounts/${encodeURIComponent(accountId)}/trades?state=CLOSED&count=${count}`,
          token,
        )
        return { content: JSON.stringify(data) }
      }
      case 'oanda_calculate_position_size': {
        return await calculatePositionSize(input)
      }
      case 'set_price_alert': {
        const alerts = await loadAlerts()
        const newAlert: PriceAlert = {
          id: newAlertId(),
          pair: String(input.pair).toUpperCase(),
          price: Number(input.price),
          direction: input.direction as 'drops_to' | 'rises_to',
          label: String(input.label),
          setAt: new Date().toISOString(),
        }
        alerts.push(newAlert)
        await saveAlerts(alerts)
        const dirText = newAlert.direction === 'drops_to' ? 'drops to or below' : 'rises to or above'
        return { content: `✅ Alert set: "${newAlert.label}" — fires when ${newAlert.pair} ${dirText} ${newAlert.price} (id: ${newAlert.id})` }
      }
      case 'get_price_alerts': {
        const alerts = await loadAlerts()
        const filtered = input.pair
          ? alerts.filter((a) => a.pair.toUpperCase() === String(input.pair).toUpperCase())
          : alerts
        if (filtered.length === 0) return { content: 'No active price alerts.' }
        return { content: JSON.stringify(filtered) }
      }
      case 'clear_price_alerts': {
        const alerts = await loadAlerts()
        if (input.pair) {
          const pairUpper = String(input.pair).toUpperCase()
          const remaining = alerts.filter((a) => a.pair.toUpperCase() !== pairUpper)
          await saveAlerts(remaining)
          return { content: `Cleared ${alerts.length - remaining.length} alert(s) for ${pairUpper}.` }
        }
        await saveAlerts([])
        return { content: `Cleared all ${alerts.length} price alert(s).` }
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

  // Gate: refuse to place unless a logged recommendation exists, passed validate_setup, and
  // hasn't already closed/expired/invalidated. Dynamic import avoids a static circular
  // dependency (recommendations.ts -> validate-setup.ts -> oanda.ts).
  const recommendationId = input.recommendation_id !== undefined ? String(input.recommendation_id) : ''
  if (!recommendationId) {
    return { content: 'Trade rejected: recommendation_id is required — log and validate this setup with log_recommendation first.', is_error: true }
  }
  const { getRecommendation } = await import('./recommendations.js')
  const recommendation = await getRecommendation(recommendationId)
  if (!recommendation) {
    return { content: `Trade rejected: no recommendation found with id ${recommendationId}.`, is_error: true }
  }
  if (recommendation.codeVerdict !== 'PASS') {
    return {
      content: `Trade rejected: recommendation ${recommendationId} does not have a PASS verdict from validate_setup (codeVerdict: "${recommendation.codeVerdict}").`,
      is_error: true,
    }
  }
  if (recommendation.status !== 'triggered' && recommendation.status !== 'watching') {
    return {
      content: `Trade rejected: recommendation ${recommendationId} has status "${recommendation.status}" — must be "triggered" or "watching" to place an order against it.`,
      is_error: true,
    }
  }

  // Live-money gate: refuse until the forward-tested track record has enough closed
  // recommendations AND shows positive expectancy. Practice-account orders are never gated by
  // this — it exists specifically to keep live entries from outrunning the evidence that the
  // strategy actually works. Dynamic import for the same reason as the recommendation lookup
  // above (avoids a static circular dependency through evaluation.ts -> recommendations.ts).
  if (tradingEnv() === 'live') {
    const { hasPositiveTrackRecord, MIN_TRACK_RECORD } = await import('./evaluation.js')
    const { ok, report } = await hasPositiveTrackRecord()
    if (!ok) {
      return {
        content:
          `Trade rejected: live trading requires >= ${MIN_TRACK_RECORD} closed recommendations with positive ` +
          `expectancy. Current track record: ${report.count} closed, expectancy ${report.expectancyR}R. ` +
          `Build more forward-test history on the practice account before going live.`,
        is_error: true,
      }
    }
  }

  const isLong = units > 0

  // Direction-aware stop/target geometry needs a reference price to check against. A LIMIT order
  // supplies one (`price`); a MARKET order (the default `type` here, and the one auto-execute.ts
  // and most manual placements use) does not -- `entry` used to stay undefined in that case, which
  // silently skipped this ENTIRE geometry check: a stop on the wrong side of the market passed
  // straight through to stopLossOnFill/takeProfitOnFill on a real, funded position whenever
  // OANDA_TRADING_ENV=live. This is the THIRD instance of this exact pattern in this codebase --
  // the now-removed tradier.ts had it, and alpaca.ts had the identical gap, closed the same way on
  // 2026-08-11: resolve a live quote as a gating stand-in for the entry price, and reject outright
  // if none resolves rather than place ungated. Found in a 2026-08-11 audit.
  let entry = price
  let isQuoteReference = false
  if (entry === undefined) {
    isQuoteReference = true
    try {
      const { bid, ask } = await fetchPrice(instrument)
      const quoted = isLong ? ask : bid
      if (Number.isFinite(quoted)) entry = quoted
    } catch {
      // fall through -- entry stays undefined, rejected just below
    }
    if (entry === undefined) {
      return {
        content:
          `Trade rejected: this is a market entry with no supplied price, and the stop/target direction ` +
          `check could not be evaluated without a reference price -- the live quote fetch for ${instrument} ` +
          `failed or returned no usable price. Retry, or place a LIMIT order with an explicit price so the ` +
          `order can be gated on a known price.`,
        is_error: true,
      }
    }
  }

  const referenceLabel = isQuoteReference ? 'reference price (quote-derived, not the guaranteed fill)' : 'entry'
  if (isLong) {
    if (stopLossPrice >= entry) {
      return { content: `Trade rejected: stop_loss_price (${stopLossPrice}) must be BELOW ${referenceLabel} (${entry}) for a long.`, is_error: true }
    }
    if (takeProfitPrice <= entry) {
      return { content: `Trade rejected: take_profit_price (${takeProfitPrice}) must be ABOVE ${referenceLabel} (${entry}) for a long.`, is_error: true }
    }
  } else {
    if (stopLossPrice <= entry) {
      return { content: `Trade rejected: stop_loss_price (${stopLossPrice}) must be ABOVE ${referenceLabel} (${entry}) for a short.`, is_error: true }
    }
    if (takeProfitPrice >= entry) {
      return { content: `Trade rejected: take_profit_price (${takeProfitPrice}) must be BELOW ${referenceLabel} (${entry}) for a short.`, is_error: true }
    }
  }

  // ── Manual-order risk cap (TRADE_OUTPUT_FORMAT.md:83, TRADE_JOURNAL.md:26) ───────────────────
  // Both docs mandate risk-based sizing ("no more than 1-2% of account balance", "size by RISK,
  // not lots") but nothing enforced it before this -- a human calling oanda_place_order could type
  // any units number and it went straight to the broker. computeUnits/fetchSizingInputs already
  // existed for the auto paper-executor (auto-execute.ts, 2026-07-25); this reuses the identical
  // math for the one order-placement path a human still drives directly.
  //
  // Fail-safe direction matters, and it is the OPPOSITE of the recommendation/track-record gates
  // above: if sizing inputs (account balance, quote->home conversion factor) or a reference price
  // can't be fetched -- OANDA hiccup, missing homeConversions entry -- this check is SKIPPED, not
  // failed closed. It exists only to catch an oversized order on an otherwise-valid setup; it must
  // never become a second, unrelated way for a transient API error to block a legitimate trade (the
  // gates above fail closed deliberately, because an unproven setup/strategy SHOULD be blocked --
  // an API blip has no such justification).
  try {
    const sizing = await fetchSizingInputs(instrument)
    if (!('error' in sizing)) {
      // `entry` is guaranteed resolved by this point -- either the real LIMIT order price, or the
      // same quote-derived reference price the geometry check above already fetched for a MARKET
      // order (the function would have rejected and returned before here otherwise). This used to
      // independently re-fetch its own reference price for a MARKET order; now it reuses the one
      // already resolved, so a single order placement issues one live quote fetch, not two.
      const entryRef = entry
      if (Number.isFinite(entryRef)) {
        const stopDistance = Math.abs(entryRef - stopLossPrice)
        if (stopDistance > 0) {
          const impliedRiskHome = Math.abs(units) * stopDistance * sizing.quoteAccountLoss
          const riskPct = (impliedRiskHome / sizing.balance) * 100
          const capPct = maxManualRiskPct()
          if (riskPct > capPct) {
            const suggested = computeUnits(sizing.balance, capPct / 100, entryRef, stopLossPrice, sizing.quoteAccountLoss, defaultMaxUnits())
            const stopPips = Math.abs(pips(instrument, entryRef, stopLossPrice))
            return {
              content:
                `Trade rejected: implied risk is ${riskPct.toFixed(2)}% of account balance, above the ${capPct}% ` +
                `cap (MAX_MANUAL_RISK_PCT; TRADE_OUTPUT_FORMAT.md:83 mandates 1-2%). ${Math.abs(units)} units at a ` +
                `${stopPips} pip stop risks ${impliedRiskHome.toFixed(2)} ${sizing.homeCurrency} against a ` +
                `${sizing.balance.toFixed(2)} ${sizing.homeCurrency} balance. Suggested units at ${capPct}%: ` +
                `${suggested === 0 ? 'none -- stop is too wide for any size at this risk cap' : Math.abs(suggested)}. ` +
                'Resubmit with reduced units, or call oanda_calculate_position_size for a precise number.',
              is_error: true,
            }
          }
        }
      }
    }
  } catch {
    // Network/API failure fetching sizing inputs or a reference price -- skip the check per the
    // fail-safe comment above, do not block the order.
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
  return { content: `Order submitted (${label}). ${JSON.stringify(data)}` }
}

// ── Position-sizing inputs (for the auto paper-executor AND manual sizing) ────────────────────
//
// Risk-based sizing needs the account balance AND the value of the instrument's QUOTE currency in
// the account's home currency (so a stop-distance loss can be converted to a home-currency risk
// amount — trivial for USD-quoted pairs, essential for JPY/CHF/CAD crosses). OANDA's pricing
// endpoint returns this authoritatively via `homeConversions` (with includeHomeConversions=true) —
// one `{currency, accountGain, accountLoss, positionValue}` entry per currency involved. We use the
// QUOTE currency's `accountLoss` (the conservative, loss-side factor) since sizing is about the
// stop-out loss. Verified against the live practice API 2026-07-25 (the deprecated per-price
// `quoteHomeConversionFactors` is no longer returned). Targets the ACTIVE trading account
// (tradingCreds — practice by default) so the numbers match the account the order will hit. Returns
// `{error}` on any gap rather than guessing — a mis-sized order is worse than a skipped one.
export interface SizingInputs {
  balance: number
  homeCurrency: string
  quoteAccountLoss: number
}
export async function fetchSizingInputs(instrument: string): Promise<SizingInputs | { error: string }> {
  const inst = instrument.toUpperCase()
  const quote = inst.split('_')[1]
  if (!quote) return { error: `cannot parse quote currency from ${inst}` }
  try {
    const { base, token, accountId } = tradingCreds()
    const summary = (await oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/summary`, token)) as {
      account?: { balance?: string; currency?: string }
    }
    const balance = Number(summary?.account?.balance)
    const homeCurrency = String(summary?.account?.currency ?? '')
    if (!Number.isFinite(balance) || balance <= 0) return { error: 'could not read a positive account balance' }
    const pricing = (await oandaFetch(
      base,
      `/v3/accounts/${encodeURIComponent(accountId)}/pricing?instruments=${encodeURIComponent(inst)}&includeHomeConversions=true`,
      token,
    )) as { homeConversions?: Array<{ currency?: string; accountLoss?: string }> }
    const factor = Number(pricing?.homeConversions?.find((h) => h.currency === quote)?.accountLoss)
    if (!Number.isFinite(factor) || factor <= 0) {
      return { error: `no homeConversions accountLoss factor for quote currency ${quote}` }
    }
    return { balance, homeCurrency, quoteAccountLoss: factor }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

// Shared by both consumers of the sizing math below: the read-only oanda_calculate_position_size
// tool and placeOrder's safety cap.

const DEFAULT_MAX_MANUAL_RISK_PCT = 2

// TRADE_OUTPUT_FORMAT.md:83 caps manual risk at 1-2% of account balance -- 2 is the upper bound of
// that range, not the target (oanda_calculate_position_size defaults risk_pct to 1, the lower
// bound). Overridable via MAX_MANUAL_RISK_PCT. Parsed defensively: Number(garbage) is NaN, and
// `NaN > capPct` is always false, so an unguarded env var would silently let every order through
// uncapped instead of falling back -- the opposite of what a safety cap should do on bad input.
function maxManualRiskPct(): number {
  const raw = Number(process.env.MAX_MANUAL_RISK_PCT)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_MANUAL_RISK_PCT
}

const DEFAULT_MAX_SIZING_UNITS = 100000

// Ceiling for suggested units (the calculator tool's output and placeOrder's rejection-message
// suggestion) -- same env var and default as the auto paper-executor (auto-execute.ts, wired via
// scheduled-scan.ts's realAutoExecDeps), so a human sizing a manual trade sees a number consistent
// with what the automated path would produce for the same instrument.
function defaultMaxUnits(): number {
  const raw = Number(process.env.AUTO_PAPER_MAX_UNITS)
  return Number.isFinite(raw) && raw >= 1 ? raw : DEFAULT_MAX_SIZING_UNITS
}

// ── oanda_calculate_position_size ──────────────────────────────────────────
// Read-only sizing calculator -- the gap this closes: TRADE_OUTPUT_FORMAT.md:83 ("risk no more
// than 1-2% of account balance") and TRADE_JOURNAL.md:26 ("size by RISK, not lots") were pure
// prose with nothing in code computing that number, so a human placing a manual trade had to do
// the arithmetic by hand (or skip it). Reuses fetchSizingInputs + computeUnits verbatim -- same
// math the auto paper-executor already trusts for real order sizing, not a second implementation.
async function calculatePositionSize(input: Record<string, unknown>): Promise<ToolResult> {
  const instrument = String(input.instrument).toUpperCase()
  const entry = Number(input.entry)
  const stop = Number(input.stop)
  const riskPct = input.risk_pct !== undefined ? Number(input.risk_pct) : 1

  if (!Number.isFinite(entry) || !Number.isFinite(stop)) {
    return { content: `Invalid entry/stop: entry=${input.entry}, stop=${input.stop}. Both must be numbers.`, is_error: true }
  }
  if (entry === stop) {
    return { content: 'Invalid entry/stop: entry and stop cannot be equal (zero stop distance).', is_error: true }
  }
  if (!Number.isFinite(riskPct) || riskPct <= 0) {
    return { content: `Invalid risk_pct: ${input.risk_pct}. Must be a positive number.`, is_error: true }
  }

  const sizing = await fetchSizingInputs(instrument)
  if ('error' in sizing) {
    // Never guess or fabricate a number -- an unsized trade is a prompt to size manually, a
    // wrongly-sized one is a real account risk.
    return { content: `Could not calculate position size: ${sizing.error}`, is_error: true }
  }

  const units = computeUnits(sizing.balance, riskPct / 100, entry, stop, sizing.quoteAccountLoss, defaultMaxUnits())
  const stopDistancePips = Math.abs(pips(instrument, entry, stop))

  if (units === 0) {
    return {
      content:
        `Cannot size this trade: a ${riskPct}% risk budget on a ${sizing.balance.toFixed(2)} ${sizing.homeCurrency} ` +
        `balance cannot cover even 1 unit at a ${stopDistancePips} pip stop.`,
      is_error: true,
    }
  }

  const impliedRiskHome = Math.abs(units) * Math.abs(entry - stop) * sizing.quoteAccountLoss

  return {
    content: JSON.stringify({
      instrument,
      direction: units > 0 ? 'LONG' : 'SHORT',
      suggestedUnits: units,
      riskPct,
      impliedRiskHome: Math.round(impliedRiskHome * 100) / 100,
      homeCurrency: sizing.homeCurrency,
      accountBalance: sizing.balance,
      stopDistancePips,
      tradingEnv: tradingEnv(),
    }),
  }
}

// Instruments with an OPEN trade on the active account — the auto-executor uses this to enforce
// one-position-per-pair (never stack a second entry on a pair the 30-min scan keeps re-detecting).
export async function fetchOpenTradeInstruments(): Promise<Set<string>> {
  const { base, token, accountId } = tradingCreds()
  const data = (await oandaFetch(base, `/v3/accounts/${encodeURIComponent(accountId)}/openTrades`, token)) as {
    trades?: Array<{ instrument?: string }>
  }
  return new Set((data?.trades ?? []).map((t) => String(t.instrument ?? '').toUpperCase()).filter(Boolean))
}

// Programmatic order placement for the auto-executor — reuses placeOrder's full guardrail stack
// (recommendation-PASS requirement, live-money track-record gate, geometry checks). Exported so
// auto-execute.ts can call it without going through the string-based tool router.
export async function placeOrderProgrammatic(input: Record<string, unknown>): Promise<ToolResult> {
  return placeOrder(input)
}

// ── Per-agent tool gating ────────────────────────────────────────────────

const OANDA_AGENTS = new Set(['forex-trader'])

export function getOandaTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!OANDA_AGENTS.has(agentId)) return undefined
  if (!process.env.OANDA_API_KEY || !process.env.OANDA_ACCOUNT_ID) return undefined
  return hasTradingCreds()
    ? [...OANDA_DATA_TOOLS, ...OANDA_TRADING_TOOLS(), ...OANDA_ALERT_TOOLS]
    : [...OANDA_DATA_TOOLS, ...OANDA_ALERT_TOOLS]
}
