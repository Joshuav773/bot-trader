import { describe, expect, it } from 'vitest'
import { scanPairFromCandles } from '../confluence.js'
import type { Candle } from '../oanda.js'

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

  it('returns MARKUP_ONLY when session fitness is AVOID, even with a valid bullish structure', () => {
    const h4 = bullishStructureCandles()
    const result = scanPairFromCandles('GBP_USD', h4, [], 1.3413, 'AVOID', ['tokyo'], {
      session: 'london',
      startsInHours: 5,
      startUtc: 7,
    })
    expect(result.verdict).toBe('MARKUP_ONLY')
    expect(result.nextBestSession?.session).toBe('london')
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
