import type Anthropic from '@anthropic-ai/sdk'
import type { ReplyUsage, TokenUsage } from './usage.js'
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'fs'
import { dirname, resolve } from 'path'
import { tmpdir } from 'os'
import { createClient, type RedisClientType } from 'redis'

export interface DisplayMessage {
  id: string
  role: 'user' | 'assistant'
  type?: 'thinking'
  text: string
  // Number of images the user attached. Only the count is kept for display history: the image
  // data itself lives in `messages` (the API-facing history), which is trimmed to the last few
  // turns, so a reloaded conversation shows "N images attached" rather than the pictures.
  imageCount?: number
  /** Tokens and estimated cost of the turn that produced this reply (assistant text messages). */
  usage?: ReplyUsage
  createdAt: string
}

export interface Session {
  id: string
  agentId: string
  messages: Anthropic.MessageParam[]
  displayMessages: DisplayMessage[]
  status: 'idle' | 'streaming' | 'error'
  title: string | null
  /** Running token total for the whole conversation, across every turn. */
  usage?: TokenUsage
  createdAt: string
  updatedAt: string
}

// ── Storage backend selection ──────────────────────────────────────────
//
// If REDIS_URL is set we use Redis (durable, shared across Lambda instances).
// Otherwise we fall back to an atomic-write JSON file in /tmp — fine for local dev,
// loses data on Vercel cold starts and isn't shared between Lambda instances.
const useRedis = !!process.env.REDIS_URL
const REDIS_HASH = 'bot-trader:sessions'
const STORAGE_PATH = resolve(tmpdir(), 'bot-trader-sessions.json')

// ── Redis client (cached across warm invocations) ──────────────────────

// Cache the client globally so warm Lambda invocations reuse the same TCP connection.
// Cold starts pay the connection cost once; everything after is hot.
let cachedClient: RedisClientType | null = null

async function redisClient(): Promise<RedisClientType> {
  if (cachedClient && cachedClient.isOpen) return cachedClient
  const client = createClient({
    url: process.env.REDIS_URL,
    socket: {
      // Production Redis providers usually require TLS. Detect from rediss:// scheme.
      tls: process.env.REDIS_URL?.startsWith('rediss://') ? true : undefined,
      // Cap reconnect attempts so a misconfigured URL doesn't hang the function.
      reconnectStrategy: (retries) => (retries > 3 ? new Error('Redis reconnect limit reached') : 200),
    },
  }) as RedisClientType
  client.on('error', (err) => console.error('[redis] client error:', err))
  await client.connect()
  cachedClient = client
  return client
}

async function redisCreate(session: Session): Promise<void> {
  const client = await redisClient()
  await client.hSet(REDIS_HASH, session.id, JSON.stringify(session))
}

async function redisGet(id: string): Promise<Session | undefined> {
  const client = await redisClient()
  const raw = await client.hGet(REDIS_HASH, id)
  if (typeof raw !== 'string') return undefined
  try {
    return JSON.parse(raw) as Session
  } catch {
    return undefined
  }
}

async function redisList(): Promise<Session[]> {
  const client = await redisClient()
  const all = await client.hGetAll(REDIS_HASH)
  const sessions: Session[] = []
  for (const raw of Object.values(all)) {
    try {
      sessions.push(JSON.parse(raw) as Session)
    } catch {
      // Skip a single corrupt record instead of failing the whole list
    }
  }
  return sessions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

async function redisSave(session: Session): Promise<void> {
  const client = await redisClient()
  await client.hSet(REDIS_HASH, session.id, JSON.stringify(session))
}

async function redisUpdate(
  id: string,
  patch: Partial<Pick<Session, 'status' | 'title' | 'updatedAt'>>,
): Promise<void> {
  const existing = await redisGet(id)
  if (!existing) return
  Object.assign(existing, patch)
  await redisSave(existing)
}

async function redisDelete(id: string): Promise<boolean> {
  const client = await redisClient()
  const removed = await client.hDel(REDIS_HASH, id)
  return removed > 0
}

// ── File-backed implementation (atomic writes, defensive reads) ─────────

function readAllFile(): Map<string, Session> {
  if (!existsSync(STORAGE_PATH)) return new Map()
  let raw: string
  try {
    raw = readFileSync(STORAGE_PATH, 'utf-8')
  } catch {
    return new Map()
  }
  if (!raw.trim()) return new Map()
  try {
    const entries = JSON.parse(raw) as [string, Session][]
    return new Map(entries)
  } catch (err) {
    // Corrupt file (likely a partial concurrent write from before atomic writes were in
    // place). Move it aside so we don't silently overwrite it on the next save — the
    // backup preserves whatever can be recovered. Subsequent operations start fresh.
    const backup = `${STORAGE_PATH}.corrupt.${Date.now()}`
    try {
      renameSync(STORAGE_PATH, backup)
      console.error(`[sessions] Corrupt session file moved to ${backup}:`, err)
    } catch {
      console.error('[sessions] Corrupt session file (could not back up):', err)
    }
    return new Map()
  }
}

function writeAllFile(sessions: Map<string, Session>): void {
  try {
    const dir = dirname(STORAGE_PATH)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    // Atomic write: write to a unique temp file then rename. POSIX rename is atomic
    // within the same filesystem, so readers either see the old file or the new one,
    // never a half-written one.
    const tmpPath = `${STORAGE_PATH}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, JSON.stringify(Array.from(sessions.entries())))
    renameSync(tmpPath, STORAGE_PATH)
  } catch (err) {
    console.error('[sessions] Failed to persist sessions:', err)
  }
}

// ── Public API (always async — Redis is async, file path stays async for parity) ─────

export async function createSession(agentId: string): Promise<Session> {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const session: Session = {
    id,
    agentId,
    messages: [],
    displayMessages: [],
    status: 'idle',
    title: null,
    createdAt: now,
    updatedAt: now,
  }
  if (useRedis) {
    await redisCreate(session)
  } else {
    const sessions = readAllFile()
    sessions.set(id, session)
    writeAllFile(sessions)
  }
  return session
}

export async function getSession(id: string): Promise<Session | undefined> {
  if (useRedis) return redisGet(id)
  return readAllFile().get(id)
}

export async function listSessions(): Promise<Session[]> {
  if (useRedis) return redisList()
  return Array.from(readAllFile().values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )
}

export async function saveSession(session: Session): Promise<void> {
  if (useRedis) {
    await redisSave(session)
    return
  }
  const sessions = readAllFile()
  sessions.set(session.id, session)
  writeAllFile(sessions)
}

export async function updateSession(
  id: string,
  patch: Partial<Pick<Session, 'status' | 'title' | 'updatedAt'>>,
): Promise<void> {
  if (useRedis) {
    await redisUpdate(id, patch)
    return
  }
  const sessions = readAllFile()
  const s = sessions.get(id)
  if (s) {
    Object.assign(s, patch)
    writeAllFile(sessions)
  }
}

export async function deleteSession(id: string): Promise<boolean> {
  if (useRedis) return redisDelete(id)
  const sessions = readAllFile()
  const existed = sessions.delete(id)
  if (existed) writeAllFile(sessions)
  return existed
}
