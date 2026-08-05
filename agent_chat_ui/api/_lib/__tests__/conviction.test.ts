import { describe, expect, it } from 'vitest'
import { formatConviction, gradeSetup } from '../conviction.js'
import type { OhlcCandle } from '../swings.js'

// 100 H4 candles with REAL ISO times (needed by weeklyPivots' Monday-boundary logic), anchored
// on a Monday, steadily ascending — a clean bullish tape where MA momentum (SMAs below price),
// Ichimoku (price above cloud), and Donchian (each close a fresh 55-candle high) all read
// bullish by construction.
const ANCHOR = Date.parse('2026-06-01T00:00:00Z') // a Monday
function risingH4(count = 100): OhlcCandle[] {
  return Array.from({ length: count }, (_, i) => {
    const base = 1.1 + i * 0.001
    return {
      time: new Date(ANCHOR + i * 4 * 3600 * 1000).toISOString(),
      open: base,
      high: base + 0.0008,
      low: base - 0.0003,
      close: base + 0.0006,
    }
  })
}

const NOW = new Date(ANCHOR + 100 * 4 * 3600 * 1000)

function flatH1(): OhlcCandle[] {
  return Array.from({ length: 5 }, (_, i) => ({
    time: `h1-${i}`,
    open: 1.2,
    high: 1.2005,
    low: 1.1995,
    close: 1.2001,
  }))
}

// A single bearish candle followed by a bullish candle closing above the bearish candle's OPEN —
// the exact 01_FUNDAMENTALS.md sec 9 "Bullish variation" shape. Neither candle is a doji (body is
// most of the range on both).
function bullishVariationH1(): OhlcCandle[] {
  return [
    { time: 'v1', open: 1.205, high: 1.206, low: 1.199, close: 1.2 }, // bearish
    { time: 'v2', open: 1.201, high: 1.209, low: 1.2, close: 1.208 }, // bullish, closes above v1's open (1.205)
  ]
}

// Mirror: bullish candle then a bearish candle closing below the bullish candle's OPEN.
function bearishVariationH1(): OhlcCandle[] {
  return [
    { time: 'v1', open: 1.2, high: 1.206, low: 1.199, close: 1.205 }, // bullish
    { time: 'v2', open: 1.208, high: 1.209, low: 1.198, close: 1.199 }, // bearish, closes below v1's open (1.2)
  ]
}

// A hand-constructed descending price channel (H4) — exercises channelVote's LONG path. Built as
// 4 strictly-monotonic zig-zag legs (indices 0-6-12-18-24, each leg 6 candles so no interior
// candle can tie a fractal swing's 5-bar window) so the ONLY fractal swing highs are at indices 6
// (1.2200) and 18 (1.2120) — descending — and the ONLY swing lows are at indices 12 (1.2050) and
// 24 (1.2000) — also descending — giving findChannel a clean 'descending' channel. The array
// ALWAYS ends with 2 trailing candles (25, 26) — needed so index 24 still has both right-side
// fractal neighbors and registers as a swing low at all — where candle 25 sits within 15 pips of
// the projected upper boundary (a real touch, pushing `touches` from the founding 2 to 3 ->
// `confirmed`) and candle 26 (the LAST candle either way) either closes well above the projected
// upper boundary (`withBreakout: true` — the doc's "Descending channel bullish breakout above
// upper line", 03_ADVANCED_TECHNIQUES.md sec 5) or stays inside the channel (`withBreakout: false`
// — channel confirmed but NOT yet broken, the "evaluable but disagrees" case).
function descendingChannelH4(withBreakout: boolean): OhlcCandle[] {
  const flat = (i: number, price: number): OhlcCandle => ({
    time: `dc-${i}`,
    open: price,
    high: price,
    low: price,
    close: price,
  })
  const lerp = (from: number, to: number, i: number, start: number, end: number) =>
    from + ((to - from) * (i - start)) / (end - start)
  const legs: [number, number, number, number][] = [
    [0, 1.21, 6, 1.22], // rising leg -> swing high at 6
    [6, 1.22, 12, 1.205], // falling leg -> swing low at 12
    [12, 1.205, 18, 1.212], // rising leg -> swing high at 18 (lower than the high at 6)
    [18, 1.212, 24, 1.2], // falling leg -> swing low at 24 (lower than the low at 12)
  ]
  const candles: OhlcCandle[] = []
  for (const [start, from, end, to] of legs) {
    for (let i = start; i < end; i++) {
      candles.push(flat(i, lerp(from, to, i, start, end)))
    }
  }
  candles.push(flat(24, 1.2)) // close out the final leg's endpoint
  candles.push({ time: 'dc-25', open: 1.206, high: 1.2073, low: 1.2055, close: 1.2065 }) // touch candle
  // Projected upper boundary at index 26 is ~1.20667 — the breakout candle closes well above it,
  // the non-breakout filler stays comfortably below it.
  candles.push(
    withBreakout
      ? { time: 'dc-26', open: 1.21, high: 1.221, low: 1.209, close: 1.22 }
      : { time: 'dc-26', open: 1.2045, high: 1.2055, low: 1.2035, close: 1.205 },
  )
  return candles
}

describe('gradeSetup — the conviction layer', () => {
  it('scores MA momentum, Ichimoku, and Donchian as agreeing for a LONG on a clean bullish tape', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const grade = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry }, NOW)
    const byName = Object.fromEntries(grade.confirmations.map((c) => [c.name, c.agrees]))
    expect(byName['MA momentum (SMA 66/85)']).toBe(true)
    expect(byName['Ichimoku cloud bias']).toBe(true)
    expect(byName['Donchian-55 breakout']).toBe(true)
    expect(grade.max).toBeGreaterThanOrEqual(5) // MA, ichimoku, pivot, donchian, candle all evaluable
    expect(grade.score).toBeLessThanOrEqual(grade.max)
  })

  it('the same bullish tape scores those tools as DISAGREEING for a SHORT — direction symmetry', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const grade = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'SHORT', entry }, NOW)
    const byName = Object.fromEntries(grade.confirmations.map((c) => [c.name, c.agrees]))
    expect(byName['MA momentum (SMA 66/85)']).toBe(false)
    expect(byName['Ichimoku cloud bias']).toBe(false)
    expect(byName['Donchian-55 breakout']).toBe(false)
  })

  it('counts a bullish engulfing on the recent H1 tape as a candlestick confirmation', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const h1: OhlcCandle[] = [
      { time: 'a', open: 1.2, high: 1.2005, low: 1.1995, close: 1.2001 },
      { time: 'b', open: 1.2002, high: 1.2004, low: 1.1985, close: 1.199 }, // bearish
      { time: 'c', open: 1.1988, high: 1.203, low: 1.1986, close: 1.2025 }, // engulfs prior body, bullish
    ]
    const grade = gradeSetup('EUR_USD', h4, h1, { direction: 'LONG', entry }, NOW)
    const candle = grade.confirmations.find((c) => c.name === 'Candlestick pattern (H1)')
    expect(candle?.agrees).toBe(true)
  })

  it('includes session fitness and harmonic votes only when supplied, and scores them correctly', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const without = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry }, NOW)
    const withExtras = gradeSetup(
      'EUR_USD',
      h4,
      flatH1(),
      { direction: 'LONG', entry },
      NOW,
      {
        sessionFitness: 'BEST',
        harmonic: { name: 'gartley', direction: 'LONG' } as never,
      },
    )
    expect(withExtras.max).toBe(without.max + 2)
    const byName = Object.fromEntries(withExtras.confirmations.map((c) => [c.name, c.agrees]))
    expect(byName['Session fitness BEST']).toBe(true)
    expect(byName['Harmonic gartley D-zone']).toBe(true)
  })

  it('skips (rather than fails) votes whose inputs are insufficient — max shrinks honestly', () => {
    const shortH4 = risingH4(30) // too short for SMA85, Ichimoku 52, Donchian 56, and any fractal channel
    const entry = shortH4[shortH4.length - 1].close
    const grade = gradeSetup('EUR_USD', shortH4, [], { direction: 'LONG', entry }, NOW)
    const names = grade.confirmations.map((c) => c.name)
    expect(names).not.toContain('MA momentum (SMA 66/85)')
    expect(names).not.toContain('Ichimoku cloud bias')
    expect(names).not.toContain('Ichimoku Tenkan/Kijun cross') // same ichimoku(h4) read as cloud bias — same <52-candle floor
    expect(names).not.toContain('Donchian-55 breakout')
    expect(names).not.toContain('Candlestick pattern (H1)') // no H1 candles supplied
    expect(names).not.toContain('Variation candle (H1)') // needs >= 2 H1 candles, none supplied
    expect(names).not.toContain('Channel breakout (3-touch)') // risingH4 is strictly monotonic — zero fractal swings at any length
    expect(names).not.toContain('Level confluence in zone (pivot/Ichimoku)') // no extras.zone supplied
  })

  it('Ichimoku Tenkan/Kijun cross agrees for a LONG on the clean bullish tape, disagrees for a SHORT', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const long = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry }, NOW)
    const short = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'SHORT', entry }, NOW)
    const crossName = 'Ichimoku Tenkan/Kijun cross'
    expect(long.confirmations.find((c) => c.name === crossName)?.agrees).toBe(true)
    expect(short.confirmations.find((c) => c.name === crossName)?.agrees).toBe(false)
  })

  it('Variation candle votes agree in the direction the candle pair actually confirms', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const bullish = gradeSetup('EUR_USD', h4, bullishVariationH1(), { direction: 'LONG', entry }, NOW)
    const bullishWrongDir = gradeSetup('EUR_USD', h4, bullishVariationH1(), { direction: 'SHORT', entry }, NOW)
    const bearish = gradeSetup('EUR_USD', h4, bearishVariationH1(), { direction: 'SHORT', entry }, NOW)
    const name = 'Variation candle (H1)'
    expect(bullish.confirmations.find((c) => c.name === name)?.agrees).toBe(true)
    expect(bullishWrongDir.confirmations.find((c) => c.name === name)?.agrees).toBe(false)
    expect(bearish.confirmations.find((c) => c.name === name)?.agrees).toBe(true)
  })

  it('Variation candle vote is undefined (not evaluable) with fewer than 2 H1 candles', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const grade = gradeSetup('EUR_USD', h4, [flatH1()[0]], { direction: 'LONG', entry }, NOW)
    expect(grade.confirmations.map((c) => c.name)).not.toContain('Variation candle (H1)')
  })

  it('Channel breakout vote agrees on a confirmed descending channel breaking out bullish (LONG)', () => {
    const h4 = descendingChannelH4(true)
    const grade = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry: h4[h4.length - 1].close }, NOW)
    expect(grade.confirmations.find((c) => c.name === 'Channel breakout (3-touch)')?.agrees).toBe(true)
  })

  it('Channel breakout vote disagrees (evaluable) when the same confirmed channel has not broken out yet', () => {
    const h4 = descendingChannelH4(false)
    const grade = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry: h4[h4.length - 1].close }, NOW)
    expect(grade.confirmations.find((c) => c.name === 'Channel breakout (3-touch)')?.agrees).toBe(false)
  })

  it('Channel breakout vote is undefined for SHORT on the same data — findChannel cannot find an ascending channel there', () => {
    const h4 = descendingChannelH4(true)
    const grade = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'SHORT', entry: h4[h4.length - 1].close }, NOW)
    // Per findChannel's own documented contract, "wrong-way swing geometry" and "insufficient
    // swing data" both collapse to undefined — this vote inherits that and correctly treats a
    // descending-only tape as not-evaluable for a SHORT's ascending-channel breakdown read, not
    // as a false "disagrees".
    expect(grade.confirmations.map((c) => c.name)).not.toContain('Channel breakout (3-touch)')
  })

  it('Level confluence vote agrees when the Ichimoku base line lands inside the supplied zone, disagrees when the zone is empty, and is absent without a zone', () => {
    const h4 = risingH4()
    const entry = h4[h4.length - 1].close
    const name = 'Level confluence in zone (pivot/Ichimoku)'
    // Ichimoku base (Kijun, period 21) on this fixture is the midpoint of the last-21-candle
    // high/low range, which computes to 1.18925 — comfortably inside this zone.
    const withLevel = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry }, NOW, {
      zone: { lo: 1.188, hi: 1.19 },
    })
    const emptyZone = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry }, NOW, {
      zone: { lo: 5, hi: 5.001 }, // nowhere near any real pivot or Ichimoku level on this fixture
    })
    const noZone = gradeSetup('EUR_USD', h4, flatH1(), { direction: 'LONG', entry }, NOW)
    expect(withLevel.confirmations.find((c) => c.name === name)?.agrees).toBe(true)
    expect(emptyZone.confirmations.find((c) => c.name === name)?.agrees).toBe(false)
    expect(noZone.confirmations.map((c) => c.name)).not.toContain(name)
    expect(withLevel.max).toBe(noZone.max + 1) // max grows by exactly one evaluable vote when a zone is supplied
  })

  it('never gates — gradeSetup always returns a plain grade, never a reject/verdict, even on empty data', () => {
    const grade = gradeSetup('EUR_USD', [], [], { direction: 'LONG', entry: 1.2 }, NOW)
    expect(Object.keys(grade).sort()).toEqual(['confirmations', 'max', 'score'])
    expect(grade).not.toHaveProperty('verdict')
    expect(grade).not.toHaveProperty('reject')
    expect(grade).not.toHaveProperty('failures')
    // Zero data means zero evaluable votes — an honest 0/0, not a thrown error or a forced FAIL.
    expect(grade.max).toBe(0)
    expect(grade.score).toBe(0)
    expect(grade.confirmations).toEqual([])
  })

  it('formatConviction renders the compact, token-frugal line', () => {
    const line = formatConviction({
      score: 2,
      max: 5,
      confirmations: [
        { name: 'MA momentum (SMA 66/85)', agrees: true },
        { name: 'Ichimoku cloud bias', agrees: false },
        { name: 'Donchian-55 breakout', agrees: true },
        { name: 'Weekly pivot backing entry', agrees: false },
        { name: 'Candlestick pattern (H1)', agrees: false },
      ],
    })
    expect(line).toBe('conviction 2/5 (MA momentum (SMA 66/85), Donchian-55 breakout)')
  })
})
