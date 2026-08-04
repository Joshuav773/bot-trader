import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { resolve } from 'path'
import type { OrderParams } from '../live-confirm.js'

// Same file-fallback pattern as recommendations.test.ts / evaluation.test.ts: force REDIS_URL off
// so the store falls back to /tmp, reset modules between tests so each gets a fresh in-memory
// module state, and delete the backing file before/after so tests don't bleed into each other.
const FILE_PATH = resolve(tmpdir(), 'bot-trader-live-confirm.json')

function baseParams(overrides: Partial<OrderParams> = {}): OrderParams {
  return {
    account: 'acct_123',
    symbol: 'AAPL',
    qty: 10,
    side: 'buy',
    type: 'market',
    stop_loss_price: 190,
    take_profit_price: 210,
    ...overrides,
  }
}

describe('live-confirm (file-fallback store, no REDIS_URL)', () => {
  let liveConfirm: typeof import('../live-confirm.js')

  beforeEach(async () => {
    vi.stubEnv('REDIS_URL', '')
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
    vi.resetModules()
    liveConfirm = await import('../live-confirm.js')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    if (existsSync(FILE_PATH)) rmSync(FILE_PATH)
  })

  describe('hashOrderParams', () => {
    it('is stable across differently-ordered key construction', () => {
      const a = { ...baseParams() }
      // Construct b with keys assembled in a different order -- since both are plain JS objects
      // this doesn't actually change property enumeration order in a way JSON.stringify(raw)
      // would preserve differently anyway, but hashOrderParams re-sorts explicitly regardless.
      const b: OrderParams = {
        take_profit_price: 210,
        stop_loss_price: 190,
        type: 'market',
        side: 'buy',
        qty: 10,
        symbol: 'AAPL',
        account: 'acct_123',
      }
      expect(liveConfirm.hashOrderParams(a)).toBe(liveConfirm.hashOrderParams(b))
    })

    it('changes when qty changes', () => {
      const h1 = liveConfirm.hashOrderParams(baseParams({ qty: 10 }))
      const h2 = liveConfirm.hashOrderParams(baseParams({ qty: 11 }))
      expect(h1).not.toBe(h2)
    })

    it('changes when price changes', () => {
      const h1 = liveConfirm.hashOrderParams(baseParams({ stop_loss_price: 190 }))
      const h2 = liveConfirm.hashOrderParams(baseParams({ stop_loss_price: 191 }))
      expect(h1).not.toBe(h2)
    })

    it('changes when symbol changes', () => {
      const h1 = liveConfirm.hashOrderParams(baseParams({ symbol: 'AAPL' }))
      const h2 = liveConfirm.hashOrderParams(baseParams({ symbol: 'MSFT' }))
      expect(h1).not.toBe(h2)
    })

    it('changes when side changes', () => {
      const h1 = liveConfirm.hashOrderParams(baseParams({ side: 'buy' }))
      const h2 = liveConfirm.hashOrderParams(baseParams({ side: 'sell' }))
      expect(h1).not.toBe(h2)
    })

    it('ignores a rationale-like extra field (not part of OrderParams at all)', () => {
      const p = baseParams()
      const h1 = liveConfirm.hashOrderParams(p)
      // Simulate a caller that accidentally attached free text -- hashOrderParams only reads the
      // known OrderParams keys via canonicalOrderParams, so this must not affect the hash.
      const withExtra = { ...p, rationale: 'strong momentum breakout, high conviction' } as OrderParams & {
        rationale: string
      }
      const h2 = liveConfirm.hashOrderParams(withExtra)
      expect(h1).toBe(h2)
    })

    it('hashes undefined limit_price consistently', () => {
      const h1 = liveConfirm.hashOrderParams(baseParams({ type: 'market', limit_price: undefined }))
      const h2 = liveConfirm.hashOrderParams(baseParams({ type: 'market', limit_price: undefined }))
      expect(h1).toBe(h2)
    })

    it('does not collide an undefined limit_price (market order) with any priced limit order', () => {
      const marketHash = liveConfirm.hashOrderParams(baseParams({ type: 'market', limit_price: undefined }))
      const limitHashes = [0, 1, 100, 200.5, -5].map((price) =>
        liveConfirm.hashOrderParams(baseParams({ type: 'limit', limit_price: price })),
      )
      for (const h of limitHashes) {
        expect(h).not.toBe(marketHash)
      }
      // and distinct limit prices don't collide with each other
      expect(new Set(limitHashes).size).toBe(limitHashes.length)
    })
  })

  describe('generateToken', () => {
    it('matches the required format and never contains I/L/O/U', () => {
      const re = /^LIVE-[0-9A-HJKMNP-TV-Z]{6}$/
      const tokens = Array.from({ length: 1000 }, () => liveConfirm.generateToken())
      for (const t of tokens) {
        expect(t).toMatch(re)
        // Check only the 6-char suffix -- the literal 'LIVE-' prefix itself contains 'L' and 'I'.
        expect(t.slice(5)).not.toMatch(/[ILOU]/)
      }
    })
  })

  describe('tokenPresentInUserMessage', () => {
    it('matches case- and punctuation-insensitively', () => {
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', 'yes, `live-7f3k9q` go')).toBe(true)
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', 'live 7f3k9q')).toBe(true)
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', 'LIVE7F3K9Q')).toBe(true)
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', 'confirm: LIVE-7F3K9Q please')).toBe(true)
    })

    it('returns false when the token is absent', () => {
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', 'no code here')).toBe(false)
    })

    it('fails closed on undefined, null, or empty message', () => {
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', undefined)).toBe(false)
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', null as unknown as undefined)).toBe(false)
      expect(liveConfirm.tokenPresentInUserMessage('LIVE-7F3K9Q', '')).toBe(false)
    })
  })

  describe('renderTicket', () => {
    it('puts the code first and includes the real-money banner', () => {
      const text = liveConfirm.renderTicket({
        token: 'LIVE-7F3K9Q',
        account: 'acct_123',
        symbol: 'AAPL',
        side: 'buy',
        type: 'market',
        qty: 10,
        entryPriceEstimate: 200,
        stopLossPrice: 190,
        takeProfitPrice: 210,
        dollarRisk: 100,
        riskPctOfEquity: 1.5,
        riskTierCapPct: 2,
        estimatedCost: 2000,
      })
      expect(text.startsWith('LIVE-7F3K9Q')).toBe(true)
      expect(text).toContain('REAL MONEY')
      expect(text).toContain('NOT PLACED')
      expect(text).toContain('acct_123')
      expect(text).toContain('AAPL')
      expect(text).toContain('190')
      expect(text).toContain('210')
      expect(text).toContain('100')
      expect(text).toContain('CANNOT satisfy this confirmation')
    })

    it('is a pure function -- identical args produce identical output', () => {
      const args = {
        token: 'LIVE-ABCDEF',
        account: 'acct_9',
        symbol: 'MSFT',
        side: 'sell',
        type: 'limit',
        qty: 5,
        limitPrice: 300,
        stopLossPrice: 310,
        takeProfitPrice: 280,
        dollarRisk: 50,
        riskPctOfEquity: 0.5,
        riskTierCapPct: 2,
      }
      expect(liveConfirm.renderTicket(args)).toBe(liveConfirm.renderTicket({ ...args }))
    })
  })

  describe('issueToken / verifyToken / consumeToken round trip', () => {
    it('issues a token that verifies successfully when params and user message match', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueToken({ params, ticketText: 'a rendered ticket' })
      expect(ticket.token).toMatch(/^LIVE-/)
      expect(ticket.consumedAt).toBeUndefined()

      const result = await liveConfirm.verifyToken({
        token: ticket.token,
        params,
        userMessage: `confirmed, ${ticket.token} go ahead`,
      })
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.ticket.token).toBe(ticket.token)
      }
    })

    it('rejects unknown tokens', async () => {
      const result = await liveConfirm.verifyToken({
        token: 'LIVE-000000',
        params: baseParams(),
        userMessage: 'LIVE-000000',
      })
      expect(result).toMatchObject({ ok: false, reason: 'unknown' })
    })

    it('rejects an expired token', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-03T12:00:00Z'))
      const params = baseParams()
      const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })

      vi.setSystemTime(new Date('2026-08-03T12:00:00Z').getTime() + liveConfirm.TOKEN_TTL_MS + 1000)

      const result = await liveConfirm.verifyToken({
        token: ticket.token,
        params,
        userMessage: ticket.token,
      })
      expect(result).toMatchObject({ ok: false, reason: 'expired' })
    })

    it('rejects a consumed token', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })
      await liveConfirm.consumeToken(ticket.token)

      const result = await liveConfirm.verifyToken({
        token: ticket.token,
        params,
        userMessage: ticket.token,
      })
      expect(result).toMatchObject({ ok: false, reason: 'consumed' })
    })

    it('rejects on param mismatch', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })

      const result = await liveConfirm.verifyToken({
        token: ticket.token,
        params: baseParams({ qty: 999 }),
        userMessage: ticket.token,
      })
      expect(result).toMatchObject({ ok: false, reason: 'param_mismatch' })
    })

    it('rejects when the token is not in the user message', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })

      const result = await liveConfirm.verifyToken({
        token: ticket.token,
        params,
        userMessage: 'yes go ahead, do it',
      })
      expect(result).toMatchObject({ ok: false, reason: 'not_in_user_message' })
    })

    it('rejects when userMessage is undefined (fail closed)', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })

      const result = await liveConfirm.verifyToken({
        token: ticket.token,
        params,
        userMessage: undefined,
      })
      expect(result).toMatchObject({ ok: false, reason: 'not_in_user_message' })
    })

    it('does not mark the ticket consumed as a side effect of verifyToken', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })

      await liveConfirm.verifyToken({ token: ticket.token, params, userMessage: ticket.token })
      // Verify again -- if verifyToken had consumed it, this second call would fail as 'consumed'.
      const second = await liveConfirm.verifyToken({ token: ticket.token, params, userMessage: ticket.token })
      expect(second.ok).toBe(true)
    })

    describe('precedence order', () => {
      it('expired beats consumed and param_mismatch when all apply', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-08-03T12:00:00Z'))
        const params = baseParams()
        const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })
        await liveConfirm.consumeToken(ticket.token)

        vi.setSystemTime(new Date('2026-08-03T12:00:00Z').getTime() + liveConfirm.TOKEN_TTL_MS + 1000)

        const result = await liveConfirm.verifyToken({
          token: ticket.token,
          params: baseParams({ qty: 999 }),
          userMessage: 'no code here',
        })
        expect(result).toMatchObject({ ok: false, reason: 'expired' })
      })

      it('consumed beats param_mismatch and not_in_user_message when both also apply', async () => {
        const params = baseParams()
        const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })
        await liveConfirm.consumeToken(ticket.token)

        const result = await liveConfirm.verifyToken({
          token: ticket.token,
          params: baseParams({ qty: 999 }),
          userMessage: 'no code here',
        })
        expect(result).toMatchObject({ ok: false, reason: 'consumed' })
      })

      it('param_mismatch beats not_in_user_message when both apply', async () => {
        const params = baseParams()
        const ticket = await liveConfirm.issueToken({ params, ticketText: 'ticket' })

        const result = await liveConfirm.verifyToken({
          token: ticket.token,
          params: baseParams({ qty: 999 }),
          userMessage: 'no code here',
        })
        expect(result).toMatchObject({ ok: false, reason: 'param_mismatch' })
      })

      it('unknown takes precedence over everything (token not found at all)', async () => {
        const result = await liveConfirm.verifyToken({
          token: 'LIVE-ZZZZZZ',
          params: baseParams({ qty: 999 }),
          userMessage: 'no code here',
        })
        expect(result).toMatchObject({ ok: false, reason: 'unknown' })
      })
    })
  })

  describe('pruning and capping', () => {
    it('drops expired tickets on the next save', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-03T12:00:00Z'))
      const expiring = await liveConfirm.issueToken({ params: baseParams(), ticketText: 'expiring' })

      vi.setSystemTime(new Date('2026-08-03T12:00:00Z').getTime() + liveConfirm.TOKEN_TTL_MS + 1000)
      // A second issueToken call triggers a save, which prunes the now-expired first ticket.
      await liveConfirm.issueToken({ params: baseParams(), ticketText: 'fresh' })

      const expiredCheck = await liveConfirm.verifyToken({
        token: expiring.token,
        params: baseParams(),
        userMessage: expiring.token,
      })
      // Pruned entirely from the store -> looks identical to a token that never existed.
      expect(expiredCheck).toMatchObject({ ok: false, reason: 'unknown' })
    })

    it('caps the store at 50 most-recent tickets', async () => {
      const tokens: string[] = []
      for (let i = 0; i < 55; i++) {
        const t = await liveConfirm.issueToken({ params: baseParams({ qty: i + 1 }), ticketText: `t${i}` })
        tokens.push(t.token)
      }

      // The oldest 5 should have been pruned off by the cap.
      const oldest = await liveConfirm.verifyToken({
        token: tokens[0],
        params: baseParams({ qty: 1 }),
        userMessage: tokens[0],
      })
      expect(oldest).toMatchObject({ ok: false, reason: 'unknown' })

      // The most recent one should still be present and verify successfully.
      const lastIndex = tokens.length - 1
      const newest = await liveConfirm.verifyToken({
        token: tokens[lastIndex],
        params: baseParams({ qty: lastIndex + 1 }),
        userMessage: tokens[lastIndex],
      })
      expect(newest.ok).toBe(true)
    })
  })

  describe('liveStorageReady', () => {
    it('is false when REDIS_URL is unset', () => {
      vi.stubEnv('REDIS_URL', '')
      expect(liveConfirm.liveStorageReady()).toBe(false)
    })

    it('is true when REDIS_URL is set', () => {
      vi.stubEnv('REDIS_URL', 'redis://localhost:6379')
      expect(liveConfirm.liveStorageReady()).toBe(true)
    })
  })
})
