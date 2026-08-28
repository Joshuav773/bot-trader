import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALPACA_TOOLS, executeAlpacaTool, formatSectorPerformance, getAlpacaTools, rankSectorBars } from '../alpaca.js'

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
    sectorBars?: Record<string, { c: number }[]>
  } = {},
) {
  const {
    equity = 100000,
    positions = [],
    openOrders = [],
    orderResponse = { id: 'order_1', status: 'accepted' },
    sectorBars = {},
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
    // Batched multi-symbol bars (sector performance) checked BEFORE the generic single-symbol
    // '/bars' branch below, since both URLs contain the '/bars' substring.
    if (u.includes('/v2/stocks/bars') && u.includes('symbols=')) return jsonResponse({ bars: sectorBars })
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

  // KEY REGRESSION TEST for the dual-broker split. Robinhood is the live-money broker
  // (robinhood.ts / live-confirm.ts) and requires a user-typed confirmation code before an order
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

  // penny-stock-trader added 2026-08-27 (paper equity execution, reusing the shared 'advanced'
  // account rather than dedicated ALPACA_PENNY_* credentials -- see CLAUDE.md's Trade Execution
  // section).
  it('returns the same tool list for penny-stock-trader when both credentials are present', () => {
    vi.stubEnv('ALPACA_API_KEY', 'fake-paper-key')
    vi.stubEnv('ALPACA_SECRET_KEY', 'fake-paper-secret')
    expect(getAlpacaTools('penny-stock-trader')).toBe(ALPACA_TOOLS)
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
    ['alpaca_get_sector_performance', {}],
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

// ── Sector performance ───────────────────────────────────────────────────

describe('rankSectorBars — pure ranking', () => {
  it('ranks by % change from oldest to newest close, hottest first', () => {
    const bars = {
      XLK: [{ c: 100 }, { c: 110 }], // +10%
      XLE: [{ c: 50 }, { c: 45 }], // -10%
      XLF: [{ c: 40 }, { c: 42 }], // +5%
    }
    const withData = rankSectorBars(bars).filter((r) => r.pctChange !== null)
    expect(withData.map((r) => r.symbol)).toEqual(['XLK', 'XLF', 'XLE'])
    expect(withData[0].pctChange).toBeCloseTo(10)
    expect(withData[2].pctChange).toBeCloseTo(-10)
  })

  it('sorts a symbol with fewer than 2 bars to the bottom as null, not zero', () => {
    const ranked = rankSectorBars({
      XLK: [{ c: 100 }, { c: 105 }],
      XLE: [{ c: 50 }], // only 1 bar -- can't compute a % change
    })
    const xlk = ranked.find((r) => r.symbol === 'XLK')!
    const xle = ranked.find((r) => r.symbol === 'XLE')!
    expect(xlk.pctChange).toBeCloseTo(5)
    expect(xle.pctChange).toBeNull()
    expect(ranked.indexOf(xlk)).toBeLessThan(ranked.indexOf(xle))
  })

  it('always returns all 11 SPDR sector ETFs, even when the response is missing some entirely', () => {
    const ranked = rankSectorBars({ XLK: [{ c: 100 }, { c: 101 }] })
    expect(ranked).toHaveLength(11)
    expect(ranked.map((r) => r.symbol)).toContain('XLRE')
    expect(ranked.find((r) => r.symbol === 'XLRE')?.pctChange).toBeNull()
  })
})

describe('formatSectorPerformance', () => {
  it('renders a numbered, hottest-to-coldest list with signed percentages and the lookback window', () => {
    const ranked = rankSectorBars({
      XLK: [{ c: 100 }, { c: 110 }],
      XLE: [{ c: 50 }, { c: 45 }],
    })
    const text = formatSectorPerformance(ranked, 5)
    expect(text).toMatch(/^1\. XLK/m)
    expect(text).toMatch(/\+10\.00%/)
    expect(text).toMatch(/-10\.00%/)
    expect(text).toMatch(/5-trading-day/)
  })
})

describe('executeAlpacaTool — alpaca_get_sector_performance', () => {
  beforeEach(() => {
    stubFakeAlpacaCreds()
  })

  it('fetches all 11 sector ETFs in ONE batched request and returns a ranked, PAPER-labelled result', async () => {
    const fetchMock = mockAlpacaFetch({
      sectorBars: {
        XLK: [{ c: 100 }, { c: 112 }],
        XLU: [{ c: 60 }, { c: 58 }],
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeAlpacaTool('alpaca_get_sector_performance', {})
    expect(result.is_error).toBeFalsy()
    expect(result.content).toMatch(/PAPER/)
    expect(result.content).toMatch(/1\. XLK/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const calledUrl = String(fetchMock.mock.calls[0][0])
    expect(calledUrl).toMatch(/symbols=XLK%2CXLF%2CXLE/)
    expect(calledUrl).toMatch(/limit=6/) // default lookback 5 + 1
  })

  it('clamps lookback_days to [1, 30] instead of passing an unbounded value to the broker', async () => {
    const fetchMock = mockAlpacaFetch({ sectorBars: {} })
    vi.stubGlobal('fetch', fetchMock)
    await executeAlpacaTool('alpaca_get_sector_performance', { lookback_days: 999 })
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/limit=31/) // clamped to 30 + 1

    fetchMock.mockClear()
    await executeAlpacaTool('alpaca_get_sector_performance', { lookback_days: -5 })
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/limit=2/) // clamped to 1 + 1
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

// ── Trailing-stop order type (additional, alongside bracket) ───────────
//
// A trailing-stop order has neither limit_price nor stop_price, so the pre-existing
// `const entry = limitPrice ?? stopPrice` gate on the geometry/risk-cap/concurrency block would
// leave `entry` undefined and skip the ENTIRE block -- letting a trailing entry bypass the
// dollar-risk cap completely. These tests pin the fix: a reference price is resolved instead, a
// stop distance is derived from the trail amount, and the same caps apply.

describe('alpaca_place_order — trailing_stop (additional order type, bracket stays default)', () => {
  beforeEach(() => {
    stubFakeAlpacaCreds()
  })

  it('emits type "trailing_stop" with the trail field and NO order_class "bracket"', async () => {
    // Reference quote resolves to ap=100 (see mockAlpacaFetch). trail_percent 5% -> $5 stop
    // distance, qty 1 -> $5 dollar risk, nowhere near the $25k-$100k tier's 3% ($3,000) cap.
    const fetchMock = mockAlpacaFetch({ equity: 100000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'trailing_stop',
      trail_percent: 5,
      rationale: 'trailing stock entry, no fixed stop_loss_price/take_profit_price supplied',
    })

    expect(result.is_error).toBeFalsy()
    expect(result.content).toMatch(/Order submitted \(paper\)/)

    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('/v2/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCall).toBeDefined()
    const body = JSON.parse((postCall![1] as RequestInit).body as string)
    expect(body.type).toBe('trailing_stop')
    expect(body.trail_percent).toBe('5')
    expect(body.order_class).toBeUndefined()
    expect(body.take_profit).toBeUndefined()
    expect(body.stop_loss).toBeUndefined()
  })

  it('the tiered dollar-risk cap DOES fire on a trailing entry that exceeds it (regression for the entry-undefined hazard)', async () => {
    // $100,000 equity -> $25k-$100k tier -> 3% cap = $3,000 max risk. trail_price $50 x qty 100 =
    // $5,000 of derived risk -- over cap. Before the fix, `entry` would be undefined for a
    // trailing_stop order and this whole gate would never run, letting this straight through.
    vi.stubGlobal('fetch', mockAlpacaFetch({ equity: 100000 }))
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 100,
      side: 'buy',
      type: 'trailing_stop',
      trail_price: 50,
      rationale: 'trailing entry over risk cap',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds the 3% cap/)
  })

  it('rejects a trailing-stop entry when no reference price can be resolved (fails closed, never places ungated)', async () => {
    const base = mockAlpacaFetch({ equity: 100000 })
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      // Quote endpoint returns a body with no ap/bp -- fetchReferencePrice() has nothing to read.
      if (String(url).includes('/quotes/latest')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ quote: {} }) } as unknown as Response
      }
      return base(url, init)
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'trailing_stop',
      trail_percent: 5,
      rationale: 'no reference price available anywhere',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/requires a reference price/)

    // Confirm no order POST was ever attempted -- rejected before reaching the broker.
    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).includes('/v2/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCalls).toHaveLength(0)
  })

  it('rejects trailing_stop on an OCC option symbol (stocks-only order type)', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch())
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL241220C00150000',
      qty: 1,
      side: 'buy',
      type: 'trailing_stop',
      trail_percent: 5,
      rationale: 'trailing stop attempted on an option',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/stocks-only/)
  })

  it('rejects trailing_stop with neither trail_percent nor trail_price', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch())
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'trailing_stop',
      rationale: 'forgot the trail amount',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/EXACTLY ONE of trail_percent or trail_price/)
  })

  it('rejects trailing_stop with BOTH trail_percent and trail_price', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch())
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'trailing_stop',
      trail_percent: 5,
      trail_price: 3,
      rationale: 'ambiguous -- supplied both',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/EXACTLY ONE of trail_percent or trail_price/)
  })

  // PINNED REGRESSION: adding trailing_stop must not change the default bracket path at all.
  it('a normal (non-trailing) stock entry still emits order_class "bracket" with both exit legs, unchanged', async () => {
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
      rationale: 'plain bracket entry, unaffected by the trailing-stop addition',
    })

    expect(result.is_error).toBeFalsy()
    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('/v2/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCall).toBeDefined()
    const body = JSON.parse((postCall![1] as RequestInit).body as string)
    expect(body.type).toBe('limit')
    expect(body.order_class).toBe('bracket')
    expect(body.take_profit).toEqual({ limit_price: '160' })
    expect(body.stop_loss).toEqual({ stop_price: '145' })
  })
})

// ── Plain market orders are gated via a quote-derived reference price ──
//
// A plain "market" order (no limit_price, no stop_price -- the default order type) has no
// ahead-of-fill price. Before this fix, `entry` stayed undefined for this shape too, and it fell
// through the SAME hole the trailing_stop fix above closed for its own shape -- except unlike
// trailing_stop, a market order still carries stop_loss_price/take_profit_price, so the whole
// direction-geometry check, the tiered dollar-risk cap, AND the concurrency cap all silently
// never ran. These tests pin the fix: a live quote (mockAlpacaFetch's /quotes/latest stub
// resolves to ap=100) stands in as the reference price, and the order is gated exactly like a
// limit entry.

describe('alpaca_place_order — plain market orders are gated (closes the market-order risk hole)', () => {
  beforeEach(() => {
    stubFakeAlpacaCreds()
  })

  it('REGRESSION: rejects a market order whose implied dollar risk (against the quote-derived reference price) exceeds the tier cap', async () => {
    // $100,000 equity -> $25k-$100k tier -> 3% cap = $3,000 max risk. Reference price resolves to
    // $100 (mockAlpacaFetch's ap). stop_loss_price $50 -> $50 stop distance, qty 100 -> $5,000 of
    // risk -- over cap. Before the fix, a plain market order never reached this check at all.
    const fetchMock = mockAlpacaFetch({ equity: 100000 })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 100,
      side: 'buy',
      type: 'market',
      stop_loss_price: 50,
      take_profit_price: 300,
      rationale: 'market order over risk cap',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds the 3% cap/)

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).includes('/v2/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCalls).toHaveLength(0)
  })

  it('rejects a market order when no reference price can be resolved (fails closed, never places ungated)', async () => {
    const base = mockAlpacaFetch({ equity: 100000 })
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      // Quote endpoint returns a body with no ap/bp -- fetchReferencePrice() has nothing to read.
      if (String(url).includes('/quotes/latest')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ quote: {} }) } as unknown as Response
      }
      return base(url, init)
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'market',
      stop_loss_price: 90,
      take_profit_price: 110,
      rationale: 'no reference price available anywhere',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/dollar-risk cap could not be/)

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url).includes('/v2/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCalls).toHaveLength(0)
  })

  it('places a market order within the cap normally, sizing risk off the quote-derived reference price, and still emits a bracket for a stock entry', async () => {
    // Reference price resolves to $100. stop_loss_price $95 -> $5 stop distance, qty 1 -> $5 of
    // risk, nowhere near the $25k-$100k tier's 3% ($3,000) cap.
    const fetchMock = mockAlpacaFetch({ equity: 100000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'market',
      stop_loss_price: 95,
      take_profit_price: 110,
      rationale: 'plain market entry within cap',
    })

    expect(result.is_error).toBeFalsy()
    expect(result.content).toMatch(/Order submitted \(paper\)/)

    const postCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('/v2/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
    expect(postCall).toBeDefined()
    const body = JSON.parse((postCall![1] as RequestInit).body as string)
    expect(body.type).toBe('market')
    expect(body.order_class).toBe('bracket')
    expect(body.take_profit).toEqual({ limit_price: '110' })
    expect(body.stop_loss).toEqual({ stop_price: '95' })
  })

  it('catches wrong-side stop/target geometry on a market order (previously unreachable with no entry to check against)', async () => {
    vi.stubGlobal('fetch', mockAlpacaFetch({ equity: 100000 }))
    const result = await executeAlpacaTool('alpaca_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'market',
      stop_loss_price: 105, // above the $100 quote-derived reference price -- invalid for a long
      take_profit_price: 110,
      rationale: 'bad geometry on a market order',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be BELOW reference price/)
  })

  it('rejects a market order when positions + pending orders already sit at the tier concurrency cap', async () => {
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
      type: 'market',
      stop_loss_price: 95,
      take_profit_price: 110,
      rationale: 'market order over concurrency cap',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds cap of 2/)
  })
})
