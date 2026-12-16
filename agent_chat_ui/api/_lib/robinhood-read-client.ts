import { createKvStore, type KvStore } from './kv-store.js'

// ── A READ-ONLY Robinhood MCP client for an account this app must never trade in ──────────────
//
// Built 2026-12-14 for the trade mirror (robinhood-mirror.ts): the bot watches a PARTNER's own
// Robinhood account for option fills so the owner can copy them into the owner's account. That
// partner account is someone else's real money, so the guarantee here is structural rather than a
// policy: this client can only send the JSON-RPC tool names in READ_ONLY_TOOLS. No order, cancel,
// watchlist, or exercise tool name can ever leave this module, whatever a caller passes in.
//
// Why a separate client instead of reusing robinhood.ts: that file's token cache, refresh-token
// store, and mcpCall are module-level singletons for the owner's one trading login. Parameterising
// a 3,000-line real-money file to carry a second login was a bigger risk than keeping a small,
// separate read-only path. The transport facts are the same ones robinhood.ts verified live
// (2026-08-06): Streamable-HTTP MCP needs `Accept: application/json, text/event-stream`, responses
// may be SSE-framed, payloads arrive as `{result: {content: [{type: 'text', text: <json>}]}}`, and
// a tool-level failure is `result.isError: true` with plain text.
//
// REFRESH TOKENS ROTATE ON EVERY USE (observed live 2026-08-06; see robinhood.ts). The rotated token
// must land in durable storage before anything else happens, or the partner's access is lost until
// they repeat the browser consent. So this client refuses to refresh at all without REDIS_URL. A
// /tmp file would not survive a Vercel cold start.

export const MCP_URL = 'https://agent.robinhood.com/mcp/trading'
const TOKEN_URL = 'https://api.robinhood.com/oauth2/token/'
// The same public app-level client id robinhood.ts uses. It identifies Robinhood's agent app, not
// a person, so it is shared. The per-person credential is the refresh token.
const DEFAULT_CLIENT_ID = 'LtLiNmbs9owbYfWgBlC68Z2VujIPuvGoAiSYr8xW'
const TOKEN_EXPIRY_SLACK_MS = 60_000

export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'get_accounts',
  'get_option_orders',
  'get_option_positions',
  'get_option_instruments',
])

export class RobinhoodReadToolError extends Error {}

interface CachedAccessToken {
  accessToken: string
  expiresAt: number
}

interface CachedRefreshToken {
  refreshToken: string
  /**
   * The env-var bootstrap token this rotation chain descends from. When the env var no longer
   * matches it, someone entered a NEW login, and the stored chain is abandoned for the env value.
   * Absent on records written before 2026-12-14's fix; those are treated as matching.
   */
  bootstrap?: string
}

export interface RobinhoodReadClientOptions {
  /** Short label for logs and errors, e.g. 'mirror-source'. */
  label: string
  /** Env var holding the bootstrap refresh token from the partner's one-time browser consent. */
  refreshTokenEnvVar: string
  /** Optional env var overriding the public client id. */
  clientIdEnvVar?: string
  /** Redis key prefix. MUST differ from robinhood.ts's keys, or the two logins overwrite each other. */
  storeKeyPrefix: string
  fetchImpl?: typeof fetch
  /** Injected for tests; production uses createKvStore. */
  tokenStore?: KvStore<CachedAccessToken | null>
  refreshTokenStore?: KvStore<CachedRefreshToken | null>
  /** Injected for tests; production requires REDIS_URL. */
  durableStorageReady?: () => boolean
  now?: () => number
}

export interface RobinhoodReadClient {
  configured(): boolean
  call(toolName: string, args: Record<string, unknown>): Promise<unknown>
}

export function createRobinhoodReadClient(opts: RobinhoodReadClientOptions): RobinhoodReadClient {
  const fetchImpl = opts.fetchImpl ?? fetch
  const now = opts.now ?? Date.now
  const durableStorageReady = opts.durableStorageReady ?? (() => !!process.env.REDIS_URL)
  const tokenStore =
    opts.tokenStore ??
    createKvStore<CachedAccessToken | null>({
      redisKey: `${opts.storeKeyPrefix}:access-token`,
      fileName: `${opts.storeKeyPrefix.replace(/[^a-z0-9-]/gi, '-')}-access-token.json`,
      empty: null,
      logLabel: `${opts.label}-token`,
    })
  const refreshTokenStore =
    opts.refreshTokenStore ??
    createKvStore<CachedRefreshToken | null>({
      redisKey: `${opts.storeKeyPrefix}:refresh-token`,
      fileName: `${opts.storeKeyPrefix.replace(/[^a-z0-9-]/gi, '-')}-refresh-token.json`,
      empty: null,
      logLabel: `${opts.label}-refresh-token`,
    })

  let requestId = 0

  function configured(): boolean {
    return !!process.env[opts.refreshTokenEnvVar]
  }

  async function currentRefreshToken(): Promise<{ token: string; bootstrap: string } | undefined> {
    // The durable store wins once a rotation of the CURRENT login has been persisted: the env var
    // is only that login's bootstrap value, and replaying it after a rotation fails with
    // invalid_grant. But when the env var holds a different value than the chain was started from,
    // the partner has done a fresh browser login (typically because the stored chain died), so
    // the new env value wins. Without that, a dead stored token would block every new login until
    // someone deleted the Redis key by hand.
    const env = process.env[opts.refreshTokenEnvVar] || ''
    const stored = await refreshTokenStore.load()
    if (stored?.refreshToken && (stored.bootstrap === undefined || stored.bootstrap === env)) {
      return { token: stored.refreshToken, bootstrap: stored.bootstrap ?? env }
    }
    return env ? { token: env, bootstrap: env } : undefined
  }

  async function refreshAccessToken(): Promise<string> {
    if (!durableStorageReady()) {
      throw new Error(
        `[${opts.label}] Refusing to refresh the Robinhood token: REDIS_URL is not set. Robinhood rotates the ` +
          'refresh token on every use, and without durable storage the rotated token would be lost at the next ' +
          'cold start, which locks this account out until its owner repeats the browser consent.',
      )
    }
    const current = await currentRefreshToken()
    if (!current) {
      throw new Error(`[${opts.label}] No Robinhood refresh token: set ${opts.refreshTokenEnvVar}.`)
    }
    const form = new URLSearchParams()
    form.set('grant_type', 'refresh_token')
    const refreshToken = current.token
    form.set('refresh_token', refreshToken)
    form.set('client_id', (opts.clientIdEnvVar && process.env[opts.clientIdEnvVar]) || DEFAULT_CLIENT_ID)

    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`[${opts.label}] Robinhood OAuth refresh failed (${res.status}): ${text.slice(0, 300)}`)
    let data: Record<string, unknown>
    try {
      data = JSON.parse(text) as Record<string, unknown>
    } catch {
      throw new Error(`[${opts.label}] Robinhood OAuth refresh returned non-JSON: ${text.slice(0, 200)}`)
    }
    const accessToken = data.access_token
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new Error(`[${opts.label}] Robinhood OAuth refresh response had no access_token.`)
    }

    // Persist the rotated refresh token BEFORE using the new access token, and read it back. If it
    // did not land, the old one is already dead, so fail loudly rather than continue on a token
    // that vanishes at the next cold start.
    const rotated = data.refresh_token
    if (typeof rotated === 'string' && rotated && rotated !== refreshToken) {
      await refreshTokenStore.save({ refreshToken: rotated, bootstrap: current.bootstrap })
      const check = await refreshTokenStore.load()
      if (check?.refreshToken !== rotated) {
        throw new Error(
          `[${opts.label}] FATAL: the Robinhood refresh token rotated but the replacement could not be verified in ` +
            'storage. Its owner must repeat the browser consent to restore access.',
        )
      }
    }

    const expiresInSec = Number(data.expires_in ?? 300)
    const expiresInMs = (Number.isFinite(expiresInSec) ? expiresInSec : 300) * 1000
    await tokenStore.save({ accessToken, expiresAt: now() + Math.max(0, expiresInMs - TOKEN_EXPIRY_SLACK_MS) })
    return accessToken
  }

  async function accessToken(force: boolean): Promise<string> {
    if (!force) {
      const cached = await tokenStore.load()
      if (cached && cached.expiresAt > now()) return cached.accessToken
    }
    return refreshAccessToken()
  }

  async function call(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    if (!READ_ONLY_TOOLS.has(toolName)) {
      // The load-bearing line of this file.
      throw new Error(`[${opts.label}] "${toolName}" is not a read-only tool; this client cannot send it.`)
    }
    const post = (token: string) =>
      fetchImpl(MCP_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++requestId,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        }),
      })

    let res = await post(await accessToken(false))
    if (res.status === 401) res = await post(await accessToken(true))
    const text = await res.text()
    if (!res.ok) throw new Error(`[${opts.label}] Robinhood MCP ${toolName} ${res.status}: ${text.slice(0, 300)}`)

    const envelope = parseSseOrJsonBody(text) as Record<string, unknown> | undefined
    if (!envelope) throw new Error(`[${opts.label}] Robinhood MCP ${toolName} returned an unparseable body.`)
    if (envelope.error) {
      const err = envelope.error as Record<string, unknown>
      throw new RobinhoodReadToolError(`Robinhood MCP ${toolName} error: ${err.message ?? JSON.stringify(err)}`)
    }
    const result = envelope.result as Record<string, unknown> | undefined
    const content = result?.content
    const textBlock = Array.isArray(content)
      ? (content as Array<Record<string, unknown>>).find((c) => c.type === 'text' && typeof c.text === 'string')
      : undefined
    if (result?.isError === true) {
      throw new RobinhoodReadToolError(
        `Robinhood MCP ${toolName} tool error: ${textBlock ? String(textBlock.text) : JSON.stringify(result)}`,
      )
    }
    if (textBlock) {
      try {
        return JSON.parse(textBlock.text as string)
      } catch {
        return textBlock.text
      }
    }
    return result ?? {}
  }

  return { configured, call }
}

export function parseSseOrJsonBody(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // fall through to SSE framing
  }
  const dataLines = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean)
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(dataLines[i])
    } catch {
      // try an earlier frame
    }
  }
  return undefined
}
