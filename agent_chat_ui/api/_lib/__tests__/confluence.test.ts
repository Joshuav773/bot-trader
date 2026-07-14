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
