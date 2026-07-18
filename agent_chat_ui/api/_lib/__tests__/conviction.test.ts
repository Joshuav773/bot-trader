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
    const shortH4 = risingH4(30) // too short for SMA85, Ichimoku 52, Donchian 56
    const entry = shortH4[shortH4.length - 1].close
    const grade = gradeSetup('EUR_USD', shortH4, [], { direction: 'LONG', entry }, NOW)
    const names = grade.confirmations.map((c) => c.name)
    expect(names).not.toContain('MA momentum (SMA 66/85)')
    expect(names).not.toContain('Ichimoku cloud bias')
    expect(names).not.toContain('Donchian-55 breakout')
    expect(names).not.toContain('Candlestick pattern (H1)') // no H1 candles supplied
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
