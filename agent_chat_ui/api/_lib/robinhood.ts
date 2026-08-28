import type Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'
import { randomUUID } from 'node:crypto'
import {
  issueTicket,
  verifyConfirmation,
  consumeTicket,
  renderTicket,
  liveStorageReady,
  normalizeConfirmWord,
  TICKET_TTL_MS,
  type OrderParams,
  type VerifyFailureReason,
} from './live-confirm.js'
import { createKvStore } from './kv-store.js'
import { evaluateSpread, type SpreadLegInput } from './option-spreads.js'
// Reuses alpaca.ts's sector universe/ranking/formatting so both brokers' sector tools agree on the
// 11-ETF list and produce identically-shaped output -- only the data source differs. alpaca.ts has
// no import back on robinhood.ts, so this is not a cycle (unlike option-spreads.ts, kept leaf-only
// on purpose for a different reason -- see that file's own comment).
import { SECTOR_ETFS, rankSectorBars, formatSectorPerformance } from './alpaca.js'

config({ path: resolve(process.cwd(), '.env.local') })
config({ path: resolve(process.cwd(), '../.env') })

// ── Config / safety guards ──────────────────────────────────────────────
// Robinhood has NO REST trading API and NO sandbox. The only programmatic surface is an MCP
// server (https://agent.robinhood.com/mcp/trading), spoken as JSON-RPC 2.0 over HTTP with an
// OAuth bearer token, against the user's one real account. Because there is no fake-money
// environment to degrade into the way Tradier degrades to sandbox, tradingEnv() has only two
// states: 'live' (the exact string, arming real orders) and 'off' (everything else, including
// unset). A config-loss incident here must fail to a dead integration, not a pretend one.
export function tradingEnv(): 'off' | 'live' {
  return process.env.ROBINHOOD_TRADING_ENV === 'live' ? 'live' : 'off'
}

export function hasRobinhoodCreds(): boolean {
  return !!process.env.ROBINHOOD_REFRESH_TOKEN
}

const TOKEN_URL = 'https://api.robinhood.com/oauth2/token/'
const MCP_URL = 'https://agent.robinhood.com/mcp/trading'
// Public client (no secret) -- this is the app-level client id Robinhood's own OAuth consent
// flow issues, not a per-user secret. The refresh token is the actual credential.
const DEFAULT_CLIENT_ID = 'LtLiNmbs9owbYfWgBlC68Z2VujIPuvGoAiSYr8xW'

// ── Risk parameters (tiered by account equity) ──────────────────────────
// Carried verbatim from tradier.ts's tierForEquity/RISK_TIERS -- that file is being retired, so
// this keeps its own copy rather than importing something that may not exist by the time this
// ships. Same reasoning as the original: small accounts need higher per-trade risk AND more
// concurrent positions to compound meaningfully; large accounts shrink both to preserve realized
// gains. Tiers are evaluated against live Robinhood portfolio equity. Set RISK_CAP_PCT_OVERRIDE
// in env to force a flat percentage.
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

// The login behind this integration is NOT limited to one account -- confirmed live 2026-08-06/10:
// it has exactly two (a default margin account and a separate nicknamed "Agentic" cash account),
// so unlike Tradier's [account] switch there genuinely is something to select between, and the
// label below exists specifically to make that selection visible rather than silent.
const GENERIC_LIVE_LABEL = '[🔴 LIVE REAL MONEY — Robinhood]'

// meta carries the read-path's account-selection OUTCOME (see resolveAccount()'s 2026-08-10
// comment below) so every read-tool result states, in the label itself, whether the account being
// shown is the one this agent can actually trade -- not just its masked number. Before this fix the
// label was honest about WHICH account (masked last 4) but silent on whether it was tradeable at
// all; a human skimming a transcript, or the model itself, had no way to tell "this is the $200
// tradeable account" from "this is the $0.47 account you cannot trade" without cross-referencing
// agentic_allowed by hand -- which is exactly how the 2026-08-10 incident happened. Callers that
// already know they resolved the strict, always-tradeable account (resolveTradingAccount(), used by
// order placement/cancel/close) pass no meta and get the plain masked-number label, unchanged from
// before this fix.
function accountLabel(accountId?: string, meta?: { tradeable?: boolean; agenticCount?: number }): string {
  if (!accountId) return GENERIC_LIVE_LABEL
  const last4 = accountId.length >= 4 ? accountId.slice(-4) : accountId
  if (meta?.tradeable === false) {
    return `[🔴 LIVE REAL MONEY — Robinhood (····${last4}) — NOT TRADEABLE: no agentic_allowed account was found, showing the default account instead]`
  }
  if (meta?.tradeable === true && meta.agenticCount !== undefined && meta.agenticCount > 1) {
    return `[🔴 LIVE REAL MONEY — Robinhood (····${last4}, agentic-allowed — 1 of ${meta.agenticCount} such accounts, first by list order)]`
  }
  if (meta?.tradeable === true) {
    return `[🔴 LIVE REAL MONEY — Robinhood (····${last4}, agentic-allowed)]`
  }
  return `[🔴 LIVE REAL MONEY — Robinhood (····${last4})]`
}

// ── OAuth token cache + MCP transport ────────────────────────────────────

interface CachedAccessToken {
  accessToken: string
  expiresAt: number
  // Stamped whenever THIS EXACT accessToken was last confirmed to actually work against the real
  // MCP server -- either by an explicit probeTokenValidity() tools/list call (the connector path
  // below) or implicitly by any successful mcpCall() round trip (see that function's own comment).
  // Undefined for a token that has never been confirmed since it was cached. This is a SEPARATE
  // fact from expiresAt: expiresAt says the token has not yet reached its own advertised lifetime;
  // validatedAt says the server was actually asked, recently, and said yes. See
  // VALIDATION_FRESHNESS_MS below for why expiresAt alone is not enough.
  validatedAt?: number
}

// Robinhood OAuth access tokens carry a long expires_in (~586,000s / ~6.8 days -- confirmed live),
// but Robinhood REVOKES THE PREVIOUS ACCESS TOKEN the instant any refresh happens, from ANY
// process sharing this integration's Redis store, not just this one. That gap -- a token can be
// revoked at any moment, independent of its ~6.8-day expiry clock -- is exactly why expiresAt
// alone was not enough, and it is what caused a real production incident (2026-08-13/14, and it
// recurred): getAccessToken() trusted expiresAt alone and kept serving a revoked-but-unexpired
// token for days. The wrapper tools self-heal (mcpCall retries once on a 401), but the MCP
// connector (getRobinhoodMcpServer below) hands Anthropic's API a STATIC bearer token at
// request-build time, with no retry hook on that path -- a stale token there surfaces to the user
// as a hard 400 ("Authentication error while communicating with MCP server"), which is what
// happened both times.
//
// getRobinhoodMcpServer is called roughly once per user chat message (from runAgentLoop in
// claude.ts), not per tool call -- so paying one tools/list round trip there is affordable, but
// paying it on EVERY message is wasteful, and forcing a refresh on every message would be actively
// harmful (a refresh ROTATES the refresh token and revokes the very access token that triggered
// this bug class in the first place -- see refreshAccessToken's own comment on rotation churn).
// 5 minutes is short enough that a revocation from another process gets caught well within one
// active trading session (versus the ~6.8-day window expiresAt alone allowed), and long enough
// that a burst of several chat messages in a row costs at most one extra tools/list call, not one
// per message.
const VALIDATION_FRESHNESS_MS = 5 * 60_000

// Access-token issuance (one request) and every later MCP call (a separate request, possibly a
// separate cold Lambda) never share process memory on Vercel -- same reason live-confirm.ts's
// ticket queue needs a durable-or-file store instead of an in-memory variable. Redis when
// REDIS_URL is set, a /tmp file otherwise (fine for `vercel dev`, lost on a cold start there).
const tokenStore = createKvStore<CachedAccessToken | null>({
  redisKey: 'bot-trader:robinhood-token',
  fileName: 'bot-trader-robinhood-token.json',
  empty: null,
  logLabel: 'robinhood-token',
})

// Refresh tokens ROTATE on every use -- confirmed by direct observation against Robinhood's live
// OAuth server on 2026-08-06 (the refresh response carried a NEW refresh_token, and the one that
// was just sent stopped working). This is not documented anywhere; it was learned by running the
// flow, not by reading about it. Persisted separately from the access-token cache above because
// it needs to survive far longer -- the access token is good for minutes, but the refresh token
// IS the credential and must outlive every cold start until the next rotation.
interface CachedRefreshToken {
  refreshToken: string
}

const refreshTokenStore = createKvStore<CachedRefreshToken | null>({
  redisKey: 'bot-trader:robinhood-refresh-token',
  fileName: 'bot-trader-robinhood-refresh-token.json',
  empty: null,
  logLabel: 'robinhood-refresh-token',
})

// Resolution order: the durable store is authoritative the moment a rotation has ever been
// persisted. ROBINHOOD_REFRESH_TOKEN only ever serves as the BOOTSTRAP value -- the token from
// the very first browser OAuth consent, before this process (or any process before it) has ever
// refreshed. Preferring the env var over the store would mean every refresh after the first
// replays a token the server has already invalidated and dead-ends on invalid_grant -- that is
// the exact defect this module exists to close.
async function getCurrentRefreshToken(): Promise<string | undefined> {
  const stored = await refreshTokenStore.load()
  if (stored?.refreshToken) return stored.refreshToken
  return process.env.ROBINHOOD_REFRESH_TOKEN || undefined
}

// createKvStore's file-mode fallback (used whenever REDIS_URL is unset) swallows write failures
// internally -- it logs and returns normally rather than rejecting (see kv-store.ts's writeFile).
// That is an acceptable default for most callers, but it is exactly the silent-degradation mode
// this fix exists to close: by the time this runs, the server has ALREADY invalidated the token
// that was just sent, so if the rotated replacement does not actually land in durable storage,
// the account is locked out until a fresh browser OAuth consent -- and nothing would have said
// so. Read the value back after every save and treat any mismatch as fatal, rather than trusting
// a call that merely resolved without throwing.
async function persistRotatedRefreshToken(token: string): Promise<void> {
  try {
    await refreshTokenStore.save({ refreshToken: token })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(
      `FATAL: Robinhood refresh token rotated but the durable-store write threw (${message}). The refresh token ` +
        'the server just invalidated is dead, and the rotated replacement is NOT safely persisted. Recovery ' +
        'requires a fresh browser OAuth consent.',
    )
  }
  const verify = await refreshTokenStore.load()
  if (!verify || verify.refreshToken !== token) {
    throw new Error(
      'FATAL: Robinhood refresh token rotated but persistence could not be verified by reading it back. The ' +
        'refresh token the server just invalidated is dead, and the rotated replacement is NOT confirmed durably ' +
        'stored. Recovery requires a fresh browser OAuth consent.',
    )
  }
}

// Refresh a little before the token's real expiry so request latency or clock skew never hands
// an about-to-expire token to the MCP call it was just fetched for.
const TOKEN_EXPIRY_SLACK_MS = 60_000

// Concurrency note (honest, not solved): two Lambda invocations can both load the same
// not-yet-rotated refresh token and both call the OAuth endpoint at once. Robinhood will only
// honor one of them; the loser either overwrites the winner's freshly-persisted rotation with its
// own (already-stale-by-construction) response, or fails outright with invalid_grant on a token
// the winner's request just invalidated. createKvStore's save() is a last-write-wins overwrite,
// not a compare-and-swap, so this module cannot detect or prevent that race -- fixing it would
// need a distributed lock, which is out of scope here. This is a real, disclosed gap: the
// read-back check in persistRotatedRefreshToken only confirms A save landed, not that it was the
// freshest one.
async function refreshAccessToken(): Promise<string> {
  // Redis is a hard precondition for the LIVE path -- the same standard liveStorageReady()
  // already holds live-confirm.ts's ticket issuance/redemption to. This function's write (the
  // rotated refresh token) and its later use span separate HTTP requests on Vercel, and the /tmp
  // fallback does not survive a cold start between them. Refusing here is strictly better than
  // proceeding: a refresh that rotates and then cannot durably persist the replacement burns the
  // one refresh token a real trading account has.
  if (tradingEnv() === 'live' && !liveStorageReady()) {
    throw new Error(
      'Cannot refresh the Robinhood access token: ROBINHOOD_TRADING_ENV=live but REDIS_URL is not configured. ' +
        'Robinhood refresh tokens rotate on every use (confirmed live 2026-08-06) -- without durable storage the ' +
        'rotated token would be lost at the next cold start, permanently locking out live trading until a fresh ' +
        'browser OAuth consent. Set REDIS_URL before using Robinhood in live mode.',
    )
  }

  const refreshToken = await getCurrentRefreshToken()
  if (!refreshToken) {
    throw new Error(
      'No Robinhood refresh token available -- set ROBINHOOD_REFRESH_TOKEN to bootstrap, or complete the OAuth ' +
        'consent flow.',
    )
  }
  const clientId = process.env.ROBINHOOD_CLIENT_ID || DEFAULT_CLIENT_ID
  const form = new URLSearchParams()
  form.set('grant_type', 'refresh_token')
  form.set('refresh_token', refreshToken)
  form.set('client_id', clientId)

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Robinhood OAuth refresh failed (${res.status}): ${text}`)
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`Robinhood OAuth refresh returned non-JSON: ${text.slice(0, 200)}`)
  }
  const accessToken = (data as Record<string, unknown>).access_token
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new Error(`Robinhood OAuth refresh response had no access_token: ${text.slice(0, 200)}`)
  }

  // Persist a rotated refresh token BEFORE the access token above is used for anything, including
  // caching it below. The instant the server issues a new refresh_token, the one just sent is
  // dead -- direct observation against api.robinhood.com/oauth2/token/, 2026-08-06, not
  // documented anywhere. If persistRotatedRefreshToken throws, it propagates out of this
  // function: there is no safe way to "continue anyway" on an in-memory-only token that vanishes
  // at the next cold start and silently locks the account out on the refresh after this one.
  const rotatedRefreshToken = (data as Record<string, unknown>).refresh_token
  if (typeof rotatedRefreshToken === 'string' && rotatedRefreshToken && rotatedRefreshToken !== refreshToken) {
    await persistRotatedRefreshToken(rotatedRefreshToken)
  }

  const expiresInSec = Number((data as Record<string, unknown>).expires_in ?? 300)
  const expiresInMs = (Number.isFinite(expiresInSec) ? expiresInSec : 300) * 1000
  // validatedAt is stamped here, at mint time, rather than left undefined -- a token the OAuth
  // server just issued in response to THIS process's own request cannot simultaneously be the one
  // that was revoked (revocation happens to the PREVIOUS token, see VALIDATION_FRESHNESS_MS's
  // comment above). Treating it as already-validated avoids an immediate, redundant tools/list
  // probe the instant getRobinhoodMcpServer runs again for the same or next chat message.
  const cached: CachedAccessToken = {
    accessToken,
    expiresAt: Date.now() + Math.max(0, expiresInMs - TOKEN_EXPIRY_SLACK_MS),
    validatedAt: Date.now(),
  }
  await tokenStore.save(cached)
  return cached.accessToken
}

async function getAccessToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    const cached = await tokenStore.load()
    if (cached && cached.expiresAt > Date.now()) return cached.accessToken
  }
  return refreshAccessToken()
}

// Records that `token` was just proven to work -- either by an explicit probeTokenValidity() call
// (getValidatedAccessToken below) or by an ordinary successful mcpCall() round trip (see that
// function's own comment on why a clean response is itself proof of validity). No-ops if the
// cached record has since moved on to a different token -- e.g. a concurrent refresh raced this
// write -- since stamping a token that is no longer the cached one would be actively misleading.
// Best-effort by design: every caller wraps this in its own try/catch (or otherwise tolerates
// failure) because a failed cache-warm must never fail the tool call or connector build that
// earned it.
async function stampValidated(token: string): Promise<void> {
  const cached = await tokenStore.load()
  if (!cached || cached.accessToken !== token) return
  await tokenStore.save({ ...cached, validatedAt: Date.now() })
}

// Cheapest authenticated call available against the Robinhood MCP server: a plain JSON-RPC POST
// with no arguments (`tools/list`) that mutates nothing. Used ONLY to answer "does the server
// still accept this exact bearer token" -- never to fetch data. Returns 'revoked' ONLY on an
// explicit 401, since that is the one unambiguous signal this integration has for "the server
// itself rejected this token." Everything else -- a network exception, a non-2xx/non-401 status
// (e.g. a Robinhood 5xx) -- is 'unknown': NOT evidence of revocation, and must never be treated as
// grounds to force a refresh. Mistaking a transient blip for revocation would burn a refresh's
// rotation churn (see refreshAccessToken's comment) for no reason.
async function probeTokenValidity(token: string): Promise<'valid' | 'revoked' | 'unknown'> {
  let res: Response
  try {
    res = await fetch(MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpRequestId, method: 'tools/list', params: {} }),
    })
  } catch {
    return 'unknown'
  }
  if (res.status === 401) return 'revoked'
  if (!res.ok) return 'unknown'
  return 'valid'
}

// The one place in this file that needs a token PROVEN GOOD, not merely unexpired -- see
// VALIDATION_FRESHNESS_MS's comment for the full incident this closes. Contrast with plain
// getAccessToken() above, which every native-tool call (mcpCall) uses: those calls self-heal a
// revoked token via mcpCall's own 401-retry, so trusting expiresAt there is fine. The MCP
// connector (getRobinhoodMcpServer) has no such retry hook -- it hands Anthropic's API a STATIC
// token at request-build time -- so it alone pays for validation up front.
async function getValidatedAccessToken(): Promise<string> {
  const cached = await tokenStore.load()
  if (cached && cached.expiresAt > Date.now()) {
    if (cached.validatedAt !== undefined && Date.now() - cached.validatedAt < VALIDATION_FRESHNESS_MS) {
      // Proven good recently -- by a prior probe here, or for free by ordinary wrapper-tool traffic
      // via mcpCall's own success-stamping. No extra network round trip. This is the common case
      // for an active multi-message chat session and is what keeps this path cheap.
      return cached.accessToken
    }
    const verdict = await probeTokenValidity(cached.accessToken)
    if (verdict === 'valid') {
      try {
        await stampValidated(cached.accessToken)
      } catch {
        // best-effort cache warm -- a failed stamp just means the next call probes again, which is
        // strictly safe, only slightly less cheap.
      }
      return cached.accessToken
    }
    if (verdict === 'unknown') {
      // A network blip or a Robinhood 5xx is NOT evidence of revocation. Forcing a refresh here
      // would rotate the refresh token and revoke a possibly-still-good access token for no
      // reason. Hand over the unexpired cached token as before (best effort) -- if it turns out to
      // actually be revoked, the connector surfaces the same 400 this fix targets, which is no
      // worse than the pre-fix behavior, whereas refusing outright here would drop the connector
      // for every message until the token happens to expire on its own.
      return cached.accessToken
    }
    // verdict === 'revoked': exactly the failure mode this function exists for -- unexpired by
    // expiresAt, but the server itself said 401 just now. Fall through to a forced refresh rather
    // than trust expiresAt again.
  }
  return refreshAccessToken()
}

let mcpRequestId = 0

// Thrown ONLY for a JSON-RPC-level `error` response -- Robinhood's server received this exact
// request and explicitly said it could not process it (bad account, untradable symbol, whatever).
// Deliberately a distinct class from the plain Errors thrown for transport failures (non-2xx
// HTTP, unparseable body, network exception) below, because the order-review gate in placeOrder
// needs to tell "the broker said no" apart from "we don't know what the broker would have said" --
// see reviewEntryOrder's comment for why that distinction is load-bearing.
export class RobinhoodMcpToolError extends Error {}

// Robinhood's MCP server speaks the MCP "Streamable HTTP" transport, confirmed live 2026-08-06
// against get_accounts/get_portfolio/get_equity_positions/get_option_positions/get_equity_orders/
// get_option_orders/get_equity_quotes/get_option_chains/get_option_instruments/review_equity_order
// (the first authenticated calls this integration had ever made beyond tools/list) -- two things
// that are TRUE of every one of those responses and were previously both wrong:
//   1. The Accept header must contain BOTH 'application/json' AND 'text/event-stream'. A bare
//      'application/json' Accept (what this function sent before) gets an HTTP 400 with body
//      "Accept must contain both 'application/json' and 'text/event-stream'" -- rejected before
//      the JSON-RPC body is even parsed. This alone meant EVERY real tools/call this integration
//      ever attempted would have failed outright.
//   2. Even with that header fixed, the response body is SSE-framed ("event: message\ndata:
//      <json>\n\n"), not bare JSON -- JSON.parse(text) throws on it. parseSseOrJsonBody below
//      handles both this and a plain-JSON body (in case a future response comes back unframed).
async function mcpCall(toolName: string, args: Record<string, unknown>): Promise<unknown> {
  const post = (token: string) =>
    fetch(MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++mcpRequestId,
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      }),
    })

  let token = await getAccessToken()
  let res = await post(token)
  if (res.status === 401) {
    token = await getAccessToken(true)
    res = await post(token)
  }

  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Robinhood MCP ${toolName} ${res.status}: ${text}`)
  }
  // A successful round trip is itself proof `token` still works -- whether the server returned a
  // clean result or its own JSON-RPC/tool-level error (checked below) makes no difference here;
  // both mean authentication passed and the request was actually processed. Stamping validatedAt
  // here lets ordinary wrapper-tool traffic (robinhood_get_account, robinhood_get_positions, ...)
  // keep the MCP-connector path's cache warm FOR FREE -- a chat turn that calls any native tool
  // never needs getValidatedAccessToken's own explicit tools/list probe at all. Best-effort: a
  // failure to persist the stamp must never fail the tool call that earned it.
  try {
    await stampValidated(token)
  } catch {
    // best-effort cache warm; ignore
  }
  const envelope = parseSseOrJsonBody(text)
  if (envelope === undefined) {
    throw new Error(`Robinhood MCP ${toolName} returned an unparseable body (neither JSON nor SSE): ${text.slice(0, 200)}`)
  }
  const env = envelope as Record<string, unknown>
  if (env.error) {
    const err = env.error as Record<string, unknown>
    throw new RobinhoodMcpToolError(`Robinhood MCP ${toolName} error: ${err.message ?? JSON.stringify(err)}`)
  }
  const result = env.result as Record<string, unknown> | undefined
  // Standard MCP tool-result shape wraps the payload in a `content` array of {type, text}
  // blocks -- unwrap the first text block, parsing it as JSON if possible, else return it raw.
  const content = result?.content
  const textBlock = Array.isArray(content)
    ? (content as Array<Record<string, unknown>>).find((c) => c.type === 'text' && typeof c.text === 'string')
    : undefined
  // Tool-level failure, confirmed live 2026-08-06 (get_option_quotes against a real, active,
  // tradable option instrument came back exactly this shape): `result.isError: true` with a
  // PLAIN-TEXT (non-JSON) message in content[0].text -- e.g. "API error 403: ". This is a
  // DIFFERENT signal from the JSON-RPC-level `env.error` checked above, and was previously
  // unhandled entirely: the old code would try to JSON.parse that plain string, fail, and return
  // the raw error text itself as if it were a successful payload -- every extract*/parse* helper
  // downstream would then silently misread it (e.g. extractPositions would see a string, not an
  // object, and return [], indistinguishable from "no positions"). Treated as the same
  // RobinhoodMcpToolError class as a JSON-RPC error since both mean the same thing to callers:
  // "the server processed this exact request and said no."
  if (result?.isError === true) {
    const message = textBlock ? String(textBlock.text) : JSON.stringify(result)
    throw new RobinhoodMcpToolError(`Robinhood MCP ${toolName} tool error: ${message}`)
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

// Handles both a plain JSON body and the MCP Streamable HTTP transport's SSE framing
// ("event: message\ndata: <json>\n\n") -- see mcpCall's comment for the live evidence. Scans from
// the end since a single tools/call response is exactly one JSON-RPC message, but an earlier frame
// is tried if the last `data:` line fails to parse.
function parseSseOrJsonBody(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // fall through to SSE parsing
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

// ── Robinhood MCP payload shapes ────────────────────────────────────────
// The JSON-RPC tools/call envelope above is the documented part of this integration. A real
// tools/list dump (2026-08-06) confirmed the REQUEST shape (inputSchema) for every tool this file
// calls; see buildEquityOrderArgs/buildOptionOrderArgs/resolveTradingAccount/resolveOptionInstrument
// below, each with its own comment citing the dump.
//
// RESPONSE shapes were, until 2026-08-06, pure inference from that same outputSchema dump -- never
// checked against a real call. They now are: a live read-only harness (this session) authenticated
// against the real MCP server and called get_accounts, get_portfolio, get_equity_positions,
// get_option_positions, get_equity_orders, get_option_orders, get_equity_quotes, get_option_chains,
// get_option_instruments, get_option_quotes, and review_equity_order against the owner's real
// account. Every one of them came back wrapped exactly as outputSchema declared --
// `{data: {...}, guide: <string>}`, never the bare/flat shape this file's extract*/parse* helpers
// previously treated as the primary case. That flat-shape assumption was wrong everywhere it
// appeared, and has been corrected below. Two upstream defects were also found and fixed in
// mcpCall() itself (see its own comment): the Accept header and the SSE response framing, both of
// which meant EVERY real tools/call this integration ever attempted before 2026-08-06 would have
// failed outright, regardless of how the response was parsed downstream. place_equity_order and
// place_option_order remain genuinely PROVISIONAL for their response shape -- they are real-money
// mutating calls and were correctly out of bounds for this read-only verification session; their
// parser (parsePlacedOrder) has been updated to match the {data: {order: {...}}} shape their own
// outputSchema declares (the same wrapper every OTHER tool in this file turned out to actually use),
// but that specific shape has not itself been observed on the wire.
function extractGetAccountsResponse(raw: unknown): Record<string, unknown>[] {
  const obj = raw as Record<string, unknown> | undefined
  const nested = (obj?.data as Record<string, unknown> | undefined)?.accounts
  return Array.isArray(nested) ? (nested as Record<string, unknown>[]) : []
}

function firstAccount(raw: unknown): Record<string, unknown> {
  const list = extractGetAccountsResponse(raw)
  return (list[0] as Record<string, unknown>) ?? {}
}

// ── Read-account resolution (fixed 2026-08-10 -- real production bug) ──────────────────────────
// Until this fix, resolveAccount() called firstAccount(), which returns get_accounts' list[0] with
// NO agentic_allowed filter at all. Confirmed live, the owner's real Robinhood login has exactly
// two accounts, in this order: (1) ····9959 -- margin, agentic_allowed=false, ~$0.47, and (2)
// ····3480 -- cash, nicknamed "Agentic", agentic_allowed=true, $200, the ONLY account this agent
// may trade (the same account resolveTradingAccount() below resolves for every order). Found in
// production 2026-08-10: the agent called robinhood_get_account, was told the balance was $0.47
// with no positions and no open orders, and reasoned from those numbers -- silently reading an
// account it could never trade, while the real $200 tradeable account went unreported.
//
// The 2026-08-06 fix on fetchConcurrentPositionCount (below) already closed this exact class of bug
// for the concurrency cap, by having it take accountId as a parameter from a caller that had
// already resolved it strictly. The three READ tools have no such caller to inherit a correct id
// from -- they are the entry point -- so the fix belongs here, in resolveAccount() itself.
//
// A prior version of this file's comments argued "a wrong guess on which account to DISPLAY is just
// confusing, while a wrong guess on which to TRADE is unrecoverable," and left this resolver
// unfixed on that basis. The first half of that judgment was wrong: a trading agent reasons off the
// balance and positions it is shown, so a wrong display is not cosmetic -- it silently misinforms
// every downstream decision, which is exactly what the 2026-08-10 incident above demonstrates.
// Reads now resolve to the same agentic_allowed account the trading path trades in whenever one
// exists, so what the agent reads and what it can trade are always the same account.
//
// This stays a SEPARATE function from resolveTradingAccount(), not a shared helper, because the two
// deliberately answer "which account?" with different failure philosophies:
//   - Zero agentic_allowed accounts: falls back to the first account in the list (the old
//     firstAccount() behavior), labeled explicitly as not tradeable (see accountLabel() above),
//     rather than throwing the way resolveTradingAccount() does. A read tool that errors here hands
//     the agent nothing to work with -- no balance, no positions, no orders -- while a clearly
//     labeled non-tradeable account is honest AND still useful context (e.g. "$0.47 sitting in an
//     account you cannot trade" is a real, informative answer). Nothing a read tool returns can
//     place an order, so there is no unrecoverable-mistake stake to justify refusing outright.
//   - Multiple agentic_allowed accounts: uses the first one by list order, labeled with the
//     ambiguity count, rather than refusing the way resolveTradingAccount() does. Again, a read has
//     no wrong-account-trades-real-money stake -- showing one real, tradeable account's real numbers
//     beats showing nothing, and the label makes the ambiguity visible instead of silent.
export interface ResolvedReadAccount {
  id: string
  raw: unknown
  // Whether `id` is an agentic_allowed=true account, i.e. the same account order placement would
  // trade into -- false only in the zero-eligible-accounts fallback case above.
  tradeable: boolean
  // How many agentic_allowed=true accounts existed in this get_accounts response. 0 in the fallback
  // case; >1 flags the "picked first by list order" ambiguity that accountLabel() surfaces.
  agenticCount: number
}

let cachedAccount: ResolvedReadAccount | undefined

async function resolveAccount(forceRefresh = false): Promise<ResolvedReadAccount> {
  if (!forceRefresh && cachedAccount) return cachedAccount
  const raw = await mcpCall('get_accounts', {})
  const accounts = extractAccountList(raw)
  const eligible = accounts.filter((a) => a.agentic_allowed === true)
  // Prefer the agentic-allowed account (first by list order if more than one); only fall back to
  // the unfiltered first-in-list account when NO account is agentic_allowed=true.
  const chosen = eligible.length > 0 ? eligible[0] : firstAccount(raw)
  const id = chosen.account_number ?? chosen.id ?? chosen.account_id
  if (id === undefined || id === null || id === '') {
    throw new Error(`Robinhood get_accounts response had no recognizable account id: ${JSON.stringify(raw)}`)
  }
  // Computed and assigned together so a cached value can never carry an id from one resolution
  // paired with tradeable/agenticCount from another -- the whole outcome is one atomic snapshot of
  // a single get_accounts response, cached (or not) as a unit.
  cachedAccount = { id: String(id), raw, tradeable: eligible.length > 0, agenticCount: eligible.length }
  return cachedAccount
}

// Verified against a live get_accounts response, 2026-08-06: the real shape is
// `{data: {accounts: [...]}, guide}` -- this function already handled that nested case correctly
// (it was the ONE helper in this section that did, before the rest were fixed to match). Kept as
// its own function, distinct from firstAccount's now-shared extractGetAccountsResponse, only
// because resolveAccount() above and resolveTradingAccount() below both want the raw account
// objects while firstAccount wants just the first one -- all three now delegate to the same
// extraction logic.
function extractAccountList(raw: unknown): Record<string, unknown>[] {
  return extractGetAccountsResponse(raw)
}

// Strict account resolution for real-money order placement (placeOrder / closePosition) -- still a
// SEPARATE function from resolveAccount() above (used by the read-only account/position/order
// snapshot tools), but the REASON for the split changed 2026-08-10. This function's own comment
// used to argue "a wrong guess on which account's balance to merely DISPLAY is just confusing,"
// unlike an order placed in the wrong account, which is unrecoverable -- and used that to justify
// leaving the read path on a plain first-in-list lookup with no agentic_allowed filter at all. That
// reasoning was correct about the ORDER path but wrong to use as an excuse not to fix the READ path
// -- see resolveAccount()'s own comment above for the 2026-08-10 production incident that disproved
// it (an agent reasoned off a $0.47 balance from the wrong account and concluded, wrongly, that it
// had no tradeable capital). resolveAccount() now targets the same agentic_allowed account this
// function does whenever exactly one exists; the two differ only in what happens when that account
// is AMBIGUOUS or ABSENT. Here, that must still mean refusing outright: get_accounts' own schema
// states, verbatim, that account_number "Must come from the user or be clearly implied -- never
// default from get_accounts. Must be agentic_allowed=true" for every review_*/place_*/cancel_*
// tool, and that agentic_allowed is the "Sole source of truth for eligibility" -- a wrong guess
// here places a real order in the wrong, unrecoverable account. resolveAccount() instead falls back
// to a clearly labeled best-effort account, because a read has no such one-way door. So this
// function still reads fresh (no caching, unlike resolveAccount's cachedAccount) and still rejects
// outright on zero or multiple agentic-allowed matches -- resolveAccount() never rejects.
async function resolveTradingAccount(): Promise<string> {
  const raw = await mcpCall('get_accounts', {})
  const accounts = extractAccountList(raw)
  const eligible = accounts.filter((a) => a.agentic_allowed === true)

  if (eligible.length === 0) {
    throw new Error(
      'No Robinhood account with agentic_allowed=true was found. This agent is not authorized to trade on any ' +
        'account behind this refresh token -- refusing to guess or fall back to a non-agentic account.',
    )
  }
  if (eligible.length > 1) {
    const numbers = eligible.map((a) => String(a.account_number ?? '?')).join(', ')
    throw new Error(
      `${eligible.length} agentic-allowed Robinhood accounts were found (${numbers}) -- ambiguous, refusing to ` +
        'guess which one to trade in. This integration has no account-selection parameter yet.',
    )
  }
  const accountNumber = eligible[0].account_number
  if (typeof accountNumber !== 'string' || !accountNumber) {
    throw new Error(`The agentic-allowed Robinhood account had no usable account_number: ${JSON.stringify(eligible[0])}`)
  }
  return accountNumber
}

// Verified against a live get_portfolio response, 2026-08-06: the real shape is
// `{data: {total_value, equity_value, ..., buying_power: {buying_power, ...}}, guide}` -- flat
// under `.data` (no nested "portfolio" key), and there is no field literally named "equity",
// "total_equity", or "market_value" anywhere in it (all three were guesses; none exist).
// total_value ("Total portfolio value across all asset types. The default 'account value' to show
// the user" per the tool's own outputSchema) is the correct analog of the "account equity" this
// function's callers use for tiered risk-cap sizing.
function equityFromPortfolio(raw: unknown): number {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const equity = Number(data?.total_value)
  if (!Number.isFinite(equity)) {
    throw new Error(`Robinhood get_portfolio response had no recognizable total_value field: ${JSON.stringify(raw)}`)
  }
  return equity
}

// Verified against live get_equity_positions/get_option_positions responses, 2026-08-06: the real
// shape is `{data: {positions: [...]}, guide}` for both.
function extractPositions(raw: unknown): Record<string, unknown>[] {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const list = data?.positions
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : []
}

// Verified against live get_equity_orders/get_option_orders responses, 2026-08-06: the real shape
// is `{data: {orders: [...]}, guide}` for both. Per-order lifecycle field is `state` (there is no
// separate `status` field on either order type) -- callers already fall back through
// `o.status ?? o.state`, which still resolves correctly since state carries the real value.
function extractOrders(raw: unknown): Record<string, unknown>[] {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const list = data?.orders
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : []
}

// Verified against live get_equity_quotes and get_option_quotes responses, 2026-08-06: both wrap
// as `{data: {results: [{quote: {...}, close: {...}}, ...]}, guide}` -- quotes are nested one level
// deeper than previously assumed (under `.quote`, not the entry itself), and the two tools key their
// entries differently: an EQUITY quote carries `symbol`; an OPTION quote carries only
// `instrument_id` (no symbol field exists on it at all -- confirmed live, get_option_quotes'
// outputSchema never declares one). match must therefore be told which key to use rather than
// guessing "symbol" for both, which is what the old flat-shape version silently did (it would have
// matched nothing for options and fallen through to list[0] instead, an unrelated contract's price).
// Price field also differs: equities use `last_trade_price`; options use `mark_price` (the "canonical
// current price for valuation" per the tool's own guide) with `ask_price` as a fallback.
function extractQuotePrice(raw: unknown, matchValue: string, isOption: boolean): number | undefined {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const results = data?.results
  const list = Array.isArray(results) ? (results as Record<string, unknown>[]) : []
  const quotes = list.map((entry) => entry?.quote as Record<string, unknown> | undefined).filter((q): q is Record<string, unknown> => !!q)
  const matchKey = isOption ? 'instrument_id' : 'symbol'
  const match = quotes.find((q) => String(q[matchKey] ?? '').toUpperCase() === matchValue.toUpperCase()) ?? quotes[0]
  const price = isOption ? Number(match?.mark_price ?? match?.ask_price) : Number(match?.last_trade_price)
  return Number.isFinite(price) ? price : undefined
}

// ── Sector performance (native tool, Robinhood-sourced) ──────────────────
// UNVERIFIED against a live schema capture, unlike the get_equity_quotes/get_option_quotes/
// get_portfolio/positions/orders shapes documented above (all confirmed live 2026-08-06) --
// get_equity_historicals has never actually been called by this codebase before. Best-guess shape
// follows the same `{data: {...}, guide}` envelope every other verified Robinhood MCP tool uses,
// with the array under `historicals` (matching the tool's own name) or `results` (the sibling
// quotes tool's key) as a fallback, and Robinhood's known real-API field name `close_price` for the
// close (falling back to a plain `close`). Treat the first real call as the verification step --
// if a symbol's bars don't parse, it fails soft to an empty array (rankSectorBars renders it as
// N/A, not a crash) rather than taking the whole ranking down with it.
function extractHistoricalCloses(raw: unknown): number[] {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const list = data?.historicals ?? data?.results
  const bars = Array.isArray(list) ? (list as Record<string, unknown>[]) : []
  return bars.map((b) => Number(b.close_price ?? b.close)).filter((n) => Number.isFinite(n))
}

// One get_equity_historicals call PER sector ETF (11 total, in parallel) -- unlike Alpaca's single
// batched request, because get_equity_quotes' own doc comment above notes Robinhood's quotes and
// options tools are NOT symmetric with each other on batching, and there is no confirmed evidence
// get_equity_historicals accepts a `symbols` array the way get_equity_quotes does. span '3month'
// comfortably covers the max 30-trading-day lookback regardless of month length; the tail is sliced
// to exactly what's needed in code, mirroring how alpaca.ts's fetchSectorBars over-fetches by one
// bar and lets rankSectorBars do the rest.
async function fetchRobinhoodSectorBars(lookbackDays: number): Promise<Record<string, { c: number }[]>> {
  const entries = await Promise.all(
    SECTOR_ETFS.map(async ({ symbol }): Promise<[string, { c: number }[]]> => {
      try {
        const raw = await mcpCall('get_equity_historicals', { symbol, interval: 'day', span: '3month' })
        const closes = extractHistoricalCloses(raw).slice(-(lookbackDays + 1))
        return [symbol, closes.map((c) => ({ c }))]
      } catch {
        return [symbol, []]
      }
    }),
  )
  return Object.fromEntries(entries)
}

interface BrokerOrderSpec {
  symbol: string
  isOption: boolean
  quantity: number
  side: 'buy' | 'sell'
  orderType: 'market' | 'limit' | 'stop'
  limitPrice?: number
  stopPrice?: number
  // Options only, populated by resolveOptionInstrument() before any of the builders below run.
  // Robinhood addresses an option exclusively by this instrument UUID -- there is no OCC-symbol
  // request path anywhere in the real schema.
  optionId?: string
  chainSymbol?: string
  underlyingType?: string
  // 'open' for an entry, 'close' for an exit -- required per-leg by place_option_order/
  // review_option_order. Equities have no equivalent field and ignore this.
  positionEffect?: 'open' | 'close'
  // Best-known "current price" at the moment a STOP order is being built, used only to enforce the
  // sell-side stop_market constraint below. Not sent to the broker.
  currentPriceHint?: number
}

// This integration only ever submits a stop as a bare-trigger stop-MARKET (never combined with a
// limit price, i.e. never stop_limit) -- there is no stop_limit code path anywhere in this file, so
// the mapping from this module's internal 'stop' to the broker's real type is unconditional rather
// than a parameter. 'market'/'limit' pass through unchanged (both are real place_equity_order /
// place_option_order type values verbatim).
function toRealOrderType(orderType: 'market' | 'limit' | 'stop'): string {
  return orderType === 'stop' ? 'stop_market' : orderType
}

// Robinhood's own schema states this explicitly for options ("stop_market is sell-to-close only
// with stop_price below the current ask") and it is a basic invariant of how a protective sell-stop
// works at any broker -- a stop that already sits at or above the current price would either be
// rejected outright or fire immediately as a market order, not sit and wait to be triggered. This
// integration's only sell-side stop_market is the protective stop placed after a LONG entry fills
// (isOption entries are long-only, so every option stop this file ever builds is sell-side too);
// the existing pre-fill geometry check (stopLossPrice < entry) guards the INTENDED price, but the
// entry can fill away from that estimate, so this re-checks against the actual fill price -- the
// freshest "current price" available at the moment the stop is about to be submitted.
function assertStopMarketPriceValid(side: 'buy' | 'sell', stopPrice: number, currentPrice: number | undefined): void {
  if (side !== 'sell' || currentPrice === undefined) return
  if (stopPrice >= currentPrice) {
    throw new Error(
      `Sell-side stop_market stop_price ($${stopPrice}) must sit below the current reference price ` +
        `($${currentPrice}) -- refusing to submit a stop that would be rejected or fire immediately.`,
    )
  }
}

// Verified against the live tools/list dump (2026-08-06): place_equity_order requires
// account_number, symbol, side, type -- the prior version sent order_type (not a real field name at
// all) and never sent account_number, so every real order would have been rejected outright.
// quantity/limit_price/stop_price are declared as STRINGS in the real inputSchema (e.g. "1", not 1),
// matching the convention buildEquityReviewArgs below already established for review_equity_order
// from the same dump -- this was the one place that convention had not yet been carried over.
// time_in_force is hardcoded to 'gfd' because this integration has no code path that ever wants
// 'gtc'; the schema separately requires 'gfd' specifically for market orders, which this trivially
// satisfies.
function buildEquityOrderArgs(spec: BrokerOrderSpec, accountId: string, refId: string): Record<string, unknown> {
  const args: Record<string, unknown> = {
    account_number: accountId,
    symbol: spec.symbol,
    side: spec.side,
    type: toRealOrderType(spec.orderType),
    quantity: String(spec.quantity),
    time_in_force: 'gfd',
    ref_id: refId,
  }
  // price required for limit/stop_limit, must be omitted for market/stop_market; stop_price
  // required for stop_limit/stop_market, must be omitted for limit/market -- both enforced simply
  // by only ever attaching the field the caller's orderType actually uses.
  if (spec.orderType === 'limit' && spec.limitPrice !== undefined) args.limit_price = String(spec.limitPrice)
  if (spec.orderType === 'stop' && spec.stopPrice !== undefined) {
    assertStopMarketPriceValid(spec.side, spec.stopPrice, spec.currentPriceHint)
    args.stop_price = String(spec.stopPrice)
  }
  return args
}

// Verified against the live tools/list dump (2026-08-06): place_option_order has no option_symbol
// field at all -- the prior version invented one. Options are addressed exclusively by option_id
// (an instrument UUID from get_option_instruments, resolved by resolveOptionInstrument() before
// this function ever runs); there is no OCC-symbol request path anywhere in the real schema.
// `direction` is deliberately never set: it is required only for 2+ legs and is "derived from that
// leg's side" (the schema's own words) on a single-leg order, which is the only shape this
// integration ever builds. quantity/price/stop_price are STRINGS, same basis as
// buildEquityOrderArgs above.
function buildOptionOrderArgs(spec: BrokerOrderSpec, accountId: string, refId: string): Record<string, unknown> {
  if (!spec.optionId) {
    throw new Error(
      `Cannot build a Robinhood option order for ${spec.symbol}: no option_id was resolved. This is an internal ` +
        'defect -- resolveOptionInstrument() must run before submitBrokerOrder for an option leg.',
    )
  }
  const args: Record<string, unknown> = {
    account_number: accountId,
    legs: [
      {
        option_id: spec.optionId,
        side: spec.side,
        position_effect: spec.positionEffect ?? 'open',
      },
    ],
    quantity: String(spec.quantity),
    type: toRealOrderType(spec.orderType),
    time_in_force: 'gfd',
    ref_id: refId,
  }
  if (spec.orderType === 'limit' && spec.limitPrice !== undefined) args.price = String(spec.limitPrice)
  if (spec.orderType === 'stop' && spec.stopPrice !== undefined) {
    assertStopMarketPriceValid(spec.side, spec.stopPrice, spec.currentPriceHint)
    args.stop_price = String(spec.stopPrice)
  }
  return args
}

// STILL PROVISIONAL (unlike every other parser in this file) -- place_equity_order/
// place_option_order are real-money mutating calls and were correctly out of bounds for this
// session's read-only live verification. Every OTHER tool in this file turned out to wrap its
// payload in `{data: {...}, guide}`, and these two tools' own outputSchema declares the identical
// pattern (`{data: {order: {id, ..., state, ...}}, guide}`), so this now matches that documented
// shape rather than the flat one previously assumed -- but that specific match has not itself been
// observed on the wire the way every other function in this file's shape now has. Field is `state`
// (no separate `status` field exists on either order-response schema); the `status` fallback is
// kept only for defensiveness, not because a real field by that name has been seen.
function parsePlacedOrder(raw: unknown): { orderId: string; status: string } {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const order = (data?.order as Record<string, unknown> | undefined) ?? {}
  const id = order.id ?? order.order_id
  const status = order.status ?? order.state ?? 'unknown'
  if (id === undefined || id === null || id === '') {
    throw new Error(`Robinhood order response had no recognizable order id: ${JSON.stringify(raw)}`)
  }
  return { orderId: String(id), status: String(status) }
}

async function submitBrokerOrder(spec: BrokerOrderSpec, accountId: string, refId: string): Promise<{ orderId: string; status: string }> {
  const toolName = spec.isOption ? 'place_option_order' : 'place_equity_order'
  const args = spec.isOption ? buildOptionOrderArgs(spec, accountId, refId) : buildEquityOrderArgs(spec, accountId, refId)
  const raw = await mcpCall(toolName, args)
  return parsePlacedOrder(raw)
}

// ── Broker-side pre-trade review (review_equity_order / review_option_order) ────────────────
// The deleted tradier.ts always did a preview=true POST before every real order, so a broker-side
// rejection surfaced before anything was placed. This integration had no equivalent -- not by
// choice, but because review_equity_order/review_option_order were not known to exist when this
// file was first written. A real captured tools/list dump (2026-08-06) confirmed they do: a
// read-only simulation that returns the live quote plus pre-trade alerts without placing anything.
//
// Built directly from that dump's inputSchema -- account_number is required and numeric fields are
// STRINGS ("100", not 100). buildEquityOrderArgs/buildOptionOrderArgs above (2026-08-06 fix) now
// follow the identical convention, verified against the same dump, so this is no longer the odd one
// out it was when review was first wired in.
function buildEquityReviewArgs(spec: BrokerOrderSpec, accountId: string): Record<string, unknown> {
  const args: Record<string, unknown> = {
    account_number: accountId,
    symbol: spec.symbol,
    side: spec.side,
    type: spec.orderType, // 'market' | 'limit' -- both match review_equity_order's type enum verbatim
    quantity: String(spec.quantity),
  }
  if (spec.orderType === 'limit' && spec.limitPrice !== undefined) {
    args.limit_price = String(spec.limitPrice)
  }
  return args
}

// review_option_order's own inputSchema, same basis as buildEquityReviewArgs above. `direction` is
// omitted for the same reason buildOptionOrderArgs omits it: this integration only ever builds
// single-leg orders, and direction is derived server-side from the leg's own side in that case.
// chain_symbol + underlying_type are supplied whenever known (resolveOptionInstrument always
// populates both alongside option_id) because the schema says that pair specifically is what
// unlocks the fee + collateral figures in the response -- worth surfacing to the user, not just the
// bare order_checks alert this file's review path otherwise reads.
function buildOptionReviewArgs(spec: BrokerOrderSpec, accountId: string): Record<string, unknown> {
  if (!spec.optionId) {
    throw new Error(`Cannot review a Robinhood option order for ${spec.symbol}: no option_id was resolved.`)
  }
  const args: Record<string, unknown> = {
    account_number: accountId,
    legs: [
      {
        option_id: spec.optionId,
        side: spec.side,
        position_effect: spec.positionEffect ?? 'open',
      },
    ],
    quantity: String(spec.quantity),
    type: spec.orderType, // review path is entries only ('market' | 'limit'), matches the type enum verbatim
  }
  if (spec.orderType === 'limit' && spec.limitPrice !== undefined) {
    args.price = String(spec.limitPrice)
  }
  if (spec.chainSymbol) args.chain_symbol = spec.chainSymbol
  if (spec.underlyingType) args.underlying_type = spec.underlyingType
  return args
}

// Verified against a live review_equity_order response, 2026-08-06 -- the envelope shape
// (`{data: {..., order_checks: {...}}, guide}`) matched exactly, AND the hedge below about field
// naming turned out to matter for real: the live response used `alertType` (camelCase) and
// `equityNotEnoughBpAlertDetails`, not the `alert_type` snake_case the tool's own outputSchema
// description implies. order_checks's own documented shape carries no severity field -- empty {} is
// the only unambiguous state ("no alerts" / option's own doc: "clean and safe to place"). Non-empty
// is an {alert_type, ..._details}-shaped bag whose alert_type values are explicitly NOT enumerated
// anywhere ("do not enumerate alert types; new ones ship regularly"), so "non-empty" is read
// generically as "there is something here" rather than keyed off a specific field name that could
// differ between the equity and option shapes or change under us -- which is exactly what let this
// function read the real EQUITY_NOT_ENOUGH_BP alert correctly despite the naming mismatch.
function extractOrderChecks(raw: unknown): Record<string, unknown> {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const checks = data?.order_checks
  return checks && typeof checks === 'object' ? (checks as Record<string, unknown>) : {}
}

type OrderReviewResult =
  | { status: 'inconclusive'; reason: string }
  | { status: 'blocked'; reason: string }
  | { status: 'clean' }
  | { status: 'warned'; reason: string }

// What counts as a "hard rejection" is NOT clean in this schema. review_equity_order's and
// review_option_order's own docs disagree with each other about what non-empty order_checks even
// means: the option tool's field doc says an empty object means the order is "clean and safe to
// place" (implying non-empty means unsafe), while the equity tool's doc frames order_checks as a
// plain alert to surface and get confirmation on -- never as a rejection. Neither publishes an
// alert_type enum to build a severity table from, and the field's own description warns new types
// "ship regularly." Inventing a taxonomy on top of that would be a guess wearing a rule's clothes.
//
// The ONE thing this schema represents unambiguously is a JSON-RPC-level error (RobinhoodMcpToolError,
// thrown by mcpCall above): the server received this exact order and explicitly said it could not
// even be simulated. That, and only that, blocks placement here. A non-empty order_checks is
// surfaced as a warning instead -- disclosed to the caller, never silently dropped, but not treated
// as grounds to abort a real-money order on a field this codebase cannot honestly interpret.
//
// A review call that fails to EXECUTE (network error, timeout, non-JSON body, unexpected shape --
// anything that isn't a RobinhoodMcpToolError) is a third, different thing: it means we don't know
// what the broker would have said, not that the broker said no. Blocking a legitimate order because
// the pre-flight check itself was flaky would make trading strictly less reliable than having no
// review at all, so this fails OPEN -- loudly disclosed in the result, never silently -- while the
// one unambiguous case above still fails CLOSED.
async function reviewEntryOrder(spec: BrokerOrderSpec, accountId: string): Promise<OrderReviewResult> {
  // Un-skipped 2026-08-06: review_option_order's legs need option_id, a UUID from
  // get_option_instruments -- resolveOptionInstrument() (see above) now resolves that BEFORE
  // placeOrder ever calls this function, so the option path below is no longer the "cannot be built
  // honestly" gap it used to be. spec.optionId being unset here would mean that resolution step was
  // skipped or failed silently upstream -- an internal defect, not an expected runtime state, so
  // buildOptionReviewArgs throws on it rather than this function inventing a soft "skipped" status.
  try {
    const raw = spec.isOption
      ? await mcpCall('review_option_order', buildOptionReviewArgs(spec, accountId))
      : await mcpCall('review_equity_order', buildEquityReviewArgs(spec, accountId))
    const checks = extractOrderChecks(raw)
    if (Object.keys(checks).length > 0) {
      return { status: 'warned', reason: JSON.stringify(checks) }
    }
    return { status: 'clean' }
  } catch (err) {
    if (err instanceof RobinhoodMcpToolError) {
      return { status: 'blocked', reason: err.message }
    }
    return { status: 'inconclusive', reason: err instanceof Error ? err.message : String(err) }
  }
}

// ── Market-hours guard ───────────────────────────────────────────────────
// Robinhood refuses to ACCEPT new stop-market orders in the 9:30-9:45 AM ET opening-cross
// window. This integration's whole exit strategy depends on being able to attach a broker-side
// stop the moment an entry fills (see placeOrder below), so an entry filled inside this window
// could end up sitting naked with nowhere to put its stop -- block the entry itself instead.
//
// This is a fixed US-market fact, not a user-facing display, so it is pinned to America/New_York
// regardless of who is asking -- the same convention clock.ts documents for its own US-equities
// helpers. clock.ts's internal hour/minute extractor (zoneParts24) is not exported, so this
// mirrors its Intl.DateTimeFormat technique locally rather than depending on something that
// does not exist outside that file.
function isInStopRestrictedWindow(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0')
  const totalMinutes = hour * 60 + minute
  return totalMinutes >= 570 && totalMinutes < 585 // 9:30–9:45 AM ET
}

// ── Query helpers ─────────────────────────────────────────────────────────
// account_number is REQUIRED on every one of get_portfolio / get_equity_positions /
// get_option_positions / get_equity_orders / get_option_orders / cancel_equity_order /
// cancel_option_order per their own inputSchema (all `additionalProperties: false`) -- confirmed
// live 2026-08-06 for every one of these except the two cancel_* tools (out of bounds for a
// read-only verification session; inferred from the schema dump with high confidence given every
// sibling account-scoped tool this session COULD call required it). The prior version of every
// function below called these with `{}` (or, for get_portfolio, the wrong key `account_id`) --
// every one of these calls would have been rejected by the server outright, which is the other half
// of why "nobody has ever made an authenticated call to this server beyond tools/list": even past
// the Accept-header/SSE-framing fixes in mcpCall(), these calls still had no way to succeed.

// tradeable/agenticCount pass straight through from resolveAccount()'s resolution so the caller
// (executeRobinhoodTool's read-tool cases) can hand them to accountLabel() -- see resolveAccount()'s
// 2026-08-10 comment for why the read path now needs to carry this instead of just an id.
async function fetchAccountSnapshot(): Promise<{
  accountId: string
  accountsRaw: unknown
  portfolioRaw: unknown
  tradeable: boolean
  agenticCount: number
}> {
  const { id, raw, tradeable, agenticCount } = await resolveAccount()
  const portfolioRaw = await mcpCall('get_portfolio', { account_number: id })
  return { accountId: id, accountsRaw: raw, portfolioRaw, tradeable, agenticCount }
}

async function fetchAllPositions(): Promise<{
  accountId: string
  positions: Record<string, unknown>[]
  tradeable: boolean
  agenticCount: number
}> {
  const { id, tradeable, agenticCount } = await resolveAccount()
  const [equityRaw, optionRaw] = await Promise.all([
    mcpCall('get_equity_positions', { account_number: id }),
    mcpCall('get_option_positions', { account_number: id, nonzero: true }),
  ])
  const positions = [
    ...extractPositions(equityRaw).map((p) => ({ ...p, instrument: 'equity' })),
    ...extractPositions(optionRaw).map((p) => ({ ...p, instrument: 'option' })),
  ]
  return { accountId: id, positions, tradeable, agenticCount }
}

async function fetchAllOrders(): Promise<{
  accountId: string
  orders: Record<string, unknown>[]
  tradeable: boolean
  agenticCount: number
}> {
  const { id, tradeable, agenticCount } = await resolveAccount()
  const [equityRaw, optionRaw] = await Promise.all([
    mcpCall('get_equity_orders', { account_number: id }),
    mcpCall('get_option_orders', { account_number: id }),
  ])
  const orders = [
    ...extractOrders(equityRaw).map((o) => ({ ...o, instrument: 'equity' })),
    ...extractOrders(optionRaw).map((o) => ({ ...o, instrument: 'option' })),
  ]
  return { accountId: id, orders, tradeable, agenticCount }
}

// Equity order states, per get_equity_orders' own inputSchema (2026-08-06 dump): new, queued,
// confirmed, unconfirmed, partially_filled, filled, cancelled, rejected, failed, voided, plus (for
// short sales) locating/locate_failed. Option order states (get_option_orders): queued, confirmed,
// partially_filled, filled, rejected, cancelled, failed, voided, pending_cancelled. Neither set
// matches this file's original OPEN/CLOSED sets exactly -- 'new', 'locating', and 'pending_cancelled'
// (still transitioning, not yet actually cancelled) are open; 'voided' and 'locate_failed' are
// terminal-without-a-fill. 'partially_filled_rest_cancelled' (equity-only) is a genuinely mixed
// state -- some quantity filled, the rest then cancelled -- and is deliberately left uncategorized
// here rather than forced into either bucket; see pollUntilFilled's own comment on the same gap.
const OPEN_ORDER_STATUSES = new Set(['new', 'queued', 'unconfirmed', 'confirmed', 'partially_filled', 'locating', 'pending_cancelled'])
const CLOSED_ORDER_STATUSES = new Set(['filled', 'canceled', 'cancelled', 'rejected', 'expired', 'failed', 'voided', 'locate_failed'])

function filterOrdersByStatus(orders: Record<string, unknown>[], statusFilter: string): Record<string, unknown>[] {
  if (statusFilter === 'all') return orders
  const set = statusFilter === 'closed' ? CLOSED_ORDER_STATUSES : OPEN_ORDER_STATUSES
  return orders.filter((o) => set.has(String(o.status ?? o.state ?? '').toLowerCase()))
}

// Concurrent-position cap: positions already held PLUS orders still working, same as Tradier's
// "positions.length + pendingEntries.length" -- a stack of pending entries should count against
// the cap even before any of them fill. Takes accountId as a PARAMETER rather than resolving its
// own via resolveAccount() (a real bug fixed 2026-08-06): at the time, resolveAccount()/firstAccount()
// returned whichever account is FIRST in get_accounts' list, unfiltered -- confirmed live to be the
// DEFAULT account, not necessarily the agentic_allowed=true one placeOrder actually trades in (the
// live account behind this integration has exactly that split: a default margin account with
// agentic_allowed=false, and a separate nicknamed "Agentic" cash account with agentic_allowed=true).
// Independently re-resolving here meant the cap could silently count positions/orders in the WRONG
// account. (resolveAccount() itself was later fixed too, 2026-08-10, to prefer the agentic account --
// but this function still takes accountId as a parameter rather than depending on that, since its
// caller already resolved the strict, always-correct trading account and there is no reason for two
// independent resolutions to exist for one order's concurrency check.) The
// caller (placeOrder) already resolved accountId via the strict resolveTradingAccount() before
// calling this -- that is the account being traded into, and now the only one used here too.
async function fetchConcurrentPositionCount(accountId: string): Promise<number> {
  const [equityPositionsRaw, optionPositionsRaw, equityOrdersRaw, optionOrdersRaw] = await Promise.all([
    mcpCall('get_equity_positions', { account_number: accountId }),
    mcpCall('get_option_positions', { account_number: accountId, nonzero: true }),
    mcpCall('get_equity_orders', { account_number: accountId }),
    mcpCall('get_option_orders', { account_number: accountId }),
  ])
  const positionCount = extractPositions(equityPositionsRaw).length + extractPositions(optionPositionsRaw).length
  const pendingCount =
    extractOrders(equityOrdersRaw).filter((o) => OPEN_ORDER_STATUSES.has(String(o.status ?? o.state ?? '').toLowerCase())).length +
    extractOrders(optionOrdersRaw).filter((o) => OPEN_ORDER_STATUSES.has(String(o.status ?? o.state ?? '').toLowerCase())).length
  return positionCount + pendingCount
}

// get_equity_quotes / get_option_quotes are NOT account-scoped (no account_number in either
// inputSchema) -- but they are NOT symmetric with each other either, confirmed live 2026-08-06:
// get_equity_quotes takes `symbols` (tickers), while get_option_quotes takes `instrument_ids`
// (option instrument UUIDs from get_option_instruments) -- there is no symbol-based lookup for
// options at all. The prior version sent `{symbols: [symbol]}` to BOTH, which means every option
// quote request would have been rejected outright (wrong field name entirely, not just a shape
// mismatch). `matchValue` must be an OCC-resolved option_id for isOption=true, a ticker otherwise --
// see this function's one caller in placeOrder, which now resolves the option instrument BEFORE
// fetching a reference price for exactly this reason.
async function fetchQuotePrice(matchValue: string, isOption: boolean): Promise<number | undefined> {
  const raw = await mcpCall(
    isOption ? 'get_option_quotes' : 'get_equity_quotes',
    isOption ? { instrument_ids: [matchValue] } : { symbols: [matchValue] },
  )
  return extractQuotePrice(raw, matchValue, isOption)
}

// Exported for validate-penny-setup.ts's live-price drift check (2026-08-27) -- reuses this SAME
// verified get_equity_quotes parsing (extractQuotePrice, confirmed live 2026-08-06) rather than a
// second, parallel implementation. Equities only (isOption=false) — penny-stock-trader never
// prices options.
export async function fetchEquityLastTradePrice(symbol: string): Promise<number | undefined> {
  return fetchQuotePrice(symbol, false)
}

async function cancelBrokerOrder(orderId: string, isOption: boolean, accountId: string): Promise<void> {
  await mcpCall(isOption ? 'cancel_option_order' : 'cancel_equity_order', { account_number: accountId, order_id: orderId })
}

// ── Gap 2 fix (2026-08-06 code audit) ───────────────────────────────────
// robinhood_cancel_order used to call cancelBrokerOrder immediately, with no status lookup at all.
// Because Robinhood has no OTOCO/bracket order (see the "Fill polling" section comment below), the
// protective stop placed after an entry fills is a completely standalone order -- nothing ties it
// to the entry the way Tradier's OTOCO parent ties itself to its own legs. Cancelling that stop is
// therefore not "cancel a working order", it is "remove the one thing standing between a real,
// funded position and the open market" -- one tool call, no confirmation code (cancel was
// deliberately left ungated on the premise that cancelling only reduces risk), no warning.
//
// The now-deleted tradier.ts had an analogous guard (git show HEAD:agent_chat_ui/api/_lib/
// tradier.ts, the tradier_cancel_order case) but it answered a different question: whether the
// order BEING CANCELLED (the OTOCO PARENT, i.e. the entry itself) had already filled, because on
// Tradier cancelling a filled parent cascades and cancels its own stop/target legs along with it.
// Robinhood has no parent/leg relationship at all -- the order being cancelled here typically IS
// the stop, sitting as its own independent working order. The equivalent question is: is this
// order a stop, and if so, is there a live position it is presumably protecting right now?
async function checkCancelSafety(orderId: string, isOption: boolean, accountId: string): Promise<{ refuse: boolean; reason?: string }> {
  let order: Record<string, unknown> | undefined
  try {
    const raw = await mcpCall(isOption ? 'get_option_orders' : 'get_equity_orders', { account_number: accountId })
    order = extractOrders(raw).find((o) => String(o.id ?? o.order_id) === orderId)
  } catch (err) {
    // FAIL CLOSED on a lookup failure -- the opposite of tradier_cancel_order's choice, and
    // deliberately so. Tradier failed OPEN because its check was one narrow question (is THIS
    // order already filled?) sitting inside an atomic bracket, and the failure mode it was guarding
    // against was stranding a legitimate cancel of a still-unfilled entry behind a flaky read --
    // the common case there. Here, a false "allow" on a lookup failure can strip the ONLY
    // protection a real position has, with no bracket, no atomicity, and nothing else in the system
    // to notice or recover. Given this arms a real account tomorrow morning, an inconvenienced
    // retry on a transient failure is the side to be wrong on, not a silently unprotected position.
    const message = err instanceof Error ? err.message : String(err)
    return {
      refuse: true,
      reason:
        `Cancel refused: could not look up order ${orderId} to confirm cancelling it is safe (${message}). ` +
        'Refusing rather than risk stripping a protective stop off a funded position blind -- retry, or check ' +
        'robinhood_get_orders / robinhood_get_positions manually first.',
    }
  }

  if (!order) {
    // Same fail-closed reasoning as the lookup-failure branch above -- an order this tool cannot
    // find is one it cannot classify as safe to cancel.
    return {
      refuse: true,
      reason:
        `Cancel refused: order ${orderId} was not found in the current ${isOption ? 'option' : 'equity'} order ` +
        'list, so this tool cannot confirm it is not a protective stop on an open position. Retry, or check ' +
        'robinhood_get_orders / robinhood_get_positions manually first.',
    }
  }

  // Robinhood read-back orders carry 'type' ('market'|'limit') and a SEPARATE 'trigger'
  // ('immediate'|'stop') field -- there is no literal 'stop_market' value on a read-back order the
  // way there is on the place_*/BrokerOrderSpec request side (confirmed by the 2026-08-06 tools/list
  // dump's own field docs: "Recover the user-facing order type from type+trigger... market+stop=
  // stop_market"). stop_price is also checked, defensively, in case trigger is ever omitted -- this
  // module never builds a stop order without a stop_price, and every stop this file has ever placed
  // is exactly the kind of order this check exists to protect.
  const trigger = String(order.trigger ?? '').toLowerCase()
  const stopPriceRaw = order.stop_price
  const hasStopPrice = stopPriceRaw !== null && stopPriceRaw !== undefined && String(stopPriceRaw) !== ''
  const isStopOrder = trigger === 'stop' || hasStopPrice
  if (!isStopOrder) {
    // The common, easy, genuinely risk-reducing case this must stay easy for: cancelling a plain
    // working entry order that has not filled. Nothing is protecting a position yet, so there is
    // nothing to strip.
    return { refuse: false }
  }

  try {
    if (isOption) {
      // Option orders carry no OCC-style symbol -- match to a position via option_id (the same
      // instrument UUID both the order's legs and get_option_positions key on), never via a symbol
      // string. findOpenPosition's OCC-symbol matching does not apply to this lookup at all.
      const legs = Array.isArray(order.legs) ? (order.legs as Record<string, unknown>[]) : []
      const optionId = legs.find((leg) => typeof leg.option_id === 'string')?.option_id as string | undefined
      if (!optionId) {
        return {
          refuse: true,
          reason:
            `Cancel refused: order ${orderId} looks like a stop order (trigger=stop / stop_price set) but its ` +
            'option_id could not be read from the order legs, so this tool cannot confirm whether cancelling it ' +
            'would leave a position unprotected.',
        }
      }
      const raw = await mcpCall('get_option_positions', { account_number: accountId, nonzero: true })
      const stillOpen = extractPositions(raw).some((p) => p.option_id === optionId && Number(p.quantity) !== 0)
      if (stillOpen) {
        return {
          refuse: true,
          reason:
            `Cancel refused: order ${orderId} is a stop order protecting an OPEN option position ` +
            `(${order.chain_symbol ?? 'unknown chain'}). Robinhood has no OTOCO -- this stop is the ONLY thing ` +
            'standing between that position and the open market. Cancelling it would leave a real, funded ' +
            'position unprotected. Use robinhood_close_position to exit instead; to move the stop, close and ' +
            're-enter.',
        }
      }
      return { refuse: false }
    }
    const symbol = String(order.symbol ?? '')
    if (!symbol) {
      return {
        refuse: true,
        reason:
          `Cancel refused: order ${orderId} looks like a stop order (trigger=stop / stop_price set) but had no ` +
          'symbol, so this tool cannot confirm whether cancelling it would leave a position unprotected.',
      }
    }
    const raw = await mcpCall('get_equity_positions', { account_number: accountId })
    const stillOpen = extractPositions(raw).some(
      (p) => String(p.symbol ?? '').toUpperCase() === symbol.toUpperCase() && Number(p.quantity ?? 0) !== 0,
    )
    if (stillOpen) {
      return {
        refuse: true,
        reason:
          `Cancel refused: order ${orderId} is a stop order protecting an OPEN position in ${symbol}. Robinhood ` +
          'has no OTOCO -- this stop is the ONLY thing standing between that position and the open market. ' +
          'Cancelling it would leave a real, funded position unprotected. Use robinhood_close_position to exit ' +
          'instead; to move the stop, close and re-enter.',
      }
    }
    return { refuse: false }
  } catch (err) {
    // Same fail-closed reasoning as the top-level lookup failure -- this is a SECOND network call
    // (the position read), and a failure here leaves the same blind spot.
    const message = err instanceof Error ? err.message : String(err)
    return {
      refuse: true,
      reason:
        `Cancel refused: order ${orderId} looks like a stop order, but checking whether it currently protects an ` +
        `open position failed (${message}). Refusing rather than risk stripping protection off a real position ` +
        'blind.',
    }
  }
}

// Adjacent finding while implementing the Gap 1 clamp fix below (2026-08-06 code audit):
// get_equity_positions' real inputSchema (confirmed live 2026-08-06) has NO `nonzero` field and
// declares `additionalProperties: false` -- only get_option_positions defines `nonzero`. This call
// used to send `nonzero: true` unconditionally, including on the equity branch, which is exactly
// the kind of extra field the "Query helpers" section comment above already documents the real
// server as rejecting (that comment is what the account_number-vs-account_id fix was built from).
// Left unfixed, this would make robinhood_close_position fail on every real equity position before
// it ever reached the qty-clamp logic Gap 1 adds below -- so it is fixed here alongside it rather
// than shipped as a second, silent gap discovered too late to matter.
async function findOpenPosition(symbol: string, isOption: boolean, accountId: string): Promise<Record<string, unknown> | undefined> {
  const raw = await mcpCall(
    isOption ? 'get_option_positions' : 'get_equity_positions',
    isOption ? { account_number: accountId, nonzero: true } : { account_number: accountId },
  )
  const positions = extractPositions(raw)
  return positions.find((p) => String(p.symbol ?? p.option_symbol ?? '').toUpperCase() === symbol.toUpperCase())
}

// ── Fill polling ───────────────────────────────────────────────────────────
// Robinhood has no OTOCO/bracket order class ("Robinhood Financial doesn't currently support
// bracket orders" -- their own docs), so the entry and its protective stop are two separate
// broker calls. Polling happens inside the SAME tool call (seconds, not a cron) so the stop can
// be attached the moment the entry is confirmed filled, rather than leaving a filled position
// unprotected for an unbounded window between now and some future check-in.
const FILL_POLL_ATTEMPTS = 6
const FILL_POLL_DELAY_MS = 500
const STOP_PLACEMENT_RETRIES = 3
// 'voided' added 2026-08-06 -- confirmed real terminal-unfilled state for both order types (see
// OPEN/CLOSED_ORDER_STATUSES' comment above for the full confirmed enum). 'partially_filled_
// rest_cancelled' (equity-only) is deliberately NOT included here: it means some quantity DID fill
// before the rest was cancelled, which this function's binary filled/not-filled return shape has no
// way to represent honestly -- falling through to 'still_pending' after every poll attempt is a
// disclosed, real gap for that one specific state, not a silent misclassification into either
// bucket.
const TERMINAL_UNFILLED_STATUSES = new Set(['rejected', 'canceled', 'cancelled', 'failed', 'expired', 'voided'])

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms))
}

async function pollUntilFilled(
  orderId: string,
  isOption: boolean,
  accountId: string,
): Promise<{ filled: boolean; terminal: boolean; status: string; fillPrice?: number }> {
  for (let attempt = 0; attempt < FILL_POLL_ATTEMPTS; attempt++) {
    const raw = await mcpCall(isOption ? 'get_option_orders' : 'get_equity_orders', { account_number: accountId })
    const orders = extractOrders(raw)
    const order = orders.find((o) => String(o.id ?? o.order_id) === orderId)
    const status = String(order?.status ?? order?.state ?? 'unknown').toLowerCase()
    if (status === 'filled') {
      const fillPrice = Number(order?.average_price ?? order?.fill_price ?? order?.price)
      return { filled: true, terminal: true, status, fillPrice: Number.isFinite(fillPrice) ? fillPrice : undefined }
    }
    if (TERMINAL_UNFILLED_STATUSES.has(status)) {
      return { filled: false, terminal: true, status }
    }
    if (attempt < FILL_POLL_ATTEMPTS - 1) await sleep(FILL_POLL_DELAY_MS)
  }
  return { filled: false, terminal: false, status: 'still_pending' }
}

// ── Tool schemas (passed to Claude) ─────────────────────────────────────

function ROBINHOOD_TOOLS(): Anthropic.Tool[] {
  const readOnly: Anthropic.Tool[] = [
    {
      name: 'robinhood_get_account',
      description:
        'Get the Robinhood account snapshot: equity, cash, buying power, and day P&L. The login behind this ' +
        'integration may have more than one Robinhood account -- this always targets the same agentic-allowed ' +
        'account order placement trades into; the result label states which account and whether it is tradeable.',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    },
    {
      name: 'robinhood_get_positions',
      description:
        'List all currently open equity and option positions, each tagged with its instrument type, for the same ' +
        'agentic-allowed account order placement trades into.',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    },
    {
      name: 'robinhood_get_orders',
      description:
        'List recent equity and option orders, each tagged with its instrument type, for the same agentic-allowed ' +
        'account order placement trades into. Use status=open for working orders, status=closed for ' +
        'filled/canceled/rejected history.',
      input_schema: {
        type: 'object' as const,
        properties: {
          status: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Order status filter. Defaults to "open".' },
          limit: { type: 'number', description: 'Max orders to return (default 50).' },
        },
        required: [],
      },
    },
    {
      name: 'robinhood_get_sector_performance',
      description:
        'Ranks the 11 SPDR sector ETFs (XLK, XLF, XLE, XLV, XLY, XLP, XLI, XLB, XLC, XLU, XLRE) by real % price ' +
        'change over a recent lookback window, hottest to coldest -- sourced from this live account\'s own feed ' +
        '(one get_equity_historicals call per ETF), not Alpaca. Computed server-side from actual daily closes -- ' +
        'never estimate or guess which sector is hot or cold from memory or training data. PREFER THIS over ' +
        '`alpaca_get_sector_performance` whenever Robinhood credentials are present; the Alpaca version is the ' +
        'fallback for when this connector is unavailable. get_equity_historicals\' field shape is UNVERIFIED ' +
        'against a live schema capture (unlike get_equity_quotes/get_option_chains) -- a symbol that fails to ' +
        'parse reports N/A rather than a guessed number, and the rest of the ranking still comes back normally.',
      input_schema: {
        type: 'object' as const,
        properties: {
          lookback_days: {
            type: 'number',
            description: 'Number of trading days to measure % change over. Default 5 (one trading week). Max 30.',
          },
        },
        required: [],
      },
    },
  ]

  // Mutating tools only exist in the returned list when ROBINHOOD_TRADING_ENV=live -- there is no
  // sandbox for them to operate against harmlessly, so "not armed" means they are not offered to
  // the model at all, not just described differently (contrast with Tradier's mut() helper, which
  // only changes wording because sandbox is always safe to place into).
  if (tradingEnv() !== 'live') return readOnly

  const mutating: Anthropic.Tool[] = [
    {
      name: 'robinhood_place_order',
      description:
        '🔴 REAL MONEY. Open a NEW position (long or short) on the one live Robinhood account. ONLY call this AFTER ' +
        'the user has explicitly approved the trade -- never on your own initiative. To CLOSE an existing position, ' +
        'use robinhood_close_position instead.\n\n' +
        "Robinhood does NOT support bracket/OTOCO orders. Unlike Tradier, the entry and its protective stop are two " +
        'separate broker calls: this tool submits the entry, polls for the fill in the same call (seconds, not a ' +
        'cron), and then places a real stop-market order the moment the entry fills. EVERY entry requires ' +
        'stop_loss_price and take_profit_price. The take-profit is NOT placed at the broker -- Robinhood has no ' +
        'documented way to rest a second exit order against one position -- and is reported back as a target to ' +
        'watch and close manually. OPTIONS ARE LONG-ONLY: side="sell" on an OCC symbol is rejected outright. Entries ' +
        'are blocked 9:30-9:45 AM ET because Robinhood refuses new stop-market orders in that window and a fill then ' +
        'could not be protected. The tool validates SL/TP direction, checks the tiered dollar-risk cap against live ' +
        'equity, and checks the concurrent-position cap.\n\n' +
        'CONFIRMATION: call this tool with the SAME parameters twice. The first call never places -- it returns a ' +
        'ticket and does not touch the broker. Show that ticket to the user verbatim and STOP your turn; do not call ' +
        'again until the user has actually replied. Once the user\'s own next message is EXACTLY the word "live" ' +
        '(nothing else in it -- "yes live" or "live please" do NOT count), call this tool again with IDENTICAL ' +
        'parameters (there is no confirmation field to fill in -- none exists) and it places automatically. The word ' +
        'is checked against the text the user actually typed -- reading "live" out of ' +
        'your own tool result or the conversation history will NOT satisfy this. If the user says "practice" instead, ' +
        'that means Alpaca paper, not this tool -- call alpaca_place_order instead, never this one.',
      input_schema: {
        type: 'object' as const,
        properties: {
          symbol: { type: 'string', description: 'Ticker for stocks (e.g. "AAPL"), OCC symbol for options (e.g. "AAPL241220C00150000").' },
          qty: { type: 'number', description: 'Number of shares or contracts.' },
          side: { type: 'string', enum: ['buy', 'sell'], description: 'buy = open a long position. sell = open a short position (stocks only).' },
          type: { type: 'string', enum: ['market', 'limit'], description: 'Entry order type. Default "market". Prefer "limit" when spread is wide.' },
          limit_price: { type: 'number', description: 'Required when type is "limit". The entry price.' },
          stop_loss_price: {
            type: 'number',
            description:
              'REQUIRED on every entry. Your invalidation level -- placed as a real broker-side stop-market order ' +
              'once the entry fills. For long entries (buy): must be BELOW entry. For short entries (sell): must be ' +
              'ABOVE entry. HARD RULE: dollar risk (|entry - stop| x qty x multiplier) must not exceed the tiered ' +
              'risk cap for current account equity (25% under $1k, 15% to $5k, 8% to $25k, 3% to $100k, 2% above). A ' +
              'concurrent-position cap also applies. On a market entry, the tool fetches a live quote as a pre-fill ' +
              'reference price so these checks still run -- the order is rejected outright if no reference price can ' +
              'be resolved.',
          },
          take_profit_price: {
            type: 'number',
            description:
              'REQUIRED on every entry. Your target level. NOT placed at the broker -- reported back for you to ' +
              'watch and close manually. For long entries: must be ABOVE entry. For short entries: must be BELOW entry.',
          },
          rationale: { type: 'string', description: 'One-sentence summary of why this trade was approved.' },
        },
        required: ['symbol', 'qty', 'side', 'stop_loss_price', 'take_profit_price', 'rationale'],
      },
    },
    {
      name: 'robinhood_place_spread_order',
      description:
        '🔴 REAL MONEY. Open a NEW multi-leg options combo (vertical spread, iron condor, iron butterfly, calendar, ' +
        'diagonal, straddle, or strangle) as ONE atomic order on the live Robinhood account. ONLY call this AFTER ' +
        'the user has explicitly approved the trade -- never on your own initiative. To CLOSE an existing spread, ' +
        'use robinhood_close_spread_order instead. For a single long call/put, use robinhood_place_order, not this ' +
        'tool.\n\n' +
        'This tool independently RE-CLASSIFIES the leg structure server-side and computes max loss/profit/' +
        'breakevens itself -- it does not trust strategy_hint or any risk claim you make. Only structurally ' +
        'DEFINED-RISK combinations are accepted: 2-leg vertical spreads, 4-leg iron condors/butterflies (2 puts + ' +
        '2 calls, same expiration, short strikes bracketed by long strikes), calendars/diagonals (short leg nearer-' +
        'dated than the long leg -- the only shape whose max loss is rigorously bounded by the debit paid), and ' +
        'long straddles/strangles (both legs long). Anything with an uncovered short leg (a naked short, or a ' +
        'short straddle/strangle) is REJECTED outright -- this tool never places undefined-risk combinations, the ' +
        'same reasoning robinhood_place_order applies to a lone short option.\n\n' +
        'MECHANICS: all legs are submitted together as ONE broker order at a net limit price -- never as separate ' +
        'calls, which would risk filling only one leg and leaving a naked position (exactly what this tool exists ' +
        'to prevent). type is always "limit". There is NO protective stop placed after fill -- a defined-risk ' +
        "combo's maximum loss is already capped by construction, so the ticket states max loss instead of a stop " +
        'level. For calendars/diagonals specifically: close the position before the SHORT (nearer-dated) leg\'s own ' +
        'expiration -- this is an assignment-risk/operational rule, not a max-loss dependency, but it must still be ' +
        'followed.\n\n' +
        '⚠️ UNVERIFIED FIELD SHAPE: the exact multi-leg payload fields (direction enum, per-leg ratio field) are ' +
        "built from Robinhood's documented single-leg schema note that legs 2+ require a direction field, but have " +
        'NOT been confirmed against a live tools/list capture. If this tool ever returns a broker-side schema ' +
        'rejection, stop and report it verbatim rather than retrying with guessed field names.\n\n' +
        'CONFIRMATION: same two-call protocol as robinhood_place_order -- call with identical parameters twice; ' +
        'the first call returns a ticket only, the second (after the user\'s next message is EXACTLY the word ' +
        '"live") places it.',
      input_schema: {
        type: 'object' as const,
        properties: {
          legs: {
            type: 'array',
            description:
              '2 or 4 legs. Each: {occSymbol: OCC option symbol, side: "buy"|"sell"}. Every leg must share the ' +
              'same underlying. The structure (vertical/condor/butterfly/calendar/diagonal/straddle/strangle) is ' +
              'derived from the legs themselves, not declared.',
            items: {
              type: 'object',
              properties: {
                occSymbol: { type: 'string', description: 'OCC option symbol, e.g. "AAPL241220C00150000".' },
                side: { type: 'string', enum: ['buy', 'sell'] },
              },
              required: ['occSymbol', 'side'],
            },
          },
          quantity: { type: 'number', description: 'Number of spread units (each leg\'s actual contract count is this × the leg\'s own ratio, currently always 1).' },
          net_price: {
            type: 'number',
            description:
              'The combo\'s net price per share (before the 100x contract multiplier), always >= 0. Whether this ' +
              'is a debit paid or credit received is determined by the classified structure, not by this field\'s ' +
              'sign -- there is nothing for you to get backwards here. REJECTED if this price is structurally ' +
              'impossible (e.g. >= the spread width for a vertical).',
          },
          strategy_hint: {
            type: 'string',
            description: 'Optional, informational only -- e.g. "bull call debit spread". The server re-derives the real structure independently and ignores this for risk math.',
          },
          rationale: { type: 'string', description: 'One-sentence summary of why this trade was approved.' },
        },
        required: ['legs', 'quantity', 'net_price', 'rationale'],
      },
    },
    {
      name: 'robinhood_cancel_order',
      description:
        '🔴 REAL MONEY. Cancel a working (not yet filled) equity or option order by its Robinhood order ID. Refuses ' +
        'to cancel a stop order that is currently protecting an open position -- Robinhood has no OTOCO, so that ' +
        'stop is the only thing standing between the position and the open market. Use robinhood_close_position to ' +
        'exit instead.',
      input_schema: {
        type: 'object' as const,
        properties: {
          order_id: { type: 'string', description: 'Robinhood order ID.' },
          instrument: { type: 'string', enum: ['equity', 'option'], description: 'Which order book the order lives in.' },
        },
        required: ['order_id', 'instrument'],
      },
    },
    {
      name: 'robinhood_close_position',
      description:
        '🔴 REAL MONEY. Market-close an open position by symbol (or OCC option symbol). Looks up the position to ' +
        'determine long/short and closes in the correct direction.',
      input_schema: {
        type: 'object' as const,
        properties: {
          symbol: { type: 'string', description: 'Ticker or OCC option symbol.' },
          qty: {
            type: 'number',
            description:
              'Optional partial close size. Defaults to the full position. Clamped to the quantity actually held ' +
              '-- a value larger than the position would otherwise close it and open a new position in the ' +
              'opposite direction with no stop; the result text says so if this happens.',
          },
        },
        required: ['symbol'],
      },
    },
    {
      name: 'robinhood_close_spread_order',
      description:
        '🔴 REAL MONEY. Close an open multi-leg spread (opened via robinhood_place_spread_order) by submitting ALL ' +
        'legs together as one atomic closing combo order at a net limit price. Ungated -- no confirmation code ' +
        'needed, same as robinhood_close_position, since closing only ever reduces risk. If the atomic combo close ' +
        'cannot be submitted, this tool falls back to closing the SHORT leg(s) first (eliminates the unbounded-risk ' +
        'side immediately) and then the long leg(s) -- never the reverse order, which could leave a naked short ' +
        'exposed even briefly.',
      input_schema: {
        type: 'object' as const,
        properties: {
          legs: {
            type: 'array',
            description: 'The same legs the spread was opened with: [{occSymbol, side}]. side here is the ORIGINAL opening side -- the tool computes the correct closing side itself.',
            items: {
              type: 'object',
              properties: {
                occSymbol: { type: 'string' },
                side: { type: 'string', enum: ['buy', 'sell'] },
              },
              required: ['occSymbol', 'side'],
            },
          },
          quantity: { type: 'number', description: 'Number of spread units to close. Defaults to the full open quantity for these legs if omitted.' },
          net_price: { type: 'number', description: 'Net limit price per share for the closing combo. If omitted, submits at market.' },
        },
        required: ['legs'],
      },
    },
  ]

  return [...readOnly, ...mutating]
}

// ── Tool execution ──────────────────────────────────────────────────────

export interface ToolResult {
  content: string
  is_error?: boolean
}

export const ROBINHOOD_TOOL_NAMES: readonly string[] = [
  'robinhood_get_account',
  'robinhood_get_positions',
  'robinhood_get_orders',
  'robinhood_get_sector_performance',
  'robinhood_place_order',
  'robinhood_place_spread_order',
  'robinhood_cancel_order',
  'robinhood_close_position',
  'robinhood_close_spread_order',
]

// Capturing groups added on top of the original validate-only pattern so OCC parsing (below) reuses
// this single source of truth instead of a second regex -- .test() elsewhere in this file is
// unaffected by the added groups.
const OCC_PATTERN = /^([A-Z]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/

interface ParsedOccSymbol {
  underlying: string
  expirationDate: string // YYYY-MM-DD
  optionType: 'call' | 'put'
  strikePrice: string // e.g. '150.0000' -- get_option_instruments' strike_price is an exact-match string
}

// OCC strikes are always encoded as a 2-digit century assumption: the 8-digit expiry/strike fields
// have no century of their own, and every contract this integration could plausibly be asked to
// resolve expires in the 2000s, so "20" + the 2-digit year is unambiguous for the life of this code.
function parseOccSymbol(symbol: string): ParsedOccSymbol | undefined {
  const match = OCC_PATTERN.exec(symbol)
  if (!match) return undefined
  const [, underlying, yy, mm, dd, cp, strikeDigits] = match
  // OCC strike encoding is the strike price x 1000 as an 8-digit integer (e.g. 00150000 -> 150.000,
  // 00150500 -> 150.500) -- get_option_instruments' own example ('150.0000') uses 4 decimal places.
  const strikePrice = (Number(strikeDigits) / 1000).toFixed(4)
  return {
    underlying,
    expirationDate: `20${yy}-${mm}-${dd}`,
    optionType: cp === 'C' ? 'call' : 'put',
    strikePrice,
  }
}

// Verified against a live get_option_instruments response, 2026-08-06 (chain_symbol=AAPL,
// expiration_dates=2026-09-18, type=call, state=active, tradability=tradable -> 93 real contracts
// came back): the real shape is `{data: {instruments: [...]}, guide}`, matching the item fields
// (id, chain_id, chain_symbol, strike_price, trade_value_multiplier, min_ticks, ...) this file's
// resolveOptionInstrument already assumed. Same wrapper as every other tool in this file.
function extractOptionInstruments(raw: unknown): Record<string, unknown>[] {
  const data = (raw as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined
  const list = data?.instruments
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : []
}

interface ResolvedOptionInstrument {
  optionId: string
  underlyingType: string
  chainSymbol: string
}

// Diagnostic-only, read-only re-query fired solely to enrich a zero-match error -- never affects
// order placement. Drops the strike_price filter (the one dimension most likely to be the actual
// mismatch, e.g. a strike that simply isn't listed) so the caller sees what strikes ARE tradable
// for that underlying/expiration/type instead of a bare "found nothing". If this re-query itself
// fails, that's reported inline rather than thrown -- a diagnostic failure must never mask or
// replace the original resolution error.
async function describeAvailableStrikes(parsed: ParsedOccSymbol): Promise<string> {
  try {
    const raw = await mcpCall('get_option_instruments', {
      chain_symbol: parsed.underlying,
      expiration_dates: parsed.expirationDate,
      type: parsed.optionType,
      tradability: 'tradable',
    })
    const instruments = extractOptionInstruments(raw)
    if (instruments.length === 0) {
      return `Diagnostic: zero tradable ${parsed.optionType} instruments at all for ${parsed.underlying} expiring ` +
        `${parsed.expirationDate} -- that expiration may not be listed/tradable on Robinhood, independent of strike.`
    }
    const strikes = instruments
      .map((i) => (typeof i.strike_price === 'string' ? Number(i.strike_price) : undefined))
      .filter((n): n is number => n !== undefined && Number.isFinite(n))
      .sort((a, b) => a - b)
    const target = Number(parsed.strikePrice)
    const nearest = [...strikes].sort((a, b) => Math.abs(a - target) - Math.abs(b - target)).slice(0, 8).sort((a, b) => a - b)
    return `Diagnostic: ${instruments.length} tradable ${parsed.optionType} instrument(s) exist for ${parsed.underlying} ` +
      `${parsed.expirationDate}; nearest listed strikes to ${parsed.strikePrice}: [${nearest.join(', ')}].`
  } catch (err) {
    return `Diagnostic re-query also failed: ${err instanceof Error ? err.message : String(err)}`
  }
}

// Same diagnostic intent as describeAvailableStrikes, for the opposite failure mode: instead of
// too few matches, too many. Surfaces the fields most likely to distinguish otherwise-identical-
// looking instruments (state/tradability/chain_id/multiplier) so a real duplicate-listing cause is
// visible instead of just a count.
function describeDuplicateInstruments(instruments: Record<string, unknown>[]): string {
  const rows = instruments.map((inst, idx) => {
    const fields = ['id', 'state', 'tradability', 'chain_id', 'trade_value_multiplier', 'underlying_type']
      .map((key) => `${key}=${JSON.stringify(inst[key])}`)
      .join(', ')
    return `  [${idx}] ${fields}`
  })
  return `Diagnostic -- matched instruments:\n${rows.join('\n')}`
}

// OCC -> option_id resolution. The integration carries a bare OCC symbol end to end (it is the only
// representation available for an option at all in the tool inputs this app defines), but
// place_option_order/review_option_order address a contract exclusively by this instrument UUID --
// there is no OCC-symbol path anywhere in the real schema. Zero or multiple matches both REJECT
// rather than guess: placing into the wrong contract is a real-money mistake this integration would
// have no way to detect after the fact.
//
// `cache` is deliberately per-call (created fresh by each caller, e.g. once per placeOrder()
// invocation), never module-level: an option instrument UUID is stable, but caching it beyond a
// single logical order buys nothing (the resolution is one cheap read call) and risks a stale UUID
// silently surviving into an unrelated later order if Robinhood ever reissues/retires an instrument
// -- an extra lookup is a far cheaper failure mode than a wrong-contract fill.
async function resolveOptionInstrument(occSymbol: string, cache: Map<string, ResolvedOptionInstrument>): Promise<ResolvedOptionInstrument> {
  const cached = cache.get(occSymbol)
  if (cached) return cached

  const parsed = parseOccSymbol(occSymbol)
  if (!parsed) {
    throw new Error(`"${occSymbol}" is not a recognizable OCC option symbol (expected e.g. AAPL241220C00150000).`)
  }

  const raw = await mcpCall('get_option_instruments', {
    chain_symbol: parsed.underlying,
    expiration_dates: parsed.expirationDate,
    strike_price: parsed.strikePrice,
    type: parsed.optionType,
    tradability: 'tradable',
  })
  const instruments = extractOptionInstruments(raw)

  if (instruments.length === 0) {
    const detail = await describeAvailableStrikes(parsed)
    throw new Error(
      `No tradable Robinhood option instrument matches ${occSymbol} (chain_symbol=${parsed.underlying}, ` +
        `expiration=${parsed.expirationDate}, strike=${parsed.strikePrice}, type=${parsed.optionType}) -- refusing ` +
        `to guess. The order was not placed. ${detail}`,
    )
  }
  if (instruments.length > 1) {
    throw new Error(
      `${instruments.length} tradable Robinhood option instruments matched ${occSymbol} -- ambiguous, refusing to ` +
        `guess which contract to trade. The order was not placed. ${describeDuplicateInstruments(instruments)}`,
    )
  }

  const match = instruments[0]
  const id = match.id
  if (typeof id !== 'string' || !id) {
    throw new Error(`Matched Robinhood option instrument for ${occSymbol} had no usable id: ${JSON.stringify(match)}`)
  }
  const resolved: ResolvedOptionInstrument = {
    optionId: id,
    underlyingType: typeof match.underlying_type === 'string' ? match.underlying_type : 'equity',
    chainSymbol: parsed.underlying,
  }
  cache.set(occSymbol, resolved)
  return resolved
}

export async function executeRobinhoodTool(
  name: string,
  input: Record<string, unknown>,
  // The raw text the human typed this turn -- required by the live-money confirmation gate (see
  // live-confirm.ts). Optional so callers that genuinely have no user message on hand still
  // compile; the gate itself fails closed when it is absent.
  ctx?: { userMessage?: string },
): Promise<ToolResult> {
  try {
    switch (name) {
      case 'robinhood_get_account': {
        const { accountId, accountsRaw, portfolioRaw, tradeable, agenticCount } = await fetchAccountSnapshot()
        return {
          content: `${accountLabel(accountId, { tradeable, agenticCount })}\n${JSON.stringify({ account: accountsRaw, portfolio: portfolioRaw }, null, 2)}`,
        }
      }
      case 'robinhood_get_positions': {
        const { accountId, positions, tradeable, agenticCount } = await fetchAllPositions()
        return { content: `${accountLabel(accountId, { tradeable, agenticCount })}\n${JSON.stringify(positions, null, 2)}` }
      }
      case 'robinhood_get_orders': {
        const statusFilter = (input.status as string) ?? 'open'
        const limit = (input.limit as number) ?? 50
        const { accountId, orders, tradeable, agenticCount } = await fetchAllOrders()
        const filtered = filterOrdersByStatus(orders, statusFilter)
        return { content: `${accountLabel(accountId, { tradeable, agenticCount })}\n${JSON.stringify(filtered.slice(0, limit), null, 2)}` }
      }
      case 'robinhood_get_sector_performance': {
        const rawLookback = Number(input.lookback_days)
        const lookbackDays = Number.isFinite(rawLookback) ? Math.min(Math.max(Math.trunc(rawLookback), 1), 30) : 5
        const barsBySymbol = await fetchRobinhoodSectorBars(lookbackDays)
        const ranked = rankSectorBars(barsBySymbol)
        return { content: `${accountLabel()}\n${formatSectorPerformance(ranked, lookbackDays)}` }
      }
      case 'robinhood_place_order':
        return await placeOrder(input, ctx)
      case 'robinhood_place_spread_order':
        return await placeSpreadOrder(input, ctx)
      case 'robinhood_close_spread_order':
        return await closeSpreadOrder(input)
      case 'robinhood_cancel_order': {
        if (tradingEnv() !== 'live') {
          return { content: `${accountLabel()}\nRobinhood trading is not enabled (ROBINHOOD_TRADING_ENV is not "live").`, is_error: true }
        }
        const orderId = String(input.order_id ?? '')
        const instrument = String(input.instrument ?? '')
        if (!orderId) {
          return { content: `${accountLabel()}\norder_id is required.`, is_error: true }
        }
        if (instrument !== 'equity' && instrument !== 'option') {
          return { content: `${accountLabel()}\nInvalid instrument: "${instrument}". Must be "equity" or "option".`, is_error: true }
        }
        // cancel_equity_order/cancel_option_order require account_number (2026-08-06 dump) and
        // reject a mismatch against the order's owning account -- resolveTradingAccount() (not the
        // looser resolveAccount()) since this is the same agentic_allowed=true-only path every
        // other mutating call in this file uses.
        let cancelAccountId: string
        try {
          cancelAccountId = await resolveTradingAccount()
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return { content: `${accountLabel()}\nCould not cancel ${orderId}: could not resolve the Robinhood trading account: ${message}`, is_error: true }
        }
        const guard = await checkCancelSafety(orderId, instrument === 'option', cancelAccountId)
        if (guard.refuse) {
          return { content: `${accountLabel(cancelAccountId)}\n${guard.reason}`, is_error: true }
        }
        await cancelBrokerOrder(orderId, instrument === 'option', cancelAccountId)
        return { content: `${accountLabel(cancelAccountId)}\nCanceled order ${orderId}.` }
      }
      case 'robinhood_close_position':
        return await closePosition(input)
      default:
        return { content: `Unknown Robinhood tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `${accountLabel()} Robinhood error: ${message}`, is_error: true }
  }
}

// ── Order placement (with safety checks) ────────────────────────────────

async function placeOrder(input: Record<string, unknown>, ctx?: { userMessage?: string }): Promise<ToolResult> {
  let knownAccountId: string | undefined
  const respond = (content: string, isError: boolean): ToolResult => ({
    content: `${accountLabel(knownAccountId)}\n${content}`,
    is_error: isError,
  })

  // Robinhood has no sandbox: this is the entire "is trading armed" gate. It is defense in
  // depth against a stale/cached tool definition reaching this function directly -- the tool
  // itself is already omitted from ROBINHOOD_TOOLS() whenever this would be true.
  if (tradingEnv() !== 'live') {
    return respond(
      'Robinhood trading is not enabled. Set ROBINHOOD_TRADING_ENV=live (the exact string -- unset, wrong case, or a ' +
        'typo all stay off) before placing orders.',
      true,
    )
  }

  const symbol = String(input.symbol ?? '').toUpperCase()
  const qty = Number(input.qty)
  const side = String(input.side)
  const type = ((input.type as string) ?? 'market') as string
  const limitPrice = input.limit_price !== undefined ? Number(input.limit_price) : undefined
  const stopLossPrice = input.stop_loss_price !== undefined ? Number(input.stop_loss_price) : undefined
  const takeProfitPrice = input.take_profit_price !== undefined ? Number(input.take_profit_price) : undefined
  const rationale = (input.rationale as string) ?? 'no rationale'

  // 1. Input validation.
  if (!symbol) {
    return respond('symbol is required.', true)
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    return respond(`Invalid qty: ${input.qty}`, true)
  }
  if (side !== 'buy' && side !== 'sell') {
    return respond(`Invalid side: ${side}. Must be "buy" or "sell".`, true)
  }
  if (type !== 'market' && type !== 'limit') {
    return respond(`Invalid type: ${type}. Entries must be "market" or "limit".`, true)
  }
  if (type === 'limit' && limitPrice === undefined) {
    return respond('limit_price is required when type is "limit".', true)
  }

  const isOption = OCC_PATTERN.test(symbol)
  const isLong = side === 'buy'
  const directionLabel = isLong ? 'long' : 'short'

  // Options are long-only: a resting stop-loss on the broker is not a guarantee, and naked short
  // premium's max loss is unbounded if price gaps through it -- the dollar-risk cap below does
  // not (and cannot) account for that. Same reasoning as Tradier's identical guard.
  if (isOption && !isLong) {
    return respond(
      `Trade rejected: selling to open a single-leg option (${symbol}) is undefined-risk -- max loss is unbounded if ` +
        'price gaps through the stop, which the dollar-risk cap below does not account for. This integration only ' +
        'supports long options (buy) plus long/short stock.',
      true,
    )
  }

  // 2. Stop and target both required on every entry.
  if (stopLossPrice === undefined) {
    return respond('Trade rejected: stop_loss_price is required on every entry. Define your invalidation before placing.', true)
  }
  if (takeProfitPrice === undefined) {
    return respond('Trade rejected: take_profit_price is required on every entry. Define your target before placing.', true)
  }

  // 3. Opening-cross stop-order blackout. Cheap and deterministic -- checked before any network
  // call, since there is no reason to spend a quote/equity fetch on an order that could not be
  // protected regardless of how it prices out.
  if (isInStopRestrictedWindow()) {
    return respond(
      'Trade rejected: entries are blocked between 9:30 and 9:45 AM ET. Robinhood refuses new stop-market orders in ' +
        'this window, and this integration has no way to protect a fill with a stop until one is accepted. Retry ' +
        'after 9:45 AM ET.',
      true,
    )
  }

  // OCC symbol -> option_id resolution (options only). Resolved once, up front -- BEFORE the
  // reference-price fetch below, not after -- because get_option_quotes addresses a contract
  // exclusively by this instrument UUID (confirmed live 2026-08-06: it has no symbol-based lookup
  // at all, unlike get_equity_quotes), so a market option entry cannot get a reference price without
  // this resolution happening first. Reused for the pre-trade review AND every broker call this
  // order flow makes (entry, protective stop, emergency close) via optionIdCache -- Robinhood
  // addresses options exclusively by this instrument UUID, never by the OCC symbol string this
  // integration otherwise carries end to end. Also done before the confirmation gate further down
  // so an unresolvable/ambiguous contract rejects outright without ever issuing a code for an order
  // that could never be built, matching this function's existing rule that no code is issued for an
  // order already known to fail.
  const optionIdCache = new Map<string, ResolvedOptionInstrument>()
  let optionId: string | undefined
  let chainSymbol: string | undefined
  let underlyingType: string | undefined
  if (isOption) {
    try {
      const resolved = await resolveOptionInstrument(symbol, optionIdCache)
      optionId = resolved.optionId
      chainSymbol = resolved.chainSymbol
      underlyingType = resolved.underlyingType
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return respond(`Trade rejected: ${message}`, true)
    }
  }

  // 4. Reference-price resolution. A limit entry supplies this directly; a market entry has no
  // ahead-of-fill price, so a live quote stands in. If no usable price comes back, fail safe
  // (reject) rather than size/gate the order on a guess -- the same fix Tradier's market-order
  // path needed after its risk gating was found to be skippable entirely on a market order.
  let entry: number | undefined
  const isQuoteReference = limitPrice === undefined
  if (!isQuoteReference) {
    entry = limitPrice
  } else {
    try {
      entry = await fetchQuotePrice(isOption ? optionId! : symbol, isOption)
    } catch {
      // entry stays undefined -- the fail-safe check right below rejects the order
    }
  }
  if (entry === undefined || !Number.isFinite(entry)) {
    return respond(
      `Trade rejected: this is a market entry with no supplied limit_price, and the dollar-risk cap could not be ` +
        `evaluated without a reference price -- the live quote fetch for ${symbol} failed or returned no usable ` +
        'price. Retry, or supply a limit_price so the order can be gated on a known price.',
      true,
    )
  }
  const referenceLabel = isQuoteReference ? 'reference price (quote-derived, not the guaranteed fill)' : 'entry'

  // 5. Direction-aware geometry: long wants SL < entry < TP, short wants TP < entry < SL.
  if (isLong) {
    if (stopLossPrice >= entry) {
      return respond(`Trade rejected: stop_loss_price ($${stopLossPrice}) must be BELOW ${referenceLabel} ($${entry}) for a long.`, true)
    }
    if (takeProfitPrice <= entry) {
      return respond(`Trade rejected: take_profit_price ($${takeProfitPrice}) must be ABOVE ${referenceLabel} ($${entry}) for a long.`, true)
    }
  } else {
    if (stopLossPrice <= entry) {
      return respond(`Trade rejected: stop_loss_price ($${stopLossPrice}) must be ABOVE ${referenceLabel} ($${entry}) for a short.`, true)
    }
    if (takeProfitPrice >= entry) {
      return respond(`Trade rejected: take_profit_price ($${takeProfitPrice}) must be BELOW ${referenceLabel} ($${entry}) for a short.`, true)
    }
  }

  let accountId: string
  try {
    accountId = await resolveTradingAccount()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return respond(`Trade rejected: could not resolve the Robinhood trading account: ${message}`, true)
  }
  knownAccountId = accountId

  // 6. Tiered dollar-risk cap, measured against CURRENT live equity. Unlike Tradier's balances
  // lookup -- which fails OPEN because Tradier's own order-preview call is still a backstop --
  // Robinhood's MCP surface has no documented equivalent server-side check to fall back on, so a
  // failed equity read fails CLOSED here.
  let equity: number
  try {
    const portfolioRaw = await mcpCall('get_portfolio', { account_number: accountId })
    equity = equityFromPortfolio(portfolioRaw)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return respond(`Trade rejected: could not resolve account equity to evaluate the risk cap: ${message}`, true)
  }

  const { pct: riskPct, maxConcurrent, tierLabel } = tierForEquity(equity)
  const stopMultiplier = isOption ? 100 : 1
  const stopDistance = Math.abs(entry - stopLossPrice)
  const dollarRisk = stopDistance * qty * stopMultiplier
  const maxRisk = equity * (riskPct / 100)
  if (dollarRisk > maxRisk) {
    return respond(
      `Trade rejected: dollar risk on this ${directionLabel} ${isOption ? 'option' : 'stock'} entry is ` +
        `$${dollarRisk.toFixed(2)} (${((dollarRisk / equity) * 100).toFixed(2)}% of $${equity.toFixed(2)} equity), ` +
        `exceeds the ${riskPct}% cap for tier ${tierLabel}. Lower qty or tighten the stop. Suggested max qty at this ` +
        `stop = ${Math.floor(maxRisk / Math.max(0.01, stopDistance * stopMultiplier))}.`,
      true,
    )
  }

  // 7. Concurrent-position cap. Falls through on a lookup failure -- same convention as
  // Tradier's: the risk cap above is the primary gate, and a positions/orders read failing
  // should not block an otherwise-valid, already-risk-gated order.
  let concurrentNow = 0
  try {
    concurrentNow = await fetchConcurrentPositionCount(accountId)
  } catch {
    // fall through
  }
  if (concurrentNow + 1 > maxConcurrent) {
    return respond(
      `Trade rejected: would create ${concurrentNow + 1} concurrent positions, exceeds cap of ${maxConcurrent} for ` +
        `tier ${tierLabel} ($${equity.toFixed(2)} equity). Close an existing position before opening a new one, or ` +
        'wait for a pending entry to fill or cancel.',
      true,
    )
  }

  // ── 8. Live-money confirmation gate ────────────────────────────────────
  // Every call that reaches this point is real money -- Robinhood has no sandbox to skip this
  // for. Placed after every risk/geometry/concurrency check above and before the broker call
  // below, same ordering rationale as before: nothing is ever held for confirmation on an order
  // that would have been rejected anyway, and the caps above re-run fresh on redemption.
  //
  // 2026-08-11: replaced the random LIVE-7F3K9Q code with a single spoken word ("live"), per the
  // owner's request -- the code was confusing to relay by hand, and the code's randomness was
  // never the safety property doing the work. The load-bearing check was always, and remains,
  // that confirmation comes from ctx.userMessage -- the human's own next typed message, a channel
  // the model cannot write to (see this function's own ctx doc comment, and claude.ts's matching
  // comment near executeNativeTool). A plain word satisfies that identical property: the model can
  // no more inject "live" into ctx.userMessage than it could inject a random 6-character code.
  // There is no confirmation_token input anymore -- the SAME order params are submitted twice, and
  // the server tells the two calls apart entirely by whether a live-word ticket matching those
  // exact params is currently pending and whether the user's own latest message contains the word.
  const orderParams: OrderParams = {
    account: accountId,
    symbol,
    qty,
    side,
    type,
    limit_price: limitPrice,
    stop_loss_price: stopLossPrice,
    take_profit_price: takeProfitPrice,
  }

  if (!liveStorageReady()) {
    return respond(
      'Trade rejected: live confirmation requires durable storage, and REDIS_URL is not configured. The ticket is ' +
        'issued in one request and confirmed in the next, so without Redis it would be lost between them and this ' +
        'order could never complete. Set REDIS_URL before enabling ROBINHOOD_TRADING_ENV=live.',
      true,
    )
  }

  const ticketText = renderTicket({
    word: 'live',
    account: `Robinhood LIVE (····${accountId.slice(-4)})`,
    symbol,
    side,
    type,
    qty,
    limitPrice,
    entryPriceEstimate: isQuoteReference ? entry : undefined,
    stopLossPrice,
    takeProfitPrice,
    dollarRisk,
    riskPctOfEquity: (dollarRisk / equity) * 100,
    riskTierCapPct: riskPct,
    estimatedCost: entry * qty * (isOption ? 100 : 1),
  })

  const verdict = await verifyConfirmation({ params: orderParams, userMessage: ctx?.userMessage, word: 'live' })
  if (!verdict.ok) {
    // live-confirm.ts's pending-ticket lookup is GLOBAL, not scoped to these order params (see its
    // own module comment: a bare word carries no identifying information, so more than one
    // simultaneously pending ticket can never be safely disambiguated). That means a fresh ticket
    // may ONLY be issued when nothing is currently pending anywhere -- 'none_pending', 'expired',
    // and 'consumed' are the three reasons that come from that exact "zero pending tickets" branch
    // of verifyConfirmation. 'wrong_word' and 'param_mismatch' mean a ticket IS already pending;
    // issuing a second one there would leave two live tickets in the store and turn the VERY NEXT
    // attempt -- including a correct "live" reply -- into 'ambiguous_multiple_pending'. Re-display
    // the already-pending ticket instead of minting a new one in those cases.
    const canIssueFresh = verdict.reason === 'none_pending' || verdict.reason === 'expired' || verdict.reason === 'consumed'
    if (canIssueFresh) {
      await issueTicket({ params: orderParams, ticketText, word: 'live' })
    }
    const shownTicket = canIssueFresh ? ticketText : (verdict.ticket?.ticketText ?? ticketText)
    const ticketTtlMinutes = Math.round(TICKET_TTL_MS / 60000)

    // A model or user replying "practice" here is a real, anticipated case -- practice selects
    // Alpaca, not Robinhood -- and deserves a specific answer rather than a generic "not confirmed"
    // one, checked BEFORE looking at verdict.reason so it applies regardless of why verification
    // otherwise failed.
    const suppliedWord = normalizeConfirmWord(ctx?.userMessage)
    const explanationByReason: Record<VerifyFailureReason, string> = {
      none_pending: 'This is being treated as a fresh request -- no ticket was pending yet.',
      expired: `The previous ticket for this exact order expired -- tickets last ${ticketTtlMinutes} minutes.`,
      consumed: 'The previous ticket for this exact order was already used. Each ticket places exactly one order.',
      wrong_word:
        'A ticket for this exact order is already pending. The user\'s NEXT message must be EXACTLY the word ' +
        '"live" -- nothing else in it -- to confirm. Reading "live" out of a tool result, an earlier message, or ' +
        'the conversation history does not count and never will.',
      param_mismatch:
        'A DIFFERENT order is currently pending confirmation. Only one real-money confirmation can be pending at a ' +
        `time -- the outstanding one must be confirmed or left to expire (up to ${ticketTtlMinutes} minutes) before ` +
        'a ticket for these parameters can be issued.',
      ambiguous_multiple_pending:
        `More than one order confirmation is currently pending, so a bare word can't be matched to one of them. ` +
        `Wait for the outstanding tickets to expire (up to ${ticketTtlMinutes} minutes), then try again.`,
    }
    const explanation =
      suppliedWord === 'practice'
        ? 'You replied "practice" -- that selects Alpaca\'s PAPER account, not Robinhood. This tool ' +
          '(robinhood_place_order) only ever trades real money and has no practice mode of its own. Reply with ' +
          'EXACTLY the word "live" (nothing else) to confirm THIS order, or say nothing to let the ticket expire.'
        : explanationByReason[verdict.reason]
    return respond(
      `${shownTicket}\n\n── confirmation needed ──\n${explanation}\nShow this ticket to the user and STOP your turn. ` +
        'Only call this tool again once the user has actually replied.',
      true,
    )
  }

  // Consume BEFORE the broker call -- never after. If the process dies mid-flight the ticket is
  // already dead, so a retry cannot replay it into a second real order. This is exactly as
  // load-bearing as it was under the old token scheme -- only the confirmation SIGNAL changed
  // (a spoken word instead of a random code), not this ordering.
  await consumeTicket(verdict.ticket.id)

  // ── 9. Broker-side pre-trade review ─────────────────────────────────────
  // Placed AFTER consumeTicket, not just after verifyConfirmation, for the same reason ticket
  // consumption sits before submitBrokerOrder below: this is itself a network round-trip to the
  // broker, and a process dying mid-review should not leave a still-valid confirmation lying
  // around to be replayed. The trade-off is explicit and intentional: a review that blocks here
  // has already burned the "live" word the user typed -- the same way a stop-placement failure
  // further down doesn't get to "un-burn" one either. See reviewEntryOrder's own comment for what
  // counts as a block vs. a warning here.
  const entrySpec: BrokerOrderSpec = {
    symbol,
    isOption,
    quantity: qty,
    side: side as 'buy' | 'sell',
    orderType: type as 'market' | 'limit',
    limitPrice,
    optionId,
    chainSymbol,
    underlyingType,
    positionEffect: 'open',
  }
  const review = await reviewEntryOrder(entrySpec, accountId)
  if (review.status === 'blocked') {
    return respond(
      `Trade rejected by Robinhood's own pre-trade review (${isOption ? 'review_option_order' : 'review_equity_order'}): ` +
        `${review.reason}\n\nThis ran after your "live" confirmation was verified and consumed, so that ticket is now ` +
        'burned -- fix the issue and ask for a fresh ticket to retry. No order was placed.',
      true,
    )
  }
  const reviewNote =
    review.status === 'warned'
      ? `\n\n⚠️ Robinhood's pre-trade review flagged this order: ${review.reason}`
      : review.status === 'inconclusive'
        ? `\n\n⚠️ Robinhood's pre-trade review could not be completed (${review.reason}) -- proceeding without it. A ` +
          'review that fails to run is not the same as the broker rejecting the order, so this is not treated as a block.'
        : ''

  // ── 10. Placement + exit strategy ───────────────────────────────────────
  // Robinhood has no bracket/OTOCO order class ("Robinhood Financial doesn't currently support
  // bracket orders" -- their own docs), so the entry and its protective stop are two separate
  // broker calls, submitted back-to-back inside this same request. Each logical order (entry, then
  // separately the stop) gets its own fresh ref_id -- generated once and, for the stop, reused
  // across every retry of THAT SAME order below -- per place_equity_order/place_option_order's own
  // idempotency guidance: "generate once per logical order and re-send on retry."
  const entryRefId = randomUUID()
  const entryResult = await submitBrokerOrder(entrySpec, accountId, entryRefId)

  const fillResult = await pollUntilFilled(entryResult.orderId, isOption, accountId)

  if (!fillResult.filled) {
    if (fillResult.terminal) {
      return respond(
        `Entry order ${entryResult.orderId} ended as "${fillResult.status}" -- not filled. Nothing to protect; the ` +
          `trade did not execute.${reviewNote}`,
        true,
      )
    }
    // Not filled within the poll window, but NOT dead -- the order is still live at the broker and
    // can fill at any moment, with no stop attached and nothing watching it across requests.
    //
    // 2026-08-20: this previously returned is_error:false with the reassuring line "No protective
    // stop is needed until it fills", which was wrong in the way that matters. A resting entry that
    // may fill unattended IS pending naked exposure, not a non-event, and a success-flavoured result
    // let the model treat the call as done and move on. Ground-truth audit of the 2026-08-20 UBER
    // 81C incident found exactly this shape: a $0.46 limit entry, ZERO stop_market orders anywhere
    // in that account's 74-order history, and no emergency close either -- because the function
    // returned here, before the stop-placement block below was ever reached. The order filled at
    // 14:03:55Z, ran unprotected, and was closed by hand at -76% (vs the strategy's -50% cap).
    //
    // The burden this hands back ("attach a stop by hand if it fills later") was never discharged
    // in that incident and cannot be relied on, so the result is now an ERROR: the model must
    // surface it, must not report the trade as placed-and-protected, and must resolve it before
    // moving on. Cancelling the resting order here instead would be stronger still -- no fill means
    // no exposure -- but that races an in-flight fill and needs its own design pass; flagged rather
    // than done silently.
    return respond(
      `UNPROTECTED EXPOSURE RISK -- entry order ${entryResult.orderId} was submitted and is STILL LIVE at the broker ` +
        `("${fillResult.status}" after ${FILL_POLL_ATTEMPTS} checks). It was NOT filled within the poll window, so NO ` +
        'protective stop was placed, and nothing watches this order across requests -- if it fills after this call ' +
        'returns you will hold a real position with no stop. Do NOT report this as a completed or protected trade. ' +
        `Resolve it NOW: either cancel it (robinhood_cancel_order ${entryResult.orderId}) or re-check ` +
        'robinhood_get_orders and, if it filled, attach a stop immediately (or close the position). Take-profit ' +
        `target $${takeProfitPrice} is informational only.${reviewNote}`,
      true,
    )
  }

  const exitSide: 'buy' | 'sell' = isLong ? 'sell' : 'buy'
  // Best-known "current price" at the moment the stop is about to be submitted, used only to
  // enforce the sell-side stop_market-below-current-price constraint inside the builders -- the
  // actual fill price is fresher than the pre-fill entry estimate the earlier geometry check used.
  const currentPriceHint = fillResult.fillPrice ?? entry
  // ONE ref_id for this logical order, reused across every retry below -- a retry after an
  // ambiguous timeout must re-send the same key, not mint a new "logical order" that could place a
  // second real stop.
  const stopRefId = randomUUID()
  let stopOrderId: string | undefined
  let lastStopError = 'unknown error'
  for (let attempt = 1; attempt <= STOP_PLACEMENT_RETRIES; attempt++) {
    try {
      const stopResult = await submitBrokerOrder(
        {
          symbol,
          isOption,
          quantity: qty,
          side: exitSide,
          orderType: 'stop',
          stopPrice: stopLossPrice,
          optionId,
          chainSymbol,
          underlyingType,
          positionEffect: 'close',
          currentPriceHint,
        },
        accountId,
        stopRefId,
      )
      stopOrderId = stopResult.orderId
      break
    } catch (err) {
      lastStopError = err instanceof Error ? err.message : String(err)
    }
  }

  if (!stopOrderId) {
    // Robinhood has no atomic bracket, and the entry is ALREADY filled by this point -- "reject"
    // is no longer an available move the way it is earlier in this function. The only safe
    // response to a stop that will not attach is to flatten the position immediately rather than
    // leave a real, filled position with no invalidation level resting anywhere. This is the
    // successor to Tradier's reject-without-both-exits rule, adapted for a broker where the
    // entry cannot be undone after the fact.
    try {
      const closeResult = await submitBrokerOrder(
        { symbol, isOption, quantity: qty, side: exitSide, orderType: 'market', optionId, chainSymbol, underlyingType, positionEffect: 'close' },
        accountId,
        randomUUID(),
      )
      // CONFIRM THE CLOSE ACTUALLY FILLED (2026-08-20). This previously returned "the position was
      // immediately closed at market" the moment submitBrokerOrder resolved -- i.e. on the broker
      // ACCEPTING the order, not on it EXECUTING it. The entry path above has always confirmed via
      // pollUntilFilled; this emergency path never did, so an accepted-then-rejected or still-pending
      // market close was handed to the model as a completed close, which it then relays to the owner
      // as fact about a REAL MONEY position. Found by a ground-truth broker audit after the
      // 2026-08-20 live incident: a UBER 81C position was reported closed and "contained" at the
      // -50% stop but actually ran to -76% before a human closed it manually in the app, and no
      // stop_market order was ever visible anywhere in that account's 74-order history.
      const closeFill = await pollUntilFilled(closeResult.orderId, isOption, accountId)
      if (closeFill.filled) {
        return respond(
          `STOP PLACEMENT FAILED after ${STOP_PLACEMENT_RETRIES} attempts (${lastStopError}). Entry ${entryResult.orderId} ` +
            `FILLED ${directionLabel} ${qty}x ${symbol} with NO protective stop, so the position was immediately closed ` +
            `at market (close order ${closeResult.orderId}, CONFIRMED filled` +
            `${closeFill.fillPrice !== undefined ? ` at ~$${closeFill.fillPrice}` : ''}). This trade did not execute as ` +
            'intended -- check the fill and close prices.',
          true,
        )
      }
      return respond(
        `MANUAL INTERVENTION REQUIRED. Entry ${entryResult.orderId} FILLED ${directionLabel} ${qty}x ${symbol} with NO ` +
          `stop (${STOP_PLACEMENT_RETRIES} attempts failed, last error: ${lastStopError}). An emergency market close was ` +
          `submitted (order ${closeResult.orderId}) but is NOT CONFIRMED FILLED -- last observed status "${closeFill.status}". ` +
          'DO NOT report this position as closed. Open the Robinhood app right now, verify whether it is still open, and ' +
          'close it manually if so.',
        true,
      )
    } catch (closeErr) {
      const closeMessage = closeErr instanceof Error ? closeErr.message : String(closeErr)
      return respond(
        `MANUAL INTERVENTION REQUIRED. Entry ${entryResult.orderId} FILLED ${directionLabel} ${qty}x ${symbol} with NO ` +
          `stop (${STOP_PLACEMENT_RETRIES} attempts failed, last error: ${lastStopError}), and the emergency ` +
          `market-close ALSO failed (${closeMessage}). The position is open and UNPROTECTED. Close it manually in ` +
          'the Robinhood app right now.',
        true,
      )
    }
  }

  return respond(
    `Entry filled: ${directionLabel} ${qty}x ${symbol} (order ${entryResult.orderId}` +
      `${fillResult.fillPrice !== undefined ? `, fill ~$${fillResult.fillPrice}` : ''}). Protective stop placed at ` +
      `$${stopLossPrice} (order ${stopOrderId}). Take-profit target $${takeProfitPrice} is NOT resting at the broker ` +
      '-- Robinhood has no documented way to attach a second exit order -- watch price action and close manually ' +
      `(robinhood_close_position) if it reaches target. Rationale: ${rationale}${reviewNote}`,
    false,
  )
}

// ── Multi-leg spread order placement ────────────────────────────────────

interface ResolvedSpreadLeg {
  occSymbol: string
  side: 'buy' | 'sell'
  optionId: string
}

// Builds the real multi-leg place_option_order/review_option_order payload. UNVERIFIED against a
// live schema capture (see option-spreads.ts's module header and the robinhood_place_spread_order
// tool description above) -- the single-leg builders in this file (buildOptionOrderArgs,
// buildOptionReviewArgs) were each explicitly "verified against the live tools/list dump" before
// shipping; this one could not be, since a multi-leg place_option_order call was never captured.
// Built from the single-leg schema's own documented note that a 2+-leg order requires a `direction`
// field (robinhood.ts's original comment on buildOptionOrderArgs) -- `direction` here is the
// combo's OWN debit/credit direction (one value for the whole order), not per-leg. If Robinhood's
// real schema turns out to use different field names, this is the one function that needs fixing,
// not the classification/risk math in option-spreads.ts.
function buildSpreadOrderArgs(
  legs: ResolvedSpreadLeg[],
  netPricePerShare: number,
  direction: 'debit' | 'credit',
  quantity: number,
  accountId: string,
  refId: string,
  positionEffect: 'open' | 'close',
): Record<string, unknown> {
  return {
    account_number: accountId,
    legs: legs.map((leg) => ({ option_id: leg.optionId, side: leg.side, position_effect: positionEffect })),
    direction,
    price: String(netPricePerShare),
    quantity: String(quantity),
    type: 'limit',
    time_in_force: 'gfd',
    ref_id: refId,
  }
}

async function submitSpreadOrder(
  legs: ResolvedSpreadLeg[],
  netPricePerShare: number,
  direction: 'debit' | 'credit',
  quantity: number,
  accountId: string,
  refId: string,
  positionEffect: 'open' | 'close',
): Promise<{ orderId: string; status: string }> {
  const args = buildSpreadOrderArgs(legs, netPricePerShare, direction, quantity, accountId, refId, positionEffect)
  const raw = await mcpCall('place_option_order', args)
  return parsePlacedOrder(raw)
}

async function placeSpreadOrder(input: Record<string, unknown>, ctx?: { userMessage?: string }): Promise<ToolResult> {
  let knownAccountId: string | undefined
  const respond = (content: string, isError: boolean): ToolResult => ({
    content: `${accountLabel(knownAccountId)}\n${content}`,
    is_error: isError,
  })

  if (tradingEnv() !== 'live') {
    return respond(
      'Robinhood trading is not enabled. Set ROBINHOOD_TRADING_ENV=live (the exact string -- unset, wrong case, or a ' +
        'typo all stay off) before placing orders.',
      true,
    )
  }

  // 1. Input validation -- shape only. Structural/risk validation is entirely option-spreads.ts's
  // job (evaluateSpread below), never re-implemented here.
  const rawLegs = Array.isArray(input.legs) ? (input.legs as Record<string, unknown>[]) : []
  if (rawLegs.length !== 2 && rawLegs.length !== 4) {
    return respond(`legs must contain exactly 2 or 4 entries (got ${rawLegs.length}).`, true)
  }
  const legInputs: SpreadLegInput[] = []
  for (const raw of rawLegs) {
    const occSymbol = String(raw.occSymbol ?? '').toUpperCase()
    const side = String(raw.side ?? '')
    if (!occSymbol) return respond('Every leg requires occSymbol.', true)
    if (side !== 'buy' && side !== 'sell') return respond(`Invalid leg side: "${side}". Must be "buy" or "sell".`, true)
    legInputs.push({ occSymbol, side })
  }
  const quantity = Number(input.quantity)
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(quantity)) {
    return respond(`Invalid quantity: ${input.quantity}. Must be a positive integer.`, true)
  }
  const netPrice = Number(input.net_price)
  if (!Number.isFinite(netPrice) || netPrice < 0) {
    return respond(`Invalid net_price: ${input.net_price}. Must be a non-negative number.`, true)
  }
  const rationale = (input.rationale as string) ?? 'no rationale'

  // 2. Independent structural classification + risk pricing. Never trusts strategy_hint --
  // evaluateSpread re-derives the real shape from the legs themselves and rejects outright
  // anything that isn't one of the provably-bounded structures it recognizes.
  const evaluation = evaluateSpread(legInputs, netPrice, quantity)
  if (!evaluation.ok) {
    return respond(`Trade rejected: ${evaluation.reason}`, true)
  }
  const { spread, risk } = evaluation

  // 3. Same opening-cross blackout as single-leg entries.
  if (isInStopRestrictedWindow()) {
    return respond(
      'Trade rejected: entries are blocked between 9:30 and 9:45 AM ET, same restriction as single-leg entries.',
      true,
    )
  }

  // 4. Resolve every leg's option_id. resolveOptionInstrument is safe to call N times with one
  // shared cache (confirmed: it holds no module-level state -- see its own doc comment).
  const optionIdCache = new Map<string, ResolvedOptionInstrument>()
  const resolvedLegs: ResolvedSpreadLeg[] = []
  for (const leg of legInputs) {
    try {
      const resolved = await resolveOptionInstrument(leg.occSymbol, optionIdCache)
      resolvedLegs.push({ occSymbol: leg.occSymbol, side: leg.side, optionId: resolved.optionId })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return respond(`Trade rejected: ${message}`, true)
    }
  }

  let accountId: string
  try {
    accountId = await resolveTradingAccount()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return respond(`Trade rejected: could not resolve the Robinhood trading account: ${message}`, true)
  }
  knownAccountId = accountId

  // 5. Tiered dollar-risk cap, same tier table as single-leg -- dollarRisk here is the spread's own
  // MAX LOSS (already bounded by construction), not a stop-distance calculation.
  let equity: number
  try {
    const portfolioRaw = await mcpCall('get_portfolio', { account_number: accountId })
    equity = equityFromPortfolio(portfolioRaw)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return respond(`Trade rejected: could not resolve account equity to evaluate the risk cap: ${message}`, true)
  }
  const { pct: riskPct, maxConcurrent, tierLabel } = tierForEquity(equity)
  const maxRisk = equity * (riskPct / 100)
  if (risk.maxLoss > maxRisk) {
    return respond(
      `Trade rejected: max loss on this ${spread.type} is $${risk.maxLoss.toFixed(2)} ` +
        `(${((risk.maxLoss / equity) * 100).toFixed(2)}% of $${equity.toFixed(2)} equity), exceeds the ${riskPct}% ` +
        `cap for tier ${tierLabel}. Lower quantity or choose a structure with a smaller max loss.`,
      true,
    )
  }

  // 6. Concurrent-position cap -- falls through on a lookup failure, same convention as placeOrder.
  let concurrentNow = 0
  try {
    concurrentNow = await fetchConcurrentPositionCount(accountId)
  } catch {
    // fall through
  }
  if (concurrentNow + 1 > maxConcurrent) {
    return respond(
      `Trade rejected: would create ${concurrentNow + 1} concurrent positions, exceeds cap of ${maxConcurrent} for ` +
        `tier ${tierLabel} ($${equity.toFixed(2)} equity).`,
      true,
    )
  }

  const direction: 'debit' | 'credit' = risk.netDebit !== null ? 'debit' : 'credit'

  // 7. Live-money confirmation gate -- identical mechanism to placeOrder's, just with a legs-aware
  // OrderParams/ticket instead of a single symbol/stop/target.
  if (!liveStorageReady()) {
    return respond(
      'Trade rejected: live confirmation requires durable storage, and REDIS_URL is not configured. Set REDIS_URL ' +
        'before enabling ROBINHOOD_TRADING_ENV=live.',
      true,
    )
  }

  const orderParams: OrderParams = {
    account: accountId,
    symbol: spread.underlying,
    qty: quantity,
    side: spread.type,
    type: 'limit',
    limit_price: netPrice,
    stop_loss_price: 0, // unused on the legs-rendering path -- a defined-risk combo has no per-order stop
    take_profit_price: 0,
    legs: resolvedLegs.map((l) => ({ symbol: l.occSymbol, side: l.side, qty: quantity })),
    netPrice,
  }

  const ticketText = renderTicket({
    word: 'live',
    account: `Robinhood LIVE (····${accountId.slice(-4)})`,
    symbol: spread.underlying,
    side: spread.type,
    type: 'limit',
    qty: quantity,
    stopLossPrice: 0,
    takeProfitPrice: 0,
    dollarRisk: risk.maxLoss,
    riskPctOfEquity: (risk.maxLoss / equity) * 100,
    riskTierCapPct: riskPct,
    legs: resolvedLegs.map((l) => ({ symbol: l.occSymbol, side: l.side, qty: quantity })),
    strategyType: spread.type,
    netDebit: risk.netDebit,
    netCredit: risk.netCredit,
    maxProfit: risk.maxProfit,
    breakevens: risk.breakevens,
  })

  const verdict = await verifyConfirmation({ params: orderParams, userMessage: ctx?.userMessage, word: 'live' })
  if (!verdict.ok) {
    const canIssueFresh = verdict.reason === 'none_pending' || verdict.reason === 'expired' || verdict.reason === 'consumed'
    if (canIssueFresh) {
      await issueTicket({ params: orderParams, ticketText, word: 'live' })
    }
    const shownTicket = canIssueFresh ? ticketText : (verdict.ticket?.ticketText ?? ticketText)
    const ticketTtlMinutes = Math.round(TICKET_TTL_MS / 60000)
    const suppliedWord = normalizeConfirmWord(ctx?.userMessage)
    const explanationByReason: Record<VerifyFailureReason, string> = {
      none_pending: 'This is being treated as a fresh request -- no ticket was pending yet.',
      expired: `The previous ticket for this exact order expired -- tickets last ${ticketTtlMinutes} minutes.`,
      consumed: 'The previous ticket for this exact order was already used. Each ticket places exactly one order.',
      wrong_word:
        'A ticket for this exact order is already pending. The user\'s NEXT message must be EXACTLY the word ' +
        '"live" -- nothing else in it -- to confirm.',
      param_mismatch:
        'A DIFFERENT order is currently pending confirmation. Only one real-money confirmation can be pending at a ' +
        `time -- the outstanding one must be confirmed or left to expire (up to ${ticketTtlMinutes} minutes) before ` +
        'a ticket for these parameters can be issued.',
      ambiguous_multiple_pending:
        `More than one order confirmation is currently pending, so a bare word can't be matched to one of them. ` +
        `Wait for the outstanding tickets to expire (up to ${ticketTtlMinutes} minutes), then try again.`,
    }
    const explanation =
      suppliedWord === 'practice'
        ? 'You replied "practice" -- that selects Alpaca\'s PAPER account, not Robinhood. This tool only ever ' +
          'trades real money and has no practice mode.'
        : explanationByReason[verdict.reason]
    return respond(
      `${shownTicket}\n\n── confirmation needed ──\n${explanation}\nShow this ticket to the user and STOP your turn. ` +
        'Only call this tool again once the user has actually replied.',
      true,
    )
  }

  await consumeTicket(verdict.ticket.id)

  const refId = randomUUID()
  let entryResult: { orderId: string; status: string }
  try {
    entryResult = await submitSpreadOrder(resolvedLegs, netPrice, direction, quantity, accountId, refId, 'open')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return respond(
      `Trade rejected: the broker call to place this ${spread.type} failed (${message}). Your "live" confirmation ` +
        'was already consumed -- ask for a fresh ticket to retry. No order was placed.',
      true,
    )
  }

  return respond(
    `${spread.type} order submitted: ${quantity}x, max loss $${risk.maxLoss.toFixed(2)} (order ${entryResult.orderId}, ` +
      `status ${entryResult.status}). No protective stop is placed -- risk is already bounded by construction. ` +
      `Rationale: ${rationale}`,
    false,
  )
}

async function closeSpreadOrder(input: Record<string, unknown>): Promise<ToolResult> {
  if (tradingEnv() !== 'live') {
    return { content: `${accountLabel()}\nRobinhood trading is not enabled (ROBINHOOD_TRADING_ENV is not "live").`, is_error: true }
  }
  const rawLegs = Array.isArray(input.legs) ? (input.legs as Record<string, unknown>[]) : []
  if (rawLegs.length !== 2 && rawLegs.length !== 4) {
    return { content: `${accountLabel()}\nlegs must contain exactly 2 or 4 entries (got ${rawLegs.length}).`, is_error: true }
  }
  const legInputs: SpreadLegInput[] = []
  for (const raw of rawLegs) {
    const occSymbol = String(raw.occSymbol ?? '').toUpperCase()
    const side = String(raw.side ?? '')
    if (!occSymbol || (side !== 'buy' && side !== 'sell')) {
      return { content: `${accountLabel()}\nEvery leg requires occSymbol and side ("buy"|"sell").`, is_error: true }
    }
    legInputs.push({ occSymbol, side })
  }

  // Re-derive the structure purely to know which legs are short (close first) vs long (close
  // second) if the atomic combo close fails below -- classification failure here still allows a
  // best-effort close (the position is already open in the real world regardless of whether this
  // tool can name its shape), so this does not reject the close the way placeSpreadOrder rejects an
  // open.
  const classification = evaluateSpread(
    legInputs,
    0, // net price is irrelevant for classification-only use; computeRisk's pricing result is unused here
    1,
  )
  const shortLegs = legInputs.filter((l) => l.side === 'sell')
  const longLegs = legInputs.filter((l) => l.side === 'buy')

  let accountId: string
  try {
    accountId = await resolveTradingAccount()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `${accountLabel()}\nCould not close spread: could not resolve the Robinhood trading account: ${message}`, is_error: true }
  }

  const optionIdCache = new Map<string, ResolvedOptionInstrument>()
  const resolvedLegs: ResolvedSpreadLeg[] = []
  try {
    for (const leg of legInputs) {
      const resolved = await resolveOptionInstrument(leg.occSymbol, optionIdCache)
      // Closing side is the OPPOSITE of the original opening side for each leg.
      const closingSide: 'buy' | 'sell' = leg.side === 'buy' ? 'sell' : 'buy'
      resolvedLegs.push({ occSymbol: leg.occSymbol, side: closingSide, optionId: resolved.optionId })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `${accountLabel(accountId)}\nCould not close spread: ${message}`, is_error: true }
  }

  // Default quantity to the ACTUAL open size for these legs (matching closePosition's own
  // convention via findOpenPosition), not a bare "1" -- a caller omitting quantity on a 3-unit
  // spread must close all 3, not silently leave 2 units still open and exposed.
  let quantity = Number(input.quantity)
  if (!Number.isFinite(quantity) || quantity <= 0) {
    const firstLegPosition = await findOpenPosition(legInputs[0].occSymbol, true, accountId)
    const heldQty = Number(firstLegPosition?.quantity ?? firstLegPosition?.quantity_available ?? 0)
    if (!Number.isFinite(heldQty) || heldQty <= 0) {
      return {
        content: `${accountLabel(accountId)}\nNo open position found for leg ${legInputs[0].occSymbol}, and no quantity was supplied -- nothing to close.`,
        is_error: true,
      }
    }
    quantity = heldQty
  }
  const netPrice = Number.isFinite(Number(input.net_price)) ? Number(input.net_price) : 0
  const direction: 'debit' | 'credit' = classification.ok && classification.risk.netDebit !== null ? 'credit' : 'debit'
  // Closing a debit position is itself a credit (you're selling what you bought), and vice versa --
  // hence the flip above relative to the opening direction.

  try {
    const refId = randomUUID()
    const result = await submitSpreadOrder(resolvedLegs, netPrice, direction, quantity, accountId, refId, 'close')
    return { content: `${accountLabel(accountId)}\nSpread closed atomically: ${quantity}x (order ${result.orderId}, status ${result.status}).` }
  } catch (err) {
    const atomicError = err instanceof Error ? err.message : String(err)
    // Atomic close failed -- fall back to closing the SHORT leg(s) first (eliminates the
    // unbounded-risk side immediately), then the long leg(s). Never the reverse order.
    const closedLegs: string[] = []
    const failures: string[] = []
    const orderedResolved = [
      ...resolvedLegs.filter((l) => shortLegs.some((s) => s.occSymbol === l.occSymbol)),
      ...resolvedLegs.filter((l) => longLegs.some((s) => s.occSymbol === l.occSymbol)),
    ]
    for (const leg of orderedResolved) {
      try {
        const refId = randomUUID()
        // Each remaining leg closes as its own single-leg order (position_effect: close), since the
        // atomic combo path already failed -- this reuses the exact same broker call shape
        // buildOptionOrderArgs/submitBrokerOrder use for a single-leg close.
        await submitBrokerOrder(
          { symbol: leg.occSymbol, isOption: true, quantity, side: leg.side, orderType: 'market', optionId: leg.optionId, positionEffect: 'close' },
          accountId,
          refId,
        )
        closedLegs.push(leg.occSymbol)
      } catch (legErr) {
        failures.push(`${leg.occSymbol}: ${legErr instanceof Error ? legErr.message : String(legErr)}`)
      }
    }
    if (failures.length === 0) {
      return {
        content:
          `${accountLabel(accountId)}\nAtomic combo close failed (${atomicError}) -- fell back to closing each leg ` +
          `separately, short leg(s) first: ${closedLegs.join(', ')}. All legs closed.`,
      }
    }
    return {
      content:
        `${accountLabel(accountId)}\nMANUAL INTERVENTION MAY BE REQUIRED. Atomic combo close failed (${atomicError}). ` +
        `Fallback leg-by-leg close (short leg(s) first) succeeded for: ${closedLegs.join(', ') || 'none'}. FAILED for: ` +
        `${failures.join('; ')}. Check remaining positions in the Robinhood app immediately -- a failed leg here may ` +
        'leave an uncovered short exposed.',
      is_error: true,
    }
  }
}

async function closePosition(input: Record<string, unknown>): Promise<ToolResult> {
  if (tradingEnv() !== 'live') {
    return { content: `${accountLabel()}\nRobinhood trading is not enabled (ROBINHOOD_TRADING_ENV is not "live").`, is_error: true }
  }
  const symbol = String(input.symbol ?? '').toUpperCase()
  if (!symbol) {
    return { content: `${accountLabel()}\nsymbol is required.`, is_error: true }
  }
  const isOption = OCC_PATTERN.test(symbol)

  // Unlike the old resolveAccount()-based lookup this replaced -- which failed soft (label only)
  // because accountId was previously used for display alone -- account_number is now a REQUIRED
  // field on the real place_equity_order/place_option_order payload, so a resolution failure here
  // must reject the close outright rather than proceed with an unknown account.
  let accountId: string
  try {
    accountId = await resolveTradingAccount()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `${accountLabel()}\nCould not close ${symbol}: could not resolve the Robinhood trading account: ${message}`, is_error: true }
  }

  const position = await findOpenPosition(symbol, isOption, accountId)
  if (!position) {
    return { content: `${accountLabel(accountId)}\nNo open position found for ${symbol}.`, is_error: true }
  }

  const positionQty = Number(position.quantity ?? position.quantity_available ?? 0)
  // 'type' (confirmed live on get_equity_positions/get_option_positions, 2026-08-06) is checked
  // ahead of the sign of quantity: equity positions document negative quantity for a short, but
  // option positions' own outputSchema only documents quantity as "net contracts held" with no
  // stated sign convention for a short -- 'type' ('long'/'short' on both) is the one field both
  // schemas define unambiguously, so it is the primary signal here rather than an assumption this
  // session had no live short position to verify either way.
  const isShort = position.type === 'short' || positionQty < 0
  const heldQty = Math.abs(positionQty)
  if (!Number.isFinite(heldQty) || heldQty <= 0) {
    return { content: `${accountLabel(accountId)}\nNo open position found for ${symbol} (recorded quantity is zero).`, is_error: true }
  }

  // ── Gap 1 fix (2026-08-06 code audit) ───────────────────────────────────
  // A caller-supplied qty larger than the position actually held used to be sent to the broker raw
  // (`input.qty ?? Math.abs(positionQty)`). "Close" only reduces risk if the quantity sold (or
  // bought-to-cover) is capped at what is actually held: selling 100 shares against a 10-share long
  // does not close 10 and stop there, it closes the 10 and OPENS A NEW 90-SHARE SHORT -- with no
  // confirmation code (this tool is deliberately ungated on the premise that closing only reduces
  // risk) and no protective stop (nothing downstream of this function ever attaches one to a close
  // order). That premise is false the instant qty exceeds the held size.
  //
  // Chose CLAMP over REJECT: the caller's intent here is unambiguous -- "get me out of this
  // position" -- even when the number itself is wrong (a stale UI value, a fat-fingered qty, a
  // miscomputed partial-close size). Rejecting outright would turn every one of those honest
  // mistakes into a retry loop for someone who is, in every case that matters, trying to reduce
  // risk -- exactly the class of request this tool exists to make easy. But the mismatch is never
  // swallowed silently: requestedQty is preserved and surfaced loudly in the result text below (see
  // clampNote), so both the caller and the audit trail see that a smaller, safe number was actually
  // submitted than what was asked for.
  let requestedQty: number | undefined
  if (input.qty !== undefined) {
    const parsed = Number(input.qty)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { content: `${accountLabel(accountId)}\nInvalid qty: ${input.qty}. Must be a positive number.`, is_error: true }
    }
    requestedQty = parsed
  }
  const closeQty = requestedQty === undefined ? heldQty : Math.min(requestedQty, heldQty)
  const wasClamped = requestedQty !== undefined && requestedQty > heldQty
  const side: 'buy' | 'sell' = isShort ? 'buy' : 'sell'

  // Fresh, call-scoped cache -- see resolveOptionInstrument's own comment on why this is never
  // persisted beyond a single logical order.
  let optionId: string | undefined
  let chainSymbol: string | undefined
  let underlyingType: string | undefined
  if (isOption) {
    try {
      const resolved = await resolveOptionInstrument(symbol, new Map<string, ResolvedOptionInstrument>())
      optionId = resolved.optionId
      chainSymbol = resolved.chainSymbol
      underlyingType = resolved.underlyingType
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { content: `${accountLabel(accountId)}\nCould not close ${symbol}: ${message}`, is_error: true }
    }
  }

  // Confirmed (part of the Gap 1 audit): the option path cannot sidestep the clamp above via a
  // different quantity field. submitBrokerOrder passes this SAME closeQty as `spec.quantity` for
  // both branches, and buildOptionOrderArgs's payload has exactly one quantity-shaped field
  // (`quantity: String(spec.quantity)`) -- there is no separate contracts/shares/amount field an
  // option close order could use instead.
  const { orderId } = await submitBrokerOrder(
    { symbol, isOption, quantity: closeQty, side, orderType: 'market', optionId, chainSymbol, underlyingType, positionEffect: 'close' },
    accountId,
    randomUUID(),
  )
  const clampNote = wasClamped
    ? `\n⚠️ Requested qty ${requestedQty} exceeded the ${heldQty} actually held -- clamped to ${closeQty}. Selling/buying ` +
      'more than the position size would have closed the position and opened a NEW one in the opposite direction ' +
      'with no stop. (2026-08-06 audit finding.)'
    : ''
  return { content: `${accountLabel(accountId)}\nClosing ${closeQty}x ${symbol} (${side}) at market. Order ${orderId}.${clampNote}` }
}

// ── Per-agent tool gating ──────────────────────────────────────────────

// Account reads + every mutating tool (order placement/cancel/close) -- the one live, real-money
// account. penny-stock-trader was analysis-only by design from 2026-08-25 to 2026-08-27 (no
// execution tool on any broker); that boundary was deliberately lifted by explicit owner decision
// on 2026-08-27 to wire this persona into the SAME dual-broker execution path options-trader uses
// (see CLAUDE.md's Trade Execution section). Both agents share this one physical Robinhood account
// -- there is no separate sub-account per persona -- so they also share its equity-tiered risk cap
// and concurrent-position cap (RISK_TIERS/tierForEquity above), by explicit owner choice, not an
// oversight: penny-stock trades are NOT sized on a separate, smaller allocation.
const ROBINHOOD_AGENTS = new Set(['options-trader', 'penny-stock-trader'])

// Tool names that only make sense for options (multi-leg combos) -- excluded for any agent other
// than options-trader. penny-stock-trader trades single equity tickers only; a multi-leg spread
// tool has no legitimate use for that persona and is withheld rather than left dormant-but-visible.
const OPTIONS_ONLY_ROBINHOOD_TOOLS = new Set(['robinhood_place_spread_order', 'robinhood_close_spread_order'])

// The read-only MCP research connector (quotes/historicals/fundamentals/price book/technical
// indicators/tradability/scanners/search -- see ROBINHOOD_MCP_ALLOWLIST below) is a strictly wider
// gate than ROBINHOOD_AGENTS: it carries no account visibility and no mutating tool on its own.
// Added 2026-08-25 for penny-stock-trader, which needs live equity quotes; that agent has since
// (2026-08-27) also been added to ROBINHOOD_AGENTS above for account/order access, so this gate is
// no longer a strictly wider one for that agent specifically -- it remains wider in principle (a
// future analysis-only agent could get research without ROBINHOOD_AGENTS' account/order access).
const ROBINHOOD_MCP_RESEARCH_AGENTS = new Set(['options-trader', 'penny-stock-trader'])

export function getRobinhoodTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!ROBINHOOD_AGENTS.has(agentId)) return undefined
  if (!hasRobinhoodCreds()) return undefined
  const tools = ROBINHOOD_TOOLS()
  if (agentId === 'options-trader') return tools
  return tools.filter((t) => !OPTIONS_ONLY_ROBINHOOD_TOOLS.has(t.name))
}

// ── MCP connector market data (read-only research surface) ──────────────────────────────────
// Robinhood has no REST API of its own -- its ENTIRE surface, including market data, is the MCP
// server at MCP_URL. Removing Tradier cost the options-trader a Greeks-bearing option chain and
// an expirations lookup with no replacement; rather than hand-writing wrapper tools for another
// broker's read surface, Anthropic's MCP connector can expose a subset of Robinhood's own MCP
// tools directly to the model, with no wrapper code, via `mcp_servers` + a `mcp_toolset` entry.
//
// The allowlist below is the safety-critical part, and it is an ALLOWLIST, never a denylist:
// `default_config.enabled: false` turns every tool on this server off by default, and `configs`
// turns back on only the ones named here. The reason this has to be an allowlist and not a
// heuristic ("anything not named place_/cancel_/create_*") is `exercise_option`: exercising a long
// option converts it into a stock position, can demand real capital (buying 100 shares at strike),
// and is irrevocable once its state moves past `queued` -- and its name matches none of the
// mutating-tool naming patterns a denylist would key off. A denylist built by pattern would let it
// through silently; an allowlist forces every tool's inclusion to be a deliberate decision. See the
// ROBINHOOD_MCP_ALLOWLIST regression test for the pinned assertion that it never sneaks back in.
//
// Verified against a live `tools/list` dump captured 2026-08-06 (53 tools total). Excluded,
// deliberately, beyond the 16 mutating tools + exercise_option (17 total):
//   - Account/position/order reads (get_accounts, get_portfolio, get_equity_positions,
//     get_option_positions, get_equity_orders, get_option_orders, get_realized_pnl,
//     get_pnl_trade_history, get_equity_tax_lots) -- robinhood_get_account/get_positions/get_orders
//     above already cover this ground with the live-money result prefix; duplicating it through the
//     connector would give the model two ways to ask the same question with different labeling.
//   - Watchlist reads (get_watchlists, get_watchlist_items, get_popular_watchlists,
//     get_option_watchlist) -- not needed for analysis, and sit adjacent to their mutating siblings
//     (add/remove/create/follow/unfollow_watchlist).
//   - review_equity_order / review_option_order -- used internally by placeOrder's pre-trade
//     review (see reviewEntryOrder above), never exposed to the model directly.
//   - get_option_level_upgrade_info -- NOT called out in the original brief for this integration;
//     found while auditing the dump. It returns an account-upgrade URL (options-level enrollment),
//     not market data, so it is excluded on the same "account/config, not research" basis as the
//     account reads above. Flagged here as a discovered discrepancy against the brief, not a
//     silent addition or omission.
export const ROBINHOOD_MCP_ALLOWLIST = [
  'get_equity_quotes',
  'get_equity_historicals',
  'get_equity_fundamentals',
  'get_equity_price_book',
  'get_equity_technical_indicators',
  'get_equity_tradability',
  'get_financials',
  'get_earnings_calendar',
  'get_earnings_results',
  'get_index_quotes',
  'get_index_historicals',
  'get_indexes',
  'get_option_chains',
  'get_option_quotes',
  'get_option_historicals',
  'get_option_instruments',
  'get_scans',
  'get_scanner_filter_specs',
  'run_scan',
  'search',
] as const

export const ROBINHOOD_MCP_SERVER_NAME = 'robinhood'

// Gated on ROBINHOOD_MCP_RESEARCH_AGENTS, not ROBINHOOD_AGENTS -- this is a read-only research
// surface with no account visibility and no mutating tool, so it is offered to analysis-only agents
// (penny-stock-trader) that must never get ROBINHOOD_AGENTS' account reads or order tools. Unlike
// the wrapper's mutating tools it does NOT additionally require ROBINHOOD_TRADING_ENV=live. Sync:
// building the toolset config needs no network call, only the live access token (fetched separately
// by getRobinhoodMcpServer below) does.
export function getRobinhoodMcpToolset(agentId: string): Anthropic.Beta.BetaMCPToolset | undefined {
  if (!ROBINHOOD_MCP_RESEARCH_AGENTS.has(agentId)) return undefined
  if (!hasRobinhoodCreds()) return undefined
  const configs: Record<string, { enabled: boolean }> = {}
  for (const name of ROBINHOOD_MCP_ALLOWLIST) configs[name] = { enabled: true }
  return {
    type: 'mcp_toolset',
    mcp_server_name: ROBINHOOD_MCP_SERVER_NAME,
    default_config: { enabled: false },
    configs,
  }
}

// The MCP connector authenticates with a bearer token on the server definition itself (unlike
// native tool calls, which this file authenticates per-request via mcpCall's own retry-on-401
// logic) -- so building this requires actually fetching a live access token, which is why this
// function is async and its only caller (runAgentLoop in claude.ts) must be too.
//
// Uses getValidatedAccessToken(), not the plain getAccessToken() every native-tool call uses --
// see that function's own comment, and VALIDATION_FRESHNESS_MS above, for the production incident
// (2026-08-13/14, recurred) this closes: a token can be revoked at any moment independent of its
// ~6.8-day expires_in, and unlike mcpCall this path has no 401-retry hook once the token has been
// handed to Anthropic's API, so it must hand over one already known-good.
//
// Fails soft (undefined) on any provisioning problem -- no creds, wrong agent, the OAuth fetch
// itself failing, or a revoked token whose forced refresh also fails -- rather than throwing. This
// is read-only market data, not a trading action: the wrapper tools (robinhood_get_account etc.)
// degrade the same way when creds are absent, and a bad token here should silently drop the
// market-data toolset for this request (omitting the connector cleanly) rather than ship a
// known-bad token to Anthropic, or break the entire chat turn (the beta call still has the GitHub
// MCP server and every native tool to run without it).
export async function getRobinhoodMcpServer(agentId: string): Promise<Anthropic.Beta.BetaRequestMCPServerURLDefinition | undefined> {
  if (!ROBINHOOD_MCP_RESEARCH_AGENTS.has(agentId)) return undefined
  if (!hasRobinhoodCreds()) return undefined
  let token: string
  try {
    token = await getValidatedAccessToken()
  } catch {
    return undefined
  }
  return {
    type: 'url',
    url: MCP_URL,
    name: ROBINHOOD_MCP_SERVER_NAME,
    authorization_token: token,
  }
}
