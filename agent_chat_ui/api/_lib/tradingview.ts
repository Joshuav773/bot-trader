import type Anthropic from '@anthropic-ai/sdk'
import { readFileSync, writeFileSync, existsSync, renameSync } from 'fs'
import { resolve } from 'path'
import { tmpdir } from 'os'
import { createClient, type RedisClientType } from 'redis'

// ── TradingView alert webhook store ─────────────────────────────────────
// TradingView's "Webhook URL" alert action is free on any plan and pushes JSON to our
// /api/webhooks/tradingview endpoint the instant a chart-based alert fires (free live
// chart signal feed). We keep a rolling buffer of the most recent alerts so the forex
// persona can pull them as a tool call instead of needing a push channel into the chat.

export interface TradingViewAlert {
  symbol: string
  message: string
  timeframe?: string
  price?: number
  signal?: string
  receivedAt: string
}

const MAX_ALERTS = 200
const useRedis = !!process.env.REDIS_URL
const REDIS_KEY = 'bot-trader:tv-alerts'
const STORAGE_PATH = resolve(tmpdir(), 'bot-trader-tv-alerts.json')

let cachedClient: RedisClientType | null = null

async function redisClient(): Promise<RedisClientType> {
  if (cachedClient && cachedClient.isOpen) return cachedClient
  const client = createClient({
    url: process.env.REDIS_URL,
    socket: {
      tls: process.env.REDIS_URL?.startsWith('rediss://') ? true : undefined,
      reconnectStrategy: (retries) => (retries > 3 ? new Error('Redis reconnect limit reached') : 200),
    },
  }) as RedisClientType
  client.on('error', (err) => console.error('[tv-alerts] redis client error:', err))
  await client.connect()
  cachedClient = client
  return client
}

function readAllFile(): TradingViewAlert[] {
  if (!existsSync(STORAGE_PATH)) return []
  try {
    const raw = readFileSync(STORAGE_PATH, 'utf-8')
    if (!raw.trim()) return []
    return JSON.parse(raw) as TradingViewAlert[]
  } catch (err) {
    const backup = `${STORAGE_PATH}.corrupt.${Date.now()}`
    try {
      renameSync(STORAGE_PATH, backup)
      console.error(`[tv-alerts] Corrupt alert file moved to ${backup}:`, err)
    } catch {
      console.error('[tv-alerts] Corrupt alert file (could not back up):', err)
    }
    return []
  }
}

function writeAllFile(alerts: TradingViewAlert[]): void {
  try {
    const tmpPath = `${STORAGE_PATH}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, JSON.stringify(alerts))
    renameSync(tmpPath, STORAGE_PATH)
  } catch (err) {
    console.error('[tv-alerts] Failed to persist alerts:', err)
  }
}

export async function recordAlert(alert: TradingViewAlert): Promise<void> {
  if (useRedis) {
    const client = await redisClient()
    await client.lPush(REDIS_KEY, JSON.stringify(alert))
    await client.lTrim(REDIS_KEY, 0, MAX_ALERTS - 1)
    return
  }
  const alerts = readAllFile()
  alerts.unshift(alert)
  writeAllFile(alerts.slice(0, MAX_ALERTS))
}

export async function getAlerts(symbol?: string, limit = 20): Promise<TradingViewAlert[]> {
  let alerts: TradingViewAlert[]
  if (useRedis) {
    const client = await redisClient()
    const raw = await client.lRange(REDIS_KEY, 0, MAX_ALERTS - 1)
    alerts = raw
      .map((r) => {
        try {
          return JSON.parse(r) as TradingViewAlert
        } catch {
          return null
        }
      })
      .filter((a): a is TradingViewAlert => a !== null)
  } else {
    alerts = readAllFile()
  }
  if (symbol) {
    const upper = symbol.toUpperCase()
    alerts = alerts.filter((a) => a.symbol?.toUpperCase() === upper)
  }
  return alerts.slice(0, limit)
}

// ── Tool schema ──────────────────────────────────────────────────────────

export const TRADINGVIEW_TOOLS: Anthropic.Tool[] = [
  {
    name: 'tradingview_get_alerts',
    description:
      'Get recent TradingView chart alerts pushed via webhook (live chart-based signals — pattern breaks, ' +
      'indicator crosses, price levels hit, etc., as configured by the user on their TradingView charts). ' +
      'Use this to check for fresh chart-driven triggers that complement your own structure/confluence analysis.',
    input_schema: {
      type: 'object' as const,
      properties: {
        symbol: { type: 'string', description: 'Optional symbol filter, e.g. "EURUSD".' },
        limit: { type: 'number', description: 'Max alerts to return (default 20).' },
      },
      required: [],
    },
  },
]

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeTradingViewTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case 'tradingview_get_alerts': {
        const symbol = input.symbol ? String(input.symbol) : undefined
        const limit = (input.limit as number) ?? 20
        const alerts = await getAlerts(symbol, limit)
        return { content: JSON.stringify(alerts, null, 2) }
      }
      default:
        return { content: `Unknown TradingView tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `TradingView alert store error: ${message}`, is_error: true }
  }
}

// ── Per-agent tool gating ────────────────────────────────────────────────

const TRADINGVIEW_AGENTS = new Set(['forex-trader'])

export function getTradingViewTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!TRADINGVIEW_AGENTS.has(agentId)) return undefined
  return TRADINGVIEW_TOOLS
}
