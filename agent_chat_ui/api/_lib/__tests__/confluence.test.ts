import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { scanPairFromCandles } from '../confluence.js'
import type { Candle } from '../oanda.js'

// scanPairFromCandles LOOKS pure -- it takes candles plus session fitness and active sessions as
// plain parameters -- but confluence.ts:216 calls isFridayCutoff(new Date()) against the real wall
// clock, so its verdict silently depends on when the suite happens to run. Discovered 2026-08-14:
// the whole file passed at 12:26 UTC and then failed at 18:30 UTC the same day, purely because the
// second run was past the Friday 18:00 UTC cutoff and every verdict became NO_TRADE. Pin the clock
// to a mid-week London-session instant so these assertions test the scanner, not the calendar.
const FIXED_NOW = new Date('2026-08-12T10:00:00Z') // Wednesday, well inside the tradeable window
beforeAll(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_NOW)
})
afterAll(() => {
  vi.useRealTimers()
})

// Builds an H4 series with clean, unambiguous 5-bar fractals at four 5-apart anchor indices:
// a swing low, then a swing high, then a higher swing low, then a higher swing high -- textbook
// HH/HL (bullish) structure. All non-anchor candles are flat spacers so no stray fractals form.
function bullishStructureCandles(): Candle[] {
  const n = 20
  const baseHigh = 1.3402
  const baseLow = 1.3398
  const anchors: Record<number, Partial<Candle>> = {
    2: { high: baseHigh, low: 1.338, open: 1.3382, close: 1.3396 }, // swing low 1
    7: { high: 1.3405, low: baseLow, open: baseLow, close: 1.3403 }, // swing high 1
    12: { high: baseHigh, low: 1.3395, open: 1.3396, close: 1.34 }, // swing low 2 (higher than low 1)
    17: { high: 1.3413, low: baseLow, open: baseLow, close: 1.3411 }, // swing high 2 (higher than high 1)
  }
  return Array.from({ length: n }, (_, i) => {
    const a = anchors[i]
    return {
      time: `2026-07-1${i % 10}T00:00:00.000Z`,
      complete: true,
      volume: 100,
      high: a?.high ?? baseHigh,
      low: a?.low ?? baseLow,
      open: a?.open ?? baseLow,
      close: a?.close ?? baseHigh,
    }
  })
}

describe('scanPairFromCandles — zone-origin rule (the 2026-07-10 fix)', () => {
  it('anchors the zone at the real swing-low origin, not the current elevated price, so an at-zone LONG is NOT emitted when price has run up into a micro-leg near the recent high', () => {
    // Mirrors the actual 07-10 shape: structurally bullish (HH/HL), but current price (1.3413,
    // matching the real recommended entry level) sits up near the recent swing high -- not at
    // the true demand base, which sits down near 1.3395-1.3400. A zone built from a fib level of
    // the latest micro-leg would have wrongly included 1.3413; a zone anchored at the swing
    // origin does not.
    const h4 = bullishStructureCandles()
    const mid = 1.3413
    const result = scanPairFromCandles('GBP_USD', h4, [], mid, 'BEST', ['london'], undefined)

    expect(result.structure).toBe('BULLISH')
    expect(result.direction).toBe('LONG')
    // Zone sits at the swing-low origin (~1.3395-1.3400), well below current price.
    expect(result.zone!.hi).toBeLessThan(1.3405)
    expect(result.zone!.lo).toBeGreaterThanOrEqual(1.3395)
    // The critical assertion: price is NOT considered "at zone" despite being close in absolute
    // terms to where the old fib-based logic would have wrongly drawn the zone.
    expect(result.atZoneNow).toBe(false)
    expect(result.verdict).not.toBe('AT_ZONE')
  })

  it('the same structure DOES register at-zone once price actually returns to the true origin zone', () => {
    const h4 = bullishStructureCandles()
    const mid = 1.3397 // inside the [1.3395, 1.34] origin zone
    const h1: Candle[] = [
      { time: 't0', complete: true, volume: 10, open: 1.3398, high: 1.34, low: 1.3396, close: 1.3397 },
      { time: 't1', complete: true, volume: 10, open: 1.3395, high: 1.3409, low: 1.3375, close: 1.3405 },
    ]
    const result = scanPairFromCandles('GBP_USD', h4, h1, mid, 'BEST', ['london'], undefined)
    expect(result.atZoneNow).toBe(true)
    expect(result.rejectionCandle).toBeDefined()
  })
})

describe('scanPairFromCandles — structure and session gates', () => {
  it('returns NO_TRADE / INSUFFICIENT when there are not enough fractal swings', () => {
    const h4: Candle[] = [1, 2, 3, 2, 1].map((h, i) => ({
      time: `t${i}`,
      complete: true,
      volume: 1,
      high: h,
      low: h - 0.5,
      open: h - 0.3,
      close: h - 0.2,
    }))
    const result = scanPairFromCandles('EUR_USD', h4, [], 1.5, 'BEST', ['london'], undefined)
    expect(result.structure).toBe('INSUFFICIENT')
    expect(result.verdict).toBe('NO_TRADE')
  })

  it('session fitness AVOID no longer forces MARKUP_ONLY when price is away from the zone (2026-09-26 downgrade) -- it disclosures and falls through to SETUP_WATCH', () => {
    // Same fixture/mid as the zone-origin test above (price sits near the recent high, away from
    // the true swing-origin zone) -- before the 2026-09-26 downgrade this unconditionally forced
    // MARKUP_ONLY regardless of the underlying read; now AVOID is disclosure-only (see the reasons
    // assertion below) and the verdict falls through to whatever the actual geometry says.
    const h4 = bullishStructureCandles()
    const result = scanPairFromCandles('GBP_USD', h4, [], 1.3413, 'AVOID', ['tokyo'], {
      session: 'london',
      startsInHours: 5,
      startUtc: 7,
    })
    expect(result.verdict).toBe('SETUP_WATCH')
    expect(result.nextBestSession?.session).toBe('london')
    expect(result.reasons.some((r) => r.startsWith('Session fitness AVOID'))).toBe(true)
    expect(result.reasons.some((r) => /informational, not a block/.test(r))).toBe(true)
  })

  it('an AVOID-session zone that IS actually at-zone now produces AT_ZONE, not MARKUP_ONLY (the exact gap this closes)', () => {
    // Identical to the "the same structure DOES register at-zone" test above, but with AVOID
    // fitness instead of BEST -- this is the precise scenario CLAUDE.md's Goal 2 describes: "a
    // session-AVOID zone can never produce an AT_ZONE alert." Before the downgrade this always came
    // back MARKUP_ONLY here regardless of the rejection candle / score / reachability all being
    // clean; now the session-fitness read is disclosed but does not block the verdict.
    const h4 = bullishStructureCandles()
    const mid = 1.3397 // inside the [1.3395, 1.34] origin zone
    const h1: Candle[] = [
      { time: 't0', complete: true, volume: 10, open: 1.3398, high: 1.34, low: 1.3396, close: 1.3397 },
      { time: 't1', complete: true, volume: 10, open: 1.3395, high: 1.3409, low: 1.3375, close: 1.3405 },
    ]
    const result = scanPairFromCandles('GBP_USD', h4, h1, mid, 'AVOID', ['tokyo'], undefined)
    expect(result.atZoneNow).toBe(true)
    expect(result.verdict).toBe('AT_ZONE')
    expect(result.reasons.some((r) => r.startsWith('Session fitness AVOID'))).toBe(true)
  })

  it('flags CONSOLIDATION structure (neither HH/HL nor LH/LL) as NO_TRADE', () => {
    // Same shape as bullishStructureCandles (low1@2, high1@7, low2@12, high2@17) but with the
    // two swing highs swapped so the recent high is LOWER (LH) while the recent low is still
    // HIGHER (HL) -- neither the bullish nor bearish condition is fully satisfied.
    const n = 20
    const baseHigh = 1.3402
    const baseLow = 1.3398
    const anchors: Record<number, Partial<Candle>> = {
      2: { high: baseHigh, low: 1.338, open: 1.3382, close: 1.3396 }, // swing low 1
      7: { high: 1.3413, low: baseLow, open: baseLow, close: 1.3411 }, // swing high 1 (the BIGGER one)
      12: { high: baseHigh, low: 1.3395, open: 1.3396, close: 1.34 }, // swing low 2 (higher than low 1 -- HL)
      17: { high: 1.3405, low: baseLow, open: baseLow, close: 1.3403 }, // swing high 2 (lower than high 1 -- LH)
    }
    const h4: Candle[] = Array.from({ length: n }, (_, i) => {
      const a = anchors[i]
      return {
        time: `t${i}`,
        complete: true,
        volume: 100,
        high: a?.high ?? baseHigh,
        low: a?.low ?? baseLow,
        open: a?.open ?? baseLow,
        close: a?.close ?? baseHigh,
      }
    })
    const result = scanPairFromCandles('EUR_USD', h4, [], 1.34, 'BEST', ['london'], undefined)
    expect(result.structure).toBe('CONSOLIDATION')
    expect(result.verdict).toBe('NO_TRADE')
    expect(result.reasons.some((r) => r.startsWith('STRUCTURE'))).toBe(true)
  })
})

// Bullish HH/HL structure builder with clean anchors and FLAT plateaus everywhere else — equal
// highs/lows can never form a strict fractal, so no stray swings appear. Swing lows at idx 2
// (1.300) and idx 12 (1.310, the HL and zone anchor); swing highs at idx 7 (1.340) and idx 17
// (1.350, the HH). `tailLows` (idx 18+) controls whether the zone stays reachable.
function bullishWithTail(tailLows: number[], tailOverrides: Record<number, Partial<Candle>> = {}): Candle[] {
  const lows = [1.318, 1.318, 1.3, 1.318, 1.318, 1.318, 1.318, 1.318, 1.318, 1.318, 1.318, 1.318, 1.31, 1.318, 1.318, 1.318, 1.318, 1.318, ...tailLows]
  return lows.map((low, i) => ({
    time: `t${i}`,
    complete: true,
    volume: 100,
    low,
    high: i === 7 ? 1.34 : i === 17 ? 1.35 : 1.33,
    open: i === 12 ? 1.3125 : low + 0.001,
    close: i === 12 ? 1.3115 : low + 0.003,
    ...tailOverrides[i],
  }))
}

describe('scanPairFromCandles — zone reachability (the 2026-07-15 GBP/JPY fix)', () => {
  it('hard-blocks a bullish setup whose zone is only reachable via a structure break', () => {
    // Tail rallies away and never comes back down: every recent low sits above the zone top —
    // mirrors the GBP/JPY morning scan (zone 84 pips below price, staged as "trade of the day").
    const h4 = bullishWithTail([1.32, 1.321, 1.322, 1.323, 1.324, 1.325, 1.326])
    const result = scanPairFromCandles('EUR_USD', h4, [], 1.3395, 'BEST', ['london'], undefined)
    expect(result.structure).toBe('BULLISH')
    expect(result.zoneBasis).toBe('confirmed')
    expect(result.reasons.some((r) => r.startsWith('REACHABILITY'))).toBe(true)
    expect(result.verdict).toBe('NO_TRADE')
  })

  // Same fixture also independently trips checkZoneStructureBreak (swings.ts, 2026-09-26) — its
  // own leg has run 7 bars past the Higher High with no fresh counter-swing, against a 5-bar leg
  // duration. Asserted on its own distinct wording ("Higher Low" / "no fresh counter-swing
  // forming") so this is verifiably the NEW check firing, not just checkZoneReachability's older
  // ("near-term base") touch-based one — both fire independently, matching the codebase's
  // convention (e.g. checkZoneChopDecay) that a gate isn't bypassed by clearing only one check.
  it('the same hard-block also carries the structure-break check\'s own reasoning, independent of the touch-based check', () => {
    const h4 = bullishWithTail([1.32, 1.321, 1.322, 1.323, 1.324, 1.325, 1.326])
    const result = scanPairFromCandles('EUR_USD', h4, [], 1.3395, 'BEST', ['london'], undefined)
    const reachabilityReasons = result.reasons.filter((r) => r.startsWith('REACHABILITY'))
    expect(reachabilityReasons.length).toBe(2)
    expect(reachabilityReasons.some((r) => /near-term base/.test(r))).toBe(true)
    expect(reachabilityReasons.some((r) => /Higher Low/.test(r) && /no fresh counter-swing forming/.test(r))).toBe(true)
  })
})

describe('scanPairFromCandles — provisional zone (the 2026-07-15 EUR/USD freshness fix)', () => {
  it('anchors the zone at a fresh sweep low the strict fractal cannot confirm yet, and labels the basis', () => {
    // Flat 1.320 plateau, then a sweep to 1.315 two candles from the end with a bounce — the
    // day's real demand base, invisible to the 5-bar fractal for another ~8 hours.
    const h4 = bullishWithTail(
      [1.32, 1.32, 1.32, 1.32, 1.32, 1.315, 1.319],
      { 23: { open: 1.319, close: 1.317 } }, // idx 23 = the sweep candle's origin body
    )
    const result = scanPairFromCandles('EUR_USD', h4, [], 1.328, 'BEST', ['london'], undefined)
    expect(result.structure).toBe('BULLISH')
    expect(result.zoneBasis).toBe('provisional')
    expect(result.zone!.lo).toBeCloseTo(1.315, 10)
    expect(result.zone!.hi).toBeCloseTo(1.319, 10)
    // The fresh zone is reachable (price just traded there) — no reachability block.
    expect(result.reasons.some((r) => r.startsWith('REACHABILITY'))).toBe(false)
  })
})

describe('scanPairFromCandles — break-retest continuation wiring (2026-07-16, same-timeframe fix 2026-07-17)', () => {
  it('surfaces a fresh break-retest setup in the breakRetest field without touching the zone verdict', () => {
    // H4: confirmed swing high at 1.35 (the level) + confirmed swing low at 1.335 (for the
    // measured-move target); the BREAK now lives here too (indices 28-29, outside the level's
    // fractal-confirming window so it can't outrank it as "most recent") -- flat plateaus
    // elsewhere. Mirrors validate-continuation.test.ts's fixture exactly.
    const h4: Candle[] = Array.from({ length: 30 }, (_, i) => {
      const base = { time: `t${i}`, complete: true, volume: 100 }
      if (i === 15) return { ...base, open: 1.341, high: 1.35, low: 1.34, close: 1.342 }
      if (i === 10) return { ...base, open: 1.336, high: 1.344, low: 1.335, close: 1.342 }
      if (i === 28) return { ...base, open: 1.3495, high: 1.3505, low: 1.349, close: 1.3502 } // break candle 1
      if (i === 29) return { ...base, open: 1.3502, high: 1.3515, low: 1.3498, close: 1.351 } // break candle 2
      return { ...base, open: 1.341, high: 1.344, low: 1.34, close: 1.342 }
    })
    // H1: retest/confirmation only -- the break is H4-only now. First candle sits clear of the
    // level (already-broken-out state); time filtering is skipped for bare "uN" labels so
    // findRetest scans from index 0.
    const mk = (o: number, h: number, l: number, c: number, i: number): Candle => ({ time: `u${i}`, open: o, high: h, low: l, close: c, complete: true, volume: 10 })
    const h1: Candle[] = [
      mk(1.351, 1.3515, 1.352, 1.3518, 0), // comfortably clear, outside retest tolerance
      mk(1.3508, 1.3512, 1.3495, 1.3502, 1), // retest dip within tolerance
      mk(1.3502, 1.353, 1.3501, 1.3528, 2), // engulfing confirmation
    ]
    const result = scanPairFromCandles('EUR_USD', h4, h1, 1.3528, 'BEST', ['london'], undefined)
    expect(result.breakRetest).toBeDefined()
    expect(result.breakRetest!.direction).toBe('LONG')
    expect(result.breakRetest!.level).toBe(1.35)
    expect(result.reasons.some((r) => r.startsWith('BREAK-RETEST'))).toBe(true)
    // The continuation setup must never masquerade as a zone verdict.
    expect(['NO_TRADE', 'SETUP_WATCH', 'MARKUP_ONLY', 'AT_ZONE']).toContain(result.verdict)
  })
})

describe('scanPairFromCandles — chop-decay guard (the 2026-07-16 USD/JPY false positive)', () => {
  // bullishStructureCandles' zone [1.3395, 1.34] reliably scores 2/5 (S/D zone + fib 78.6%),
  // so any NO_TRADE below must come from the chop guard specifically, not a low score.
  it('forces NO_TRADE on a zone the recent H1 tape has chopped through, even with a qualifying score', () => {
    const h4 = bullishStructureCandles()
    // 29 H1 candles, 24 of which touch the zone [1.3395, 1.34] -- reproduces the USD/JPY shape
    // (23/29, 79%) closely enough to clear the >50% threshold.
    const h1: Candle[] = Array.from({ length: 29 }, (_, i) => {
      const touching = i < 24
      return {
        time: `h1-${i}`,
        complete: true,
        volume: 10,
        low: touching ? 1.3394 : 1.341,
        high: touching ? 1.3401 : 1.342,
        open: touching ? 1.3397 : 1.3415,
        close: touching ? 1.3398 : 1.3417,
      }
    })
    const result = scanPairFromCandles('GBP_USD', h4, h1, 1.3397, 'BEST', ['london'], undefined)
    expect(result.structure).toBe('BULLISH')
    expect(result.score).toBe(2) // genuinely qualifies on confluence alone
    expect(result.reasons.some((r) => r.startsWith('CHOP'))).toBe(true)
    expect(result.verdict).toBe('NO_TRADE')
  })

  it('does not block a zone the recent H1 tape has only lightly touched (the real GBP/USD reading)', () => {
    const h4 = bullishStructureCandles()
    // Only 5 of 29 H1 candles touch the zone -- a genuine, lightly-tested level.
    const h1: Candle[] = Array.from({ length: 29 }, (_, i) => {
      const touching = i >= 24
      return {
        time: `h1-${i}`,
        complete: true,
        volume: 10,
        low: touching ? 1.3394 : 1.341,
        high: touching ? 1.3401 : 1.342,
        open: touching ? 1.3397 : 1.3415,
        close: touching ? 1.3398 : 1.3417,
      }
    })
    const result = scanPairFromCandles('GBP_USD', h4, h1, 1.3397, 'BEST', ['london'], undefined)
    expect(result.reasons.some((r) => r.startsWith('CHOP'))).toBe(false)
  })
})

// N=21, with a swing-high candidate anchored at idx18 (high 1.3413, same shape/values as
// bullishStructureCandles' idx17 anchor) whose fractal confirmation depends on BOTH idx19 AND
// idx20 as its two required right-side neighbors -- idx18 = length-3 for a 21-candle array, the
// newest position a default (2,2) fractal can ever confirm. `includeIdx20: false` drops idx20
// from the array entirely (n=20); `includeIdx20: true` keeps it, with its `complete` flag
// controlled independently of its OHLC so the two can be varied separately.
function idx18SwingFixture(opts: { idx20Complete: boolean; includeIdx20: boolean }): Candle[] {
  const baseHigh = 1.3402
  const baseLow = 1.3398
  const anchors: Record<number, Partial<Candle>> = {
    2: { high: baseHigh, low: 1.338, open: 1.3382, close: 1.3396 }, // swing low 1
    7: { high: 1.3405, low: baseLow, open: baseLow, close: 1.3403 }, // swing high 1
    12: { high: baseHigh, low: 1.3395, open: 1.3396, close: 1.34 }, // swing low 2 (HL)
    18: { high: 1.3413, low: baseLow, open: baseLow, close: 1.3411 }, // candidate swing high 2 (HH)
  }
  const n = opts.includeIdx20 ? 21 : 20
  return Array.from({ length: n }, (_, i) => {
    const a = anchors[i]
    return {
      time: `t${i}`,
      complete: i === 20 ? opts.idx20Complete : true,
      volume: 100,
      high: a?.high ?? baseHigh,
      low: a?.low ?? baseLow,
      open: a?.open ?? baseLow,
      close: a?.close ?? baseHigh,
    }
  })
}

describe('scanPairFromCandles — still-forming-candle leak in the zone/structure pipeline (audit finding, 2026-08-11)', () => {
  // The core regression test: OANDA's last candle can still be `complete: false`, with OHLC that
  // keeps changing until the bar closes. Before this fix, findSwingHighs/findSwingLows (and
  // everything built on them -- the confirmed zone, the distribution guard, reachability) read the
  // raw h4 array including that candle, so a swing several bars back could appear or disappear
  // between two scans minutes apart with zero new closed candles. Verified empirically (not by
  // hand-derived arithmetic) that with idx20 present-but-forming, idx18's confirmation is refused
  // -- identically to idx20 never having been fetched at all.
  it('a still-forming final candle does not confirm a swing that depends on it -- same result as the identical series with that candle removed', () => {
    const mid = 1.3413
    const withForming = scanPairFromCandles(
      'GBP_USD',
      idx18SwingFixture({ idx20Complete: false, includeIdx20: true }),
      [],
      mid,
      'BEST',
      ['london'],
      undefined,
    )
    const removed = scanPairFromCandles(
      'GBP_USD',
      idx18SwingFixture({ idx20Complete: true, includeIdx20: false }),
      [],
      mid,
      'BEST',
      ['london'],
      undefined,
    )
    expect(withForming.structure).toBe(removed.structure)
    expect(withForming.zone).toEqual(removed.zone)
    expect(withForming.zoneBasis).toBe(removed.zoneBasis)
    expect(withForming.verdict).toBe(removed.verdict)
    expect(withForming.reasons).toEqual(removed.reasons)
    // Explicitly: the tempting swing must NOT be confirmed by the still-forming candle -- structure
    // stays INSUFFICIENT, not BULLISH.
    expect(withForming.structure).toBe('INSUFFICIENT')
  })

  // Same fixture, idx20 actually complete: the swing IS confirmed and structure resolves BULLISH.
  // This proves the prior test is a genuine before/after regression check (the fixture really can
  // produce structure) and not a fixture that is INSUFFICIENT no matter what idx20 contains --
  // i.e. a forming candle whose extreme would otherwise create this exact swing does not create
  // one prematurely, but the same data, once genuinely closed, correctly does.
  it('the same candle, once actually complete, does confirm the swing -- isolates the flag, not the fixture, as the cause', () => {
    const mid = 1.3413
    const complete = scanPairFromCandles(
      'GBP_USD',
      idx18SwingFixture({ idx20Complete: true, includeIdx20: true }),
      [],
      mid,
      'BEST',
      ['london'],
      undefined,
    )
    expect(complete.structure).toBe('BULLISH')
    expect(complete.zoneBasis).toBe('confirmed')
    expect(complete.zone).toEqual({ lo: 1.3395, hi: 1.34 })
  })

  // A forming candle with an extreme far outside the fixture (1.9, nowhere near real prices) must
  // not leak into structure/zone at all -- two contradictory spurious extremes on the same trailing
  // forming candle must both collapse to the identical (correct) result.
  it('a forming candle whose extreme would spuriously confirm or deny a swing has no effect on the confirmed structure, regardless of its value', () => {
    const base = bullishStructureCandles()
    const mid = 1.3413
    const spuriousHigh: Candle = { time: 't20', complete: false, volume: 5, high: 1.9, low: 1.9, open: 1.9, close: 1.9 }
    const spuriousLow: Candle = { time: 't20', complete: false, volume: 5, high: 0.5, low: 0.5, open: 0.5, close: 0.5 }
    const baseline = scanPairFromCandles('GBP_USD', base, [], mid, 'BEST', ['london'], undefined)
    const withHigh = scanPairFromCandles('GBP_USD', [...base, spuriousHigh], [], mid, 'BEST', ['london'], undefined)
    const withLow = scanPairFromCandles('GBP_USD', [...base, spuriousLow], [], mid, 'BEST', ['london'], undefined)
    expect(withHigh.structure).toBe(baseline.structure)
    expect(withHigh.zone).toEqual(baseline.zone)
    expect(withLow.structure).toBe(baseline.structure)
    expect(withLow.zone).toEqual(baseline.zone)
  })

  // mid is the live bid/ask midpoint, passed in as its own parameter -- it must keep reflecting the
  // live feed regardless of what the (possibly forming) last candle's own OHLC says, and regardless
  // of the complete-candle filter applied to h4 for structure purposes.
  it('mid (current live price) stays live -- unaffected by the forming-candle filter or the forming candle\'s own OHLC', () => {
    const h4 = bullishStructureCandles()
    const forming: Candle = { time: 't20', complete: false, volume: 5, high: 1.9, low: 1.9, open: 1.9, close: 1.9 }
    const mid = 1.3397 // inside the true zone, nowhere near the forming candle's own price
    const result = scanPairFromCandles('GBP_USD', [...h4, forming], [], mid, 'BEST', ['london'], undefined)
    expect(result.mid).toBe(mid)
    expect(result.atZoneNow).toBe(true)
    expect(result.zone).toEqual({ lo: 1.3395, hi: 1.34 })
  })

  // Pinned regression: an all-complete H4 series (nothing forming) must produce byte-identical
  // output to before this fix -- the complete-candle filter is a no-op when there's nothing to
  // filter. Values captured by actually running scanPairFromCandles against this fixture, not
  // hand-derived, per this repo's zero-trust convention.
  it('pinned: an all-complete H4 series is unaffected by this fix', () => {
    const h4 = bullishStructureCandles()
    const result = scanPairFromCandles('GBP_USD', h4, [], 1.3413, 'BEST', ['london'], undefined)
    expect(result.structure).toBe('BULLISH')
    expect(result.direction).toBe('LONG')
    expect(result.zoneBasis).toBe('confirmed')
    expect(result.zone).toEqual({ lo: 1.3395, hi: 1.34 })
    expect(result.score).toBe(2)
    expect(result.factors).toEqual([
      { name: 'S/D zone at swing origin', level: 1.3395 },
      { name: 'Fibonacci 78.6% PRZ', level: 1.3398851999999999 },
    ])
    expect(result.verdict).toBe('SETUP_WATCH')
    expect(result.computed).toEqual({
      entry: 1.34,
      stop: 1.339,
      t1: 1.3413,
      riskPips: 10,
      t1Pips: 13,
      rrT1: 1.2999999999997114,
    })
    expect(result.distanceToZonePips).toBe(-13)
  })
})

describe('scanPairFromCandles — distance disclosure (Goal 2, 2026-09-26)', () => {
  it('discloses distanceToZonePips in a DISTANCE reason when the zone has not been reached yet', () => {
    const h4 = bullishStructureCandles()
    const result = scanPairFromCandles('GBP_USD', h4, [], 1.3413, 'BEST', ['london'], undefined)
    expect(result.atZoneNow).toBe(false)
    expect(result.distanceToZonePips).toBe(-13)
    expect(result.reasons.some((r) => r.startsWith('DISTANCE') && r.includes('13 pips'))).toBe(true)
  })

  it('does not disclose DISTANCE once price is already at the zone — not equivalent to a far-away watch', () => {
    const h4 = bullishStructureCandles()
    const mid = 1.3397 // inside the [1.3395, 1.34] origin zone
    const h1: Candle[] = [
      { time: 't0', complete: true, volume: 10, open: 1.3398, high: 1.34, low: 1.3396, close: 1.3397 },
      { time: 't1', complete: true, volume: 10, open: 1.3395, high: 1.3409, low: 1.3375, close: 1.3405 },
    ]
    const result = scanPairFromCandles('GBP_USD', h4, h1, mid, 'BEST', ['london'], undefined)
    expect(result.atZoneNow).toBe(true)
    expect(result.reasons.some((r) => r.startsWith('DISTANCE'))).toBe(false)
  })
})

describe('scanPairFromCandles — BOS first-entry wiring (2026-07-16 round-2)', () => {
  it('surfaces a fresh BOS setup in the bosSetup field with its reason line', () => {
    // Same fixture geometry as bos.test.ts / validate-bos.test.ts: HL at idx7 (1.105) broken by
    // two full bearish closes (idx12/13), first counter-swing high at idx17 (fresh at length 20).
    const anchors: Record<number, Partial<Candle>> = {
      2: { open: 1.108, high: 1.115, low: 1.1, close: 1.11 },
      7: { open: 1.11, high: 1.115, low: 1.105, close: 1.113 },
      12: { open: 1.106, high: 1.1065, low: 1.101, close: 1.102 },
      13: { open: 1.1015, high: 1.1018, low: 1.096, close: 1.098 },
      17: { open: 1.122, high: 1.125, low: 1.118, close: 1.12 },
    }
    const h4: Candle[] = Array.from({ length: 20 }, (_, i) => {
      const a = anchors[i]
      return {
        time: `t${i}`,
        complete: true,
        volume: 100,
        high: a?.high ?? 1.12,
        low: a?.low ?? 1.115,
        open: a?.open ?? 1.117,
        close: a?.close ?? 1.118,
      }
    })
    const result = scanPairFromCandles('EUR_USD', h4, [], 1.119, 'BEST', ['london'], undefined)
    expect(result.bosSetup).toBeDefined()
    expect(result.bosSetup!.direction).toBe('SHORT')
    expect(result.reasons.some((r) => r.startsWith('BOS:'))).toBe(true)
    // BOS is not a zone verdict and must never masquerade as one.
    expect(result.reasons.some((r) => r.startsWith('BOS:') && /entryType "bos"/.test(r))).toBe(true)
  })
})
