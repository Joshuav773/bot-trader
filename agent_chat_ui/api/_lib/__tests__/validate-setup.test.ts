import { describe, expect, it } from 'vitest'
import {
  checkNews,
  checkRejectionCandle,
  checkRR,
  checkZoneOrigin,
  checkStopBeyondZone,
  checkZoneFactors,
  validateSetup,
  type ValidateSetupInput,
} from '../validate-setup.js'
import type { Candle } from '../oanda.js'
import type { CalendarEvent } from '../forexfactory.js'

describe('checkRR — the actual gate that should have caught the 2026-07-10 loss', () => {
  it('FAILs the exact 2026-07-10 recommended setup with rrT1 < 1.0', () => {
    // entry 1.34137, stop 1.33880, T1 1.34380 -- the recommended setup, per the plan's forensics
    const { failures } = checkRR(1.34137, 1.3388, [1.3438], 'LONG')
    expect(failures.some((f) => f.includes('rrT1 < 1.0'))).toBe(true)
  })

  it('FAILs the actual-fill version too (entry 1.3412) with rrLastTarget < 2.0', () => {
    // R:R here is ~1.08 (matches trade-math.test.ts) -- passes the 1.0 T1 floor but fails the
    // >=2.0 last-target requirement, since this setup only has one target.
    const { rrValues, failures } = checkRR(1.3412, 1.3388, [1.3438], 'LONG')
    expect(rrValues[0]).toBeCloseTo(1.0833, 3)
    expect(failures.some((f) => f.includes('rrLastTarget < 2.0'))).toBe(true)
  })

  it('PASSes a clean 1:2+ setup', () => {
    const { failures } = checkRR(100, 90, [110, 120], 'LONG')
    expect(failures).toHaveLength(0)
  })
})

describe('checkRR — spread-adjusted NET floors (2026-07-17)', () => {
  it('FAILs a target that clears gross R:R but is too thin to survive the spread', () => {
    // EUR_USD spread assumption: 1.0 pip. Risk 2 pips, T1 2.4 pips out -> gross rr 1.2 (passes),
    // net (2.4 - 1.0)/2 = 0.7 (fails). Last target 4.5 pips -> gross 2.25 (passes), net 1.75
    // (fails). This is the AUD_JPY-BOS failure shape: wins on paper, loses to the broker.
    const { failures } = checkRR(1.1, 1.0998, [1.10024, 1.10045], 'LONG', 'EUR_USD')
    expect(failures.some((f) => f.includes('NET rrT1'))).toBe(true)
  })

  it('PASSes unchanged when targets are wide enough to absorb the spread', () => {
    // Risk 20 pips, T1 30 pips (net 29 -> 1.45), last 50 pips (net 49 -> 2.45).
    const { failures } = checkRR(1.1, 1.098, [1.103, 1.105], 'LONG', 'EUR_USD')
    expect(failures).toEqual([])
  })

  it('does not apply the net check when no instrument is provided (pure-math mode)', () => {
    const { failures } = checkRR(1.1, 1.0998, [1.10024, 1.10045], 'LONG')
    expect(failures).toEqual([]) // gross floors pass; net floors not evaluated
  })
})

describe('checkZoneFactors — the 2026-07-10 EUR/USD fib-outside-zone case', () => {
  it('drops a factor whose level is outside the zone and FAILs on score', () => {
    // fib 1.14080 vs zone 1.14160-1.14300, per the plan's forensics
    const result = checkZoneFactors([{ name: 'fib 38.2%', level: 1.1408 }], { lo: 1.1416, hi: 1.143 })
    expect(result.droppedFactors).toEqual(['fib 38.2%'])
    expect(result.effectiveScore).toBe(0)
    expect(result.failures.some((f) => f.includes('Effective confluence score 0'))).toBe(true)
  })

  it('counts in-zone factors and PASSes at the minimum score', () => {
    const result = checkZoneFactors(
      [
        { name: 'wick S/R', level: 1.142 },
        { name: 'fib 61.8%', level: 1.1425 },
      ],
      { lo: 1.1416, hi: 1.143 },
    )
    expect(result.effectiveScore).toBe(2)
    expect(result.failures).toHaveLength(0)
  })
})

describe('checkRejectionCandle', () => {
  const priorCandle: Candle = { time: 't0', complete: true, volume: 100, open: 1.1008, high: 1.101, low: 1.1, close: 1.1006 }

  it('passes a genuine bullish rejection candle', () => {
    const candle: Candle = { time: 't1', complete: true, volume: 100, open: 1.1005, high: 1.1017, low: 1.0985, close: 1.1015 }
    expect(checkRejectionCandle(candle, priorCandle, 'LONG').pass).toBe(true)
  })

  it('fails a candle with an insufficient lower wick', () => {
    const candle: Candle = { time: 't1', complete: true, volume: 100, open: 1.1005, high: 1.1017, low: 1.0995, close: 1.1015 }
    const result = checkRejectionCandle(candle, priorCandle, 'LONG')
    expect(result.pass).toBe(false)
    expect(result.reason).toMatch(/lower wick/)
  })

  it('fails an incomplete candle regardless of shape', () => {
    const candle: Candle = { time: 't1', complete: false, volume: 100, open: 1.1005, high: 1.1017, low: 1.0985, close: 1.1015 }
    const result = checkRejectionCandle(candle, priorCandle, 'LONG')
    expect(result.pass).toBe(false)
    expect(result.reason).toMatch(/not yet complete/)
  })

  // 2026-07-29 doji hole fix (01_FUNDAMENTALS.md:174 "Doji = ignore"). Before the fix, only the
  // wick check ran -- since body = |close - open|, a near-zero body satisfies "wick >= 1.5x body"
  // almost trivially, so a marginally-positive-body near-doji passed on essentially any wick. Each
  // fixture below is deliberately shaped to ALSO satisfy the old wick/close-only conditions, so a
  // regression back to the old logic would flip these from fail to pass.
  it('rejects a doji candle even though it would satisfy the old wick-only check (LONG)', () => {
    // body 0.0001, range 0.004 -> 2.5% of range, well under the 10% doji threshold. lowerWick
    // 0.0025 >= 1.5*0.0001 (0.00015), close > open, close > prior open -- would have passed pre-fix.
    const dojiPrior: Candle = { time: 't0', complete: true, volume: 100, open: 1.099, high: 1.1, low: 1.098, close: 1.0995 }
    const doji: Candle = { time: 't1', complete: true, volume: 100, open: 1.1005, high: 1.102, low: 1.098, close: 1.1006 }
    const result = checkRejectionCandle(doji, dojiPrior, 'LONG')
    expect(result.pass).toBe(false)
    expect(result.reason).toMatch(/doji/i)
  })

  it('rejects a doji candle even though it would satisfy the old wick-only check (SHORT)', () => {
    // Mirror of the LONG case: body 0.0001, range 0.004 -> 2.5%, doji. upperWick 0.0014 >=
    // 1.5*0.0001, close < open, close < prior open -- would have passed pre-fix.
    const dojiPrior: Candle = { time: 't0', complete: true, volume: 100, open: 1.101, high: 1.1015, low: 1.1, close: 1.1008 }
    const doji: Candle = { time: 't1', complete: true, volume: 100, open: 1.1006, high: 1.102, low: 1.098, close: 1.1005 }
    const result = checkRejectionCandle(doji, dojiPrior, 'SHORT')
    expect(result.pass).toBe(false)
    expect(result.reason).toMatch(/doji/i)
  })

  it('still passes a genuine bearish rejection candle with a real body (no regression)', () => {
    // Bearish mirror of the "genuine bullish rejection candle" fixture above: body 0.001, upper
    // wick 0.002 (>= 1.5x body), close < open, close < prior open (1.1008, reusing priorCandle).
    const candle: Candle = { time: 't1', complete: true, volume: 100, open: 1.1015, high: 1.1035, low: 1.1003, close: 1.1005 }
    expect(checkRejectionCandle(candle, priorCandle, 'SHORT').pass).toBe(true)
  })

  it('passes a candle just above the doji threshold -- pins the boundary at DOJI_BODY_RATIO (10%)', () => {
    // body 0.00101, range 0.01 -> exactly 10.1% of range, just over the strict-less-than 10%
    // cutoff, so isDoji is false and the wick/close checks (which this candle also satisfies)
    // decide the outcome.
    const prior: Candle = { time: 't0', complete: true, volume: 100, open: 1.1, high: 1.1005, low: 1.0995, close: 1.1 }
    const candle: Candle = { time: 't1', complete: true, volume: 100, open: 1.105, high: 1.113, low: 1.103, close: 1.10601 }
    const result = checkRejectionCandle(candle, prior, 'LONG')
    expect(result.pass).toBe(true)
  })
})

describe('checkStopBeyondZone', () => {
  const zoneCandles: Candle[] = [
    { time: 't0', complete: true, volume: 0, open: 1.0995, high: 1.101, low: 1.0995, close: 1.101 },
    { time: 't1', complete: true, volume: 0, open: 1.0997, high: 1.1012, low: 1.0997, close: 1.1012 },
  ]

  it('passes a stop beyond the zone wick extreme (LONG)', () => {
    expect(checkStopBeyondZone(zoneCandles, { lo: 1.1, hi: 1.102 }, 1.098, 'LONG').pass).toBe(true)
  })

  it('fails a stop that sits inside the tested zone range (LONG)', () => {
    const result = checkStopBeyondZone(zoneCandles, { lo: 1.1, hi: 1.102 }, 1.0999, 'LONG')
    expect(result.pass).toBe(false)
    expect(result.reason).toMatch(/wick extreme/)
  })
})

describe('checkNews', () => {
  const now = new Date('2026-07-15T09:00:00.000Z')

  it('FAILs a high-impact event inside the 30-min no-entry window', () => {
    const events: CalendarEvent[] = [
      { title: 'UK CPI', country: 'GBP', date: '2026-07-15T09:15:00.000Z', impact: 'High', forecast: '', previous: '' },
    ]
    const { failures } = checkNews(events, ['GBP', 'USD'], now)
    expect(failures.some((f) => f.includes('UK CPI'))).toBe(true)
  })

  it('WARNs (not FAILs) an event inside the hold-window but outside the 30-min block', () => {
    const events: CalendarEvent[] = [
      { title: 'FOMC', country: 'USD', date: '2026-07-15T18:00:00.000Z', impact: 'High', forecast: '', previous: '' },
    ]
    const { failures, warnings } = checkNews(events, ['GBP', 'USD'], now)
    expect(failures).toHaveLength(0)
    expect(warnings.some((w) => w.includes('FOMC'))).toBe(true)
  })

  it('ignores low-impact events and events on unrelated currencies', () => {
    const events: CalendarEvent[] = [
      { title: 'JPY minor data', country: 'JPY', date: '2026-07-15T09:10:00.000Z', impact: 'High', forecast: '', previous: '' },
      { title: 'GBP low impact', country: 'GBP', date: '2026-07-15T09:10:00.000Z', impact: 'Low', forecast: '', previous: '' },
    ]
    const { failures, warnings } = checkNews(events, ['GBP', 'USD'], now)
    expect(failures).toHaveLength(0)
    expect(warnings).toHaveLength(0)
  })
})

describe('validateSetup (orchestrator, injected deps)', () => {
  const h1Candles: Candle[] = [
    { time: '2026-07-15T08:00:00.000Z', complete: true, volume: 100, open: 1.1008, high: 1.101, low: 1.1, close: 1.1006 },
    { time: '2026-07-15T09:00:00.000Z', complete: true, volume: 100, open: 1.1005, high: 1.1017, low: 1.0985, close: 1.1015 },
  ]

  // Strictly increasing H4 highs -> zero fractal swing highs -> distribution guard can't fire.
  // All candles' [low,high] overlap the zone, with the lowest low (1.0995) safely above the stop.
  const h4Highs = [1.101, 1.1012, 1.1014, 1.1016, 1.1018, 1.102, 1.1022, 1.1024]
  const h4Lows = [1.0995, 1.0997, 1.0999, 1.1001, 1.1003, 1.1005, 1.1007, 1.1009]
  const h4Candles: Candle[] = h4Highs.map((high, i) => ({
    time: `2026-07-1${i}T00:00:00.000Z`,
    complete: true,
    volume: 100,
    open: h4Lows[i],
    high,
    low: h4Lows[i],
    close: high,
  }))

  const goldenSetup: ValidateSetupInput = {
    instrument: 'EUR_USD',
    direction: 'LONG',
    structureClaim: 'HH/HL',
    zone: { lo: 1.1, hi: 1.102 },
    factors: [
      { name: 'fib 61.8%', level: 1.101 },
      { name: 'wick S/R', level: 1.1005 },
    ],
    entry: 1.1015,
    stop: 1.098,
    targets: [1.108, 1.115],
    rejectionCandleTime: '2026-07-15T09:00:00.000Z',
  }

  function makeDeps(now: Date) {
    return {
      now,
      fetchCandles: async (_instrument: string, granularity: string) => {
        if (granularity === 'H1') return h1Candles
        if (granularity === 'H4') return h4Candles
        return []
      },
      fetchCalendar: async () => [] as CalendarEvent[],
      fetchPrice: async () => ({ bid: 1.1014, ask: 1.1016 }),
    }
  }

  it('PASSes a fully valid setup with every check satisfied', async () => {
    // 2026-07-15 09:05 UTC is a Wednesday within the London session (EUR_USD rates BEST there).
    const result = await validateSetup(goldenSetup, makeDeps(new Date('2026-07-15T09:05:00.000Z')))
    expect(result.verdict).toBe('PASS')
    expect(result.failures).toHaveLength(0)
    expect(result.effectiveScore).toBe(2)
    expect(result.computed.rrT1).toBeCloseTo(1.857, 3)
    expect(result.computed.rrT2).toBeCloseTo(3.857, 3)
    expect(result.computed.rrT3).toBeNull()
    expect(result.sessionFitness).toBe('BEST')
  })

  it('FAILs the same setup when the session is AVOID (Tokyo, EUR/USD)', async () => {
    // 2026-07-15 02:00 UTC is Tokyo/Sydney -- EUR_USD rates AVOID there.
    const result = await validateSetup(goldenSetup, makeDeps(new Date('2026-07-15T02:00:00.000Z')))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.some((f) => f.includes('AVOID'))).toBe(true)
    expect(result.nextBestSession?.session).toBe('london')
  })

  it('FAILs on the Friday cutoff regardless of everything else being valid', async () => {
    const result = await validateSetup(goldenSetup, makeDeps(new Date('2026-07-17T19:00:00.000Z')))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.some((f) => f.includes('Friday cutoff'))).toBe(true)
  })

  it('FAILs on a bad R:R even when everything else is valid', async () => {
    const badRR: ValidateSetupInput = { ...goldenSetup, targets: [1.102, 1.103] } // tiny targets, bad R:R
    const result = await validateSetup(badRR, makeDeps(new Date('2026-07-15T09:05:00.000Z')))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.some((f) => f.includes('rrT1'))).toBe(true)
  })

  it('FAILs a chopped zone independently of the scanner (2026-07-16 fix) -- the model claiming a zone directly must still clear the chop-decay check', async () => {
    // 30 recent H1 candles, 25 touching the claimed zone [1.1, 1.102] -- reproduces the
    // USD/JPY-style false positive for a zone claimed directly via log_recommendation, never
    // having passed through run_confluence_scan's own filter.
    const choppedH1: Candle[] = Array.from({ length: 30 }, (_, i) => {
      const touching = i < 25
      return {
        time: `chop${i}`,
        complete: true,
        volume: 10,
        low: touching ? 1.0995 : 1.103,
        high: touching ? 1.1025 : 1.104,
        open: touching ? 1.1 : 1.1035,
        close: touching ? 1.101 : 1.1038,
      }
    })
    const deps = {
      now: new Date('2026-07-15T09:05:00.000Z'),
      fetchCandles: async (_instrument: string, granularity: string, options?: { count?: number; from?: string; to?: string }) => {
        if (granularity === 'H1' && options?.count === 30) return choppedH1 // the chop-check fetch
        if (granularity === 'H1') return h1Candles // the narrow rejection-candle window
        if (granularity === 'H4') return h4Candles
        return []
      },
      fetchCalendar: async () => [] as CalendarEvent[],
      fetchPrice: async () => ({ bid: 1.1014, ask: 1.1016 }),
    }
    const result = await validateSetup(goldenSetup, deps)
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.some((f) => f.includes('Chop-decay guard'))).toBe(true)
  })

  it('PASSes the golden setup unaffected when the chop-check fetch errors (degrades to a warning)', async () => {
    const deps = {
      now: new Date('2026-07-15T09:05:00.000Z'),
      fetchCandles: async (_instrument: string, granularity: string, options?: { count?: number; from?: string; to?: string }) => {
        if (granularity === 'H1' && options?.count === 30) throw new Error('OANDA 503')
        if (granularity === 'H1') return h1Candles
        if (granularity === 'H4') return h4Candles
        return []
      },
      fetchCalendar: async () => [] as CalendarEvent[],
      fetchPrice: async () => ({ bid: 1.1014, ask: 1.1016 }),
    }
    const result = await validateSetup(goldenSetup, deps)
    expect(result.verdict).toBe('PASS')
    expect(result.warnings.some((w) => w.includes('chop-decay check'))).toBe(true)
  })

  // Phase-3 exhaustion wiring (2026-07-29): checkPhase3Exhaustion (news-phases.ts) was fully built
  // and tested but never called by anything. It's now surfaced as a warning ONLY (never a
  // failures[] entry, never able to flip `verdict`) whenever there's a relevant fresh/
  // continuation-window high-impact event for the pair. This fixture (8 H1 candles) is
  // deliberately shaped so checkPhase3Exhaustion reads CONFIRMED against the golden setup's tight
  // zone [1.1, 1.102]: idx6 (low 1.0985, high 1.1020) is the only candle overlapping the zone, has
  // a bullish rejection shape (lowerWick 0.0023 >= 1.5x body 0.0009, close > open), and is also a
  // confirmed swing low (lookaround=1) at 1.0985 -- HIGHER than the earlier swing low at idx1
  // (1.0950) -- so all three of checkPhase3Exhaustion's conditions (zone reached, rejection candle
  // closed at it, higher-low forming) are met. Verified by hand against findSwingLows's exact
  // neighbor-comparison algorithm (swings.ts) -- idx2..idx5 are deliberately monotonic enough that
  // none of them independently qualify as a swing low, so idx1/idx6 stay the ONLY two swings (the
  // check only reads the LAST two).
  const phase3ConfirmedH1: Candle[] = [
    { time: 'p0', complete: true, volume: 100, open: 1.1082, high: 1.109, low: 1.108, close: 1.1086 },
    { time: 'p1', complete: true, volume: 100, open: 1.0958, high: 1.0965, low: 1.095, close: 1.0955 }, // swing low #1 (1.0950)
    { time: 'p2', complete: true, volume: 100, open: 1.1072, high: 1.108, low: 1.107, close: 1.1078 },
    { time: 'p3', complete: true, volume: 100, open: 1.1078, high: 1.1085, low: 1.1075, close: 1.1082 },
    { time: 'p4', complete: true, volume: 100, open: 1.1068, high: 1.1075, low: 1.1065, close: 1.1072 },
    { time: 'p5', complete: true, volume: 100, open: 1.1062, high: 1.107, low: 1.106, close: 1.1067 },
    { time: 'p6', complete: true, volume: 100, open: 1.1008, high: 1.102, low: 1.0985, close: 1.1017 }, // zone touch + rejection + swing low #2 (1.0985 > 1.0950)
    { time: 'p7', complete: true, volume: 100, open: 1.1042, high: 1.105, low: 1.104, close: 1.1046 },
  ]

  function depsWithNewsAndFixture(now: Date, events: CalendarEvent[]) {
    return {
      now,
      fetchCandles: async (_instrument: string, granularity: string, options?: { count?: number; from?: string; to?: string }) => {
        if (granularity === 'H1' && options?.count === 30) return phase3ConfirmedH1 // chop-decay + phase3 fetch
        if (granularity === 'H1') return h1Candles // narrow rejection-candle window
        if (granularity === 'H4') return h4Candles
        return []
      },
      fetchCalendar: async () => events,
      fetchPrice: async () => ({ bid: 1.1014, ask: 1.1016 }),
    }
  }

  it('surfaces a confirmed Phase-3 exhaustion read as a warning (never a failure) during the unblocked CONTINUATION_WINDOW phase', async () => {
    // Event released 5h before `now` -- squarely in CONTINUATION_WINDOW (3h-13h), which
    // newsPhaseGuard does NOT block (only IMPULSE/CORRECTION are blocked).
    const events: CalendarEvent[] = [
      { title: 'Retail Sales', country: 'USD', date: '2026-07-15T04:05:00.000Z', impact: 'high', forecast: '', previous: '' },
    ]
    const result = await validateSetup(goldenSetup, depsWithNewsAndFixture(new Date('2026-07-15T09:05:00.000Z'), events))
    expect(result.verdict).toBe('PASS')
    expect(result.failures).toHaveLength(0)
    expect(result.warnings.some((w) => /Phase-3 exhaustion confirmed/.test(w))).toBe(true)
  })

  it('does NOT let a confirmed Phase-3 exhaustion read override the CORRECTION-phase hard block -- verdict unchanged, warning-only', async () => {
    // Event released 2h before `now` -- squarely in CORRECTION (90min-3h), which newsPhaseGuard
    // DOES hard-block regardless of exhaustion. Same confirmed-exhaustion fixture as above: proves
    // the wiring is informational only and cannot flip a FAIL to a PASS, which was explicitly OUT
    // OF SCOPE for this change.
    const events: CalendarEvent[] = [
      { title: 'CPI y/y', country: 'USD', date: '2026-07-15T07:05:00.000Z', impact: 'high', forecast: '', previous: '' },
    ]
    const result = await validateSetup(goldenSetup, depsWithNewsAndFixture(new Date('2026-07-15T09:05:00.000Z'), events))
    expect(result.verdict).toBe('FAIL')
    expect(result.failures.some((f) => f.includes('News-phase guard'))).toBe(true)
    expect(result.failures.some((f) => /Phase-3/i.test(f))).toBe(false)
    expect(result.warnings.some((w) => /Phase-3 exhaustion confirmed/.test(w))).toBe(true)
  })
})

describe('checkZoneOrigin — the 2026-07-14 zone-drift guard', () => {
  it('WARNs on the exact 07-14 GBP/USD redraw: claimed 1.34085-1.34509 vs mechanical 1.33839-1.34120', () => {
    const { failures, warnings } = checkZoneOrigin({ lo: 1.34085, hi: 1.34509 }, { lo: 1.33839, hi: 1.3412 })
    expect(failures).toHaveLength(0)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/redrawn|widened/)
  })

  it('FAILs a claimed zone with zero overlap with the mechanical zone', () => {
    const { failures } = checkZoneOrigin({ lo: 1.35, hi: 1.352 }, { lo: 1.33839, hi: 1.3412 })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatch(/does not overlap/)
  })

  it('passes a claimed zone that matches or sits mostly inside the mechanical zone', () => {
    expect(checkZoneOrigin({ lo: 1.33839, hi: 1.3412 }, { lo: 1.33839, hi: 1.3412 }).warnings).toHaveLength(0)
    expect(checkZoneOrigin({ lo: 1.339, hi: 1.341 }, { lo: 1.33839, hi: 1.3412 }).failures).toHaveLength(0)
  })

  it('is skipped (no failures/warnings) when no mechanical zone can be derived', () => {
    const result = checkZoneOrigin({ lo: 1.34, hi: 1.342 }, undefined)
    expect(result.failures).toHaveLength(0)
    expect(result.warnings).toHaveLength(0)
  })
})

describe('checkZoneOrigin — provisional zone acceptance (2026-07-15 freshness fix)', () => {
  it('accepts a claimed zone matching only the provisional (fresh-swing) zone', () => {
    // The 2026-07-15 EUR/USD shape: confirmed base 170 pips lower, fresh sweep base at 1.1406.
    const result = checkZoneOrigin(
      { lo: 1.1406, hi: 1.1417 },
      { lo: 1.13775, hi: 1.13889 }, // confirmed — no overlap
      { lo: 1.1405, hi: 1.1418 }, // provisional — overlaps
    )
    expect(result.failures).toHaveLength(0)
    expect(result.warnings).toHaveLength(0)
  })

  it('still fails when the claimed zone matches neither confirmed nor provisional zone', () => {
    const result = checkZoneOrigin(
      { lo: 1.34, hi: 1.3418 },
      { lo: 1.3379, hi: 1.3388 },
      { lo: 1.336, hi: 1.337 },
    )
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatch(/does not overlap any mechanical swing-origin zone/)
  })
})
