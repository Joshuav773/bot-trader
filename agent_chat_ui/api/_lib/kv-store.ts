import { readFileSync, writeFileSync, existsSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import { createClient, type RedisClientType } from 'redis'

export interface KvStore<T> {
  load(): Promise<T>
  save(value: T): Promise<void>
}

// Generic Redis-or-file JSON store: Redis when REDIS_URL is set (durable, shared across Lambda
// instances), otherwise an atomically-written /tmp file (write to *.tmp, rename — survives
// in-process across requests for `vercel dev`, lost on Vercel cold starts). This is the same
// pattern already hand-duplicated in sessions.ts, oanda.ts's PriceAlert store, and
// tradingview.ts — extracted here rather than copied a fourth time. Those three are left as-is;
// this only backs new stores.
export function createKvStore<T>(opts: {
  redisKey: string
  fileName: string
  empty: T
  logLabel: string
}): KvStore<T> {
  const { redisKey, fileName, empty, logLabel } = opts
  const filePath = resolve(tmpdir(), fileName)
  const useRedis = !!process.env.REDIS_URL

  let cachedClient: RedisClientType | null = null

  async function redisClient(): Promise<RedisClientType> {
    if (cachedClient && cachedClient.isOpen) return cachedClient
    const client = createClient({
      url: process.env.REDIS_URL,
      socket: {
        tls: process.env.REDIS_URL?.startsWith('rediss://') ? true : undefined,
        reconnectStrategy: (retries) => (retries > 3 ? new Error('Redis reconnect limit') : 200),
      },
    }) as RedisClientType
    client.on('error', (err) => console.error(`[${logLabel}] redis error:`, err))
    await client.connect()
    cachedClient = client
    return client
  }

  function readFile(): T {
    if (!existsSync(filePath)) return empty
    try {
      const raw = readFileSync(filePath, 'utf-8')
      return raw.trim() ? (JSON.parse(raw) as T) : empty
    } catch (err) {
      const backup = `${filePath}.corrupt.${Date.now()}`
      try {
        renameSync(filePath, backup)
      } catch {
        /* ignore */
      }
      console.error(`[${logLabel}] corrupt file backed up:`, err)
      return empty
    }
  }

  function writeFile(value: T): void {
    try {
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmp, JSON.stringify(value))
      renameSync(tmp, filePath)
    } catch (err) {
      console.error(`[${logLabel}] failed to save:`, err)
    }
  }

  return {
    async load(): Promise<T> {
      if (useRedis) {
        const client = await redisClient()
        const raw = await client.get(redisKey)
        // RedisClientType's bare (ungenerified) form widens GET's reply type to `string | {}` --
        // a real Redis GET can only ever return a string or null, so this is a type-checker
        // artifact, not a runtime possibility. Narrow explicitly rather than casting past it.
        if (!raw || typeof raw !== 'string') return empty
        try {
          return JSON.parse(raw) as T
        } catch {
          return empty
        }
      }
      return readFile()
    },
    async save(value: T): Promise<void> {
      if (useRedis) {
        const client = await redisClient()
        await client.set(redisKey, JSON.stringify(value))
        return
      }
      writeFile(value)
    },
  }
}
