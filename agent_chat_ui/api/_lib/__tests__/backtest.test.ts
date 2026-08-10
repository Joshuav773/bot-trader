import { describe, expect, it } from 'vitest'
import { typicalSpreadPips, walkForward, type SignalFn } from '../backtest.js'
import type { OhlcCandle } from '../swings.js'

// EUR_USD -> pipSize 0.0001 (trade-math.ts default), so 0.002 price distance = 20 pips throughout.
const PAIR = 'EUR_USD'

function h4Candle(hoursFromBase: number, close = 1.1): OhlcCandle {
  const time = new Date(Date.UTC(2026, 0, 1, hoursFromBase, 0, 0)).toISOString()
  return { time, open: close, high: close, low: close, close }
}

function h1Candle(hoursFromBase: number, ohlc: Partial<Pick<OhlcCandle, 'open' | 'high' | 'low' | 'close'>> = {}): OhlcCandle {
  const time = new Date(Date.UTC(2026, 0, 1, hoursFromBase, 0, 0)).toISOString()
  const base = 1.1
  return { time, open: ohlc.open ?? base, high: ohlc.high ?? base, low: ohlc.low ?? base, close: ohlc.close ?? base }
}

function buildH4(count: number): OhlcCandle[] {
  return Array.from({ length: count }, (_, i) => h4Candle(i * 4))
}

function buildH1(count: number): OhlcCandle[] {
  return Array.from({ length: count }, (_, i) => h1Candle(i))
}

interface RecordedCall {
  h4Times: string[]
  h1Times: string[]
  mid: number
}

function recordingSignal(calls: RecordedCall[]): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    calls.push({ h4Times: h4Slice.map((c) => c.time), h1Times: h1Slice.map((c) => c.time), mid })
    return undefined
  }
}

describe('walkForward — no lookahead bias', () => {
  it('a signal computed at step i sees identical h4/h1 slices whether or not later H4 candles exist in the input', () => {
    const h4Full = buildH4(20) // hours 0,4,...,76 -> steps at warmup..19
    const h1Full = buildH1(90) // hours 0..89, deliberately covers well past h4Full's own range
    const h4Truncated = h4Full.slice(0, 16) // "as of" an earlier point in history -- steps warmup..15 only

    const callsFull: RecordedCall[] = []
    walkForward(PAIR, h4Full, h1Full, { warmup: 10, signal: recordingSignal(callsFull) })

    const callsTruncated: RecordedCall[] = []
    walkForward(PAIR, h4Truncated, h1Full, { warmup: 10, signal: recordingSignal(callsTruncated) })

    expect(callsFull.length).toBe(10) // steps 10..19
    expect(callsTruncated.length).toBe(6) // steps 10..15

    // For every step both runs share, the recorded h4Slice/h1Slice/mid must be byte-identical --
    // proof that candles past step i, in either array, never leak into that step's decision.
    for (let k = 0; k < callsTruncated.length; k++) {
      expect(callsFull[k]).toEqual(callsTruncated[k])
    }
  })

  it('is also unaffected by how much future H1 data exists beyond the decision point', () => {
    const h4 = buildH4(20)
    const h1Full = buildH1(90)
    // The latest step (h4 index 19, t=76:00) needs H1 history through its own closeTime (80:00) --
    // slice(0, 81) keeps hours 0..80 (everything any step could legitimately need) and drops only
    // hours 81..89, which is future padding no step ever looks at.
    const h1Truncated = h1Full.slice(0, 81)

    const callsFull: RecordedCall[] = []
    walkForward(PAIR, h4, h1Full, { warmup: 10, signal: recordingSignal(callsFull) })
    const callsTrunc: RecordedCall[] = []
    walkForward(PAIR, h4, h1Truncated, { warmup: 10, signal: recordingSignal(callsTrunc) })

    expect(callsFull.length).toBe(10)
    expect(callsTrunc.length).toBe(10) // h4 is unchanged, so every step still occurs
    for (let k = 0; k < callsFull.length; k++) {
      expect(callsFull[k]).toEqual(callsTrunc[k])
    }
  })

  // Regression test for the 2026-08-05 off-by-one: h1Ptr's advance loop used to compare with `<=`
  // instead of `<`, so an H1 candle whose OWN time exactly equaled the step's closeTime (a candle
  // that opens AT closeTime and closes one bar-interval later -- i.e. hasn't happened yet) was
  // included in h1Slice. buildH1's hour-aligned candles line up exactly with buildH4's 4h steps
  // (every step's closeTime is itself an H1 candle's own open time), so this fixture reliably
  // exercises the boundary on every single step, not just by chance.
  it('never hands the signal function an h1 candle whose time is >= the step closeTime (no lookahead)', () => {
    const h4 = buildH4(20) // hours 0,4,...,76
    const h1 = buildH1(90) // hours 0..89 -- plenty of candles straddling every step's closeTime

    const calls: RecordedCall[] = []
    walkForward(PAIR, h4, h1, { warmup: 10, signal: recordingSignal(calls), h1Lookback: 10 })

    expect(calls.length).toBe(10) // steps 10..19, sanity check the fixture still exercises every step
    for (const call of calls) {
      const lastH4Time = call.h4Times[call.h4Times.length - 1]
      const closeTime = new Date(lastH4Time).getTime() + 4 * 60 * 60 * 1000
      expect(call.h1Times.length).toBeGreaterThan(0) // sanity: the boundary candle would otherwise go unchecked
      for (const h1Time of call.h1Times) {
        expect(new Date(h1Time).getTime()).toBeLessThan(closeTime)
      }
    }
  })
})

describe('walkForward — conservative both-touched exit resolution', () => {
  it('resolves an H1 candle that touches both stop and target as a loss, mirroring evaluateFromCandles', () => {
    const h4 = buildH4(6) // hours 0,4,8,12,16,20; warmup=3 -> first decision step is h4[3] (t=12:00), closeTime=16:00
    const h1 = [
      ...buildH1(17), // hours 0..16 -- visible history at the decision point
      h1Candle(17, { open: 1.1, high: 1.105, low: 1.095, close: 1.1 }), // spans BOTH stop(1.098) and target(1.104)
    ]

    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }

    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal, spreadPips: 0 })
    expect(report.trades).toHaveLength(1)
    expect(report.trades[0].status).toBe('loss')
    expect(report.trades[0].exitPrice).toBe(1.098)
    expect(report.count).toBe(1)
    expect(report.losses).toBe(1)
    expect(report.wins).toBe(0)
  })
})

describe('walkForward — R accounting', () => {
  it('computes r = +2.0 for a clean target-only touch (40 pip reward / 20 pip risk), LONG', () => {
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.101, low: 1.0995, close: 1.1005 }), // touches neither
      h1Candle(18, { open: 1.1005, high: 1.1045, low: 1.1, close: 1.104 }), // touches target only
    ]
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal, spreadPips: 0 })
    expect(report.trades).toHaveLength(1)
    expect(report.trades[0].status).toBe('win')
    expect(report.trades[0].r).toBeCloseTo(2.0, 5)
    expect(report.trades[0].pips).toBeCloseTo(40, 5)
    expect(report.avgR).toBeCloseTo(2.0, 5)
    expect(report.expectancyR).toBeCloseTo(2.0, 5)
    expect(report.wins).toBe(1)
    expect(report.winRate).toBe(1)
  })

  it('computes r = -1.0 for a clean stop-only touch (20 pip loss / 20 pip risk), LONG', () => {
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.1005, low: 1.0995, close: 1.0998 }), // touches neither
      h1Candle(18, { open: 1.0998, high: 1.1, low: 1.0975, close: 1.098 }), // touches stop only
    ]
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal, spreadPips: 0 })
    expect(report.trades[0].status).toBe('loss')
    expect(report.trades[0].r).toBeCloseTo(-1.0, 5)
    expect(report.trades[0].pips).toBeCloseTo(-20, 5)
    expect(report.avgR).toBeCloseTo(-1.0, 5)
    expect(report.losses).toBe(1)
    expect(report.wins).toBe(0)
  })

  it('computes the correct sign for a SHORT win (target below entry, stop above)', () => {
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.1005, low: 1.0985, close: 1.099 }), // touches neither
      h1Candle(18, { open: 1.099, high: 1.1015, low: 1.0955, close: 1.096 }), // touches target only (low <= 1.096)
    ]
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'SHORT', entry: 1.1, stop: 1.102, target: 1.096 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal, spreadPips: 0 })
    expect(report.trades[0].status).toBe('win')
    expect(report.trades[0].r).toBeCloseTo(2.0, 5) // 40 pip reward / 20 pip risk
    expect(report.trades[0].pips).toBeCloseTo(40, 5)
  })

  it('aggregates two sequential trades (win then loss) into count/winRate/avgR/grossPips/maxDrawdownR, never overlapping', () => {
    const h4 = buildH4(8)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.1045, low: 1.0999, close: 1.104 }), // trade A: target only -> win, exits 17:00
      h1Candle(21, { open: 1.1, high: 1.1005, low: 1.0975, close: 1.098 }), // trade B: stop only -> loss, exits 21:00
    ]
    let calls = 0
    const signal: SignalFn = () => {
      calls++
      if (calls > 2) return undefined
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal, spreadPips: 0 })

    expect(report.trades).toHaveLength(2)
    // Trade B's entryTime (an H4 step's own open time, not its close) is exactly h4[4] -- proof
    // the skip-forward-while-open logic advanced past h4[3] (whose close covers trade A's exit at
    // 17:00) to the next candle, rather than re-firing on the same step or skipping too far.
    expect(report.trades[1].entryTime).toBe(h4[4].time)

    expect(report.count).toBe(2)
    expect(report.wins).toBe(1)
    expect(report.losses).toBe(1)
    expect(report.winRate).toBeCloseTo(0.5, 5)
    expect(report.avgR).toBeCloseTo(0.5, 5) // (2.0 + -1.0) / 2
    expect(report.grossPips).toBeCloseTo(20, 5) // 40 - 20
    expect(report.maxDrawdownR).toBeCloseTo(1.0, 5) // cumulative R: 2.0 -> 1.0, peak 2.0, trough 1.0
  })
})

describe('typicalSpreadPips — per-pair cost lookup (2026-07-17)', () => {
  it('returns the documented estimate for known pairs', () => {
    expect(typicalSpreadPips('EUR_USD')).toBe(1.0)
    expect(typicalSpreadPips('gbp_jpy')).toBe(2.5) // case-insensitive
    expect(typicalSpreadPips('XAU_USD')).toBe(3.0)
  })

  it('falls back to the conservative default for an unlisted pair', () => {
    expect(typicalSpreadPips('USD_SEK')).toBe(2.0)
  })
})

describe('walkForward — spread cost deduction (2026-07-17)', () => {
  it('deducts the per-pair spread from a winning trade\'s realized pips/R, leaving the gross level and win status untouched', () => {
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.101, low: 1.0995, close: 1.1005 }),
      h1Candle(18, { open: 1.1005, high: 1.1045, low: 1.1, close: 1.104 }), // touches target only
    ]
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }
    // EUR_USD typical spread = 1.0 pip -> net pips = 40 - 1.0 = 39; risk stays 20 pips (spread
    // isn't applied to the stop distance, only to what you actually keep from the outcome).
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal })
    expect(report.trades[0].status).toBe('win') // gross outcome unaffected by cost
    expect(report.trades[0].exitPrice).toBe(1.104) // the real level touched, not cost-adjusted
    expect(report.trades[0].costPips).toBeCloseTo(1.0, 5)
    expect(report.trades[0].pips).toBeCloseTo(39, 5)
    expect(report.trades[0].r).toBeCloseTo(1.95, 5) // 39 / 20
  })

  it('deducts spread from a losing trade too -- a round trip costs the spread regardless of outcome', () => {
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.1005, low: 1.0995, close: 1.0998 }),
      h1Candle(18, { open: 1.0998, high: 1.1, low: 1.0975, close: 1.098 }), // touches stop only
    ]
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal })
    expect(report.trades[0].status).toBe('loss')
    expect(report.trades[0].costPips).toBeCloseTo(1.0, 5)
    expect(report.trades[0].pips).toBeCloseTo(-21, 5) // -20 gross - 1.0 spread
    expect(report.trades[0].r).toBeCloseTo(-1.05, 5) // -21 / 20
  })

  it('is overridable via opts.spreadPips, independent of the per-pair default', () => {
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.101, low: 1.0995, close: 1.1005 }),
      h1Candle(18, { open: 1.1005, high: 1.1045, low: 1.1, close: 1.104 }),
    ]
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal, spreadPips: 5 })
    expect(report.trades[0].costPips).toBeCloseTo(5, 5)
    expect(report.trades[0].pips).toBeCloseTo(35, 5) // 40 - 5
  })

  it('a thin enough target can flip net-negative after cost even though the level was a real "win" touch', () => {
    // Target only 0.5 pips away from entry -- smaller than EUR_USD's 1.0-pip typical spread, so
    // even though price genuinely touched the target (status stays 'win', a signal-quality
    // label), the trade nets a real loss once the round-trip cost is paid.
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.10006, low: 1.0995, close: 1.09998 }), // touches target only
    ]
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.10005 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal })
    expect(report.trades[0].status).toBe('win')
    expect(report.trades[0].pips).toBeLessThan(0) // 0.5 gross - 1.0 spread = net loss despite the "win"
  })
})

describe('walkForward — open-trade exclusion', () => {
  it('marks a trade open when no future H1 data resolves it, and excludes it from every expectancy stat', () => {
    const h4 = buildH4(6)
    const h1 = buildH1(17) // history only -- nothing after the decision point at all
    let fired = false
    const signal: SignalFn = () => {
      if (fired) return undefined
      fired = true
      return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
    }
    const report = walkForward(PAIR, h4, h1, { warmup: 3, signal })

    expect(report.trades).toHaveLength(1)
    expect(report.trades[0].status).toBe('open')
    expect(report.trades[0].exitTime).toBeNull()
    expect(report.trades[0].exitPrice).toBeNull()
    expect(report.trades[0].r).toBeNull()
    expect(report.trades[0].pips).toBeNull()
    expect(report.trades[0].costPips).toBeNull()

    // Excluded from every stat -- report.trades still has the record, but count/wins/losses/avgR
    // all read as if it never happened.
    expect(report.count).toBe(0)
    expect(report.wins).toBe(0)
    expect(report.losses).toBe(0)
    expect(report.winRate).toBe(0)
    expect(report.avgR).toBe(0)
    expect(report.expectancyR).toBe(0)
    expect(report.grossPips).toBe(0)
  })
})

describe('walkForward — h1Lookback (2026-07-18)', () => {
  // Spy that records h1Slice.length at every step instead of the times themselves -- what these
  // tests care about is the cap width, not identity of the candles inside it.
  function lengthSpySignal(lengths: number[]): SignalFn {
    return (_h4Slice, h1Slice) => {
      lengths.push(h1Slice.length)
      return undefined
    }
  }

  it('defaults the h1Slice cap to 10 when h1Lookback is not passed', () => {
    const h4 = buildH4(20) // steps 10..19 with warmup 10
    const h1 = buildH1(90) // far more than 10 candles available by every step's closeTime
    const lengths: number[] = []
    walkForward(PAIR, h4, h1, { warmup: 10, signal: lengthSpySignal(lengths) })

    expect(lengths.length).toBe(10)
    expect(Math.max(...lengths)).toBe(10)
  })

  it('raises the h1Slice cap when h1Lookback: 60 is passed', () => {
    const h4 = buildH4(20)
    const h1 = buildH1(90)
    const lengths: number[] = []
    walkForward(PAIR, h4, h1, { warmup: 10, signal: lengthSpySignal(lengths), h1Lookback: 60 })

    expect(lengths.length).toBe(10)
    const max = Math.max(...lengths)
    expect(max).toBeGreaterThan(10)
    expect(max).toBeLessThanOrEqual(60)
  })

  it('leaves existing behavior unchanged: no option and explicit h1Lookback: 10 produce identical reports', () => {
    const h4 = buildH4(6)
    const h1 = [
      ...buildH1(17),
      h1Candle(17, { open: 1.1, high: 1.101, low: 1.0995, close: 1.1005 }), // touches neither
      h1Candle(18, { open: 1.1005, high: 1.1045, low: 1.1, close: 1.104 }), // touches target only
    ]
    const makeSignal = (): SignalFn => {
      let fired = false
      return () => {
        if (fired) return undefined
        fired = true
        return { direction: 'LONG', entry: 1.1, stop: 1.098, target: 1.104 }
      }
    }

    const reportDefault = walkForward(PAIR, h4, h1, { warmup: 3, signal: makeSignal() })
    const reportExplicit = walkForward(PAIR, h4, h1, { warmup: 3, signal: makeSignal(), h1Lookback: 10 })

    expect(reportExplicit).toEqual(reportDefault)
  })
})

describe('walkForward — default signal wiring', () => {
  it('never opens a trade when the default (scanner-backed) signal has no injected override and structure is insufficient', () => {
    // Flat candles everywhere -> findSwingHighs/findSwingLows never find enough fractal swings,
    // so the real scanner always returns NO_TRADE/INSUFFICIENT and no signal fires.
    const h4 = buildH4(160)
    const h1 = buildH1(20)
    const report = walkForward(PAIR, h4, h1, { warmup: 150 })
    expect(report.trades).toHaveLength(0)
    expect(report.count).toBe(0)
  })
})
