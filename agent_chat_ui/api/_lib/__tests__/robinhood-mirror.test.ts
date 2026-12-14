import { describe, expect, it, vi } from 'vitest'
import type { KvStore } from '../kv-store.js'
import { createRobinhoodReadClient, READ_ONLY_TOOLS } from '../robinhood-read-client.js'
import {
  buildOccSymbol,
  parseOptionOrderFill,
  runMirrorPoll,
  executeMirrorTool,
  isOptionsMarketWindow,
  suggestedToolFor,
  publicSummary,
  type MirrorSignal,
} from '../robinhood-mirror.js'

function memStore<T>(initial: T): KvStore<T> & { value: T } {
  const s = {
    value: initial,
    async load() {
      return structuredClone(s.value)
    },
    async save(v: T) {
      s.value = structuredClone(v)
    },
  }
  return s
}

function mcpResponse(payload: unknown): Response {
  const body = `event: message\ndata: ${JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
  })}\n\n`
  return new Response(body, { status: 200 })
}

describe('robinhood-read-client: the partner account can only be read', () => {
  it('only allows read tools, and refuses every order/cancel tool before any network call', async () => {
    const fetchImpl = vi.fn()
    const client = createRobinhoodReadClient({
      label: 't',
      refreshTokenEnvVar: 'TEST_RH_TOKEN_UNUSED',
      storeKeyPrefix: 'test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      tokenStore: memStore(null),
      refreshTokenStore: memStore(null),
      durableStorageReady: () => true,
    })
    for (const tool of ['place_option_order', 'place_equity_order', 'cancel_option_order', 'exercise_option', 'review_option_order']) {
      await expect(client.call(tool, {})).rejects.toThrow(/not a read-only tool/)
    }
    expect(fetchImpl).not.toHaveBeenCalled()
    for (const t of READ_ONLY_TOOLS) expect(t.startsWith('get_')).toBe(true)
  })

  it('refuses to refresh without durable storage (a rotated token would be lost)', async () => {
    process.env.TEST_RH_TOKEN_A = 'boot'
    const fetchImpl = vi.fn()
    const client = createRobinhoodReadClient({
      label: 't',
      refreshTokenEnvVar: 'TEST_RH_TOKEN_A',
      storeKeyPrefix: 'test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      tokenStore: memStore(null),
      refreshTokenStore: memStore(null),
      durableStorageReady: () => false,
    })
    await expect(client.call('get_accounts', {})).rejects.toThrow(/REDIS_URL/)
    expect(fetchImpl).not.toHaveBeenCalled()
    delete process.env.TEST_RH_TOKEN_A
  })

  it('persists a rotated refresh token before using the new access token, then parses SSE', async () => {
    process.env.TEST_RH_TOKEN_B = 'boot-token'
    const refreshStore = memStore<{ refreshToken: string } | null>(null)
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('oauth2/token')) {
        expect(String(init.body)).toContain('refresh_token=boot-token')
        return new Response(JSON.stringify({ access_token: 'acc-1', refresh_token: 'rotated-1', expires_in: 600 }), { status: 200 })
      }
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer acc-1')
      expect(refreshStore.value?.refreshToken).toBe('rotated-1')
      return mcpResponse({ data: { accounts: [{ account_number: '5551234' }] } })
    })
    const client = createRobinhoodReadClient({
      label: 't',
      refreshTokenEnvVar: 'TEST_RH_TOKEN_B',
      storeKeyPrefix: 'test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      tokenStore: memStore(null),
      refreshTokenStore: refreshStore,
      durableStorageReady: () => true,
    })
    const out = await client.call('get_accounts', {})
    expect(out).toEqual({ data: { accounts: [{ account_number: '5551234' }] } })
    delete process.env.TEST_RH_TOKEN_B
  })
})

const SINGLE_FILL = {
  id: 'abcdef12-0000-4000-8000-000000000001',
  chain_symbol: 'SPY',
  state: 'filled',
  direction: 'debit',
  type: 'limit',
  quantity: '2.00000',
  processed_quantity: '2.00000',
  processed_premium: '690.00',
  price: '3.50',
  last_transaction_at: '2026-12-14T15:00:00Z',
  legs: [
    { option_id: 'opt-1', side: 'buy', position_effect: 'open', ratio_quantity: 1, expiration_date: '2026-12-19', strike_price: '600.0000', option_type: 'call' },
  ],
}

describe('parseOptionOrderFill', () => {
  it('builds OCC symbols the way robinhood.ts parses them', () => {
    expect(buildOccSymbol('SPY', '2026-12-19', 'call', 600)).toBe('SPY261219C00600000')
    expect(buildOccSymbol('AAPL', '2027-01-15', 'put', 152.5)).toBe('AAPL270115P00152500')
    expect(buildOccSymbol('SPY', 'bad', 'call', 600)).toBeUndefined()
  })

  it('reads a filled single-leg buy-to-open, pricing from processed_premium', () => {
    const fill = parseOptionOrderFill(SINGLE_FILL, '5551234')!
    expect(fill.filledQuantity).toBe(2)
    expect(fill.pricePerShare).toBe(3.45)
    expect(fill.priceSource).toBe('processed_premium')
    expect(fill.action).toBe('open')
    expect(fill.legs[0].occSymbol).toBe('SPY261219C00600000')
    expect(fill.accountLast4).toBe('1234')
    expect(suggestedToolFor(fill)).toBe('robinhood_place_order')
  })

  it('ignores orders that have not filled', () => {
    expect(parseOptionOrderFill({ ...SINGLE_FILL, state: 'queued' }, '1')).toBeUndefined()
    expect(parseOptionOrderFill({ ...SINGLE_FILL, state: 'cancelled', processed_quantity: '0' }, '1')).toBeUndefined()
  })

  it('counts a partly-filled-then-cancelled order by what actually filled', () => {
    const fill = parseOptionOrderFill({ ...SINGLE_FILL, state: 'cancelled', processed_quantity: '1', processed_premium: '345' }, '1')!
    expect(fill.filledQuantity).toBe(1)
    expect(fill.pricePerShare).toBe(3.45)
  })

  it('degrades to manual, not a guess, when leg contract fields are missing', () => {
    const fill = parseOptionOrderFill({ ...SINGLE_FILL, legs: [{ option_id: 'opt-1', side: 'buy', position_effect: 'open' }] }, '1')!
    expect(fill.legs[0].occSymbol).toBeUndefined()
    expect(suggestedToolFor(fill)).toBe('manual')
  })

  it('routes a two-leg open to the spread tool and a single close to close_position', () => {
    const spread = parseOptionOrderFill(
      {
        ...SINGLE_FILL,
        legs: [
          SINGLE_FILL.legs[0],
          { ...SINGLE_FILL.legs[0], option_id: 'opt-2', side: 'sell', strike_price: '610.0000' },
        ],
      },
      '1',
    )!
    expect(suggestedToolFor(spread)).toBe('robinhood_place_spread_order')
    const close = parseOptionOrderFill({ ...SINGLE_FILL, legs: [{ ...SINGLE_FILL.legs[0], side: 'sell', position_effect: 'close' }] }, '1')!
    expect(close.action).toBe('close')
    expect(suggestedToolFor(close)).toBe('robinhood_close_position')
  })
})

describe('runMirrorPoll', () => {
  function setup(orders: Record<string, unknown>[]) {
    const state = memStore<{ initializedAt?: string; seen: Record<string, string> }>({ seen: {} })
    const journal = memStore<MirrorSignal[]>([])
    const sendEmail = vi.fn(async () => ({ sent: true }))
    const client = {
      configured: () => true,
      call: vi.fn(async (tool: string) =>
        tool === 'get_accounts' ? { data: { accounts: [{ account_number: '5551234' }] } } : { data: { orders } },
      ),
    }
    return { state, journal, sendEmail, client }
  }

  it('first run baselines existing history without emailing it', async () => {
    const t = setup([SINGLE_FILL])
    const out = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now: () => new Date('2026-12-14T15:01:00Z'), sourceLabel: 'Julio' })
    expect(out.baselined).toBe(1)
    expect(out.newFills).toHaveLength(0)
    expect(t.sendEmail).not.toHaveBeenCalled()
  })

  it('alerts a new fill exactly once, fresh within the stale window', async () => {
    const t = setup([])
    const now = () => new Date('2026-12-14T15:02:00Z')
    await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    t.client.call.mockImplementation(async (tool: string) =>
      tool === 'get_accounts' ? { data: { accounts: [{ account_number: '5551234' }] } } : { data: { orders: [SINGLE_FILL] } },
    )
    const first = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    expect(first.newFills).toHaveLength(1)
    expect(first.newFills[0].stale).toBe(false)
    expect(first.newFills[0].ageMinutes).toBe(2)
    expect(t.sendEmail).toHaveBeenCalledTimes(1)
    const email = (t.sendEmail.mock.calls[0] as unknown as [{ subject: string; text: string }])[0]
    expect(email.subject).toContain('Julio opened')
    expect(email.text).toContain('did NOT place any order')
    expect(t.journal.value).toHaveLength(1)

    const second = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    expect(second.newFills).toHaveLength(0)
    expect(t.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('marks an old fill stale, and a failed email never causes a repeat alert', async () => {
    const t = setup([])
    const now = () => new Date('2026-12-14T16:00:00Z')
    await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    t.sendEmail.mockResolvedValue({ sent: false, reason: 'down' } as never)
    t.client.call.mockImplementation(async (tool: string) =>
      tool === 'get_accounts' ? { data: { accounts: [{ account_number: '5551234' }] } } : { data: { orders: [SINGLE_FILL] } },
    )
    const out = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    expect(out.newFills[0].stale).toBe(true)
    expect(out.newFills[0].email).toEqual({ sent: false, reason: 'down' })
    const again = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    expect(again.newFills).toHaveLength(0)
  })

  it('never calls anything but read tools on the source account', async () => {
    const t = setup([SINGLE_FILL])
    await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now: () => new Date('2026-12-14T15:01:00Z'), sourceLabel: 'Julio' })
    expect(t.client.call).toHaveBeenCalled()
    for (const [tool] of t.client.call.mock.calls as unknown as [string][]) expect(READ_ONLY_TOOLS.has(tool)).toBe(true)
  })
})

describe('runMirrorPoll: crash safety and concurrency (review fixes, 2026-12-14)', () => {
  const ACCOUNTS = { data: { accounts: [{ account_number: '5551234' }] } }
  const now = () => new Date('2026-12-14T15:02:00Z')
  function setupWith(orders: Record<string, unknown>[]) {
    const state = memStore<{ initializedAt?: string; seen: Record<string, string> }>({ initializedAt: '2026-12-14T14:00:00Z', seen: {} })
    const journal = memStore<MirrorSignal[]>([])
    const sendEmail = vi.fn(async () => ({ sent: true }))
    const client = { configured: () => true, call: vi.fn(async (tool: string) => (tool === 'get_accounts' ? ACCOUNTS : { data: { orders } })) }
    return { state, journal, sendEmail, client }
  }

  it('a run that dies after journaling still gets its alert sent by the next run, exactly once', async () => {
    const t = setupWith([SINGLE_FILL])
    // Simulate the function being killed right after the journal write: marking seen throws.
    const dyingState = { ...t.state, save: vi.fn(async () => { throw new Error('killed') }) }
    await expect(runMirrorPoll({ ...t, stateStore: dyingState, journalStore: t.journal, now, sourceLabel: 'Julio' })).rejects.toThrow('killed')
    expect(t.journal.value).toHaveLength(1)
    expect(t.journal.value[0].email).toBeUndefined()
    expect(t.sendEmail).not.toHaveBeenCalled()

    const next = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    expect(next.newFills).toHaveLength(0) // not re-detected: the journal already has it
    expect(t.sendEmail).toHaveBeenCalledTimes(1) // but its owed alert goes out
    expect(t.journal.value).toHaveLength(1)
    expect(t.journal.value[0].email).toEqual({ sent: true })

    await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    expect(t.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('a second poll while one holds the lock touches neither Robinhood nor the stores', async () => {
    const t = setupWith([SINGLE_FILL])
    const lock = { acquire: vi.fn(async () => null) }
    const out = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio', lock })
    expect(out.skipped).toMatch(/already running/)
    expect(t.client.call).not.toHaveBeenCalled()
    expect(t.sendEmail).not.toHaveBeenCalled()
  })

  it('releases the lock even when the poll throws', async () => {
    const t = setupWith([])
    t.client.call.mockRejectedValue(new Error('robinhood down'))
    const release = vi.fn(async () => {})
    const lock = { acquire: vi.fn(async () => release) }
    await expect(runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio', lock })).rejects.toThrow('down')
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('routes a multi-leg close to the spread-close tool, not manual', () => {
    const closeLeg = { ...SINGLE_FILL.legs[0], side: 'sell', position_effect: 'close' }
    const spreadClose = parseOptionOrderFill(
      { ...SINGLE_FILL, legs: [closeLeg, { ...closeLeg, option_id: 'opt-2', side: 'buy', strike_price: '610.0000' }] },
      '1',
    )!
    expect(suggestedToolFor(spreadClose)).toBe('robinhood_close_spread_order')
  })

  it('HTTP summaries carry counts only, no contract, price, or account digits', async () => {
    const t = setupWith([SINGLE_FILL])
    const out = await runMirrorPoll({ ...t, stateStore: t.state, journalStore: t.journal, now, sourceLabel: 'Julio' })
    const body = JSON.stringify(publicSummary(out))
    expect(JSON.parse(body).newFills).toBe(1)
    expect(body).not.toMatch(/1234|SPY|opt-|price|strike/i)
  })
})

describe('robinhood-read-client: a fresh partner login replaces a stale stored token', () => {
  it('uses the stored rotated token while the env var is unchanged, and the env var once it changes', async () => {
    const sent: string[] = []
    let n = 0
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('oauth2/token')) {
        sent.push(new URLSearchParams(String(init.body)).get('refresh_token')!)
        n++
        return new Response(JSON.stringify({ access_token: `acc-${n}`, refresh_token: `rot-${n}`, expires_in: 0 }), { status: 200 })
      }
      return mcpResponse({ data: { accounts: [] } })
    })
    const refreshStore = memStore<{ refreshToken: string; bootstrap?: string } | null>(null)
    const client = createRobinhoodReadClient({
      label: 't',
      refreshTokenEnvVar: 'TEST_RH_TOKEN_C',
      storeKeyPrefix: 'test',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      tokenStore: memStore(null),
      refreshTokenStore: refreshStore,
      durableStorageReady: () => true,
    })
    process.env.TEST_RH_TOKEN_C = 'login-1'
    await client.call('get_accounts', {})
    await client.call('get_accounts', {}) // expires_in 0 forces another refresh
    process.env.TEST_RH_TOKEN_C = 'login-2' // partner redid the browser login
    await client.call('get_accounts', {})
    expect(sent).toEqual(['login-1', 'rot-1', 'login-2'])
    expect(refreshStore.value).toEqual({ refreshToken: 'rot-3', bootstrap: 'login-2' })
    delete process.env.TEST_RH_TOKEN_C
  })
})

describe('mirror_get_source_fills', () => {
  it('returns the fill by id with sizing/stop reminders, and errors on an unknown id', async () => {
    const fill = parseOptionOrderFill(SINGLE_FILL, '5551234')!
    const journal = memStore<MirrorSignal[]>([
      { id: 'mir_abcdef12', detectedAt: '2026-12-14T15:01:00Z', fill, ageMinutes: 1, stale: false, suggestedTool: 'robinhood_place_order', rawOrder: SINGLE_FILL },
    ])
    const ok = await executeMirrorTool('mirror_get_source_fills', { id: 'mir_abcdef12' }, journal, () => new Date('2026-12-14T15:10:00Z'))
    expect(ok.is_error).toBeUndefined()
    expect(ok.content).toContain('SPY261219C00600000')
    expect(ok.content).toContain('10 min ago')
    expect(ok.content).toContain('set a stop')
    const missing = await executeMirrorTool('mirror_get_source_fills', { id: 'mir_nope' }, journal)
    expect(missing.is_error).toBe(true)
  })
})

describe('market-hours guard', () => {
  it('is open Mon-Fri 9:25-16:20 ET only, across the DST change', () => {
    expect(isOptionsMarketWindow(new Date('2026-12-14T14:25:00Z'))).toBe(true) // Mon 9:25 EST
    expect(isOptionsMarketWindow(new Date('2026-12-14T14:24:00Z'))).toBe(false) // Mon 9:24 EST
    expect(isOptionsMarketWindow(new Date('2026-12-14T21:20:00Z'))).toBe(true) // Mon 16:20 EST
    expect(isOptionsMarketWindow(new Date('2026-12-14T21:21:00Z'))).toBe(false)
    expect(isOptionsMarketWindow(new Date('2026-07-14T13:30:00Z'))).toBe(true) // Tue 9:30 EDT
    expect(isOptionsMarketWindow(new Date('2026-12-12T16:00:00Z'))).toBe(false) // Saturday
  })

  it('returns before touching Robinhood off-hours, unless told to ignore the guard', async () => {
    const call = vi.fn(async () => ({ data: { accounts: [], orders: [] } }))
    const base = {
      client: { configured: () => true, call },
      stateStore: memStore<{ initializedAt?: string; seen: Record<string, string> }>({ seen: {} }),
      journalStore: memStore<MirrorSignal[]>([]),
      sendEmail: vi.fn(async () => ({ sent: true })),
      now: () => new Date('2026-12-15T02:00:00Z'), // Mon 21:00 ET
      sourceLabel: 'Julio',
    }
    const off = await runMirrorPoll(base)
    expect(off.skipped).toMatch(/outside/)
    expect(call).not.toHaveBeenCalled()
    await runMirrorPoll({ ...base, ignoreMarketHours: true })
    expect(call).toHaveBeenCalled()
  })
})
