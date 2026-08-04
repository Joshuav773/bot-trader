import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALPACA_TOOLS, executeAlpacaTool, getAlpacaTools } from '../alpaca.js'

// ── Fetch mock ───────────────────────────────────────────────────────────
// Keys responses off substrings of the request URL (and, where the same path serves both a GET
// and a mutating verb, the HTTP method) so one mock function covers every Alpaca endpoint the
// module can hit: account (equity), positions, orders (GET list + POST submit + DELETE cancel),
// position close (DELETE), and the three DATA_BASE read endpoints (quote/bars/option chain).
// Throws loudly on any unexpected URL so a mis-routed or accidentally-unmocked request fails the
// test instead of silently escaping to a real network call.
function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response
}

function mockAlpacaFetch(
  opts: {
    equity?: number
    positions?: unknown[]
    openOrders?: unknown[]
    orderResponse?: unknown
  } = {},
) {
  const {
    equity = 100000,
    positions = [],
    openOrders = [],
    orderResponse = { id: 'order_1', status: 'accepted' },
  } = opts
  return vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const method = init?.method ?? 'GET'
    // DELETE routes first: '/v2/orders/{id}' and '/v2/positions/{symbol}' both contain the
    // broader '/v2/orders' / '/v2/positions' substrings checked below.
    if (method === 'DELETE' && u.includes('/v2/orders/')) return jsonResponse({ status: 'canceled' })
    if (method === 'DELETE' && u.includes('/v2/positions/')) return jsonResponse({ status: 'closed' })
    if (u.includes('/v2/account')) return jsonResponse({ equity: String(equity), cash: String(equity), buying_power: String(equity) })
    if (u.includes('/v2/positions')) return jsonResponse(positions)
    if (u.includes('/v2/orders') && method === 'GET') return jsonResponse(openOrders)
    if (u.includes('/v2/orders') && method === 'POST') return jsonResponse(orderResponse)
    if (u.includes('/quotes/latest')) return jsonResponse({ quote: { ap: 100, bp: 99.9 } })
    if (u.includes('/bars')) return jsonResponse({ bars: [] })
    if (u.includes('/options/snapshots')) return jsonResponse({ snapshots: {} })
    throw new Error(`mockAlpacaFetch: unexpected request ${method} ${u}`)
  })
}

// Safety: .env.local carries REAL Alpaca paper credentials on this machine. tradingBase() and
// authHeaders() read process.env live on every call (not cached at module load), so stubbing
// them empty/fake before each test is enough to guarantee no real credential is ever attached to
// a request -- and every test additionally stubs global fetch, so no request (real-credentialed
// or not) can ever reach the network even if a test's expectations are wrong.
function stubNoAlpacaCreds() {
  vi.stubEnv('ALPACA_API_KEY', '')
  vi.stubEnv('ALPACA_SECRET_KEY', '')
  vi.stubEnv('ALPACA_BASIC_API_KEY', '')
  vi.stubEnv('ALPACA_BASIC_SECRET_KEY', '')
  vi.stubEnv('ALPACA_MID_API_KEY', '')
  vi.stubEnv('ALPACA_MID_SECRET_KEY', '')
  vi.stubEnv('ALPACA_BASE_URL', '')
}

function stubFakeAlpacaCreds() {
  vi.stubEnv('ALPACA_API_KEY', 'fake-paper-key')
  vi.stubEnv('ALPACA_SECRET_KEY', 'fake-paper-secret')
  vi.stubEnv('ALPACA_BASIC_API_KEY', '')
  vi.stubEnv('ALPACA_BASIC_SECRET_KEY', '')
  vi.stubEnv('ALPACA_MID_API_KEY', '')
  vi.stubEnv('ALPACA_MID_SECRET_KEY', '')
  vi.stubEnv('ALPACA_BASE_URL', '') // falsy -> tradingBase() falls back to the paper default
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

// ── Paper-only guard ─────────────────────────────────────────────────────

describe('tradingBase() paper-only guard', () => {
  it('refuses a non-paper ALPACA_BASE_URL, naming the paper endpoint, and never calls fetch', async () => {
    // No credentials at all -- proves the guard fires before authHeaders() is ever reached, not
    // just before fetch().
    stubNoAlpacaCreds()
    vi.stubEnv('ALPACA_BASE_URL', 'https://api.alpaca.markets') // the real, non-paper host
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeAlpacaTool('alpaca_get_account', {})
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/https:\/\/paper-api\.alpaca\.markets/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('defaults to the paper endpoint when ALPACA_BASE_URL is unset, and the request actually reaches it', async () => {
    stubFakeAlpacaCreds() // sets ALPACA_BASE_URL to '' (unset/falsy)
    const fetchMock = mockAlpacaFetch({ equity: 50000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeAlpacaTool('alpaca_get_account', {})
    expect(result.is_error).toBeFalsy()
    expect(fetchMock).toHaveBeenCalledWith('https://paper-api.alpaca.markets/v2/account', expect.anything())
  })
})

// ── alpaca_place_order requires no confirmation ─────────────────────────

describe('alpaca_place_order — no confirmation friction', () => {
  beforeEach(() => {
    stubFakeAlpacaCreds()
  })

  // KEY REGRESSION TEST for the dual-broker split. Tradier is the live-money broker
  // (tradier.ts / live-confirm.ts) and requires a user-typed confirmation code before an order
  // submits. Alpaca is the paper broker and must NEVER inherit that friction -- a valid paper
  // order has to place with no code, no token, no extra round trip, exactly as it always has.
  // If a future change accidentally threads a confirmation requirement through
  // executeAlpacaTool/placeOrder, this test catches it.
  it('places a valid paper order with no confirmation code, token, or extra field of any kind', async () => {
    const fetchMock = mockAlpacaFetch({ equity: 100000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'limit',
      limit_price: 150,
      stop_loss_price: 145,
      take_profit_price: 160,
      rationale: 'test entry, no confirmation field supplied anywhere in this input',
    })

    expect(result.is_error).toBeFalsy()
    expect(result.content).toMatch(/Order submitted \(paper\)/)
    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).includes('/v2/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCalls).toHaveLength(1)
  })
})

// ── Per-agent gating ─────────────────────────────────────────────────────

describe('getAlpacaTools — per-agent gating', () => {
  it('returns undefined for forex-trader regardless of credentials (Alpaca does not trade FX)', () => {
    vi.stubEnv('ALPACA_API_KEY', 'fake-paper-key')
    vi.stubEnv('ALPACA_SECRET_KEY', 'fake-paper-secret')
    expect(getAlpacaTools('forex-trader')).toBeUndefined()
  })

  it('returns undefined for options-trader when ALPACA_API_KEY/ALPACA_SECRET_KEY are absent', () => {
    vi.stubEnv('ALPACA_API_KEY', '')
    vi.stubEnv('ALPACA_SECRET_KEY', '')
    expect(getAlpacaTools('options-trader')).toBeUndefined()
  })

  it('returns the tool list for options-trader when both credentials are present', () => {
    vi.stubEnv('ALPACA_API_KEY', 'fake-paper-key')
    vi.stubEnv('ALPACA_SECRET_KEY', 'fake-paper-secret')
    expect(getAlpacaTools('options-trader')).toBe(ALPACA_TOOLS)
  })
})

// ── Every result is labelled PAPER ──────────────────────────────────────

describe('every read-only tool result carries the PAPER marker', () => {
  beforeEach(() => {
    stubFakeAlpacaCreds()
  })

  const readOnlyCalls: [string, Record<string, unknown>][] = [
    ['alpaca_get_account', {}],
    ['alpaca_get_positions', {}],
    ['alpaca_get_orders', {}],
    ['alpaca_get_quote', { symbol: 'AAPL' }],
    ['alpaca_get_bars', { symbol: 'AAPL', timeframe: '1Day' }],
    ['alpaca_get_option_chain', { underlying: 'AAPL' }],
  ]

  for (const [name, input] of readOnlyCalls) {
    it(`${name} result contains the PAPER marker`, async () => {
      vi.stubGlobal('fetch', mockAlpacaFetch())
      const result = await executeAlpacaTool(name, input)
      expect(result.is_error).toBeFalsy()
      expect(result.content).toMatch(/PAPER/)
    })
  }

  it('an error result (e.g. from the paper-only guard) is still labelled PAPER', async () => {
    vi.stubEnv('ALPACA_BASE_URL', 'https://api.alpaca.markets')
    vi.stubGlobal('fetch', vi.fn())
    const result = await executeAlpacaTool('alpaca_get_account', {})
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/PAPER/)
  })
})

// ── Existing risk behavior preserved (pinned, not changed) ─────────────

describe('alpaca_place_order — existing risk guards (pinned regression coverage)', () => {
  beforeEach(() => {
    stubFakeAlpacaCreds()
  })

  it('rejects an entry with no stop_loss_price', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch())
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      take_profit_price: 160,
      rationale: 'missing stop',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/stop_loss_price is required/)
  })

  it('rejects an entry with no take_profit_price', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch())
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      stop_loss_price: 145,
      rationale: 'missing target',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/take_profit_price is required/)
  })

  it('rejects a long entry whose stop_loss_price sits above the entry price (direction geometry)', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch())
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'limit',
      limit_price: 150,
      stop_loss_price: 155, // above entry -- invalid for a long
      take_profit_price: 160,
      rationale: 'bad geometry',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be BELOW entry/)
  })

  it('rejects a short entry whose stop_loss_price sits below the entry price (direction geometry)', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch())
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'sell',
      type: 'limit',
      limit_price: 150,
      stop_loss_price: 145, // below entry -- invalid for a short
      take_profit_price: 140,
      rationale: 'bad geometry short',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be ABOVE entry/)
  })

  it('rejects an order whose dollar risk exceeds the tiered percentage cap', async () => {
    // $100,000 equity sits exactly at the top of the $25k-$100k tier: 3% cap = $3,000 max risk.
    // qty 100 at a $50 stop distance ($150 entry, $100 stop) implies $5,000 of risk -- over cap.
    vi.stubGlobal('fetch', mockAlpacaFetch({ equity: 100000 }))
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 100,
      side: 'buy',
      type: 'limit',
      limit_price: 150,
      stop_loss_price: 100,
      take_profit_price: 300,
      rationale: 'over risk cap',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds the 3% cap/)
  })

  it('rejects a limit order when positions + pending orders already sit at the tier concurrency cap', async () => {
    // $100,000 equity -> $25k-$100k tier -> maxConcurrent 2. Two open positions already fill the
    // cap; a third order must be rejected before it ever reaches the broker.
    vi.stubGlobal(
      'fetch',
      mockAlpacaFetch({
        equity: 100000,
        positions: [{ symbol: 'MSFT', qty: '10' }, { symbol: 'GOOG', qty: '5' }],
      }),
    )
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'limit',
      limit_price: 150,
      stop_loss_price: 145,
      take_profit_price: 160,
      rationale: 'over concurrency cap',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds cap of 2/)
  })
})
