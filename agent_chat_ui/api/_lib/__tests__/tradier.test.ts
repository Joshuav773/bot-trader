import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asArray, buildOtocoForm, executeTradierTool, getTradierTools, sanitizeTag, tierForEquity, TRADIER_TOOLS } from '../tradier.js'

// ── Fetch mock ───────────────────────────────────────────────────────────
// mockTradierFetch keys responses off substrings of the request URL (and, where the same path
// serves both a GET and a POST, the request method) so one mock function covers every endpoint
// placeOrder can hit in a given test: balances (equity), positions, orders (both the GET history
// read used for the concurrency cap AND the POST order-submission/preview calls), and market
// quotes (the pre-fill reference price for a market entry). Throws loudly on anything unexpected
// so a mis-routed request fails the test instead of silently returning undefined.
function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response
}

function mockTradierFetch(
  opts: {
    equity?: number
    positions?: unknown[]
    orders?: unknown[]
    quotePrice?: number
    quoteMissing?: boolean
    quoteThrows?: boolean
    orderResponse?: unknown
  } = {},
) {
  const {
    equity = 10000,
    positions = [],
    orders = [],
    quotePrice = 100,
    quoteMissing = false,
    quoteThrows = false,
    orderResponse = { order: { id: 1, status: 'ok' } },
  } = opts
  return vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const method = init?.method ?? 'GET'
    if (u.includes('/balances')) {
      return jsonResponse({ balances: { total_equity: equity } })
    }
    if (u.includes('/positions')) {
      return jsonResponse({ positions: { position: positions.length ? positions : 'null' } })
    }
    if (u.includes('/markets/quotes')) {
      if (quoteThrows) throw new Error('quote fetch failed')
      if (quoteMissing) return jsonResponse({ quotes: { quote: 'null' } })
      return jsonResponse({ quotes: { quote: { last: quotePrice } } })
    }
    if (u.includes('/orders') && method === 'GET') {
      return jsonResponse({ orders: { order: orders.length ? orders : 'null' } })
    }
    if (u.includes('/orders') && method === 'POST') {
      return jsonResponse(orderResponse)
    }
    throw new Error(`mockTradierFetch: unexpected request ${method} ${u}`)
  })
}

// Belt-and-suspenders (same pattern as oanda.test.ts): stub obviously-fake sandbox credentials
// on every test that reaches executeTradierTool, even though the fetch mock above never touches
// a real network. .env.local may carry real Tradier sandbox creds for local dev, and this
// guarantees a real key can never leak into a request even if a test's expectations are wrong.
function stubFakeTradierCreds() {
  vi.stubEnv('TRADIER_API_KEY', 'fake-sandbox-token')
  vi.stubEnv('TRADIER_ACCOUNT_ID', 'fake-sandbox-account')
  vi.stubEnv('TRADIER_BASE_URL', '') // falsy -> tradingBase() falls back to the sandbox default
}

// ── Pure helpers ─────────────────────────────────────────────────────────

describe('asArray — Tradier list-endpoint response quirks', () => {
  it('passes an array through unchanged', () => {
    expect(asArray([1, 2, 3])).toEqual([1, 2, 3])
  })

  it('wraps a single bare object as a one-element array (Tradier returns a bare object, not [obj], for exactly one list item)', () => {
    expect(asArray({ symbol: 'AAPL' })).toEqual([{ symbol: 'AAPL' }])
  })

  it('treats the literal string "null" as an empty list (Tradier\'s zero-items sentinel for list endpoints)', () => {
    expect(asArray('null')).toEqual([])
  })

  it('treats undefined as an empty list', () => {
    expect(asArray(undefined)).toEqual([])
  })

  it('treats null as an empty list', () => {
    expect(asArray(null)).toEqual([])
  })
})

describe('sanitizeTag', () => {
  it('strips characters outside [A-Za-z0-9_-], replacing each with an underscore', () => {
    // Order tags travel in a URL-encoded form field; Tradier's tag charset is restrictive, so
    // spaces, punctuation, and the "$" in a rationale like this all have to go.
    expect(sanitizeTag('Long AAPL breakout @ $150!')).toBe('Long_AAPL_breakout____150_')
  })

  it('leaves already-safe characters (letters, digits, underscore, hyphen) untouched', () => {
    expect(sanitizeTag('BOS_entry-v2')).toBe('BOS_entry-v2')
  })

  it('caps length at 255 characters', () => {
    const long = 'a'.repeat(300)
    const tag = sanitizeTag(long)
    expect(tag).toHaveLength(255)
    expect(tag).toBe('a'.repeat(255))
  })
})

describe('tierForEquity', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('growth tier: equity at the $1,000 boundary -> 25% cap, 3 concurrent (small accounts risk hardest to compound)', () => {
    const t = tierForEquity(500)
    expect(t.pct).toBe(25)
    expect(t.maxConcurrent).toBe(3)
  })

  it('$1,000-$5,000 tier (at the boundary) -> 15% cap, 3 concurrent', () => {
    const t = tierForEquity(5000)
    expect(t.pct).toBe(15)
    expect(t.maxConcurrent).toBe(3)
  })

  it('$5,000-$25,000 tier (at the boundary) -> 8% cap, 2 concurrent', () => {
    const t = tierForEquity(25000)
    expect(t.pct).toBe(8)
    expect(t.maxConcurrent).toBe(2)
  })

  it('$25,000-$100,000 tier (at the boundary) -> 3% cap, 2 concurrent', () => {
    const t = tierForEquity(100000)
    expect(t.pct).toBe(3)
    expect(t.maxConcurrent).toBe(2)
  })

  it('preservation tier: equity above $100,000 -> 2% cap, 1 concurrent (large accounts shrink both to preserve realized gains)', () => {
    const t = tierForEquity(200000)
    expect(t.pct).toBe(2)
    expect(t.maxConcurrent).toBe(1)
  })

  it('RISK_CAP_PCT_OVERRIDE overrides the tiered pct but leaves maxConcurrent (a structural cap, not a risk dial) untouched', () => {
    vi.stubEnv('RISK_CAP_PCT_OVERRIDE', '10')
    const t = tierForEquity(500) // growth tier would otherwise be 25%
    expect(t.pct).toBe(10)
    expect(t.maxConcurrent).toBe(3)
    expect(t.tierLabel).toBe('override(10%)')
  })

  it('ignores an out-of-range override (0, not > 0) and falls back to the tiered pct', () => {
    vi.stubEnv('RISK_CAP_PCT_OVERRIDE', '0')
    expect(tierForEquity(500).pct).toBe(25)
  })

  it('ignores an out-of-range override (150, above the 100 ceiling) and falls back to the tiered pct', () => {
    vi.stubEnv('RISK_CAP_PCT_OVERRIDE', '150')
    expect(tierForEquity(500).pct).toBe(25)
  })

  it('ignores a non-numeric override and falls back to the tiered pct', () => {
    vi.stubEnv('RISK_CAP_PCT_OVERRIDE', 'not-a-number')
    expect(tierForEquity(500).pct).toBe(25)
  })
})

describe('buildOtocoForm', () => {
  const stockParams = {
    symbol: 'AAPL',
    isOption: false,
    qty: 10,
    entrySide: 'buy',
    exitSide: 'sell',
    entryType: 'limit' as const,
    entryPrice: 150,
    takeProfitPrice: 160,
    stopLossPrice: 145,
    tag: 'test_tag',
    preview: false,
  }

  it('sets class=otoco', () => {
    expect(buildOtocoForm(stockParams).get('class')).toBe('otoco')
  })

  it('uses symbol[i] for all three legs on an equity order, never option_symbol', () => {
    const form = buildOtocoForm(stockParams)
    expect(form.get('symbol[0]')).toBe('AAPL')
    expect(form.get('symbol[1]')).toBe('AAPL')
    expect(form.get('symbol[2]')).toBe('AAPL')
    expect(form.has('option_symbol[0]')).toBe(false)
  })

  it('uses option_symbol[i] for all three legs on an option order, never bare symbol', () => {
    const form = buildOtocoForm({ ...stockParams, isOption: true, symbol: 'AAPL241220C00150000' })
    expect(form.get('option_symbol[0]')).toBe('AAPL241220C00150000')
    expect(form.get('option_symbol[1]')).toBe('AAPL241220C00150000')
    expect(form.get('option_symbol[2]')).toBe('AAPL241220C00150000')
    expect(form.has('symbol[0]')).toBe(false)
  })

  it('leg 0 is the entry: caller-supplied side/type, price[0] set for a limit entry', () => {
    const form = buildOtocoForm(stockParams)
    expect(form.get('side[0]')).toBe('buy')
    expect(form.get('quantity[0]')).toBe('10')
    expect(form.get('type[0]')).toBe('limit')
    expect(form.get('price[0]')).toBe('150')
  })

  it('omits price[0] for a market entry, even when an entryPrice value happens to be supplied', () => {
    const form = buildOtocoForm({ ...stockParams, entryType: 'market' })
    expect(form.get('type[0]')).toBe('market')
    expect(form.has('price[0]')).toBe(false)
  })

  it('leg 1 is the take-profit: exit side, type=limit, price[1] set to the target', () => {
    const form = buildOtocoForm(stockParams)
    expect(form.get('side[1]')).toBe('sell')
    expect(form.get('type[1]')).toBe('limit')
    expect(form.get('price[1]')).toBe('160')
  })

  it('leg 2 is the stop-loss: exit side, type=stop, stop[2] set to the invalidation level', () => {
    const form = buildOtocoForm(stockParams)
    expect(form.get('side[2]')).toBe('sell')
    expect(form.get('type[2]')).toBe('stop')
    expect(form.get('stop[2]')).toBe('145')
  })

  it('sets duration[i]=gtc on all three legs', () => {
    const form = buildOtocoForm(stockParams)
    expect(form.get('duration[0]')).toBe('gtc')
    expect(form.get('duration[1]')).toBe('gtc')
    expect(form.get('duration[2]')).toBe('gtc')
  })

  it('sets preview=true only when explicitly requested, and omits the field entirely otherwise', () => {
    expect(buildOtocoForm({ ...stockParams, preview: true }).get('preview')).toBe('true')
    expect(buildOtocoForm({ ...stockParams, preview: false }).has('preview')).toBe(false)
  })

  it('sets the tag verbatim', () => {
    expect(buildOtocoForm(stockParams).get('tag')).toBe('test_tag')
  })
})

// ── executeTradierTool ──────────────────────────────────────────────────

describe('executeTradierTool — sandbox guard', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('rejects with an error naming the sandbox requirement when TRADIER_BASE_URL points at a non-sandbox host', async () => {
    vi.stubEnv('TRADIER_API_KEY', 'fake-sandbox-token')
    vi.stubEnv('TRADIER_ACCOUNT_ID', 'fake-sandbox-account')
    vi.stubEnv('TRADIER_BASE_URL', 'https://api.tradier.com') // the real, non-sandbox host
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_get_account', {})
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/sandbox/i)
    // The guard must fire before any network call is attempted.
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('executeTradierTool — tradier_place_order', () => {
  beforeEach(() => {
    stubFakeTradierCreds()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  const baseInput = {
    symbol: 'AAPL',
    qty: 1,
    side: 'buy' as const,
    type: 'limit' as const,
    limit_price: 100,
    stop_loss_price: 95,
    take_profit_price: 110,
    rationale: 'test entry',
  }

  it('encodes the order POST as application/x-www-form-urlencoded with a URL-encoded string body, not JSON', async () => {
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_place_order', baseInput)
    expect(result.is_error).toBeFalsy()

    const postCalls = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    // placeOrder POSTs twice: once with preview=true, once for real.
    expect(postCalls).toHaveLength(2)
    for (const [, init] of postCalls) {
      const headers = (init as RequestInit).headers as Record<string, string>
      expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded')
      const body = (init as RequestInit).body
      expect(typeof body).toBe('string')
      expect(String(body).startsWith('{')).toBe(false)
      expect(String(body)).toContain('class=otoco')
      // A URL-encoded body, not JSON: form pairs joined with '&', not braces/quotes.
      expect(String(body)).toMatch(/symbol%5B0%5D=AAPL|symbol\[0\]=AAPL/)
    }
  })

  it('rejects a long entry whose stop_loss_price sits above the entry price', async () => {
    vi.stubGlobal('fetch', mockTradierFetch({ equity: 10000 }))
    const result = await executeTradierTool('tradier_place_order', {
      ...baseInput,
      stop_loss_price: 105, // above the $100 entry -- invalid for a long
      take_profit_price: 110,
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be BELOW/)
  })

  it('rejects a short entry whose stop_loss_price sits below the entry price', async () => {
    vi.stubGlobal('fetch', mockTradierFetch({ equity: 10000 }))
    const result = await executeTradierTool('tradier_place_order', {
      ...baseInput,
      side: 'sell',
      stop_loss_price: 95, // below the $100 entry -- invalid for a short
      take_profit_price: 90,
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/must be ABOVE/)
  })

  it('rejects an order whose dollar risk exceeds the tiered percentage cap', async () => {
    // $10,000 equity sits in the $5,000-$25,000 tier: 8% cap = $800 max risk. qty 100 at a
    // $10 stop distance ($100 entry, $90 stop) implies $1,000 of risk -- over the cap.
    vi.stubGlobal('fetch', mockTradierFetch({ equity: 10000 }))
    const result = await executeTradierTool('tradier_place_order', {
      ...baseInput,
      qty: 100,
      stop_loss_price: 90,
      take_profit_price: 150,
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds the 8% cap/)
  })

  it('gates a market order (no limit_price supplied) using a quote-derived reference price, rejecting an over-cap size', async () => {
    // No limit_price -> type defaults to 'market'. $10,000 equity -> 8% cap = $800. Quote-derived
    // reference price $100, stop $50 -> $50 distance * qty 100 = $5,000 risk, well over the cap.
    // This is the exact path that was previously ungated entirely (market orders skipped the
    // whole risk-gating block because `entry` was undefined for them).
    const fetchMock = mockTradierFetch({ equity: 10000, quotePrice: 100 })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', {
      symbol: 'AAPL',
      qty: 100,
      side: 'buy' as const,
      stop_loss_price: 50,
      take_profit_price: 150,
      rationale: 'market gating check',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds the 8% cap/)
    // Prove the quote endpoint was actually consulted to produce that reference price.
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/markets/quotes'))).toBe(true)
  })

  it('fails safe: rejects a market order (does not place it) when the quote fetch throws', async () => {
    const fetchMock = mockTradierFetch({ equity: 10000, quoteThrows: true })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', {
      symbol: 'AAPL',
      qty: 10,
      side: 'buy' as const,
      stop_loss_price: 90,
      take_profit_price: 120,
      rationale: 'quote throws',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/reference price/i)
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false)
  })

  it('fails safe: rejects a market order (does not place it) when the quote returns no usable price', async () => {
    const fetchMock = mockTradierFetch({ equity: 10000, quoteMissing: true })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', {
      symbol: 'AAPL',
      qty: 10,
      side: 'buy' as const,
      stop_loss_price: 90,
      take_profit_price: 120,
      rationale: 'quote missing',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/reference price/i)
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false)
  })

  it('rejects a limit order when positions + pending orders already sit at the tier concurrency cap', async () => {
    // $10,000 equity -> $5,000-$25,000 tier -> maxConcurrent 2. Two open positions already fill
    // the cap; a third order (limit or market) must be rejected before it ever reaches the broker.
    const fetchMock = mockTradierFetch({
      equity: 10000,
      positions: [
        { symbol: 'MSFT', quantity: 10 },
        { symbol: 'GOOG', quantity: 5 },
      ],
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', baseInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds cap of 2/)
  })

  it('rejects a market order (no limit_price) when positions + pending orders already sit at the tier concurrency cap', async () => {
    // Same as above but through the market-entry path, which used to skip the entire gating
    // block (including this cap) because it had no pre-fill reference price to gate against.
    const fetchMock = mockTradierFetch({
      equity: 10000,
      quotePrice: 100,
      positions: [
        { symbol: 'MSFT', quantity: 10 },
        { symbol: 'GOOG', quantity: 5 },
      ],
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy' as const,
      stop_loss_price: 95,
      take_profit_price: 110,
      rationale: 'market over concurrency cap',
    })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds cap of 2/)
  })

  it('rejects selling to open a single-leg option as undefined-risk (naked short premium)', async () => {
    vi.stubGlobal('fetch', mockTradierFetch({ equity: 10000 }))
    const result = await executeTradierTool('tradier_place_order', {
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

  it('still allows a plain equity short (side="sell" on a non-OCC ticker is a normal short sale, not a naked option)', async () => {
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', {
      symbol: 'AAPL',
      qty: 1,
      side: 'sell' as const,
      type: 'limit' as const,
      limit_price: 100,
      stop_loss_price: 105,
      take_profit_price: 90,
      rationale: 'equity short',
    })
    expect(result.is_error).toBeFalsy()
    expect(result.content).toMatch(/OTOCO order submitted/)
  })

  it('surfaces a Tradier errors envelope (HTTP 200 carrying {"errors":{"error":"..."}}) as an error, string form', async () => {
    const fetchMock = mockTradierFetch({
      equity: 10000,
      orderResponse: { errors: { error: 'insufficient buying power' } },
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', baseInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/insufficient buying power/)
  })

  it('surfaces a Tradier errors envelope with an array of error strings, joined, array form', async () => {
    const fetchMock = mockTradierFetch({
      equity: 10000,
      orderResponse: { errors: { error: ['bad symbol', 'market closed'] } },
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await executeTradierTool('tradier_place_order', baseInput)
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/bad symbol; market closed/)
  })
})

// ── Per-agent gating ─────────────────────────────────────────────────────

describe('getTradierTools — per-agent gating', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns undefined for forex-trader regardless of credentials (Tradier is options-trader only)', () => {
    vi.stubEnv('TRADIER_API_KEY', 'fake-sandbox-token')
    vi.stubEnv('TRADIER_ACCOUNT_ID', 'fake-sandbox-account')
    expect(getTradierTools('forex-trader')).toBeUndefined()
  })

  it('returns undefined for options-trader when TRADIER_API_KEY/TRADIER_ACCOUNT_ID are absent', () => {
    vi.stubEnv('TRADIER_API_KEY', '')
    vi.stubEnv('TRADIER_ACCOUNT_ID', '')
    expect(getTradierTools('options-trader')).toBeUndefined()
  })

  it('returns the tool list for options-trader when both credentials are present', () => {
    vi.stubEnv('TRADIER_API_KEY', 'fake-sandbox-token')
    vi.stubEnv('TRADIER_ACCOUNT_ID', 'fake-sandbox-account')
    expect(getTradierTools('options-trader')).toBe(TRADIER_TOOLS)
  })
})
