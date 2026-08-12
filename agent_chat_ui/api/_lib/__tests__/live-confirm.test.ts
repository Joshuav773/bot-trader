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

  describe('normalizeConfirmWord', () => {
    it('matches "live" exactly, tolerating surrounding whitespace and case', () => {
      expect(liveConfirm.normalizeConfirmWord('live')).toBe('live')
      expect(liveConfirm.normalizeConfirmWord(' LIVE ')).toBe('live')
      expect(liveConfirm.normalizeConfirmWord('Live')).toBe('live')
    })

    it('matches "practice" exactly, tolerating surrounding whitespace and case', () => {
      expect(liveConfirm.normalizeConfirmWord('practice')).toBe('practice')
      expect(liveConfirm.normalizeConfirmWord(' Practice ')).toBe('practice')
      expect(liveConfirm.normalizeConfirmWord('PRACTICE')).toBe('practice')
    })

    it('does NOT match a message that merely mentions the word among other text', () => {
      expect(liveConfirm.normalizeConfirmWord("what's the live price on NVDA?")).toBeUndefined()
      expect(liveConfirm.normalizeConfirmWord('go live')).toBeUndefined()
      expect(liveConfirm.normalizeConfirmWord('live trading')).toBeUndefined()
      expect(liveConfirm.normalizeConfirmWord('yes, live please')).toBeUndefined()
    })

    it('fails closed on undefined, null, or empty message', () => {
      expect(liveConfirm.normalizeConfirmWord(undefined)).toBeUndefined()
      expect(liveConfirm.normalizeConfirmWord(null)).toBeUndefined()
      expect(liveConfirm.normalizeConfirmWord('')).toBeUndefined()
      expect(liveConfirm.normalizeConfirmWord('   ')).toBeUndefined()
    })
  })

  describe('renderTicket', () => {
    type RenderArgs = Parameters<typeof liveConfirm.renderTicket>[0]
    function args(overrides: Partial<RenderArgs> = {}): RenderArgs {
      return {
        word: 'live' as const,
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
        ...overrides,
      }
    }

    it('includes the real-money banner and the exact-word instruction', () => {
      const text = liveConfirm.renderTicket(args())
      expect(text).toContain('REAL MONEY')
      expect(text).toContain('NOT PLACED')
      expect(text).toContain('acct_123')
      expect(text).toContain('AAPL')
      expect(text).toContain('190')
      expect(text).toContain('210')
      expect(text).toContain('100')
      expect(text).toContain('"live"')
      expect(text).toContain('CANNOT satisfy this confirmation')
    })

    it('tells the user to reply with "practice" when the ticket word is practice', () => {
      const text = liveConfirm.renderTicket(args({ word: 'practice' }))
      expect(text).toContain('"practice"')
      expect(text).not.toContain('reply with the single word "live"')
    })

    it('is a pure function -- identical args produce identical output', () => {
      const a = args({ side: 'sell', type: 'limit', qty: 5, limitPrice: 300 })
      expect(liveConfirm.renderTicket(a)).toBe(liveConfirm.renderTicket({ ...a }))
    })
  })

  describe('issueTicket / verifyConfirmation / consumeTicket round trip', () => {
    it('issues a ticket that verifies successfully when params and the exact word match', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueTicket({ params, ticketText: 'a rendered ticket', word: 'live' })
      expect(ticket.id).toBeTruthy()
      expect(ticket.word).toBe('live')
      expect(ticket.consumedAt).toBeUndefined()

      const result = await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'live' })
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.ticket.id).toBe(ticket.id)
      }
    })

    it('refuses when no ticket has ever been issued', async () => {
      const result = await liveConfirm.verifyConfirmation({ params: baseParams(), userMessage: 'live', word: 'live' })
      expect(result).toMatchObject({ ok: false, reason: 'none_pending' })
    })

    it('rejects an expired ticket (past the 2-minute TTL)', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-03T12:00:00Z'))
      const params = baseParams()
      await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })

      vi.setSystemTime(new Date('2026-08-03T12:00:00Z').getTime() + liveConfirm.TICKET_TTL_MS + 1000)

      const result = await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'live' })
      expect(result).toMatchObject({ ok: false, reason: 'expired' })
    })

    it('rejects a consumed ticket -- single use, cannot be replayed', async () => {
      const params = baseParams()
      const ticket = await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })
      await liveConfirm.consumeTicket(ticket.id)

      const result = await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'live' })
      expect(result).toMatchObject({ ok: false, reason: 'consumed' })
    })

    it('rejects on param mismatch -- a ticket issued for qty 1 does not authorize qty 100', async () => {
      const params = baseParams({ qty: 1 })
      await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })

      const result = await liveConfirm.verifyConfirmation({
        params: baseParams({ qty: 100 }),
        userMessage: 'live',
        word: 'live',
      })
      expect(result).toMatchObject({ ok: false, reason: 'param_mismatch' })
    })

    it('LOAD-BEARING: the confirm word appearing in ticket text / model-visible content does not substitute for an exact reply in userMessage', async () => {
      const params = baseParams()
      const ticketText = liveConfirm.renderTicket({
        word: 'live',
        account: 'acct_123',
        symbol: 'AAPL',
        side: 'buy',
        type: 'market',
        qty: 10,
        entryPriceEstimate: 200,
        stopLossPrice: 190,
        takeProfitPrice: 210,
        dollarRisk: 100,
        riskPctOfEquity: 1,
        riskTierCapPct: 2,
      })
      // The word IS present in content the model can read and echo back into its own output.
      expect(ticketText).toContain('live')
      await liveConfirm.issueTicket({ params, ticketText, word: 'live' })

      // Simulate the model echoing the word back inside a longer sentence, as it might if it
      // could satisfy this itself -- it cannot, because the whole point is that ctx.userMessage
      // must be the human's own next typed message, and even if a caller bug fed model-authored
      // text into that parameter, the exact-match rule alone still refuses this shape of reply.
      const result = await liveConfirm.verifyConfirmation({
        params,
        userMessage: 'The user confirmed live, proceeding now.',
        word: 'live',
      })
      expect(result).toMatchObject({ ok: false, reason: 'wrong_word' })
    })

    it('rejects when userMessage is undefined (fail closed)', async () => {
      const params = baseParams()
      await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })

      const result = await liveConfirm.verifyConfirmation({ params, userMessage: undefined, word: 'live' })
      expect(result).toMatchObject({ ok: false, reason: 'wrong_word' })
    })

    it('a "practice" reply does not confirm a ticket issued for "live"', async () => {
      const params = baseParams()
      await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })

      const result = await liveConfirm.verifyConfirmation({ params, userMessage: 'practice', word: 'live' })
      expect(result).toMatchObject({ ok: false, reason: 'wrong_word' })
    })

    it('a "live" reply does not confirm a ticket issued for "practice" (vice versa)', async () => {
      const params = baseParams()
      await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'practice' })

      const result = await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'practice' })
      expect(result).toMatchObject({ ok: false, reason: 'wrong_word' })
    })

    it('refuses if the caller declares a word that does not match the sole pending ticket\'s own word, even if the user typed that declared word', async () => {
      // Defense in depth: the pending ticket was issued for 'practice', but a (buggy) caller
      // invokes verifyConfirmation declaring word: 'live' and the user happens to have typed
      // "live". The ticket itself only answers to "practice" -- refuse.
      const params = baseParams()
      await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'practice' })

      const result = await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'live' })
      expect(result).toMatchObject({ ok: false, reason: 'wrong_word' })
    })

    it('does not mark the ticket consumed as a side effect of verifyConfirmation', async () => {
      const params = baseParams()
      await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })

      await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'live' })
      // Verify again -- if verifyConfirmation had consumed it, this second call would fail.
      const second = await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'live' })
      expect(second.ok).toBe(true)
    })

    describe('ambiguity -- more than one ticket pending', () => {
      it('refuses both when two tickets are pending, regardless of which order\'s params are supplied', async () => {
        const paramsA = baseParams({ qty: 1 })
        const paramsB = baseParams({ qty: 2 })
        const ticketA = await liveConfirm.issueTicket({ params: paramsA, ticketText: 'A', word: 'live' })
        const ticketB = await liveConfirm.issueTicket({ params: paramsB, ticketText: 'B', word: 'live' })
        expect(ticketA.id).not.toBe(ticketB.id)

        const resultA = await liveConfirm.verifyConfirmation({ params: paramsA, userMessage: 'live', word: 'live' })
        const resultB = await liveConfirm.verifyConfirmation({ params: paramsB, userMessage: 'live', word: 'live' })

        expect(resultA).toMatchObject({ ok: false, reason: 'ambiguous_multiple_pending' })
        expect(resultB).toMatchObject({ ok: false, reason: 'ambiguous_multiple_pending' })
      })

      it('ambiguity is checked before params, so params matching neither pending ticket still reports ambiguous, not param_mismatch', async () => {
        await liveConfirm.issueTicket({ params: baseParams({ qty: 1 }), ticketText: 'A', word: 'live' })
        await liveConfirm.issueTicket({ params: baseParams({ qty: 2 }), ticketText: 'B', word: 'live' })

        const result = await liveConfirm.verifyConfirmation({
          params: baseParams({ qty: 999 }),
          userMessage: 'live',
          word: 'live',
        })
        expect(result).toMatchObject({ ok: false, reason: 'ambiguous_multiple_pending' })
      })

      it('a consumed ticket does not count toward the ambiguity total', async () => {
        const paramsA = baseParams({ qty: 1 })
        const paramsB = baseParams({ qty: 2 })
        const ticketA = await liveConfirm.issueTicket({ params: paramsA, ticketText: 'A', word: 'live' })
        await liveConfirm.issueTicket({ params: paramsB, ticketText: 'B', word: 'live' })
        await liveConfirm.consumeTicket(ticketA.id)

        // Only ticket B is still pending -- confirming it should succeed, not report ambiguous.
        const result = await liveConfirm.verifyConfirmation({ params: paramsB, userMessage: 'live', word: 'live' })
        expect(result.ok).toBe(true)
      })
    })

    describe('precedence order', () => {
      it('expired takes precedence over consumed when a dead ticket is both', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-08-03T12:00:00Z'))
        const params = baseParams()
        const ticket = await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })
        // Consume while still fresh -- consumeTicket's own save calls pruneAndCap, which would
        // otherwise strip an already-expired ticket out of storage entirely before this test gets
        // to assert on it (that's a different, correctly-tested behavior below: "drops expired
        // tickets from storage on the next save"). Consuming first, then advancing time past the
        // TTL with no further save in between, is what lets the loaded ticket still be present
        // AND expired AND consumed by the time verifyConfirmation reads it.
        await liveConfirm.consumeTicket(ticket.id)

        vi.setSystemTime(new Date('2026-08-03T12:00:00Z').getTime() + liveConfirm.TICKET_TTL_MS + 1000)

        const result = await liveConfirm.verifyConfirmation({ params, userMessage: 'live', word: 'live' })
        expect(result).toMatchObject({ ok: false, reason: 'expired' })
      })

      it('param_mismatch takes precedence over wrong_word on the sole pending ticket', async () => {
        const params = baseParams({ qty: 1 })
        await liveConfirm.issueTicket({ params, ticketText: 'ticket', word: 'live' })

        const result = await liveConfirm.verifyConfirmation({
          params: baseParams({ qty: 999 }),
          userMessage: 'practice',
          word: 'live',
        })
        expect(result).toMatchObject({ ok: false, reason: 'param_mismatch' })
      })

      it('ambiguous_multiple_pending takes precedence over everything, including a mismatched word', async () => {
        await liveConfirm.issueTicket({ params: baseParams({ qty: 1 }), ticketText: 'A', word: 'live' })
        await liveConfirm.issueTicket({ params: baseParams({ qty: 2 }), ticketText: 'B', word: 'practice' })

        const result = await liveConfirm.verifyConfirmation({
          params: baseParams({ qty: 1 }),
          userMessage: 'nonsense',
          word: 'live',
        })
        expect(result).toMatchObject({ ok: false, reason: 'ambiguous_multiple_pending' })
      })

      it('none_pending is reported when nothing in the store relates to this order at all', async () => {
        const result = await liveConfirm.verifyConfirmation({
          params: baseParams({ qty: 999 }),
          userMessage: 'live',
          word: 'live',
        })
        expect(result).toMatchObject({ ok: false, reason: 'none_pending' })
      })
    })
  })

  describe('pruning and capping', () => {
    it('drops expired tickets from storage on the next save', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-08-03T12:00:00Z'))
      const expiringParams = baseParams({ qty: 1 })
      await liveConfirm.issueTicket({ params: expiringParams, ticketText: 'expiring', word: 'live' })

      vi.setSystemTime(new Date('2026-08-03T12:00:00Z').getTime() + liveConfirm.TICKET_TTL_MS + 1000)
      // A second issueTicket call triggers a save, which prunes the now-expired first ticket out
      // of storage entirely (not merely "expired" -- physically gone from the underlying list).
      const fresh = await liveConfirm.issueTicket({ params: baseParams({ qty: 2 }), ticketText: 'fresh', word: 'live' })
      await liveConfirm.consumeTicket(fresh.id) // clear it so it can't mask the check as "ambiguous"

      const result = await liveConfirm.verifyConfirmation({ params: expiringParams, userMessage: 'live', word: 'live' })
      // No ticket anywhere matches these params anymore -- looks identical to an order that was
      // never proposed, not "expired" (which would require the row to still be present).
      expect(result).toMatchObject({ ok: false, reason: 'none_pending' })
    })

    it('caps the store at 50 most-recent tickets', async () => {
      const paramsList: OrderParams[] = []
      for (let i = 0; i < 55; i++) {
        const params = baseParams({ qty: i + 1 })
        paramsList.push(params)
        const t = await liveConfirm.issueTicket({ params, ticketText: `t${i}`, word: 'live' })
        // Consume immediately so pending count never exceeds 1 and the ambiguity gate doesn't
        // mask the cap check below.
        await liveConfirm.consumeTicket(t.id)
      }

      // Oldest 5 (qty 1..5) should have been evicted entirely by the 50-ticket cap.
      const oldest = await liveConfirm.verifyConfirmation({
        params: paramsList[0],
        userMessage: 'live',
        word: 'live',
      })
      expect(oldest).toMatchObject({ ok: false, reason: 'none_pending' })

      // The most recent one is still present in storage (as consumed, since we consumed it
      // immediately after issuing).
      const newest = await liveConfirm.verifyConfirmation({
        params: paramsList[54],
        userMessage: 'live',
        word: 'live',
      })
      expect(newest).toMatchObject({ ok: false, reason: 'consumed' })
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
