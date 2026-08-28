import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'

// Node's ESM 'fs' module namespace is not configurable, so vi.spyOn(fs, 'writeFileSync') throws
// at runtime ("Cannot redefine property"). vi.mock is the supported way to intercept a builtin --
// it replaces the whole module for every import in this file (including kv-store.ts's, which is
// exactly the one this test needs to reach), transparently passing through to the real
// implementation except when a test arms `simulateWriteFailureFor`. vi.hoisted is required because
// vi.mock's factory is hoisted above all imports/declarations, so the mutable flag it closes over
// must be created through vi.hoisted rather than a plain module-scope `let`.
const { simulateWriteFailureFor, getWriteFailureTarget } = vi.hoisted(() => {
  let target: string | null = null
  return {
    simulateWriteFailureFor: (t: string | null) => {
      target = t
    },
    getWriteFailureTarget: () => target,
  }
})

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      const target = getWriteFailureTarget()
      if (target && String(args[0]).includes(target)) {
        throw new Error('simulated disk write failure')
      }
      return actual.writeFileSync(...args)
    },
  }
})

// Robinhood has no REST trading API and no sandbox -- its only programmatic surface is an MCP
// server (JSON-RPC 2.0 over HTTP, OAuth bearer token) plus a separate OAuth token endpoint. Both
// URLs are fixed and unauthenticated-by-path, so the mock below routes purely on URL + JSON body
// (there's no per-endpoint REST path the way Tradier's mock keys off URL substrings).
const TOKEN_URL = 'https://api.robinhood.com/oauth2/token/'
const MCP_URL = 'https://agent.robinhood.com/mcp/trading'

// Same file-fallback pattern as live-confirm.test.ts: force REDIS_URL off at import time so both
// the live-confirm ticket store AND this module's own access-token cache fall back to /tmp,
// reset modules between tests for a clean module-level cache (cachedAccount, mcpRequestId), and
// delete the backing files before/after so tests never bleed into each other or into a real
// Redis instance a developer's .env.local happens to point at.
const LIVE_CONFIRM_FILE = resolve(tmpdir(), 'bot-trader-live-confirm.json')
const TOKEN_CACHE_FILE = resolve(tmpdir(), 'bot-trader-robinhood-token.json')
const REFRESH_TOKEN_FILE = resolve(tmpdir(), 'bot-trader-robinhood-refresh-token.json')

function cleanupFiles() {
  if (existsSync(LIVE_CONFIRM_FILE)) rmSync(LIVE_CONFIRM_FILE)
  if (existsSync(TOKEN_CACHE_FILE)) rmSync(TOKEN_CACHE_FILE)
  if (existsSync(REFRESH_TOKEN_FILE)) rmSync(REFRESH_TOKEN_FILE)
}

// A time safely outside the 9:30-9:45 AM ET stop-restricted window (10:00 AM EDT), used as the
// default clock for every test so the suite is never flaky depending on when in the real day it
// happens to run. The window-blocking test below overrides this explicitly.
const SAFE_TIME = new Date('2026-08-06T14:00:00Z')
const RESTRICTED_TIME = new Date('2026-08-06T13:35:00Z') // 9:35 AM EDT

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as unknown as Response
}

// MCP's standard tool-result envelope: {result: {content: [{type: 'text', text: '<json>'}]}}.
function mcpResult(payload: unknown) {
  return { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } }
}

// Every tool this file calls wraps its payload as `{data: {...}, guide: <string>}` -- confirmed
// live 2026-08-06 against get_accounts, get_portfolio, get_equity_positions, get_option_positions,
// get_equity_orders, get_option_orders, get_equity_quotes, get_option_chains,
// get_option_instruments, and review_equity_order (see robinhood.ts's own PROVISIONAL-section
// comment for the full account). This is now the ONLY envelope shape the mock below produces --
// the pre-2026-08-06 version of this mock returned bare/flat payloads, which is exactly the
// assumption that turned out to be wrong on every single one of these tools.
function dataResult(data: unknown, guide = 'guide text (not asserted on by these tests)') {
  return mcpResult({ data, guide })
}

// A tool-level failure surfaces as `result.isError: true` with a PLAIN-TEXT (non-JSON) message in
// content[0].text -- confirmed live 2026-08-06 (get_option_quotes against a real, active, tradable
// contract returned exactly this shape, "API error 403: "). Distinct from the JSON-RPC-level
// `error` field, which mcpCall also still checks.
function mcpToolError(message: string) {
  return { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: message }] } }
}

interface PlaceOrderArgs {
  account_number?: string
  account_id?: string
  symbol?: string
  symbols?: string[]
  instrument_ids?: string[]
  legs?: { option_id?: string; side?: string; position_effect?: string }[]
  quantity?: string
  side?: string
  type?: string
  limit_price?: string
  price?: string
  stop_price?: string
  time_in_force?: string
  ref_id?: string
  chain_symbol?: string
  expiration_dates?: string
  strike_price?: string
  tradability?: string
  direction?: string
  underlying_type?: string
  order_id?: string
  nonzero?: boolean
  interval?: string
  span?: string
}

interface MockOpts {
  equity?: number
  accountId?: string
  equityPositions?: unknown[]
  optionPositions?: unknown[]
  equityOrders?: unknown[]
  optionOrders?: unknown[]
  quotePrice?: number
  quoteMissing?: boolean
  onPlaceOrder?: (toolName: string, args: PlaceOrderArgs) => unknown | 'throw'
  // Successive JSON bodies returned for each TOKEN_URL POST, in call order -- the last entry
  // repeats once exhausted. Defaults to a fixed, non-rotating response (no refresh_token field)
  // when omitted, matching every existing test's assumption that the token endpoint never rotates.
  tokenResponses?: unknown[]
  // review_equity_order / review_option_order response controls. Defaults to a clean review
  // (empty order_checks) so every pre-existing placeOrder test -- written before review was wired
  // in -- keeps passing without having to know review exists at all.
  orderChecks?: Record<string, unknown>
  // Simulates a JSON-RPC-level error (env.error) -- the ONE thing this codebase treats as an
  // unambiguous "the broker rejected this order" signal. See reviewEntryOrder in robinhood.ts.
  reviewError?: string
  // Simulates a transport-level failure (non-2xx HTTP) on the review call -- a review that failed
  // to EXECUTE, as opposed to one that ran and said no. Must NOT block placement.
  reviewTransportFail?: boolean
  // get_accounts response override. Defaults to a single agentic-allowed account (accountId) --
  // real placement now requires agentic_allowed=true (2026-08-06 dump), so every pre-existing test
  // that expects placement to succeed needs that field present by default.
  accounts?: Record<string, unknown>[]
  // get_option_instruments response override, for exercising zero/multiple-match rejection.
  // Defaults to a single tradable match whose id is optionInstrumentId.
  optionInstruments?: Record<string, unknown>[]
  optionInstrumentId?: string
  // get_equity_historicals response override, keyed by symbol -> ordered closes (oldest first).
  // A symbol with no entry here returns an empty historicals array (fails soft, matching the
  // real "symbol didn't parse" case rather than a transport error).
  historicalsBySymbol?: Record<string, number[]>
  // Symbols whose get_equity_historicals call should throw a transport error instead of
  // returning data -- exercises fetchRobinhoodSectorBars' per-symbol fail-soft behavior.
  historicalsErrorSymbols?: string[]
}

// Keys responses off the JSON-RPC body's tool `name` (there's only one URL for every MCP call,
// unlike Tradier's per-path REST routing) so one mock function covers every call placeOrder can
// make: account/portfolio (equity + id), positions, orders (both the fill-poll read and the
// concurrency-cap read), quotes (pre-fill reference price), and order placement/cancellation.
// Throws loudly on anything unexpected so a mis-routed request fails the test instead of hanging.
function mockRobinhoodFetch(opts: MockOpts = {}) {
  const {
    equity = 10000,
    accountId = 'acct-1234',
    equityPositions = [],
    optionPositions = [],
    equityOrders = [],
    optionOrders = [],
    quotePrice = 100,
    quoteMissing = false,
    onPlaceOrder,
    tokenResponses,
    orderChecks = {},
    reviewError,
    reviewTransportFail = false,
    accounts = [{ account_number: accountId, agentic_allowed: true }],
    optionInstruments,
    optionInstrumentId = 'opt-instrument-uuid-1',
    historicalsBySymbol = {},
    historicalsErrorSymbols = [],
  } = opts

  let placeCounter = 0
  let tokenCallIndex = 0

  return vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    if (u === TOKEN_URL) {
      if (tokenResponses && tokenResponses.length) {
        const body = tokenResponses[Math.min(tokenCallIndex, tokenResponses.length - 1)]
        tokenCallIndex++
        return jsonResponse(200, body)
      }
      return jsonResponse(200, { access_token: 'fake-access-token', expires_in: 300 })
    }
    if (u === MCP_URL) {
      const body = JSON.parse(String(init?.body)) as { params: { name: string; arguments: PlaceOrderArgs } }
      const { name, arguments: args } = body.params
      switch (name) {
        case 'get_accounts':
          return jsonResponse(200, dataResult({ accounts }))
        case 'get_portfolio': {
          // account_number is required (2026-08-06 dump) -- asserted structurally here (not just
          // by convention) so a caller regression back to the old missing-param / wrong-param-name
          // bug fails loudly instead of silently getting a canned response anyway.
          if (!args.account_number) throw new Error('mockRobinhoodFetch: get_portfolio called without account_number')
          return jsonResponse(200, dataResult({ total_value: String(equity) }))
        }
        case 'get_equity_positions':
        case 'get_option_positions': {
          if (!args.account_number) throw new Error(`mockRobinhoodFetch: ${name} called without account_number`)
          return jsonResponse(200, dataResult({ positions: name === 'get_equity_positions' ? equityPositions : optionPositions }))
        }
        case 'get_equity_orders':
        case 'get_option_orders': {
          if (!args.account_number) throw new Error(`mockRobinhoodFetch: ${name} called without account_number`)
          return jsonResponse(200, dataResult({ orders: name === 'get_equity_orders' ? equityOrders : optionOrders }))
        }
        case 'get_equity_quotes': {
          if (quoteMissing) return jsonResponse(200, dataResult({ results: [] }))
          const symbol = args.symbols?.[0] ?? 'AAPL'
          return jsonResponse(200, dataResult({ results: [{ quote: { symbol, last_trade_price: String(quotePrice) } }] }))
        }
        case 'get_option_quotes': {
          // Real inputSchema (confirmed live 2026-08-06): instrument_ids, NOT symbols -- an option
          // quote is addressed exclusively by instrument UUID, and its quote object carries no
          // symbol field at all.
          if (quoteMissing) return jsonResponse(200, dataResult({ results: [] }))
          const instrumentId = args.instrument_ids?.[0] ?? optionInstrumentId
          return jsonResponse(200, dataResult({ results: [{ quote: { instrument_id: instrumentId, mark_price: String(quotePrice) } }] }))
        }
        case 'get_option_instruments': {
          if (optionInstruments) return jsonResponse(200, dataResult({ instruments: optionInstruments }))
          return jsonResponse(
            200,
            dataResult({
              instruments: [
                {
                  id: optionInstrumentId,
                  chain_id: 'chain-1',
                  chain_symbol: args.chain_symbol,
                  underlying_type: 'equity',
                  expiration_date: args.expiration_dates,
                  strike_price: args.strike_price,
                  type: args.type,
                  state: 'active',
                  tradability: 'tradable',
                  trade_value_multiplier: '100',
                },
              ],
            }),
          )
        }
        case 'get_equity_historicals': {
          const symbol = String(args.symbol ?? '')
          if (historicalsErrorSymbols.includes(symbol)) return jsonResponse(500, 'simulated historicals transport failure')
          const closes = historicalsBySymbol[symbol]
          if (!closes) return jsonResponse(200, dataResult({ historicals: [] }))
          return jsonResponse(200, dataResult({ historicals: closes.map((c) => ({ close_price: String(c) })) }))
        }
        case 'place_equity_order':
        case 'place_option_order': {
          placeCounter++
          if (onPlaceOrder) {
            const res = onPlaceOrder(name, args)
            if (res === 'throw') throw new Error('simulated broker order failure')
            return jsonResponse(200, dataResult({ order: res }))
          }
          return jsonResponse(200, dataResult({ order: { id: `order-${placeCounter}`, state: 'filled', average_price: args.limit_price ?? String(quotePrice) } }))
        }
        case 'cancel_equity_order':
        case 'cancel_option_order':
          if (!args.account_number) throw new Error(`mockRobinhoodFetch: ${name} called without account_number`)
          return jsonResponse(200, dataResult({ id: args.order_id, state: 'cancelled' }))
        case 'review_equity_order':
        case 'review_option_order': {
          if (reviewTransportFail) return jsonResponse(500, 'simulated review transport failure')
          if (reviewError) return jsonResponse(200, { jsonrpc: '2.0', id: 1, error: { message: reviewError } })
          return jsonResponse(200, dataResult({ order_checks: orderChecks }, 'preview only, not placed'))
        }
        default:
          throw new Error(`mockRobinhoodFetch: unexpected MCP tool "${name}"`)
      }
    }
    throw new Error(`mockRobinhoodFetch: unexpected URL ${u}`)
  })
}

function orderPlacementCalls(fetchMock: ReturnType<typeof mockRobinhoodFetch>) {
  return fetchMock.mock.calls.filter(([url, init]) => {
    if (String(url) !== MCP_URL) return false
    const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string } }
    return body.params.name === 'place_equity_order' || body.params.name === 'place_option_order'
  })
}

// Reads the real `type` field (2026-08-06 dump) -- 'stop' orders built by this file's BrokerOrderSpec
// map to the broker's actual 'stop_market' value (there is no stop_limit code path), so callers
// checking for the internal 'stop' concept should match against 'stop_market' here.
function orderTypeOf(call: [string, RequestInit?]): string | undefined {
  const body = JSON.parse(String(call[1]?.body)) as { params: { arguments: PlaceOrderArgs } }
  return body.params.arguments.type
}

// Generic MCP-call-args extractor keyed off tool name -- used by the payload-shape tests below
// (get_option_instruments, place_equity_order, place_option_order) so each test can assert on the
// exact JSON-RPC arguments a given tool call actually received.
function callsFor(fetchMock: ReturnType<typeof mockRobinhoodFetch>, toolName: string): PlaceOrderArgs[] {
  return fetchMock.mock.calls
    .filter(([url]) => String(url) === MCP_URL)
    .map(([, init]) => JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string; arguments: PlaceOrderArgs } })
    .filter((body) => body.params.name === toolName)
    .map((body) => body.params.arguments)
}

function reviewCalls(fetchMock: ReturnType<typeof mockRobinhoodFetch>) {
  return fetchMock.mock.calls.filter(([url, init]) => {
    if (String(url) !== MCP_URL) return false
    const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string } }
    return body.params.name === 'review_equity_order' || body.params.name === 'review_option_order'
  })
}

// Every TOKEN_URL POST this test made, decoded to the refresh_token param each one actually sent
// -- the whole point being to catch a refresh replaying a stale value instead of a rotated one.
function sentRefreshTokens(fetchMock: ReturnType<typeof mockRobinhoodFetch>): (string | null)[] {
  return fetchMock.mock.calls
    .filter(([url]) => String(url) === TOKEN_URL)
    .map(([, init]) => new URLSearchParams(String((init as RequestInit | undefined)?.body)).get('refresh_token'))
}

function stubLiveCreds() {
  vi.stubEnv('ROBINHOOD_TRADING_ENV', 'live')
  vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
  vi.stubEnv('REDIS_URL', 'redis://localhost:6379') // satisfies liveStorageReady() at call time only -- see cleanup note above
}

describe('robinhood', () => {
  let rh: typeof import('../robinhood.js')

  // ── Live-word confirmation flow (2026-08-11) ────────────────────────────
  // Replaced the LIVE-XXXXXX code/token dance with a plain spoken word: the SAME order params are
  // submitted to robinhood_place_order TWICE -- the first call only issues a ticket (never
  // places), the second call, with the user's message set to EXACTLY "live" (live-confirm.ts's
  // normalizeConfirmWord requires the WHOLE trimmed/lowercased message to equal the word -- a
  // sentence merely containing "live" does not count), is what actually places. There is no field
  // to carry a code through anymore, so most call sites just need "issue, then confirm with 'live'".
  async function placeLive(order: Record<string, unknown>, userMessage = 'live') {
    const challenge = await rh.executeRobinhoodTool('robinhood_place_order', order)
    const result = await rh.executeRobinhoodTool('robinhood_place_order', order, { userMessage })
    return { challenge, result }
  }

  beforeEach(async () => {
    vi.stubEnv('REDIS_URL', '') // captured by createKvStore() at import time below -- file backend
    cleanupFiles()
    vi.resetModules()
    rh = await import('../robinhood.js')
    vi.useFakeTimers()
    vi.setSystemTime(SAFE_TIME)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    cleanupFiles()
  })

  // ── tradingEnv() ─────────────────────────────────────────────────────

  describe('tradingEnv()', () => {
    it('returns "off" when ROBINHOOD_TRADING_ENV is unset', () => {
      expect(rh.tradingEnv()).toBe('off')
    })

    it('returns "off" for wrong-case "LIVE"', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'LIVE')
      expect(rh.tradingEnv()).toBe('off')
    })

    it('returns "off" for "true"', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'true')
      expect(rh.tradingEnv()).toBe('off')
    })

    it('returns "off" for a typo ("liv")', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'liv')
      expect(rh.tradingEnv()).toBe('off')
    })

    it('returns "off" for whitespace-padded " live "', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', ' live ')
      expect(rh.tradingEnv()).toBe('off')
    })

    it('returns "live" only for the exact literal "live"', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'live')
      expect(rh.tradingEnv()).toBe('live')
    })
  })

  // ── hasRobinhoodCreds() ──────────────────────────────────────────────

  describe('hasRobinhoodCreds()', () => {
    it('is false when ROBINHOOD_REFRESH_TOKEN is unset', () => {
      // Explicitly cleared (not just "never set") because a developer's real .env.local -- loaded
      // by robinhood.ts's own config() calls at import time -- may define a real refresh token,
      // which would otherwise leak into this specific test and make it fail on that machine only.
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', '')
      expect(rh.hasRobinhoodCreds()).toBe(false)
    })

    it('is true when ROBINHOOD_REFRESH_TOKEN is set', () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'some-refresh-token')
      expect(rh.hasRobinhoodCreds()).toBe(true)
    })
  })

  // ── tierForEquity() ──────────────────────────────────────────────────

  describe('tierForEquity()', () => {
    it('growth tier: equity at the $1,000 boundary -> 25% cap, 3 concurrent', () => {
      const t = rh.tierForEquity(500)
      expect(t.pct).toBe(25)
      expect(t.maxConcurrent).toBe(3)
    })

    it('preservation tier: equity above $100,000 -> 2% cap, 1 concurrent', () => {
      const t = rh.tierForEquity(200000)
      expect(t.pct).toBe(2)
      expect(t.maxConcurrent).toBe(1)
    })

    it('RISK_CAP_PCT_OVERRIDE overrides the tiered pct', () => {
      vi.stubEnv('RISK_CAP_PCT_OVERRIDE', '10')
      expect(rh.tierForEquity(500).pct).toBe(10)
    })
  })

  // ── ROBINHOOD_TOOL_NAMES ─────────────────────────────────────────────

  it('ROBINHOOD_TOOL_NAMES lists exactly the nine documented tool names', () => {
    expect([...rh.ROBINHOOD_TOOL_NAMES].sort()).toEqual(
      [
        'robinhood_get_account',
        'robinhood_get_positions',
        'robinhood_get_orders',
        'robinhood_get_sector_performance',
        'robinhood_place_order',
        'robinhood_place_spread_order',
        'robinhood_cancel_order',
        'robinhood_close_position',
        'robinhood_close_spread_order',
      ].sort(),
    )
  })

  // ── getRobinhoodTools — per-agent gating ─────────────────────────────

  describe('getRobinhoodTools — per-agent gating', () => {
    it('returns undefined for a non-options-trader agent even with creds and live mode', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'live')
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
      expect(rh.getRobinhoodTools('forex-trader')).toBeUndefined()
    })

    it('returns undefined for options-trader when ROBINHOOD_REFRESH_TOKEN is absent', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'live')
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', '')
      expect(rh.getRobinhoodTools('options-trader')).toBeUndefined()
    })

    it('returns ONLY the read-only tools when creds are present but trading is "off" -- order tools are omitted entirely, not just relabeled', () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
      const tools = rh.getRobinhoodTools('options-trader')
      expect(tools).toBeDefined()
      const names = tools!.map((t) => t.name)
      expect(names).toEqual(['robinhood_get_account', 'robinhood_get_positions', 'robinhood_get_orders', 'robinhood_get_sector_performance'])
      expect(names).not.toContain('robinhood_place_order')
      expect(names).not.toContain('robinhood_place_spread_order')
      expect(names).not.toContain('robinhood_cancel_order')
      expect(names).not.toContain('robinhood_close_position')
      expect(names).not.toContain('robinhood_close_spread_order')
    })

    it('returns the full nine-tool list, with real-money-prefixed mutating descriptions, when trading is live', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'live')
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
      const tools = rh.getRobinhoodTools('options-trader')
      expect(tools).toBeDefined()
      expect(tools!.map((t) => t.name).sort()).toEqual([...rh.ROBINHOOD_TOOL_NAMES].sort())
      const mutating = tools!.filter((t) => t.name.match(/place_order|cancel_order|close_position|spread_order/))
      for (const t of mutating) {
        expect(t.description).toMatch(/^🔴 REAL MONEY\. /)
      }
      const readOnly = tools!.find((t) => t.name === 'robinhood_get_account')
      expect(readOnly?.description).not.toMatch(/^🔴 REAL MONEY\. /)
    })

    // penny-stock-trader was analysis-only from 2026-08-25 to 2026-08-27; execution was then
    // deliberately wired up (explicit owner decision, mirroring options-trader's dual-broker path)
    // -- it now gets the full account/mutating toolset MINUS the options-only spread-order tools,
    // which make no sense for an equities-only persona (OPTIONS_ONLY_ROBINHOOD_TOOLS).
    it('returns undefined for penny-stock-trader without ROBINHOOD_REFRESH_TOKEN', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'live')
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', '')
      expect(rh.getRobinhoodTools('penny-stock-trader')).toBeUndefined()
    })

    it('returns read-only tools for penny-stock-trader when trading is "off", same shape as options-trader', () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
      const tools = rh.getRobinhoodTools('penny-stock-trader')
      expect(tools).toBeDefined()
      const names = tools!.map((t) => t.name)
      expect(names).toEqual(['robinhood_get_account', 'robinhood_get_positions', 'robinhood_get_orders', 'robinhood_get_sector_performance'])
    })

    it('returns the mutating tools for penny-stock-trader when trading is live, EXCLUDING the two options-only spread-order tools', () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', 'live')
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
      const tools = rh.getRobinhoodTools('penny-stock-trader')
      expect(tools).toBeDefined()
      const names = tools!.map((t) => t.name)
      expect(names).toEqual(
        expect.arrayContaining([
          'robinhood_get_account',
          'robinhood_get_positions',
          'robinhood_get_orders',
          'robinhood_get_sector_performance',
          'robinhood_place_order',
          'robinhood_cancel_order',
          'robinhood_close_position',
        ]),
      )
      expect(names).not.toContain('robinhood_place_spread_order')
      expect(names).not.toContain('robinhood_close_spread_order')
      expect(names).toHaveLength(rh.ROBINHOOD_TOOL_NAMES.length - 2)
    })
  })

  // ── executeRobinhoodTool — robinhood_get_sector_performance ─────────────

  describe('executeRobinhoodTool — robinhood_get_sector_performance', () => {
    beforeEach(() => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
      // Deliberately NOT stubLiveCreds() -- this is a read-only tool and must work without
      // ROBINHOOD_TRADING_ENV=live, same as robinhood_get_account/positions/orders.
    })

    it('is available without ROBINHOOD_TRADING_ENV=live (read-only, matches robinhood_get_account)', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ historicalsBySymbol: { XLK: [100, 110] } }))
      const result = await rh.executeRobinhoodTool('robinhood_get_sector_performance', {})
      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/LIVE REAL MONEY/)
    })

    it('calls get_equity_historicals once per sector ETF (11 calls) with symbol/interval/span, and ranks hottest to coldest', async () => {
      const fetchMock = mockRobinhoodFetch({
        historicalsBySymbol: {
          XLK: [100, 112], // +12%
          XLU: [60, 57], // -5%
        },
      })
      vi.stubGlobal('fetch', fetchMock)
      const result = await rh.executeRobinhoodTool('robinhood_get_sector_performance', {})
      expect(result.is_error).toBeFalsy()

      const calls = callsFor(fetchMock, 'get_equity_historicals')
      expect(calls).toHaveLength(11)
      expect(calls.every((c) => c.interval === 'day')).toBe(true)
      expect(calls.every((c) => c.span === '3month')).toBe(true)

      // XLK (+12%) ranks above XLU (-5%) in the rendered ranking.
      const xlkLine = result.content.indexOf('XLK')
      const xluLine = result.content.indexOf('XLU')
      expect(xlkLine).toBeGreaterThan(-1)
      expect(xluLine).toBeGreaterThan(-1)
      expect(xlkLine).toBeLessThan(xluLine)
      expect(result.content).toMatch(/\+12\.00%/)
      expect(result.content).toMatch(/-5\.00%/)
    })

    it('fails soft per-symbol on a transport error -- the rest of the ranking still comes back', async () => {
      const fetchMock = mockRobinhoodFetch({
        historicalsBySymbol: { XLK: [100, 105] },
        historicalsErrorSymbols: ['XLF'],
      })
      vi.stubGlobal('fetch', fetchMock)
      const result = await rh.executeRobinhoodTool('robinhood_get_sector_performance', {})
      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/XLK/)
      expect(result.content).toMatch(/N\/A/) // XLF (errored) and every other unconfigured symbol
    })

    it('clamps lookback_days to [1, 30]', async () => {
      const fetchMock = mockRobinhoodFetch({ historicalsBySymbol: {} })
      vi.stubGlobal('fetch', fetchMock)
      const result = await rh.executeRobinhoodTool('robinhood_get_sector_performance', { lookback_days: 999 })
      expect(result.content).toMatch(/30-trading-day/)
    })
  })

  // ── Robinhood MCP connector (market data / research, allowlist-gated) ──
  // Anthropic's MCP connector can expose a subset of Robinhood's own MCP tools directly to the
  // model with no wrapper code -- but that only ever makes sense as an ALLOWLIST
  // (`default_config: {enabled: false}` + per-tool `configs`), never a denylist keyed off naming
  // patterns like place_/cancel_/create_*. exercise_option is the proof: it converts a long
  // option into a stock position, can demand real capital, and is irrevocable once past `queued`
  // -- and its name matches no mutating-tool pattern a denylist would filter on.

  describe('Robinhood MCP connector allowlist (getRobinhoodMcpToolset)', () => {
    beforeEach(() => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
    })

    // The 17 tools that must NEVER appear in the allowlist: the 16 mutating tools from the
    // 2026-08-06 tools/list dump, plus exercise_option (see the pinned regression below for why
    // it's listed separately from the other 16).
    const MUTATING_TOOLS = [
      'add_option_to_watchlist',
      'add_to_watchlist',
      'cancel_equity_order',
      'cancel_option_exercise',
      'cancel_option_order',
      'create_scan',
      'create_watchlist',
      'follow_watchlist',
      'place_equity_order',
      'place_option_order',
      'remove_from_watchlist',
      'remove_option_from_watchlist',
      'unfollow_watchlist',
      'update_scan_config',
      'update_scan_filters',
      'update_watchlist',
    ]

    it('default_config.enabled is false -- every tool on the server is off unless explicitly re-enabled', () => {
      const toolset = rh.getRobinhoodMcpToolset('options-trader')
      expect(toolset).toBeDefined()
      expect(toolset!.type).toBe('mcp_toolset')
      expect(toolset!.default_config?.enabled).toBe(false)
    })

    it('the allowlist contains none of the 16 mutating tools', () => {
      const toolset = rh.getRobinhoodMcpToolset('options-trader')
      const allowed = Object.keys(toolset!.configs ?? {})
      for (const name of MUTATING_TOOLS) {
        expect(allowed).not.toContain(name)
      }
    })

    // PINNED REGRESSION: exercise_option must never be in the allowlist. Called out separately
    // from the MUTATING_TOOLS loop above because it is the whole reason this has to be an
    // allowlist and not a denylist -- its name doesn't match place_/cancel_/create_/update_/
    // *_watchlist the way every other mutating tool's does, so a heuristic denylist built from
    // those patterns would let it through silently. If this test ever fails, someone has turned
    // the allowlist into (or reasoned about it like) a denylist.
    it('PINNED REGRESSION: exercise_option is absent from the allowlist', () => {
      const toolset = rh.getRobinhoodMcpToolset('options-trader')
      const allowed = Object.keys(toolset!.configs ?? {})
      expect(allowed).not.toContain('exercise_option')
    })

    it('every allowlisted tool is explicitly enabled: true', () => {
      const toolset = rh.getRobinhoodMcpToolset('options-trader')
      for (const config of Object.values(toolset!.configs ?? {})) {
        expect(config.enabled).toBe(true)
      }
    })

    it('the allowlist matches the exported ROBINHOOD_MCP_ALLOWLIST exactly', () => {
      const toolset = rh.getRobinhoodMcpToolset('options-trader')
      const allowed = Object.keys(toolset!.configs ?? {})
      expect(allowed.sort()).toEqual([...rh.ROBINHOOD_MCP_ALLOWLIST].sort())
    })

    it('excludes account/position/order reads already covered by the wrapper tools', () => {
      const toolset = rh.getRobinhoodMcpToolset('options-trader')
      const allowed = Object.keys(toolset!.configs ?? {})
      for (const name of [
        'get_accounts',
        'get_portfolio',
        'get_equity_positions',
        'get_option_positions',
        'get_equity_orders',
        'get_option_orders',
        'get_realized_pnl',
        'get_pnl_trade_history',
        'get_equity_tax_lots',
      ]) {
        expect(allowed).not.toContain(name)
      }
    })

    it('excludes review_equity_order / review_option_order (used internally by placeOrder, never exposed to the model)', () => {
      const toolset = rh.getRobinhoodMcpToolset('options-trader')
      const allowed = Object.keys(toolset!.configs ?? {})
      expect(allowed).not.toContain('review_equity_order')
      expect(allowed).not.toContain('review_option_order')
    })

    it('returns undefined for a non-options-trader, non-penny-stock-trader agent even with creds present', () => {
      expect(rh.getRobinhoodMcpToolset('forex-trader')).toBeUndefined()
    })

    it('returns undefined without ROBINHOOD_REFRESH_TOKEN', () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', '')
      expect(rh.getRobinhoodMcpToolset('options-trader')).toBeUndefined()
    })

    // penny-stock-trader (added 2026-08-25) is analysis-only and gets the SAME read-only research
    // connector as options-trader -- no account visibility, no mutating tool -- so granting it here
    // doesn't compromise that agent's "no execution" contract (see getRobinhoodTools test above).
    it('returns the same allowlisted toolset for penny-stock-trader as for options-trader', () => {
      const forOptions = rh.getRobinhoodMcpToolset('options-trader')
      const forPenny = rh.getRobinhoodMcpToolset('penny-stock-trader')
      expect(forPenny).toBeDefined()
      expect(Object.keys(forPenny!.configs ?? {}).sort()).toEqual(Object.keys(forOptions!.configs ?? {}).sort())
    })

    it('returns undefined for penny-stock-trader without ROBINHOOD_REFRESH_TOKEN', () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', '')
      expect(rh.getRobinhoodMcpToolset('penny-stock-trader')).toBeUndefined()
    })
  })

  describe('Robinhood MCP connector server definition (getRobinhoodMcpServer)', () => {
    beforeEach(() => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
    })

    it('returns a server definition carrying a live access token when creds are present', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000 }))
      const server = await rh.getRobinhoodMcpServer('options-trader')
      expect(server).toBeDefined()
      expect(server!.type).toBe('url')
      expect(server!.url).toBe('https://agent.robinhood.com/mcp/trading')
      expect(server!.authorization_token).toBe('fake-access-token')
    })

    it('also returns a server definition for penny-stock-trader (analysis-only agent, same read-only connector)', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000 }))
      const server = await rh.getRobinhoodMcpServer('penny-stock-trader')
      expect(server).toBeDefined()
      expect(server!.authorization_token).toBe('fake-access-token')
    })

    it('returns undefined for a non-options-trader agent without ever calling fetch', async () => {
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- wrong agent')
      })
      vi.stubGlobal('fetch', fetchMock)
      const server = await rh.getRobinhoodMcpServer('forex-trader')
      expect(server).toBeUndefined()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('returns undefined without creds, without ever calling fetch', async () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', '')
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- no creds')
      })
      vi.stubGlobal('fetch', fetchMock)
      const server = await rh.getRobinhoodMcpServer('options-trader')
      expect(server).toBeUndefined()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('fails soft (undefined) when the OAuth token fetch itself fails, rather than throwing', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => (String(url) === TOKEN_URL ? jsonResponse(500, 'oauth endpoint down') : jsonResponse(500, 'unexpected'))),
      )
      const server = await rh.getRobinhoodMcpServer('options-trader')
      expect(server).toBeUndefined()
    })
  })

  // ── MCP connector token re-validation (production incident 2026-08-13/14, RECURRED) ─────────
  // Robinhood OAuth access tokens carry a long expires_in (~586,000s / ~6.8 days), but Robinhood
  // revokes the PREVIOUS access token the instant ANY refresh happens -- from any process sharing
  // this integration's Redis store, not just this one. getAccessToken() used to trust expiresAt
  // alone, so a revoked-but-unexpired token could be served for days. mcpCall's own 401-retry
  // masks this for the wrapper tools, but getRobinhoodMcpServer hands Anthropic's API a STATIC
  // token at request-build time with no retry hook -- a stale token there surfaces to a real user
  // as a hard 400. This happened twice. getValidatedAccessToken() (exercised only through
  // getRobinhoodMcpServer, its one caller) is the fix: a cached token is used without a network
  // call only if it is BOTH unexpired AND was proven to work within the last
  // VALIDATION_FRESHNESS_MS (5 minutes) -- by an explicit tools/list probe, or for free by any
  // successful mcpCall.
  describe('MCP connector token re-validation (getRobinhoodMcpServer, production incident 2026-08-13/14)', () => {
    // A realistic long expires_in (~6.8 days, the real value cited in the incident) so these tests
    // can advance system time PAST VALIDATION_FRESHNESS_MS (5 min) without ALSO tripping the
    // ordinary expiresAt-based refresh path -- the two clocks must be independently
    // distinguishable for a test to actually exercise validation rather than plain expiry.
    const LONG_EXPIRES_IN = 586_000
    const PAST_FRESHNESS = 6 * 60 * 1000 // > VALIDATION_FRESHNESS_MS (5 min), << LONG_EXPIRES_IN

    // Every MCP_URL call this test suite's custom fetch mocks received, decoded to the JSON-RPC
    // method and bearer token each one actually sent -- assembled AFTER the fact from
    // fetchMock.mock.calls rather than asserted from inside the mock body itself. The code under
    // test wraps fetch in try/catch (probeTokenValidity treats any thrown error as 'unknown'), so
    // an `expect()` thrown from inside the mock would be silently swallowed as an inconclusive
    // validation result instead of failing the test loudly -- this sidesteps that trap entirely.
    function mcpUrlCalls(fetchMock: ReturnType<typeof vi.fn>): { method: string; auth: string }[] {
      return (fetchMock.mock.calls as [string, RequestInit?][])
        .filter(([url]) => String(url) === MCP_URL)
        .map(([, init]) => ({
          method: (JSON.parse(String(init?.body)) as { method?: string }).method ?? '',
          auth: String((init?.headers as Record<string, string> | undefined)?.Authorization ?? ''),
        }))
    }

    beforeEach(() => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
    })

    it('a cached token that is unexpired but REVOKED (validation 401) is refreshed, and the connector receives the NEW token, not the revoked one', async () => {
      const accessTokens = ['revoked-access-token', 'fresh-access-token']
      let tokenCallIndex = 0
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u === TOKEN_URL) {
          const token = accessTokens[Math.min(tokenCallIndex, accessTokens.length - 1)]
          tokenCallIndex++
          return jsonResponse(200, { access_token: token, expires_in: LONG_EXPIRES_IN })
        }
        if (u === MCP_URL) {
          const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '')
          // The revoked token gets a 401; anything else (i.e. the freshly refreshed replacement)
          // is accepted -- mirrors the real production failure exactly: the OLD token is the one
          // Robinhood's server rejects.
          if (auth === 'Bearer revoked-access-token') return jsonResponse(401, { error: 'token revoked' })
          return jsonResponse(200, { jsonrpc: '2.0', id: 1, result: { tools: [] } })
        }
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      // First call: no cache yet -- mints 'revoked-access-token' directly via a plain refresh (an
      // unseen token needs no probe; see getValidatedAccessToken's !cached branch).
      const first = await rh.getRobinhoodMcpServer('options-trader')
      expect(first!.authorization_token).toBe('revoked-access-token')

      // Simulate a revocation that happened elsewhere (another process shares this store, per the
      // incident) by moving past VALIDATION_FRESHNESS_MS -- LONG_EXPIRES_IN keeps expiresAt itself
      // still far in the future, so only the validation path can be what catches this.
      vi.setSystemTime(new Date(SAFE_TIME.getTime() + PAST_FRESHNESS))

      const second = await rh.getRobinhoodMcpServer('options-trader')
      expect(second).toBeDefined()
      expect(second!.authorization_token).toBe('fresh-access-token')
      expect(second!.authorization_token).not.toBe('revoked-access-token') // the regression this fix targets

      // The probe used the cheap tools/list call, not a data-fetching tools/call.
      const calls = mcpUrlCalls(fetchMock)
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every((c) => c.method === 'tools/list')).toBe(true)
    })

    it('a cached token that is unexpired and recently validated is used WITHOUT any extra network call', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ tokenResponses: [{ access_token: 'access-1', expires_in: LONG_EXPIRES_IN }] }))
      const first = await rh.getRobinhoodMcpServer('options-trader')
      expect(first!.authorization_token).toBe('access-1')

      // Well within VALIDATION_FRESHNESS_MS -- refreshAccessToken stamps validatedAt at mint time,
      // so this should hit the "recently validated" fast path with zero further network calls.
      vi.setSystemTime(new Date(SAFE_TIME.getTime() + 60 * 1000))

      const throwingFetch = vi.fn(() => {
        throw new Error('should not be called -- token was recently validated, no round trip needed')
      })
      vi.stubGlobal('fetch', throwingFetch)

      const second = await rh.getRobinhoodMcpServer('options-trader')
      expect(second!.authorization_token).toBe('access-1')
      expect(throwingFetch).not.toHaveBeenCalled() // proves no per-message round trip was introduced
    })

    it('validation failing with a non-401 (e.g. 503) does NOT trigger a refresh', async () => {
      let tokenCallCount = 0
      const fetchMock = vi.fn(async (url: string) => {
        const u = String(url)
        if (u === TOKEN_URL) {
          tokenCallCount++
          return jsonResponse(200, { access_token: 'access-1', expires_in: LONG_EXPIRES_IN })
        }
        if (u === MCP_URL) return jsonResponse(503, 'robinhood is down')
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      const first = await rh.getRobinhoodMcpServer('options-trader')
      expect(first!.authorization_token).toBe('access-1')
      expect(tokenCallCount).toBe(1)

      vi.setSystemTime(new Date(SAFE_TIME.getTime() + PAST_FRESHNESS))

      const second = await rh.getRobinhoodMcpServer('options-trader')
      expect(second).toBeDefined()
      expect(second!.authorization_token).toBe('access-1') // same token -- never refreshed
      expect(tokenCallCount).toBe(1) // a 503 must not be mistaken for revocation and force a refresh

      const calls = mcpUrlCalls(fetchMock)
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every((c) => c.method === 'tools/list')).toBe(true)
    })

    it('refresh failing after a revoked token returns undefined (connector omitted, no bad token shipped)', async () => {
      const fetchMock = vi.fn(async (url: string) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(200, { access_token: 'revoked-access-token', expires_in: LONG_EXPIRES_IN })
        if (u === MCP_URL) return jsonResponse(401, { error: 'token revoked' })
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      const first = await rh.getRobinhoodMcpServer('options-trader')
      expect(first!.authorization_token).toBe('revoked-access-token')

      vi.setSystemTime(new Date(SAFE_TIME.getTime() + PAST_FRESHNESS))

      // From here on, the OAuth endpoint is also down -- the forced refresh triggered by the 401
      // probe above cannot obtain a replacement token either.
      const brokenFetch = vi.fn(async (url: string) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(500, 'oauth endpoint down')
        if (u === MCP_URL) return jsonResponse(401, { error: 'token revoked' })
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', brokenFetch)

      const second = await rh.getRobinhoodMcpServer('options-trader')
      expect(second).toBeUndefined() // never ships the revoked token; fails soft rather than throwing
    })

    it('a successful mcpCall (ordinary wrapper-tool traffic) stamps validatedAt too, keeping the connector warm for free', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000, tokenResponses: [{ access_token: 'access-1', expires_in: LONG_EXPIRES_IN }] }))
      const first = await rh.getRobinhoodMcpServer('options-trader')
      expect(first!.authorization_token).toBe('access-1')

      // Move past VALIDATION_FRESHNESS_MS so the mint-time stamp alone would no longer cover a
      // connector call on its own -- isolates the effect under test to mcpCall's OWN stamping,
      // not the refresh-time stamp from the first call above.
      vi.setSystemTime(new Date(SAFE_TIME.getTime() + PAST_FRESHNESS))

      // Ordinary wrapper-tool traffic, routed through mcpCall -- which (per this fix) stamps
      // validatedAt on every successful round trip against the same cached 'access-1' token.
      const wrapperResult = await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(wrapperResult.is_error).toBeFalsy()

      // Immediately after, the connector should find a freshly-stamped token and skip its own
      // probe entirely.
      const throwingFetch = vi.fn(() => {
        throw new Error('should not be called -- mcpCall already re-validated this token')
      })
      vi.stubGlobal('fetch', throwingFetch)

      const second = await rh.getRobinhoodMcpServer('options-trader')
      expect(second!.authorization_token).toBe('access-1')
      expect(throwingFetch).not.toHaveBeenCalled()
    })
  })

  // ── executeRobinhoodTool — robinhood_place_order ──────────────────────

  describe('executeRobinhoodTool — robinhood_place_order', () => {
    const baseOrder = {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy' as const,
      type: 'limit' as const,
      limit_price: 100,
      stop_loss_price: 95,
      take_profit_price: 110,
      rationale: 'test entry',
    }

    beforeEach(() => {
      stubLiveCreds()
    })

    it('rejects an entry missing stop_loss_price, without ever calling fetch', async () => {
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- missing stop_loss_price must reject before any network call')
      })
      vi.stubGlobal('fetch', fetchMock)

      const { stop_loss_price: _omit, ...noStop } = baseOrder
      const result = await rh.executeRobinhoodTool('robinhood_place_order', noStop)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/stop_loss_price is required/)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('rejects an entry missing take_profit_price, without ever calling fetch', async () => {
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- missing take_profit_price must reject before any network call')
      })
      vi.stubGlobal('fetch', fetchMock)

      const { take_profit_price: _omit, ...noTarget } = baseOrder
      const result = await rh.executeRobinhoodTool('robinhood_place_order', noTarget)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/take_profit_price is required/)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('rejects a long entry whose stop_loss_price sits above the entry price', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000 }))
      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        ...baseOrder,
        stop_loss_price: 105, // above the $100 entry -- invalid for a long
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/must be BELOW/)
    })

    it('rejects a short entry whose stop_loss_price sits below the entry price', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000 }))
      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        ...baseOrder,
        side: 'sell',
        stop_loss_price: 95, // below the $100 entry -- invalid for a short
        take_profit_price: 90,
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/must be ABOVE/)
    })

    it('rejects an order whose dollar risk exceeds the tiered percentage cap', async () => {
      // $10,000 equity sits in the $5,000-$25,000 tier: 8% cap = $800 max risk. qty 100 at a $10
      // stop distance ($100 entry, $90 stop) implies $1,000 of risk -- over the cap.
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000 }))
      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        ...baseOrder,
        qty: 100,
        stop_loss_price: 90,
        take_profit_price: 150,
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/exceeds the 8% cap/)
    })

    it('fails safe: rejects a market order (no limit_price) when the quote returns no usable price, and never reaches the broker', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, quoteMissing: true })
      vi.stubGlobal('fetch', fetchMock)
      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        symbol: 'AAPL',
        qty: 10,
        side: 'buy' as const,
        stop_loss_price: 90,
        take_profit_price: 120,
        rationale: 'quote missing',
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/reference price/i)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('blocks an entry placed between 9:30 and 9:45 AM ET, since Robinhood refuses new stop-market orders in that window', async () => {
      vi.setSystemTime(RESTRICTED_TIME)
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/9:30 and 9:45/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('does NOT block an entry just outside the window (9:46 AM ET)', async () => {
      vi.setSystemTime(new Date('2026-08-06T13:46:00Z')) // 9:46 AM EDT
      vi.stubGlobal(
        'fetch',
        mockRobinhoodFetch({ equity: 10000, equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }] }),
      )
      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)
      expect(result.content).not.toMatch(/9:30 and 9:45/)
    })

    it('1. no prior confirmation: issues a ticket, is_error true, zero broker order placements', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/NOT PLACED/)
      expect(result.content).toMatch(/confirmation needed/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('2. the user\'s next message is EXACTLY "live": order places, fills, and gets a protective stop', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const { result } = await placeLive(baseOrder)

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Entry filled/)
      expect(result.content).toMatch(/Protective stop placed/)
      const placements = orderPlacementCalls(fetchMock)
      expect(placements.map(orderTypeOf)).toEqual(expect.arrayContaining(['limit', 'stop_market']))
    })

    it('3. ⭐ CRITICAL: a ticket is pending but "live" is not the user\'s ENTIRE message: refused, zero broker order placements', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      // A plausible-sounding approval that never actually IS the bare word -- exactly what a model
      // could produce by paraphrasing "the user said yes" instead of the user genuinely typing the
      // single word, or by reading "live" straight out of its own tool result and wrapping it in a
      // sentence. normalizeConfirmWord requires an EXACT (trim+lowercase) match to the whole
      // message, so this must fail even though the word appears in it.
      const { result } = await placeLive(baseOrder, 'yes go ahead, place it live')

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/already pending/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('4. ctx entirely undefined (a caller that forgot to thread it): rejected, zero placements -- fail closed on plumbing regression', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)
      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)

      expect(result.is_error).toBe(true)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('5. REDIS_URL unset at call time: refuses with the durability message, no ticket issued, zero placements', async () => {
      vi.stubEnv('REDIS_URL', '') // overrides stubLiveCreds()'s value for this test only
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/REDIS_URL/)
      expect(result.content).not.toMatch(/NOT PLACED/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('6. "practice" in the user message does not authorize a Robinhood order', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      // "practice" is a real, anticipated reply (it picks Alpaca instead) -- it must never be read
      // as a softer or partial confirmation of the real-money Robinhood ticket in front of it.
      const { result } = await placeLive(baseOrder, 'practice')

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/Alpaca/)
      expect(result.content).not.toMatch(/Entry filled/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('7. param mismatch between the pending ticket and the placement call is refused', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      await rh.executeRobinhoodTool('robinhood_place_order', baseOrder) // issues a ticket for qty 1
      // A different qty than what the pending ticket was issued for -- live-confirm.ts hashes the
      // full order params, so this cannot match the outstanding ticket even with the right word.
      const result = await rh.executeRobinhoodTool('robinhood_place_order', { ...baseOrder, qty: 2 }, { userMessage: 'live' })

      expect(result.is_error).toBe(true)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('8. consumeTicket runs before the broker call: a placed order cannot be replayed with the same confirmation', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const { result: first } = await placeLive(baseOrder)
      expect(first.content).toMatch(/Entry filled/)
      const entryCountAfterFirst = orderPlacementCalls(fetchMock).filter((c) => orderTypeOf(c) === 'limit').length
      expect(entryCountAfterFirst).toBe(1)

      // Replaying the IDENTICAL tool call with the IDENTICAL confirmation must not place a second
      // order. The ticket store has no way to observe "before/after the broker POST" from a black
      // box, but the guarantee that matters -- no double-spend -- is directly observable: if
      // consumeTicket ran anywhere other than strictly before the broker call, this replay would
      // still find a usable ticket.
      const replay = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder, { userMessage: 'live' })
      expect(replay.is_error).toBe(true)
      expect(replay.content).not.toMatch(/Entry filled/)
      const entryCountAfterReplay = orderPlacementCalls(fetchMock).filter((c) => orderTypeOf(c) === 'limit').length
      expect(entryCountAfterReplay).toBe(1) // unchanged -- no second entry was ever submitted
    })

    it('a risk-gate failure issues no ticket: rejected on risk, never held for confirmation', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        ...baseOrder,
        qty: 100,
        stop_loss_price: 90,
        take_profit_price: 150,
      })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/exceeds the 8% cap/)
      expect(result.content).not.toMatch(/NOT PLACED/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('trading disabled (ROBINHOOD_TRADING_ENV not "live"): rejected before any check, zero fetch calls', async () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', '')
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- trading is off')
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/not enabled/)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    // PINS the ROBINHOOD_TRADING_ENV decision made 2026-08-11 alongside the code->word redesign:
    // the env var stays a MASTER KILL SWITCH, entirely separate from the per-order "live"/"practice"
    // word. The word is what decides an individual order's broker+confirmation; the env var is
    // what decides whether Robinhood order tools exist AT ALL for this deployment (a 2am
    // off-switch). A user already replying "live" must not be able to bypass the kill switch --
    // proven here by supplying the word on the very first call, with trading disabled.
    it('trading disabled: a user message of exactly "live" does not bypass the kill switch', async () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', '')
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- trading is off')
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder, { userMessage: 'live' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/not enabled/)
      expect(result.content).not.toMatch(/Entry filled/)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    // 2026-08-20 incident: a $0.46 limit entry that did not fill inside the poll window returned
    // is_error:false with "No protective stop is needed until it fills", so the model treated the
    // call as done. The order filled moments later with NO stop (verified: zero stop_market orders
    // in that account's entire 74-order history) and ran to -76% against a -50% cap. A resting
    // entry that can fill unattended is PENDING NAKED EXPOSURE, so this path must be an error.
    it('⭐ CRITICAL: an entry still live but unfilled after the poll window returns is_error: true and never claims protection', async () => {
      // This suite's beforeEach installs fake timers. Every other placeOrder test mocks an
      // immediately-filled order, so pollUntilFilled returns on its FIRST attempt and never reaches
      // `await sleep(...)`. This test is the first to exercise the PENDING path, which does sleep --
      // and under fake timers that promise never resolves, hanging the test regardless of timeout.
      // Real timers here; the suite's afterEach restores fake ones.
      vi.useRealTimers()
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        // Order exists but stays pending -- not filled, not terminal.
        equityOrders: [{ id: 'order-pending', status: 'pending' }],
        onPlaceOrder: () => ({ id: 'order-pending', status: 'pending' }),
      })
      vi.stubGlobal('fetch', fetchMock)

      const { result } = await placeLive(baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/UNPROTECTED EXPOSURE RISK/)
      expect(result.content).toMatch(/STILL LIVE at the broker/)
      // Must tell the model to resolve it rather than implying the work is covered.
      expect(result.content).toMatch(/Do NOT report this as a completed or protected trade/)
      expect(result.content).toMatch(/robinhood_cancel_order/)
      // The old reassurance must not come back.
      expect(result.content).not.toMatch(/No protective stop is needed/)

      // No stop was placed (correctly -- there is no confirmed fill to protect), and critically no
      // emergency close either, since that branch is downstream of a confirmed fill.
      const types = orderPlacementCalls(fetchMock).map(orderTypeOf)
      expect(types.filter((t) => t === 'stop_market')).toHaveLength(0)
      expect(types.filter((t) => t === 'market')).toHaveLength(0)
      // Explicit timeout: unlike every other placeOrder test here (which mocks an immediately
      // filled order and returns on the first poll), this one deliberately exercises the pending
      // path, so it sits through all FILL_POLL_ATTEMPTS x FILL_POLL_DELAY_MS of real sleeping on
      // top of the two-step live-confirm flow -- comfortably past vitest's 5s default.
    }, 20000)

    it('⭐ CRITICAL: stop placement failure after a filled entry triggers the close-at-market fallback and returns is_error: true', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-ok', status: 'filled', average_price: 100 }],
        onPlaceOrder: (_toolName, args) => {
          // Entry (type "limit") and the emergency close (type "market") both succeed; every
          // stop-loss attempt (type "stop_market" -- this file's internal 'stop' concept maps to
          // the broker's real stop_market value) fails, exhausting the retries.
          if (args.type === 'stop_market') return 'throw'
          return { id: 'order-ok', status: 'filled', average_price: 100 }
        },
      })
      vi.stubGlobal('fetch', fetchMock)

      const { result } = await placeLive(baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/STOP PLACEMENT FAILED/)
      expect(result.content).toMatch(/closed at market/)
      // Never a bare success claim on a filled-but-unprotected entry.
      expect(result.content).not.toMatch(/^Entry filled/)

      const placements = orderPlacementCalls(fetchMock)
      const types = placements.map(orderTypeOf)
      expect(types.filter((t) => t === 'limit')).toHaveLength(1) // the entry
      expect(types.filter((t) => t === 'stop_market')).toHaveLength(3) // STOP_PLACEMENT_RETRIES, all failed
      expect(types.filter((t) => t === 'market')).toHaveLength(1) // the emergency close, succeeded
    })

    it('if the emergency close ALSO fails, escalates to a manual-intervention message and still returns is_error: true', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-ok', status: 'filled', average_price: 100 }],
        onPlaceOrder: (_toolName, args) => {
          if (args.type === 'stop_market' || args.type === 'market') return 'throw'
          return { id: 'order-ok', status: 'filled', average_price: 100 }
        },
      })
      vi.stubGlobal('fetch', fetchMock)

      const { result } = await placeLive(baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/MANUAL INTERVENTION REQUIRED/)
      expect(result.content).toMatch(/UNPROTECTED/)
    })

    it('rejects selling to open a single-leg option as undefined-risk (naked short premium)', async () => {
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000 }))
      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        symbol: 'SPY260918C00450000',
        qty: 1,
        side: 'sell' as const,
        type: 'limit' as const,
        limit_price: 5,
        stop_loss_price: 7,
        take_profit_price: 2,
        rationale: 'naked short option',
      })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/undefined-risk/)
    })

    // ── Real-schema payload shape (2026-08-06 tools/list dump) ────────────
    // buildEquityOrderArgs/buildOptionOrderArgs sent `order_type` (not a real field) and never sent
    // account_number at all -- every real order would have been rejected by the broker. These tests
    // assert on the ACTUAL JSON-RPC args a placed order sends, not just on the tool's return value.

    it('the equity payload sends "type" (not "order_type") and includes account_number, with limit_price present and stop_price absent', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }] })
      vi.stubGlobal('fetch', fetchMock)

      await placeLive(baseOrder)

      const placements = orderPlacementCalls(fetchMock).map(
        ([, init]) => (JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { arguments: PlaceOrderArgs } }).params.arguments,
      )
      const entryArgs = placements.find((a) => a.type === 'limit')
      expect(entryArgs).toBeDefined()
      expect(entryArgs).not.toHaveProperty('order_type')
      expect(entryArgs!.account_number).toBe('acct-1234')
      expect(entryArgs!.symbol).toBe('AAPL')
      expect(entryArgs!.quantity).toBe('1')
      expect(entryArgs!.limit_price).toBe('100')
      expect(entryArgs!.stop_price).toBeUndefined()
      expect(entryArgs!.time_in_force).toBe('gfd')
    })

    it('a market entry sends time_in_force "gfd" and omits limit_price entirely', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, quotePrice: 100, equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }] })
      vi.stubGlobal('fetch', fetchMock)
      const marketOrder = { symbol: 'AAPL', qty: 1, side: 'buy' as const, stop_loss_price: 90, take_profit_price: 120, rationale: 'market entry' }

      await placeLive(marketOrder)

      const placements = orderPlacementCalls(fetchMock).map(
        ([, init]) => (JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { arguments: PlaceOrderArgs } }).params.arguments,
      )
      const entryArgs = placements.find((a) => a.type === 'market')
      expect(entryArgs).toBeDefined()
      expect(entryArgs!.time_in_force).toBe('gfd')
      expect(entryArgs!.limit_price).toBeUndefined()
      expect(entryArgs!.stop_price).toBeUndefined()
    })

    it('ref_id is stable across every retry of the same logical stop order, and differs from the entry\'s ref_id', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-ok', status: 'filled', average_price: 100 }],
        onPlaceOrder: (_toolName, args) => {
          if (args.type === 'stop_market') return 'throw'
          return { id: 'order-ok', status: 'filled', average_price: 100 }
        },
      })
      vi.stubGlobal('fetch', fetchMock)

      await placeLive(baseOrder)

      const placements = orderPlacementCalls(fetchMock).map(
        ([, init]) => (JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { arguments: PlaceOrderArgs } }).params.arguments,
      )
      const stopRefIds = placements.filter((a) => a.type === 'stop_market').map((a) => a.ref_id)
      expect(stopRefIds).toHaveLength(3) // STOP_PLACEMENT_RETRIES
      expect(stopRefIds[0]).toBeTruthy()
      expect(new Set(stopRefIds).size).toBe(1) // every retry of the SAME logical order reuses one ref_id

      const entryRefId = placements.find((a) => a.type === 'limit')?.ref_id
      expect(entryRefId).toBeTruthy()
      expect(entryRefId).not.toBe(stopRefIds[0]) // a different logical order gets a different ref_id
    })

    it('rejects placement outright when no account has agentic_allowed=true, without ever calling place_equity_order', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, accounts: [{ account_number: 'acct-1234', agentic_allowed: false }] })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/agentic_allowed/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('rejects placement outright when MULTIPLE accounts have agentic_allowed=true, refusing to guess', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        accounts: [
          { account_number: 'acct-1234', agentic_allowed: true },
          { account_number: 'acct-5678', agentic_allowed: true },
        ],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', baseOrder)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/ambiguous/i)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    // ── OCC -> option_id resolution (get_option_instruments) ──────────────

    const optionOrderBase = {
      symbol: 'AAPL241220C00150500', // 2024-12-20 call, $150.50 strike -- exercises the fractional-strike path
      qty: 1,
      side: 'buy' as const,
      type: 'limit' as const,
      limit_price: 5,
      stop_loss_price: 3,
      take_profit_price: 8,
      rationale: 'long call test',
    }

    async function placeOptionOrder(order: typeof optionOrderBase = optionOrderBase) {
      const challenge = await rh.executeRobinhoodTool('robinhood_place_order', order)
      // Some failures (e.g. zero/multiple option-instrument matches) reject on the FIRST call,
      // before a ticket is ever issued -- only attempt the confirming second call when the first
      // one actually got as far as issuing one.
      const ticketIssued = /confirmation needed/.test(challenge.content)
      const result = ticketIssued ? await rh.executeRobinhoodTool('robinhood_place_order', order, { userMessage: 'live' }) : undefined
      return { challenge, result }
    }

    it('parses the OCC symbol into chain_symbol/expiration_dates/strike_price/type, including a fractional strike, and calls get_option_instruments with tradability=tradable', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, optionOrders: [{ id: 'order-1', status: 'filled', average_price: 5 }] })
      vi.stubGlobal('fetch', fetchMock)

      await placeOptionOrder()

      const instrumentCalls = callsFor(fetchMock, 'get_option_instruments')
      expect(instrumentCalls.length).toBeGreaterThan(0)
      expect(instrumentCalls[0]).toMatchObject({
        chain_symbol: 'AAPL',
        expiration_dates: '2024-12-20',
        strike_price: '150.5000',
        type: 'call',
        tradability: 'tradable',
      })
    })

    it('rejects an option order when zero option instruments match -- refuses to guess, no ticket issued', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, optionInstruments: [] })
      vi.stubGlobal('fetch', fetchMock)

      const { challenge } = await placeOptionOrder()

      expect(challenge.is_error).toBe(true)
      expect(challenge.content).toMatch(/no tradable Robinhood option instrument/i)
      expect(challenge.content).not.toMatch(/NOT PLACED/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('rejects an option order when multiple option instruments match -- ambiguous, refuses to guess, no ticket issued', async () => {
      const dupeInstrument = {
        chain_id: 'chain-1',
        chain_symbol: 'AAPL',
        underlying_type: 'equity',
        expiration_date: '2024-12-20',
        strike_price: '150.5000',
        type: 'call',
        state: 'active',
        tradability: 'tradable',
        trade_value_multiplier: '100',
      }
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        optionInstruments: [
          { ...dupeInstrument, id: 'opt-a' },
          { ...dupeInstrument, id: 'opt-b' },
        ],
      })
      vi.stubGlobal('fetch', fetchMock)

      const { challenge } = await placeOptionOrder()

      expect(challenge.is_error).toBe(true)
      expect(challenge.content).toMatch(/ambiguous/i)
      expect(challenge.content).not.toMatch(/NOT PLACED/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('emits a well-formed option order payload: legs[] with the resolved option_id, no top-level direction, and position_effect "open" for the entry vs "close" for the protective stop', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        optionOrders: [{ id: 'order-1', status: 'filled', average_price: 5 }],
        optionInstrumentId: 'opt-xyz-uuid',
      })
      vi.stubGlobal('fetch', fetchMock)

      await placeOptionOrder()

      const placements = orderPlacementCalls(fetchMock).map(
        ([, init]) => (JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { arguments: PlaceOrderArgs } }).params.arguments,
      )
      expect(placements).toHaveLength(2) // entry + protective stop

      const entryArgs = placements.find((a) => a.type === 'limit')
      expect(entryArgs).toBeDefined()
      expect(entryArgs!.legs).toEqual([{ option_id: 'opt-xyz-uuid', side: 'buy', position_effect: 'open' }])
      expect(entryArgs!.account_number).toBe('acct-1234')
      expect(entryArgs!.quantity).toBe('1')
      expect(entryArgs!.price).toBe('5')
      expect(entryArgs).not.toHaveProperty('direction') // single-leg: derived server-side, must be omitted
      expect(entryArgs).not.toHaveProperty('option_symbol') // the old, nonexistent field

      const stopArgs = placements.find((a) => a.type === 'stop_market')
      expect(stopArgs).toBeDefined()
      expect(stopArgs!.legs).toEqual([{ option_id: 'opt-xyz-uuid', side: 'sell', position_effect: 'close' }])
      expect(stopArgs!.price).toBeUndefined()
      expect(stopArgs!.stop_price).toBe('3')
    })
  })

  // ── Broker-side pre-trade review (review_equity_order) ────────────────
  // The deleted tradier.ts always did a preview=true POST before every real order, so a
  // broker-side rejection surfaced before anything was placed. review_equity_order is the
  // Robinhood equivalent -- a real one, confirmed present in the 2026-08-06 tools/list dump --
  // wired into placeOrder after the "live" confirmation is verified AND consumed, before the real
  // place_equity_order call. These tests cover: a hard (JSON-RPC-level) rejection blocks
  // placement; a review that merely fails to EXECUTE does not; a non-empty order_checks warns but
  // does not block (the schema gives no severity signal to act on); and a clean review is silent.

  describe('robinhood_place_order — broker-side pre-trade review (review_equity_order)', () => {
    const baseOrder = {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy' as const,
      type: 'limit' as const,
      limit_price: 100,
      stop_loss_price: 95,
      take_profit_price: 110,
      rationale: 'test entry',
    }

    beforeEach(() => {
      stubLiveCreds()
    })

    async function placeWithConfirmation() {
      const { result } = await placeLive(baseOrder)
      return result
    }

    it('a hard review rejection (JSON-RPC error) blocks placement: zero broker order calls', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }],
        reviewError: 'account not eligible for agentic trading',
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await placeWithConfirmation()

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/pre-trade review/i)
      expect(result.content).toMatch(/account not eligible for agentic trading/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
      expect(reviewCalls(fetchMock)).toHaveLength(1)
    })

    it('a review that fails to EXECUTE (transport error) does NOT block placement -- fails open, disclosed', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }],
        reviewTransportFail: true,
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await placeWithConfirmation()

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Entry filled/)
      expect(result.content).toMatch(/review could not be completed/i)
      // Entry (limit) + protective stop -- placement proceeded despite the review failing to run.
      expect(orderPlacementCalls(fetchMock)).toHaveLength(2)
    })

    it('a clean review (empty order_checks) lets placement proceed with no warning noted', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await placeWithConfirmation()

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Entry filled/)
      expect(result.content).not.toMatch(/pre-trade review/i)
      expect(reviewCalls(fetchMock)).toHaveLength(1)

      // Built from the REAL schema (2026-08-06 dump): account_number required, quantity as a
      // string -- deliberately different from the guessed placement-arg builders elsewhere in
      // this file, which predate having seen a real schema at all.
      const args = (JSON.parse(String(reviewCalls(fetchMock)[0][1]?.body)) as { params: { arguments: Record<string, unknown> } })
        .params.arguments
      expect(args.account_number).toBe('acct-1234')
      expect(args.symbol).toBe('AAPL')
      expect(args.type).toBe('limit')
      expect(args.quantity).toBe('1')
      expect(args.limit_price).toBe('100')
    })

    it('a non-empty order_checks warns but does NOT block placement', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-1', status: 'filled', average_price: 100 }],
        orderChecks: { alert_type: 'EXTENDED_HOURS_RISK', extended_hours_risk_alert_details: {} },
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await placeWithConfirmation()

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Entry filled/)
      expect(result.content).toMatch(/pre-trade review flagged/i)
      expect(result.content).toMatch(/EXTENDED_HOURS_RISK/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(2)
    })

    it('options are reviewed via review_option_order using the resolved option_id (un-skipped 2026-08-06)', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        optionOrders: [{ id: 'order-1', status: 'filled', average_price: 5 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const optionOrder = {
        symbol: 'AAPL241220C00150000',
        qty: 1,
        side: 'buy' as const,
        type: 'limit' as const,
        limit_price: 5,
        stop_loss_price: 3,
        take_profit_price: 8,
        rationale: 'long call test',
      }
      const { result } = await placeLive(optionOrder)

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Entry filled/)
      expect(result.content).not.toMatch(/review step was skipped/i)
      expect(reviewCalls(fetchMock)).toHaveLength(1)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(2)

      const reviewArgs = (JSON.parse(String(reviewCalls(fetchMock)[0][1]?.body)) as { params: { arguments: PlaceOrderArgs } }).params
        .arguments
      expect(reviewArgs.account_number).toBe('acct-1234')
      expect(reviewArgs.legs).toEqual([{ option_id: 'opt-instrument-uuid-1', side: 'buy', position_effect: 'open' }])
      expect(reviewArgs.chain_symbol).toBe('AAPL')
      expect(reviewArgs.underlying_type).toBe('equity')
      expect(reviewArgs.quantity).toBe('1')
      expect(reviewArgs.price).toBe('5')
    })
  })

  // ── executeRobinhoodTool — robinhood_close_position ───────────────────
  // account_number is now a REQUIRED field on the real place_equity_order/place_option_order
  // payload (2026-08-06 dump), so closePosition can no longer fall back to an unknown account the
  // way it used to when account resolution only fed a display label.

  describe('executeRobinhoodTool — robinhood_close_position', () => {
    beforeEach(() => {
      stubLiveCreds()
    })

    it('closes an open equity position at market, threading account_number and a ref_id through', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: 10 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL' })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Closing 10x AAPL \(sell\) at market/)
      const placements = callsFor(fetchMock, 'place_equity_order')
      expect(placements).toHaveLength(1)
      expect(placements[0].account_number).toBe('acct-1234')
      expect(placements[0].ref_id).toBeTruthy()
    })

    it('rejects the close outright when no agentic-allowed account is found, rather than proceeding with an unknown account', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        accounts: [{ account_number: 'acct-1234', agentic_allowed: false }],
        equityPositions: [{ symbol: 'AAPL', quantity: 10 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/agentic_allowed/)
      expect(callsFor(fetchMock, 'place_equity_order')).toHaveLength(0)
    })

    // ── Gap 1 fix (2026-08-06 audit): qty must be clamped to the position actually held ──────
    // Before this fix, `input.qty ?? Math.abs(positionQty)` sent a caller-supplied qty to the
    // broker raw. Selling 100 against a 10-share long does not close 10 and stop -- it closes the
    // 10 and OPENS A NEW 90-SHARE SHORT, with no confirmation code and no protective stop, which is
    // exactly backwards for a tool this codebase deliberately leaves ungated on the premise that
    // closing only reduces risk.

    it('clamps an oversized qty to the position actually held, and never submits the oversized number', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: 10, type: 'long' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL', qty: 100 })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Closing 10x AAPL \(sell\) at market/)
      expect(result.content).toMatch(/Requested qty 100 exceeded the 10 actually held -- clamped to 10/)
      const placements = callsFor(fetchMock, 'place_equity_order')
      expect(placements).toHaveLength(1)
      expect(placements[0].quantity).toBe('10') // NEVER the oversized "100"
    })

    it('closes the full position when qty is omitted -- unchanged behavior, no clamp note', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: 25, type: 'long' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL' })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Closing 25x AAPL \(sell\) at market/)
      expect(result.content).not.toMatch(/clamped/)
      const placements = callsFor(fetchMock, 'place_equity_order')
      expect(placements[0].quantity).toBe('25')
    })

    it('a qty within the held size is NOT clamped -- legitimate partial close passes through unchanged', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: 10, type: 'long' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL', qty: 4 })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Closing 4x AAPL \(sell\) at market/)
      expect(result.content).not.toMatch(/clamped/)
      const placements = callsFor(fetchMock, 'place_equity_order')
      expect(placements[0].quantity).toBe('4')
    })

    it('closes a SHORT position correctly: buy-to-cover the full size, sign handled via Math.abs', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: -10, type: 'short' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL' })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Closing 10x AAPL \(buy\) at market/)
      const placements = callsFor(fetchMock, 'place_equity_order')
      expect(placements[0].side).toBe('buy')
      expect(placements[0].quantity).toBe('10')
    })

    it('clamps an oversized qty on a SHORT position too -- buy-to-cover never exceeds the held size', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: -10, type: 'short' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL', qty: 50 })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Closing 10x AAPL \(buy\) at market/)
      expect(result.content).toMatch(/Requested qty 50 exceeded the 10 actually held -- clamped to 10/)
      const placements = callsFor(fetchMock, 'place_equity_order')
      expect(placements[0].side).toBe('buy')
      expect(placements[0].quantity).toBe('10') // NEVER "50" -- would have flipped a cover into a new long
    })

    it('rejects an invalid (non-positive) qty outright, without ever calling the broker', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: 10, type: 'long' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL', qty: -5 })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/Invalid qty/)
      expect(callsFor(fetchMock, 'place_equity_order')).toHaveLength(0)
    })

    it('rejects a close when the position is recorded at zero quantity, rather than submitting a 0-qty order', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: 0, type: 'empty' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/quantity is zero/)
      expect(callsFor(fetchMock, 'place_equity_order')).toHaveLength(0)
    })

    it('does not send a "nonzero" param on the equity positions lookup (not a real field on get_equity_positions -- additionalProperties: false)', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityPositions: [{ symbol: 'AAPL', quantity: 10, type: 'long' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      await rh.executeRobinhoodTool('robinhood_close_position', { symbol: 'AAPL' })

      const positionCalls = callsFor(fetchMock, 'get_equity_positions')
      expect(positionCalls.length).toBeGreaterThan(0)
      for (const call of positionCalls) {
        expect(call).not.toHaveProperty('nonzero')
      }
    })
  })

  // ── executeRobinhoodTool — robinhood_cancel_order ─────────────────────
  // Gap 2 fix (2026-08-06 audit): cancelling a stop order that is currently protecting a filled
  // position must be refused -- Robinhood has no OTOCO, so that stop is the ONLY thing standing
  // between the position and the open market, and cancel was deliberately left ungated (no
  // confirmation code) on the premise that cancelling only reduces risk. That premise is false for
  // a protective stop specifically. Cancelling a plain, not-yet-filled entry order must stay easy.

  describe('executeRobinhoodTool — robinhood_cancel_order', () => {
    beforeEach(() => {
      stubLiveCreds()
    })

    it('refuses to cancel a stop order protecting an OPEN equity position, pointing at robinhood_close_position', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'stop-1', symbol: 'AAPL', side: 'sell', type: 'market', trigger: 'stop', stop_price: '95', state: 'confirmed' }],
        equityPositions: [{ symbol: 'AAPL', quantity: 10, type: 'long' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_cancel_order', { order_id: 'stop-1', instrument: 'equity' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/Cancel refused/)
      expect(result.content).toMatch(/robinhood_close_position/)
      expect(result.content).toMatch(/OPEN/)
      const cancelCalls = fetchMock.mock.calls.filter(([url, init]) => {
        if (String(url) !== MCP_URL) return false
        const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string } }
        return body.params.name === 'cancel_equity_order'
      })
      expect(cancelCalls).toHaveLength(0) // the broker cancel must never be reached
    })

    it('refuses to cancel a stop order protecting an OPEN option position, matched via option_id (not a symbol string)', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        optionOrders: [
          {
            id: 'opt-stop-1',
            chain_symbol: 'AAPL',
            trigger: 'stop',
            stop_price: '3',
            state: 'confirmed',
            legs: [{ option_id: 'opt-xyz-uuid', side: 'sell', position_effect: 'close' }],
          },
        ],
        optionPositions: [{ option_id: 'opt-xyz-uuid', chain_symbol: 'AAPL', quantity: 1, type: 'long' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_cancel_order', { order_id: 'opt-stop-1', instrument: 'option' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/Cancel refused/)
      expect(result.content).toMatch(/robinhood_close_position/)
      const cancelCalls = fetchMock.mock.calls.filter(([url, init]) => {
        if (String(url) !== MCP_URL) return false
        const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string } }
        return body.params.name === 'cancel_option_order'
      })
      expect(cancelCalls).toHaveLength(0)
    })

    it('allows cancelling an ordinary unfilled entry order -- the easy, common, genuinely risk-reducing case', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'entry-1', symbol: 'AAPL', side: 'buy', type: 'limit', trigger: 'immediate', state: 'confirmed' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_cancel_order', { order_id: 'entry-1', instrument: 'equity' })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Canceled order entry-1/)
      const cancelCalls = fetchMock.mock.calls.filter(([url, init]) => {
        if (String(url) !== MCP_URL) return false
        const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string } }
        return body.params.name === 'cancel_equity_order'
      })
      expect(cancelCalls).toHaveLength(1)
    })

    it('allows cancelling a stop order once the position it protected is already flat (no longer "OPEN")', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'stop-1', symbol: 'AAPL', side: 'sell', type: 'market', trigger: 'stop', stop_price: '95', state: 'confirmed' }],
        equityPositions: [{ symbol: 'AAPL', quantity: 0, type: 'empty' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_cancel_order', { order_id: 'stop-1', instrument: 'equity' })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/Canceled order stop-1/)
    })

    it('FAILS CLOSED when the order-status lookup itself fails, rather than risk stripping a stop off a live position blind (2026-08-06 decision, deliberately the OPPOSITE of tradier_cancel_order\'s fail-open)', async () => {
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(200, { access_token: 'fake-access-token', expires_in: 300 })
        if (u === MCP_URL) {
          const body = JSON.parse(String(init?.body)) as { params: { name: string } }
          const { name } = body.params
          if (name === 'get_accounts') return jsonResponse(200, dataResult({ accounts: [{ account_number: 'acct-1234', agentic_allowed: true }] }))
          if (name === 'get_equity_orders') return jsonResponse(500, 'simulated transport failure')
          throw new Error(`mock: unexpected tool ${name} -- the cancel must be refused before reaching it`)
        }
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_cancel_order', { order_id: 'order-1', instrument: 'equity' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/Cancel refused/)
      expect(result.content).toMatch(/could not look up order/)
    })

    it('FAILS CLOSED when the order is not found in the order list at all', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'some-other-order', symbol: 'MSFT', side: 'buy', type: 'limit', trigger: 'immediate', state: 'confirmed' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_cancel_order', { order_id: 'missing-order', instrument: 'equity' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/Cancel refused/)
      expect(result.content).toMatch(/was not found/)
      const cancelCalls = fetchMock.mock.calls.filter(([url, init]) => {
        if (String(url) !== MCP_URL) return false
        const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string } }
        return body.params.name === 'cancel_equity_order'
      })
      expect(cancelCalls).toHaveLength(0)
    })

    it('rejects when trading is not live, without ever calling fetch', async () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', '')
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- trading is off')
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_cancel_order', { order_id: 'order-1', instrument: 'equity' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/not enabled/)
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  // ── Refresh-token rotation (2026-08-06 fix) ───────────────────────────
  // Robinhood's refresh tokens ROTATE on every use, confirmed by direct observation of a live
  // OAuth exchange -- the refresh response carries a NEW refresh_token and the one just sent stops
  // working. These tests cover the three requirements from that fix: the rotated value gets
  // persisted, the NEXT refresh reads the persisted value instead of replaying the (now stale)
  // env var, and a persistence failure surfaces loudly instead of being swallowed.

  describe('refresh-token rotation', () => {
    it('persists a rotated refresh token returned by the OAuth server', async () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'original-refresh-token')
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        tokenResponses: [{ access_token: 'access-1', refresh_token: 'rotated-refresh-1', expires_in: 300 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(result.is_error).toBeFalsy()

      expect(existsSync(REFRESH_TOKEN_FILE)).toBe(true)
      const stored = JSON.parse(readFileSync(REFRESH_TOKEN_FILE, 'utf-8')) as { refreshToken: string }
      expect(stored.refreshToken).toBe('rotated-refresh-1')
    })

    it('uses the persisted (rotated) refresh token on the next refresh instead of the stale env var', async () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'original-refresh-token')
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        tokenResponses: [
          { access_token: 'access-1', refresh_token: 'rotated-refresh-1', expires_in: 300 },
          { access_token: 'access-2', refresh_token: 'rotated-refresh-2', expires_in: 300 },
        ],
      })
      vi.stubGlobal('fetch', fetchMock)

      const first = await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(first.is_error).toBeFalsy()

      // Advance past the cached access token's expiry (300s, minus the 60s slack) to force a
      // second real refresh rather than serving the still-cached access token.
      vi.setSystemTime(new Date(SAFE_TIME.getTime() + 5 * 60 * 1000))

      const second = await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(second.is_error).toBeFalsy()

      const sent = sentRefreshTokens(fetchMock)
      expect(sent[0]).toBe('original-refresh-token') // bootstrap from the env var
      expect(sent[1]).toBe('rotated-refresh-1') // persisted rotation, NOT the stale env var
    })

    it('does not rotate when the response has no refresh_token field, and reuses the original on the next refresh', async () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'original-refresh-token')
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        tokenResponses: [{ access_token: 'access-1', expires_in: 300 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(existsSync(REFRESH_TOKEN_FILE)).toBe(false)

      vi.setSystemTime(new Date(SAFE_TIME.getTime() + 5 * 60 * 1000))
      await rh.executeRobinhoodTool('robinhood_get_account', {})

      const sent = sentRefreshTokens(fetchMock)
      expect(sent).toEqual(['original-refresh-token', 'original-refresh-token'])
    })

    it('surfaces a persistence failure as an error instead of silently continuing on an unpersisted rotation', async () => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'original-refresh-token')
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        tokenResponses: [{ access_token: 'access-1', refresh_token: 'rotated-refresh-1', expires_in: 300 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      // createKvStore's file-mode fallback swallows fs write failures internally (logs, does not
      // throw) -- simulate exactly that so the ONLY way to catch it is the read-back verification
      // this fix adds. Only the refresh-token file's write is broken; everything else (the
      // access-token cache, live-confirm's ticket file, if either happened to write during this
      // test) writes through to the real filesystem normally.
      simulateWriteFailureFor('robinhood-refresh-token')

      try {
        const result = await rh.executeRobinhoodTool('robinhood_get_account', {})
        expect(result.is_error).toBe(true)
        expect(result.content).toMatch(/FATAL/)
        expect(result.content).toMatch(/rotated/i)
        // And the failure must not have left a false-successful trail: no file (or a stale one)
        // sitting there claiming the rotation was captured.
        expect(existsSync(REFRESH_TOKEN_FILE)).toBe(false)
      } finally {
        simulateWriteFailureFor(null)
      }
    })
  })

  // ── Live-verified response shapes (2026-08-06) ──────────────────────────
  // A read-only harness authenticated against the real Robinhood MCP server for the first time
  // this session and called get_accounts, get_portfolio, get_equity_positions,
  // get_option_positions, get_equity_orders, get_option_orders, get_equity_quotes,
  // get_option_chains, get_option_instruments, get_option_quotes, and review_equity_order against
  // the owner's real account. These tests pin the specific facts that call turned up -- each one
  // would have FAILED against this file's pre-2026-08-06 code, because that code's parsing was
  // inference, and the inference was wrong on every shape checked. Values below are structurally
  // faithful to what came back (field names, nesting, casing) with account numbers/tickers/prices
  // replaced by test fixtures -- no real balance or account number appears in this file.
  describe('live-verified response shapes (2026-08-06)', () => {
    beforeEach(() => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
    })

    // ── mcpCall transport (upstream of every parser below) ────────────────

    it('sends an Accept header naming BOTH application/json and text/event-stream -- a bare application/json Accept gets an HTTP 400 from the real server', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      await rh.executeRobinhoodTool('robinhood_get_account', {})

      const mcpCalls = fetchMock.mock.calls.filter(([url]) => String(url) === MCP_URL)
      expect(mcpCalls.length).toBeGreaterThan(0)
      for (const [, init] of mcpCalls) {
        const headers = (init as RequestInit).headers as Record<string, string>
        expect(headers.Accept).toBe('application/json, text/event-stream')
      }
    })

    it('parses an SSE-framed response body ("event: message\\ndata: {...}\\n\\n"), not just bare JSON -- confirmed live: the real MCP server never returns bare JSON', async () => {
      const accountsPayload = { data: { accounts: [{ account_number: 'acct-1234', agentic_allowed: true }] }, guide: 'g' }
      const portfolioPayload = { data: { total_value: '10000' }, guide: 'g' }
      const sseBody = (payload: unknown) => {
        const envelope = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } }
        return `event: message\ndata: ${JSON.stringify(envelope)}\n\n`
      }
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(200, { access_token: 'fake-access-token', expires_in: 300 })
        if (u === MCP_URL) {
          const body = JSON.parse(String(init?.body)) as { params: { name: string } }
          const text = body.params.name === 'get_accounts' ? sseBody(accountsPayload) : sseBody(portfolioPayload)
          return { ok: true, status: 200, text: async () => text } as unknown as Response
        }
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/1234/)
    })

    it('treats result.isError:true (plain-text content, no JSON-RPC-level error) as a broker failure -- NOT as a successful empty-looking payload', async () => {
      // Confirmed live: get_option_quotes against a real, active, tradable option instrument
      // returned exactly this shape ("API error 403: "). Before this fix, mcpCall would try to
      // JSON.parse that plain string, fail, and return the raw text AS THE PAYLOAD -- every
      // downstream extract* helper would then silently misread it (extractPositions would see a
      // string, not an object, and return [], indistinguishable from "genuinely no positions").
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(200, { access_token: 'fake-access-token', expires_in: 300 })
        if (u === MCP_URL) {
          const body = JSON.parse(String(init?.body)) as { params: { name: string } }
          if (body.params.name === 'get_accounts') return jsonResponse(200, dataResult({ accounts: [{ account_number: 'acct-1234', agentic_allowed: true }] }))
          if (body.params.name === 'get_equity_positions') return jsonResponse(200, mcpToolError('API error 403: '))
          if (body.params.name === 'get_option_positions') return jsonResponse(200, dataResult({ positions: [] }))
          throw new Error(`unexpected tool ${body.params.name}`)
        }
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_positions', {})
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/API error 403/)
      // Must NOT look like a successful "no positions" response.
      expect(result.content).not.toBe('[]')
    })

    // ── get_accounts: {data: {accounts: [...]}} ────────────────────────────

    it('resolves the agentic_allowed=true account even when it is the SECOND, non-default account in the list -- confirmed live: the real default account had agentic_allowed=false', async () => {
      stubLiveCreds()
      const liveShapedAccounts = [
        {
          account_number: 'acct-default-9999',
          rhs_account_number: 'acct-default-9999',
          type: 'margin',
          unsettled_funds: '0.0000',
          brokerage_account_type: 'individual',
          is_default: true,
          agentic_allowed: false,
          option_level: '',
          management_type: 'self_directed',
          affiliate: 'rhf',
          state: 'active',
          deactivated: false,
          permanently_deactivated: false,
        },
        {
          account_number: 'acct-1234',
          rhs_account_number: 'acct-1234',
          type: 'cash',
          unsettled_funds: '0.0000',
          brokerage_account_type: 'individual',
          nickname: 'Agentic',
          is_default: false,
          agentic_allowed: true,
          option_level: '',
          management_type: 'self_directed',
          affiliate: 'rhf',
          state: 'active',
          deactivated: false,
          permanently_deactivated: false,
        },
      ]
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        accounts: liveShapedAccounts,
        equityOrders: [{ id: 'order-1', state: 'filled', average_price: '100' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const order = {
        symbol: 'AAPL',
        qty: 1,
        side: 'buy' as const,
        type: 'limit' as const,
        limit_price: 100,
        stop_loss_price: 95,
        take_profit_price: 110,
        rationale: 'test',
      }
      await placeLive(order)

      const entryArgs = callsFor(fetchMock, 'place_equity_order').find((a) => a.type === 'limit')
      expect(entryArgs?.account_number).toBe('acct-1234') // the agentic one, NOT the default
    })

    it('robinhood_get_account (the read-only path) resolves an account id from the real nested {data:{accounts:[...]}} envelope', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, accounts: [{ account_number: 'acct-1234', agentic_allowed: true, is_default: true }] })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/1234/)
    })

    // ── get_portfolio: {data: {total_value, ..., buying_power: {...}}} ─────

    it('reads equity from total_value amid the real full sibling-field set, including a nested buying_power object that must not be misread as the top-level equity', async () => {
      stubLiveCreds()
      // The exact field set observed live (values redacted/replaced, shape preserved) -- there is
      // no "equity", "total_equity", or "market_value" field anywhere in it. The old code's
      // fallback chain checked exactly those three names and would find none of them here.
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(200, { access_token: 'fake-access-token', expires_in: 300 })
        if (u === MCP_URL) {
          const body = JSON.parse(String(init?.body)) as { params: { name: string; arguments: PlaceOrderArgs } }
          const { name, arguments: args } = body.params
          if (name === 'get_accounts') return jsonResponse(200, dataResult({ accounts: [{ account_number: 'acct-1234', agentic_allowed: true }] }))
          if (name === 'get_portfolio') {
            if (!args.account_number) throw new Error('get_portfolio called without account_number')
            return jsonResponse(
              200,
              dataResult({
                total_value: '500',
                equity_value: '0',
                options_value: '0',
                futures_value: '0',
                event_contracts_value: '0',
                crypto_value: '0',
                cash: '500',
                pending_deposits: '0',
                mutual_funds_value: '0',
                fixed_income_value: '0',
                currency: 'USD',
                buying_power: { buying_power: '500.0000', unleveraged_buying_power: '500.0000', display_currency: 'USD' },
              }),
            )
          }
          if (name === 'get_equity_positions' || name === 'get_option_positions')
            return jsonResponse(200, dataResult({ positions: [] }))
          if (name === 'get_equity_orders' || name === 'get_option_orders') return jsonResponse(200, dataResult({ orders: [] }))
          throw new Error(`unexpected tool ${name}`)
        }
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      // $500 equity puts this in the 25%-cap growth tier (see tierForEquity). entry 100, stop 0 ->
      // $100 dollar risk on 1 share is exactly 20% of a $500 equity base -- the risk-cap ticket
      // echoes that percentage verbatim, which only comes out right if total_value was read as
      // 500 (not 0/NaN from the old field-name guesses, and not some other stray sibling field).
      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        symbol: 'AAPL',
        qty: 1,
        side: 'buy' as const,
        type: 'limit' as const,
        limit_price: 100,
        stop_loss_price: 0,
        take_profit_price: 200,
        rationale: 'total_value parsing check',
      })
      expect(result.content).toMatch(/20\.00% of equity, tier cap 25\.00%/)
      expect(result.content).toMatch(/Dollar risk:\s+\$100\.00/)
    })

    // ── get_equity_quotes / get_option_quotes: {data: {results: [{quote: {...}}]}} ─────

    it('resolves a market equity entry\'s reference price from the real nested {data:{results:[{quote:{symbol,last_trade_price}}]}} shape', async () => {
      stubLiveCreds()
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        quotePrice: 13.79,
        equityOrders: [{ id: 'order-1', state: 'filled', average_price: '13.79' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const marketOrder = { symbol: 'F', qty: 1, side: 'buy' as const, stop_loss_price: 10, take_profit_price: 20, rationale: 'market entry, real quote shape' }
      const challenge = await rh.executeRobinhoodTool('robinhood_place_order', marketOrder)
      expect(challenge.content).toMatch(/NOT PLACED/) // did NOT reject with "quote fetch failed"

      const quoteCalls = callsFor(fetchMock, 'get_equity_quotes')
      expect(quoteCalls[0]?.symbols).toEqual(['F'])
    })

    it('resolves a market OPTION entry\'s reference price via instrument_ids + mark_price, never via symbols + last_trade_price', async () => {
      stubLiveCreds()
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        quotePrice: 5,
        optionInstrumentId: 'opt-instrument-uuid-1',
        optionOrders: [{ id: 'order-1', state: 'filled', average_price: '5' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const marketOptionOrder = {
        symbol: 'AAPL261218C00150000',
        qty: 1,
        side: 'buy' as const,
        stop_loss_price: 2,
        take_profit_price: 10,
        rationale: 'market option entry, real quote shape',
      }
      const challenge = await rh.executeRobinhoodTool('robinhood_place_order', marketOptionOrder)
      expect(challenge.content).toMatch(/NOT PLACED/) // did NOT reject with "quote fetch failed"

      const quoteCalls = callsFor(fetchMock, 'get_option_quotes')
      expect(quoteCalls[0]?.instrument_ids).toEqual(['opt-instrument-uuid-1'])
      expect(quoteCalls[0]?.symbols).toBeUndefined()
    })

    // ── review_equity_order: real camelCase order_checks ───────────────────

    it('surfaces a real-shaped EQUITY_NOT_ENOUGH_BP alert (camelCase alertType, confirmed live -- NOT the alert_type snake_case the outputSchema description implies) as a warning, not silently as clean', async () => {
      stubLiveCreds()
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        equityOrders: [{ id: 'order-1', state: 'filled', average_price: '100' }],
        orderChecks: {
          alertType: 'EQUITY_NOT_ENOUGH_BP',
          equityNotEnoughBpAlertDetails: { depositAmount: { amount: '14.50', currency: 'USD' }, brokerageAccountType: 'INDIVIDUAL' },
        },
      })
      vi.stubGlobal('fetch', fetchMock)

      const order = {
        symbol: 'AAPL',
        qty: 1,
        side: 'buy' as const,
        type: 'limit' as const,
        limit_price: 100,
        stop_loss_price: 95,
        take_profit_price: 110,
        rationale: 'test',
      }
      const { result } = await placeLive(order)

      // Warned, not blocked -- this codebase's own rule is that a non-empty order_checks is a
      // disclosed warning, never grounds to abort a real-money order on a field it cannot read an
      // enumerated severity from (see reviewEntryOrder's comment).
      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/pre-trade review flagged/)
      expect(result.content).toMatch(/EQUITY_NOT_ENOUGH_BP/)
      expect(reviewCalls(fetchMock).length).toBeGreaterThan(0)
    })

    // ── Concurrent-position cap must use the TRADING account, not the default account ──

    it('the concurrent-position cap counts positions/orders in the agentic TRADING account, not the default account -- confirmed live these can differ', async () => {
      // Real bug, fixed 2026-08-06: fetchConcurrentPositionCount() used to resolve its own account
      // via the loose resolveAccount()/firstAccount() (whichever account is FIRST in get_accounts'
      // list -- confirmed live to be the DEFAULT account), independently of the accountId placeOrder
      // had already resolved via the strict resolveTradingAccount() (the agentic_allowed=true
      // account) for the order itself. On the real account behind this integration those are two
      // DIFFERENT accounts. This test crowds the default account right up to the cap while leaving
      // the agentic account empty -- if the cap checked the wrong account, this order would be
      // wrongly rejected.
      stubLiveCreds()
      const DEFAULT_ACCOUNT = 'acct-default-9999'
      const AGENTIC_ACCOUNT = 'acct-1234'
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(200, { access_token: 'fake-access-token', expires_in: 300 })
        if (u === MCP_URL) {
          const body = JSON.parse(String(init?.body)) as { params: { name: string; arguments: PlaceOrderArgs } }
          const { name, arguments: args } = body.params
          if (name === 'get_accounts') {
            return jsonResponse(
              200,
              dataResult({
                accounts: [
                  { account_number: DEFAULT_ACCOUNT, is_default: true, agentic_allowed: false },
                  { account_number: AGENTIC_ACCOUNT, is_default: false, agentic_allowed: true, nickname: 'Agentic' },
                ],
              }),
            )
          }
          if (name === 'get_portfolio') return jsonResponse(200, dataResult({ total_value: '10000' })) // -> 8% cap, maxConcurrent 2
          if (name === 'get_equity_positions') {
            // The default account is crowded to the cap; the agentic (trading) account is empty.
            const positions = args.account_number === DEFAULT_ACCOUNT ? [{ symbol: 'MSFT' }, { symbol: 'TSLA' }] : []
            return jsonResponse(200, dataResult({ positions }))
          }
          if (name === 'get_option_positions' || name === 'get_equity_orders' || name === 'get_option_orders') {
            return jsonResponse(200, dataResult(name === 'get_option_positions' ? { positions: [] } : { orders: [] }))
          }
          throw new Error(`unexpected tool ${name}`)
        }
        throw new Error(`unexpected URL ${u}`)
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_order', {
        symbol: 'AAPL',
        qty: 1,
        side: 'buy' as const,
        type: 'limit' as const,
        limit_price: 100,
        stop_loss_price: 95,
        take_profit_price: 110,
        rationale: 'concurrency-cap account check',
      })

      // A confirmation ticket (not a "concurrent positions" rejection) proves the cap read the
      // empty AGENTIC account, not the crowded DEFAULT one.
      expect(result.content).toMatch(/NOT PLACED/)
      expect(result.content).not.toMatch(/concurrent positions/)

      const equityPositionCalls = fetchMock.mock.calls
        .filter(([callUrl]) => String(callUrl) === MCP_URL)
        .map(([, callInit]) => JSON.parse(String((callInit as RequestInit | undefined)?.body)) as { params: { name: string; arguments: PlaceOrderArgs } })
        .filter((b) => b.params.name === 'get_equity_positions')
      expect(equityPositionCalls.every((c) => c.params.arguments.account_number === AGENTIC_ACCOUNT)).toBe(true)
    })
  })

  // ── Read-account resolution (fixed 2026-08-10, real production bug) ────────────────────────
  // Before this fix, robinhood_get_account/get_positions/get_orders resolved through
  // resolveAccount()/firstAccount(), which returns get_accounts' list[0] with NO agentic_allowed
  // filter -- confirmed live to be the wrong account on the owner's real login (a default margin
  // account, agentic_allowed=false, ~$0.47, returned FIRST; a separate "Agentic" cash account,
  // agentic_allowed=true, $200, returned second). Found in production 2026-08-10: the agent asked
  // for its balance, was told $0.47 with no positions and no orders, and reasoned from an account
  // it could never trade. These tests pin the fix: the read tools now resolve the same
  // agentic_allowed account order placement trades into (falling back to a clearly labeled,
  // explicitly non-tradeable account only when no agentic_allowed account exists at all), while
  // resolveTradingAccount() -- the strict resolver behind order placement -- is untouched and still
  // refuses to guess.
  describe('read-account resolution (fixed 2026-08-10)', () => {
    beforeEach(() => {
      vi.stubEnv('ROBINHOOD_REFRESH_TOKEN', 'fake-refresh-token')
    })

    const DEFAULT_ACCOUNT = 'acct-default-9959' // margin, agentic_allowed=false -- production's ~$0.47 account
    const AGENTIC_ACCOUNT = 'acct-agentic-3480' // cash "Agentic", agentic_allowed=true -- production's $200 account

    // A hand-rolled fetch mock (rather than mockRobinhoodFetch, which returns the same
    // balance/positions/orders regardless of which account_number was asked for) so each test can
    // prove it read the RIGHT account's real, distinct data -- not just that some call succeeded.
    function twoAccountFetchMock(accounts: Record<string, unknown>[]) {
      return vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        if (u === TOKEN_URL) return jsonResponse(200, { access_token: 'fake-access-token', expires_in: 300 })
        if (u === MCP_URL) {
          const body = JSON.parse(String(init?.body)) as { params: { name: string; arguments: PlaceOrderArgs } }
          const { name, arguments: args } = body.params
          switch (name) {
            case 'get_accounts':
              return jsonResponse(200, dataResult({ accounts }))
            case 'get_portfolio': {
              if (!args.account_number) throw new Error('twoAccountFetchMock: get_portfolio called without account_number')
              const total = args.account_number === AGENTIC_ACCOUNT ? '200' : '0.47'
              return jsonResponse(200, dataResult({ total_value: total }))
            }
            case 'get_equity_positions': {
              if (!args.account_number) throw new Error('twoAccountFetchMock: get_equity_positions called without account_number')
              const positions = args.account_number === AGENTIC_ACCOUNT ? [{ symbol: 'AAPL', quantity: '1' }] : []
              return jsonResponse(200, dataResult({ positions }))
            }
            case 'get_option_positions':
              return jsonResponse(200, dataResult({ positions: [] }))
            case 'get_equity_orders': {
              if (!args.account_number) throw new Error('twoAccountFetchMock: get_equity_orders called without account_number')
              const orders = args.account_number === AGENTIC_ACCOUNT ? [{ id: 'order-agentic-1', state: 'confirmed', symbol: 'AAPL' }] : []
              return jsonResponse(200, dataResult({ orders }))
            }
            case 'get_option_orders':
              return jsonResponse(200, dataResult({ orders: [] }))
            default:
              throw new Error(`twoAccountFetchMock: unexpected tool ${name}`)
          }
        }
        throw new Error(`twoAccountFetchMock: unexpected URL ${u}`)
      })
    }

    const PRODUCTION_SHAPE_ACCOUNTS = [
      { account_number: DEFAULT_ACCOUNT, type: 'margin', is_default: true, agentic_allowed: false },
      { account_number: AGENTIC_ACCOUNT, type: 'cash', nickname: 'Agentic', is_default: false, agentic_allowed: true },
    ]

    it('robinhood_get_account reports the agentic ($200) account, not the first-listed non-agentic ($0.47) account -- the exact production shape', async () => {
      const fetchMock = twoAccountFetchMock(PRODUCTION_SHAPE_ACCOUNTS)
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_account', {})
      const label = result.content.split('\n')[0] // the raw JSON body below legitimately echoes BOTH accounts (see accountsRaw) -- only the label itself asserts which one was SELECTED

      expect(result.is_error).toBeFalsy()
      expect(label).toMatch(/3480/)
      expect(label).not.toMatch(/9959/)
      expect(result.content).toMatch(/"total_value":\s*"200"/)
      expect(label).toMatch(/agentic-allowed/)
      expect(label).not.toMatch(/NOT TRADEABLE/)
    })

    it('robinhood_get_positions reports the agentic account\'s positions, not the (empty) default account\'s', async () => {
      const fetchMock = twoAccountFetchMock(PRODUCTION_SHAPE_ACCOUNTS)
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_positions', {})

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/3480/)
      expect(result.content).toMatch(/AAPL/)
    })

    it('robinhood_get_orders reports the agentic account\'s orders, not the (empty) default account\'s', async () => {
      const fetchMock = twoAccountFetchMock(PRODUCTION_SHAPE_ACCOUNTS)
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_orders', {})

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/3480/)
      expect(result.content).toMatch(/order-agentic-1/)
    })

    it('zero agentic_allowed accounts: falls back to the first account instead of erroring, and labels it NOT TRADEABLE', async () => {
      const fetchMock = twoAccountFetchMock([
        { account_number: DEFAULT_ACCOUNT, agentic_allowed: false },
        { account_number: 'acct-other-0000', agentic_allowed: false },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_account', {})

      // A read tool with nothing tradeable behind it still returns real data (the design choice:
      // a labeled fallback beats an error that hands the agent nothing to reason from), but it
      // must say, unambiguously, that this account cannot be traded.
      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/9959/)
      expect(result.content).toMatch(/NOT TRADEABLE/)
    })

    it('multiple agentic_allowed accounts: picks the first by list order instead of refusing, and labels the ambiguity', async () => {
      const fetchMock = twoAccountFetchMock([
        { account_number: 'acct-agentic-first-1111', agentic_allowed: true },
        { account_number: 'acct-agentic-second-2222', agentic_allowed: true },
      ])
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_get_account', {})
      const label = result.content.split('\n')[0] // the raw JSON body below legitimately echoes BOTH accounts -- only the label asserts which one was SELECTED

      expect(result.is_error).toBeFalsy()
      expect(label).toMatch(/1111/)
      expect(label).not.toMatch(/2222/)
      expect(label).toMatch(/1 of 2 such accounts/)
    })

    it('caches the resolved read account across calls -- get_accounts is fetched only once for two separate read-tool calls', async () => {
      const fetchMock = twoAccountFetchMock(PRODUCTION_SHAPE_ACCOUNTS)
      vi.stubGlobal('fetch', fetchMock)

      await rh.executeRobinhoodTool('robinhood_get_account', {})
      const second = await rh.executeRobinhoodTool('robinhood_get_positions', {})

      // Second call must still reflect the correctly-cached agentic account (3480), not silently
      // regress to something else on a cache hit.
      expect(second.content).toMatch(/3480/)

      const getAccountsCalls = fetchMock.mock.calls.filter(([url, init]) => {
        if (String(url) !== MCP_URL) return false
        const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as { params: { name: string } }
        return body.params.name === 'get_accounts'
      })
      expect(getAccountsCalls).toHaveLength(1)
    })

    it('regression: the order path still refuses to place into the non-agentic default account and only ever trades the agentic account, even after a read call on the same account list', async () => {
      stubLiveCreds()
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        accounts: PRODUCTION_SHAPE_ACCOUNTS,
        equityOrders: [{ id: 'order-1', state: 'filled', average_price: '100' }],
      })
      vi.stubGlobal('fetch', fetchMock)

      // Exercise (and cache) the LOOSE read resolver first -- it must not leak into, or be reused
      // by, the STRICT trading resolution that follows.
      const readResult = await rh.executeRobinhoodTool('robinhood_get_account', {})
      expect(readResult.content).toMatch(/3480/)

      const order = {
        symbol: 'AAPL',
        qty: 1,
        side: 'buy' as const,
        type: 'limit' as const,
        limit_price: 100,
        stop_loss_price: 95,
        take_profit_price: 110,
        rationale: 'read-then-trade account isolation check',
      }
      await placeLive(order)

      const entryArgs = callsFor(fetchMock, 'place_equity_order').find((a) => a.type === 'limit')
      expect(entryArgs?.account_number).toBe(AGENTIC_ACCOUNT)
      expect(entryArgs?.account_number).not.toBe(DEFAULT_ACCOUNT)
    })
  })

  // ── executeRobinhoodTool — robinhood_place_spread_order / robinhood_close_spread_order ──

  describe('executeRobinhoodTool — robinhood_place_spread_order', () => {
    const debitVertical = {
      legs: [
        { occSymbol: 'AAPL261218C00150000', side: 'buy' as const },
        { occSymbol: 'AAPL261218C00160000', side: 'sell' as const },
      ],
      quantity: 1,
      net_price: 3,
      rationale: 'test debit vertical',
    }

    async function placeSpreadLive(order: Record<string, unknown>, userMessage = 'live') {
      const challenge = await rh.executeRobinhoodTool('robinhood_place_spread_order', order)
      const result = await rh.executeRobinhoodTool('robinhood_place_spread_order', order, { userMessage })
      return { challenge, result }
    }

    beforeEach(() => {
      stubLiveCreds()
    })

    it('rejects an unclassifiable leg structure (naked short combo) without ever calling fetch', async () => {
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- an unclassifiable/undefined-risk combo must reject before any network call')
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_spread_order', {
        legs: [
          { occSymbol: 'AAPL261218C00160000', side: 'sell' },
          { occSymbol: 'AAPL261218P00140000', side: 'sell' },
        ],
        quantity: 1,
        net_price: 3,
        rationale: 'naked short attempt',
      })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/naked short/)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('rejects a net_price that makes the pricing impossible, without ever calling fetch', async () => {
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called -- impossible pricing must reject before any network call')
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_spread_order', { ...debitVertical, net_price: 999 })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/pricing is impossible/)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('rejects a spread whose max loss exceeds the tiered risk cap', async () => {
      // $10,000 equity -> 8% tier cap = $800 max risk. A debit vertical's max loss is the debit
      // paid: net_price 3 x 100 x qty 10 = $3,000 -- well over the cap.
      vi.stubGlobal('fetch', mockRobinhoodFetch({ equity: 10000 }))
      const result = await rh.executeRobinhoodTool('robinhood_place_spread_order', { ...debitVertical, quantity: 10 })
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/exceeds the 8% cap/)
    })

    it('blocks a spread entry placed between 9:30 and 9:45 AM ET, same restriction as single-leg entries', async () => {
      vi.setSystemTime(RESTRICTED_TIME)
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_spread_order', debitVertical)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/9:30 and 9:45/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('1. no prior confirmation: issues a ticket showing max loss/profit/breakeven, zero broker order placements', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_place_spread_order', debitVertical)

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/NOT PLACED/)
      expect(result.content).toMatch(/Max loss:\s+\$300\.00/)
      expect(result.content).toMatch(/Max profit:\s+\$700\.00/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('2. the user\'s next message is EXACTLY "live": the combo places as ONE atomic order with all legs, no protective stop', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const { result } = await placeSpreadLive(debitVertical)

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/vertical_debit order submitted/)
      expect(result.content).toMatch(/No protective stop is placed/)
      const placements = callsFor(fetchMock, 'place_option_order')
      expect(placements).toHaveLength(1) // exactly ONE atomic order, never two separate leg calls
      expect(placements[0].legs).toHaveLength(2)
      expect(placements[0].type).toBe('limit')
    })

    it('3. a ticket is pending but "live" is not the user\'s ENTIRE message: refused, zero broker order placements', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000 })
      vi.stubGlobal('fetch', fetchMock)

      const { result } = await placeSpreadLive(debitVertical, 'yes place the spread live')

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/EXACTLY the word/)
      expect(orderPlacementCalls(fetchMock)).toHaveLength(0)
    })

    it('rejects trading when ROBINHOOD_TRADING_ENV is not "live"', async () => {
      vi.stubEnv('ROBINHOOD_TRADING_ENV', '')
      const fetchMock = vi.fn(() => {
        throw new Error('should not be called')
      })
      vi.stubGlobal('fetch', fetchMock)
      const result = await rh.executeRobinhoodTool('robinhood_place_spread_order', debitVertical)
      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/not enabled/)
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('executeRobinhoodTool — robinhood_close_spread_order', () => {
    const legs = [
      { occSymbol: 'AAPL261218C00150000', side: 'buy' as const },
      { occSymbol: 'AAPL261218C00160000', side: 'sell' as const },
    ]

    beforeEach(() => {
      stubLiveCreds()
    })

    it('closes all legs as one atomic combo order, ungated (no confirmation needed)', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        optionPositions: [{ symbol: 'AAPL261218C00150000', quantity: 1 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_spread_order', { legs, quantity: 1, net_price: 2 })

      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/closed atomically/)
      const placements = callsFor(fetchMock, 'place_option_order')
      expect(placements).toHaveLength(1)
      expect(placements[0].legs).toHaveLength(2)
      // Closing sides are the OPPOSITE of the original opening sides.
      const sides = placements[0].legs!.map((l) => l.side)
      expect(sides).toEqual(expect.arrayContaining(['sell', 'buy']))
    })

    it('falls back to closing short leg(s) first when the atomic combo close fails', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        optionPositions: [{ symbol: 'AAPL261218C00150000', quantity: 1 }],
        onPlaceOrder: (name, args) => {
          // Fail only the atomic 2-leg combo attempt; per-leg fallback calls (1 leg each) succeed.
          if (name === 'place_option_order' && (args.legs?.length ?? 0) > 1) return 'throw'
          return { id: `order-${Math.random()}`, state: 'filled' }
        },
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_spread_order', { legs, quantity: 1, net_price: 2 })

      expect(result.content).toMatch(/fell back to closing each leg separately, short leg\(s\) first/)
      expect(result.content).toMatch(/AAPL261218C00160000.*AAPL261218C00150000/) // short leg (160C, sell) closed before long leg (150C, buy)
    })

    it('defaults quantity to the actual open position size when omitted', async () => {
      const fetchMock = mockRobinhoodFetch({
        equity: 10000,
        optionPositions: [{ symbol: 'AAPL261218C00150000', quantity: 3 }],
      })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_spread_order', { legs })

      expect(result.is_error).toBeFalsy()
      const placements = callsFor(fetchMock, 'place_option_order')
      expect(placements[0].quantity).toBe('3')
    })

    it('rejects when no open position exists and no quantity was supplied', async () => {
      const fetchMock = mockRobinhoodFetch({ equity: 10000, optionPositions: [] })
      vi.stubGlobal('fetch', fetchMock)

      const result = await rh.executeRobinhoodTool('robinhood_close_spread_order', { legs })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/nothing to close/)
    })
  })
})
