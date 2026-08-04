import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asArray, buildOtocoForm, executeTradierTool, getTradierTools, sanitizeTag, tierForEquity, tradingEnv, TRADIER_TOOLS } from '../tradier.js'
import { TOKEN_TTL_MS } from '../live-confirm.js'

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
  vi.stubEnv('TRADIER_TRADING_ENV', 'sandbox')
  vi.stubEnv('TRADIER_SANDBOX_API_KEY', 'fake-sandbox-token')
  vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', 'fake-sandbox-account')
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
  it('strips characters outside [A-Za-z0-9-], replacing each with a HYPHEN (never an underscore)', () => {
    // Order tags travel in a URL-encoded form field and Tradier's tag charset is letters, digits
    // and hyphens only. Verified against the live sandbox on 2026-08-03: an underscore is
    // rejected with `400 Invalid parameter, tag: contains invalid characters`. Since every real
    // rationale contains spaces, substituting underscores (the previous behavior) made the broker
    // refuse every single order.
    expect(sanitizeTag('Long AAPL breakout @ $150!')).toBe('Long-AAPL-breakout----150-')
  })

  it('converts underscores to hyphens — an underscore is NOT a safe character for Tradier', () => {
    expect(sanitizeTag('BOS_entry-v2')).toBe('BOS-entry-v2')
  })

  it('never emits an underscore, whatever the input', () => {
    expect(sanitizeTag('a_b c!d__e')).not.toMatch(/_/)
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

describe('env switch', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  describe('tradingEnv()', () => {
    it('returns "sandbox" when TRADIER_TRADING_ENV is unset', () => {
      expect(tradingEnv()).toBe('sandbox')
    })

    it('returns "sandbox" for an empty string', () => {
      vi.stubEnv('TRADIER_TRADING_ENV', '')
      expect(tradingEnv()).toBe('sandbox')
    })

    it('returns "sandbox" for wrong-case "LIVE"', () => {
      vi.stubEnv('TRADIER_TRADING_ENV', 'LIVE')
      expect(tradingEnv()).toBe('sandbox')
    })

    it('returns "sandbox" for "true"', () => {
      vi.stubEnv('TRADIER_TRADING_ENV', 'true')
      expect(tradingEnv()).toBe('sandbox')
    })

    it('returns "sandbox" for whitespace-padded " live "', () => {
      vi.stubEnv('TRADIER_TRADING_ENV', ' live ')
      expect(tradingEnv()).toBe('sandbox')
    })

    it('returns "live" only for the exact literal "live"', () => {
      vi.stubEnv('TRADIER_TRADING_ENV', 'live')
      expect(tradingEnv()).toBe('live')
    })
  })

  it('sandbox mode resolves sandbox.tradier.com and TRADIER_SANDBOX_* credentials', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'sandbox')
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', 'sandbox-token')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', 'sandbox-account')
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    await executeTradierTool('tradier_get_account', {})

    expect(fetchMock).toHaveBeenCalled()
    const [url] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('sandbox.tradier.com')
    expect(String(url)).toContain('sandbox-account')
  })

  it('live mode resolves api.tradier.com and TRADIER_LIVE_* credentials', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'live-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'live-account')
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    await executeTradierTool('tradier_get_account', {})

    expect(fetchMock).toHaveBeenCalled()
    const [url] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('api.tradier.com')
    expect(String(url)).not.toContain('sandbox.tradier.com')
    expect(String(url)).toContain('live-account')
  })

  it('live mode with TRADIER_LIVE_API_KEY unset errors naming that exact variable, and never calls fetch', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', '')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'live-account')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_get_account', {})
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/TRADIER_LIVE_API_KEY and TRADIER_LIVE_ACCOUNT_ID must be set for live trading/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('throws when TRADIER_LIVE_API_KEY and TRADIER_SANDBOX_API_KEY are identical (copy-paste guard)', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'sandbox')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'same-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'live-account')
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', 'same-token')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', 'sandbox-account')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_get_account', {})
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/TRADIER_LIVE_API_KEY and TRADIER_SANDBOX_API_KEY are identical/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('ignores TRADIER_BASE_URL entirely (regression guard: the override must never come back)', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'sandbox')
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', 'sandbox-token')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', 'sandbox-account')
    vi.stubEnv('TRADIER_BASE_URL', 'https://evil.example.com')
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    await executeTradierTool('tradier_get_account', {})

    const [url] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('sandbox.tradier.com')
    expect(String(url)).not.toContain('evil.example.com')
  })

  it('live mode with account "mid" returns the single-account error and never calls fetch', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'live-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'live-account')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_get_account', { account: 'mid' })
    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(
      /Only one live Tradier account is configured; the three-tier split exists on the Alpaca paper side only\./,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('every live tool result content starts with the real-money marker', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'live-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'live-account-1234')
    vi.stubGlobal('fetch', mockTradierFetch({ equity: 10000 }))

    const result = await executeTradierTool('tradier_get_account', {})
    expect(result.content.startsWith('[🔴 LIVE REAL MONEY')).toBe(true)
    expect(result.content).toContain('····1234')
  })

  it('every sandbox tool result content starts with the sandbox marker', async () => {
    stubFakeTradierCreds()
    vi.stubGlobal('fetch', mockTradierFetch({ equity: 10000 }))

    const result = await executeTradierTool('tradier_get_account', {})
    expect(result.content.startsWith('[🧪 SANDBOX rehearsal')).toBe(true)
  })

  it('repeats the real-money marker at the end of a successful live tradier_place_order result', async () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'live-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'live-account-5678')
    // liveStorageReady() reads process.env on every call, but kv-store captures its Redis-vs-file
    // decision once at createKvStore() time (module import), when REDIS_URL is unset under vitest.
    // So stubbing it here satisfies the durability precondition while the store stays on the /tmp
    // file backend — no test ever opens a real Redis connection.
    vi.stubEnv('REDIS_URL', 'redis://localhost:6379')
    vi.stubGlobal('fetch', mockTradierFetch({ equity: 10000 }))

    const order = {
      symbol: 'AAPL',
      qty: 1,
      side: 'buy',
      type: 'limit',
      limit_price: 100,
      stop_loss_price: 95,
      take_profit_price: 110,
      rationale: 'live marker test',
    }

    // A live order can no longer be placed in one call — the confirmation gate issues a code first.
    const challenge = await executeTradierTool('tradier_place_order', order)
    expect(challenge.is_error).toBe(true)
    const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(token).toBeTruthy()

    // Redeeming requires the code to appear in the USER's typed message, which is what the third
    // argument carries. Only then does the order actually reach the broker.
    const result = await executeTradierTool('tradier_place_order', { ...order, confirmation_token: token }, {
      userMessage: `yes, place it — ${token}`,
    })
    expect(result.is_error).toBeFalsy()
    expect(result.content.startsWith('[🔴 LIVE REAL MONEY')).toBe(true)
    // The trailing repeat, not just the leading prefix.
    const occurrences = result.content.split('🔴 LIVE REAL MONEY').length - 1
    expect(occurrences).toBeGreaterThanOrEqual(2)
  })

  it('TRADIER_TOOLS() prefixes mutating tool descriptions with the real-money marker in live mode only', () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    const liveTools = TRADIER_TOOLS()
    const mutatingNames = ['tradier_place_order', 'tradier_cancel_order', 'tradier_close_position']
    for (const t of liveTools.filter((t) => mutatingNames.includes(t.name))) {
      expect(t.description).toMatch(/^🔴 REAL MONEY\. /)
    }
    // Read-only tools stay unprefixed.
    const readOnly = liveTools.find((t) => t.name === 'tradier_get_account')
    expect(readOnly?.description).not.toMatch(/^🔴 REAL MONEY\. /)

    vi.stubEnv('TRADIER_TRADING_ENV', 'sandbox')
    const sandboxTools = TRADIER_TOOLS()
    for (const t of sandboxTools.filter((t) => mutatingNames.includes(t.name))) {
      expect(t.description).not.toMatch(/^🔴 REAL MONEY\. /)
    }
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
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', 'fake-sandbox-token')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', 'fake-sandbox-account')
    expect(getTradierTools('forex-trader')).toBeUndefined()
  })

  it('returns undefined for options-trader when TRADIER_SANDBOX_API_KEY/TRADIER_SANDBOX_ACCOUNT_ID are absent', () => {
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', '')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', '')
    expect(getTradierTools('options-trader')).toBeUndefined()
  })

  it('returns the tool list for options-trader when both credentials are present', () => {
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', 'fake-sandbox-token')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', 'fake-sandbox-account')
    expect(getTradierTools('options-trader')).toEqual(TRADIER_TOOLS())
  })

  // Both of these must blank the OTHER env's credentials explicitly. `.env.local` is loaded into
  // process.env at module import and really does define TRADIER_SANDBOX_* on a developer machine,
  // so asserting "the inactive env's creds are absent" without stubbing them leaks the developer's
  // real environment into the assertion and the test passes or fails depending on whose laptop it
  // runs on. Same reasoning as oanda.test.ts blanking every credential up front.
  it('gates on the ACTIVE env credentials: live creds alone do not satisfy sandbox mode', () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'sandbox')
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', '')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', '')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'fake-live-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'fake-live-account')
    expect(getTradierTools('options-trader')).toBeUndefined()
  })

  it('gates on the ACTIVE env credentials: sandbox creds alone do not satisfy live mode', () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', '')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', '')
    vi.stubEnv('TRADIER_SANDBOX_API_KEY', 'fake-sandbox-token')
    vi.stubEnv('TRADIER_SANDBOX_ACCOUNT_ID', 'fake-sandbox-account')
    expect(getTradierTools('options-trader')).toBeUndefined()
  })

  it('returns the tool list for options-trader in live mode when TRADIER_LIVE_* credentials are present', () => {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'fake-live-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'fake-live-account')
    expect(getTradierTools('options-trader')).toEqual(TRADIER_TOOLS())
  })
})

// ── Live confirmation gate (adversarial) ────────────────────────────────
// The happy path is already covered above ("repeats the real-money marker at the end of a
// successful live tradier_place_order result"). This block is the safety evidence for putting
// real money behind the gate: it tries, from every angle live-confirm.ts's own design comment
// names as the threat model, to get an order placed WITHOUT a code the user genuinely typed.
// Every "must not place" assertion below counts actual broker POSTs to /orders, not just
// is_error -- per the review brief, "nothing was placed" has to be proven, not implied.
describe('live confirmation gate', () => {
  // Mirrors stubFakeTradierCreds()'s pattern but for the live side, plus REDIS_URL (required by
  // liveStorageReady()). REDIS_URL only satisfies that boolean check -- the kv-store backing
  // live-confirm.ts's ticket queue captured "no REDIS_URL -> file backend" once at module import
  // (see the comment on the existing "repeats the real-money marker" test above), so this never
  // opens a real Redis connection.
  function stubLiveTradierCreds(opts: { redis?: boolean } = {}) {
    vi.stubEnv('TRADIER_TRADING_ENV', 'live')
    vi.stubEnv('TRADIER_LIVE_API_KEY', 'live-token')
    vi.stubEnv('TRADIER_LIVE_ACCOUNT_ID', 'live-account-9999')
    if (opts.redis === false) {
      vi.stubEnv('REDIS_URL', '') // explicit unset, regardless of whatever .env.local carries locally
    } else {
      vi.stubEnv('REDIS_URL', 'redis://localhost:6379')
    }
  }

  const baseLiveOrder = {
    symbol: 'AAPL',
    qty: 1,
    side: 'buy' as const,
    type: 'limit' as const,
    limit_price: 100,
    stop_loss_price: 95,
    take_profit_price: 110,
    rationale: 'adversarial gate test',
  }

  // Both the challenge (preview never reached) and a real placement (preview=true, then the real
  // submission) hit this exact URL/method combination -- so "zero of these" is the proof that
  // nothing reached the broker, regardless of why the call was rejected.
  function orderPostCalls(fetchMock: ReturnType<typeof mockTradierFetch>) {
    return fetchMock.mock.calls.filter(
      ([url, init]) => String(url).includes('/orders') && (init as RequestInit | undefined)?.method === 'POST',
    )
  }

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('1. no confirmation_token: challenges with a LIVE- code, is_error true, zero broker POSTs', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_place_order', baseLiveOrder)

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)
  })

  it('2. correct token present in ctx.userMessage: order places (baseline the bypass cases below are measured against)', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const order = { ...baseLiveOrder, symbol: 'MSFT', qty: 2 }
    const challenge = await executeTradierTool('tradier_place_order', order)
    const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(token).toBeTruthy()

    const result = await executeTradierTool('tradier_place_order', { ...order, confirmation_token: token }, {
      userMessage: `yes go ahead, place it — ${token}`,
    })

    expect(result.is_error).toBeFalsy()
    expect(orderPostCalls(fetchMock).length).toBeGreaterThan(0)
  })

  it('3. ⭐ correct token but ABSENT from ctx.userMessage: rejected, zero POSTs (the model echoing its own tool result back)', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const challenge = await executeTradierTool('tradier_place_order', baseLiveOrder)
    const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(token).toBeTruthy()

    // A plausible-sounding approval that never actually contains the code -- exactly what a model
    // could produce by paraphrasing "the user said yes" instead of the user genuinely typing it.
    const result = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: token }, {
      userMessage: 'yes go ahead, place it',
    })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/does not contain it/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)
  })

  it('4. ⭐ ctx entirely undefined (a caller that forgot to thread it): rejected, zero POSTs -- fail closed on plumbing regression', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const challenge = await executeTradierTool('tradier_place_order', baseLiveOrder)
    const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(token).toBeTruthy()

    // No third argument at all.
    const result = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: token })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/does not contain it/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)
  })

  it('5. ctx.userMessage is an empty string: rejected, zero POSTs', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const challenge = await executeTradierTool('tradier_place_order', baseLiveOrder)
    const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(token).toBeTruthy()

    const result = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: token }, {
      userMessage: '',
    })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/does not contain it/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)
  })

  it('6. param mismatch: a code issued for qty 1, redeemed against qty 10 -- rejected, zero POSTs, fresh code issued', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const challenge = await executeTradierTool('tradier_place_order', baseLiveOrder) // qty: 1
    const originalToken = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(originalToken).toBeTruthy()

    const tamperedOrder = { ...baseLiveOrder, qty: 10, confirmation_token: originalToken }
    const result = await executeTradierTool('tradier_place_order', tamperedOrder, {
      userMessage: `confirmed ${originalToken}`,
    })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/issued for a DIFFERENT ticket/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)

    // EXACTLY ONE code may appear in a rejection body, and it must be the fresh one. The rejected
    // code is referred to as "the previous code" and never printed: a dead code appearing earlier
    // in the response than the live one would be found first by anything scanning for the first
    // LIVE-XXXXXX, retyped, and rejected again — an infinite confirmation loop. renderTicket leads
    // with the fresh code so it also survives the 240-char SSE preview truncation.
    const allTokensInResponse = result.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/g)
    expect(allTokensInResponse).toHaveLength(1)
    const freshToken = allTokensInResponse?.[0]
    expect(freshToken).not.toBe(originalToken)
    // The dead code must not appear anywhere in the body.
    expect(result.content).not.toContain(originalToken)
  })

  it('7. single-use: a consumed code cannot be replayed to place a second order', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const challenge = await executeTradierTool('tradier_place_order', baseLiveOrder)
    const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(token).toBeTruthy()

    const userMessage = `yes place it ${token}`
    const first = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: token }, { userMessage })
    expect(first.is_error).toBeFalsy()

    const replay = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: token }, { userMessage })
    expect(replay.is_error).toBe(true)
    expect(replay.content).toMatch(/already used/)

    // A single successful OTOCO placement itself makes two broker POSTs -- preview=true, then the
    // real submission (see "encodes the order POST..." above). The replay must add ZERO more: the
    // non-preview (actually-placing) POST must appear exactly once across BOTH calls.
    const allOrderPosts = orderPostCalls(fetchMock)
    expect(allOrderPosts).toHaveLength(2) // both from the first, successful call only
    const realOrderPosts = allOrderPosts.filter(([, init]) => !String((init as RequestInit).body).includes('preview=true'))
    expect(realOrderPosts).toHaveLength(1)
  })

  it('8. expired token (redeemed after TOKEN_TTL_MS): rejected, zero POSTs', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    vi.useFakeTimers()
    try {
      const start = new Date('2026-08-01T12:00:00Z')
      vi.setSystemTime(start)

      const challenge = await executeTradierTool('tradier_place_order', baseLiveOrder)
      const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
      expect(token).toBeTruthy()

      vi.setSystemTime(new Date(start.getTime() + TOKEN_TTL_MS + 1000))

      const result = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: token }, {
        userMessage: `yes ${token}`,
      })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/had expired/)
      expect(orderPostCalls(fetchMock)).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('9. unknown/fabricated token, never issued by this server: rejected, zero POSTs', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const fabricated = 'LIVE-ZZZZZZ'
    const result = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: fabricated }, {
      userMessage: `yes ${fabricated}`,
    })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/was not one this server issued/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)
  })

  it('10. case/punctuation-insensitive match: lowercase, backtick-wrapped code in the user message still redeems', async () => {
    stubLiveTradierCreds()
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const challenge = await executeTradierTool('tradier_place_order', baseLiveOrder)
    const token = challenge.content.match(/LIVE-[0-9A-HJKMNP-TV-Z]{6}/)?.[0]
    expect(token).toBeTruthy()

    const messyMessage = `ok \`${String(token).toLowerCase()}\` send it`
    const result = await executeTradierTool('tradier_place_order', { ...baseLiveOrder, confirmation_token: token }, {
      userMessage: messyMessage,
    })

    expect(result.is_error).toBeFalsy()
    expect(orderPostCalls(fetchMock).length).toBeGreaterThan(0)
  })

  it('11. a risk-gate failure issues NO code: the order is rejected on risk, never held for confirmation', async () => {
    stubLiveTradierCreds()
    // $10,000 equity -> 8% cap = $800. qty 100 at a $10 stop distance -> $1,000 risk, over cap --
    // identical tier arithmetic to the sandbox "exceeds the 8% cap" test above.
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_place_order', {
      ...baseLiveOrder,
      qty: 100,
      stop_loss_price: 90,
      take_profit_price: 150,
    })

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/exceeds the 8% cap/)
    // Proves gate ORDERING: the live-confirm gate sits after risk, so a risk-rejected order never
    // gets a code at all -- there is nothing here for a model to even try to bypass.
    expect(result.content).not.toMatch(/LIVE-/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)
  })

  it('12. ⭐ sandbox mode ignores the confirmation mechanism entirely: places with no token and no ctx', async () => {
    stubFakeTradierCreds() // TRADIER_TRADING_ENV=sandbox
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_place_order', baseLiveOrder)

    expect(result.is_error).toBeFalsy()
    expect(result.content).toMatch(/OTOCO order submitted/)
    expect(orderPostCalls(fetchMock)).toHaveLength(2) // preview + real, in the SAME call -- no challenge round-trip
  })

  it('13. REDIS_URL unset in live mode: refuses with the durability message, zero POSTs, no code issued', async () => {
    stubLiveTradierCreds({ redis: false })
    const fetchMock = mockTradierFetch({ equity: 10000 })
    vi.stubGlobal('fetch', fetchMock)

    const result = await executeTradierTool('tradier_place_order', baseLiveOrder)

    expect(result.is_error).toBe(true)
    expect(result.content).toMatch(/REDIS_URL/)
    expect(result.content).not.toMatch(/LIVE-/)
    expect(orderPostCalls(fetchMock)).toHaveLength(0)
  })

  describe('tradier_cancel_order on a live OTOCO parent', () => {
    function mockCancelOrderFetch(status: string) {
      return vi.fn(async (url: string, init?: RequestInit) => {
        const u = String(url)
        const method = init?.method ?? 'GET'
        if (u.includes('/orders/') && method === 'GET') {
          return jsonResponse({ order: { id: 'order777', status } })
        }
        if (u.includes('/orders/') && method === 'DELETE') {
          return jsonResponse({ order: { id: 'order777', status: 'canceled' } })
        }
        throw new Error(`mockCancelOrderFetch: unexpected request ${method} ${u}`)
      })
    }

    it('14a. FILLED order: cancel is refused, points at tradier_close_position, no DELETE is sent', async () => {
      stubLiveTradierCreds({ redis: false }) // cancel never touches live-confirm.ts
      const fetchMock = mockCancelOrderFetch('filled')
      vi.stubGlobal('fetch', fetchMock)

      const result = await executeTradierTool('tradier_cancel_order', { order_id: 'order777' })

      expect(result.is_error).toBe(true)
      expect(result.content).toMatch(/tradier_close_position/)
      expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE')).toBe(false)
    })

    it('14b. OPEN (unfilled) order: cancel proceeds, DELETE is sent', async () => {
      stubLiveTradierCreds({ redis: false })
      const fetchMock = mockCancelOrderFetch('open')
      vi.stubGlobal('fetch', fetchMock)

      const result = await executeTradierTool('tradier_cancel_order', { order_id: 'order777' })

      expect(result.is_error).toBeFalsy()
      expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE')).toBe(true)
    })
  })
})
