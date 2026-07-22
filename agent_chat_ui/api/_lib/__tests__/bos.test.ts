import { describe, expect, it } from 'vitest'
import { detectBos, findBosSetup, findFirstEntryAfterBos, type BosEvent, type BosSetup } from '../bos.js'
import type { OhlcCandle } from '../swings.js'

// Shared fixture technique (same as continuation.test.ts / confluence.test.ts): flat spacer
// candles at BASE_HIGH/BASE_LOW everywhere except explicit anchor indices, so no stray fractals
// form. `lookaround` defaults to 2, so every anchor needs at least 2 spacer candles on both sides
// to confirm.
const BASE_HIGH = 1.12
const BASE_LOW = 1.115
const SPACER_OPEN = 1.117
const SPACER_CLOSE = 1.118

function buildH4(anchors: Record<number, Partial<OhlcCandle>>, length: number): OhlcCandle[] {
  return Array.from({ length }, (_, i) => {
    const a = anchors[i]
    return {
      time: `t${i}`,
      high: a?.high ?? BASE_HIGH,
      low: a?.low ?? BASE_LOW,
      open: a?.open ?? SPACER_OPEN,
      close: a?.close ?? SPACER_CLOSE,
    }
  })
}

// ── UPTREND fixture (breaks into SHORT) ──────────────────────────────────
//
// idx2: swing low (1.1000) -- the earlier, lower low.
// idx7: swing low (1.1050) -- a genuine Higher Low (1.1050 > 1.1000), so this is the level.
const uptrendStructure: Record<number, Partial<OhlcCandle>> = {
  2: { open: 1.108, high: 1.115, low: 1.1, close: 1.11 },
  7: { open: 1.11, high: 1.115, low: 1.105, close: 1.113 },
}

// idx12, idx13: two consecutive bearish candles whose CLOSES both fall fully below 1.1050 --
// a real BOS.
const validBreak: Record<number, Partial<OhlcCandle>> = {
  12: { open: 1.106, high: 1.1065, low: 1.101, close: 1.102 },
  13: { open: 1.1015, high: 1.1018, low: 1.096, close: 1.098 },
}

// idx17: a fractal swing high at 1.1250 (well above BASE_HIGH so it stands out, and above the
// broken level 1.1050) -- the retest-and-reject high that becomes the first entry.
const validEntry: Record<number, Partial<OhlcCandle>> = {
  17: { open: 1.122, high: 1.125, low: 1.118, close: 1.12 },
}

function uptrendBosAndEntryCandles(length = 20): OhlcCandle[] {
  return buildH4({ ...uptrendStructure, ...validBreak, ...validEntry }, length)
}

// ── DOWNTREND fixture (breaks into LONG) -- mirror of the above ─────────
//
// idx2: swing high (1.1320) -- the earlier, higher high.
// idx7: swing high (1.1280) -- a genuine Lower High (1.1280 < 1.1320), so this is the level.
const downtrendStructure: Record<number, Partial<OhlcCandle>> = {
  2: { open: 1.128, high: 1.132, low: 1.12, close: 1.126 },
  7: { open: 1.124, high: 1.128, low: 1.118, close: 1.121 },
}

// idx12, idx13: two consecutive bullish candles whose CLOSES both close fully above 1.1280.
const validDowntrendBreak: Record<number, Partial<OhlcCandle>> = {
  12: { open: 1.127, high: 1.1305, low: 1.1265, close: 1.13 },
  13: { open: 1.1302, high: 1.133, low: 1.1298, close: 1.132 },
}

// idx17: a fractal swing low at 1.1080 (below BASE_LOW, and below the broken level 1.1280) --
// the retest-and-reject low that becomes the first entry.
const validDowntrendEntry: Record<number, Partial<OhlcCandle>> = {
  17: { open: 1.115, high: 1.117, low: 1.108, close: 1.112 },
}

function downtrendBosAndEntryCandles(length = 20): OhlcCandle[] {
  return buildH4({ ...downtrendStructure, ...validDowntrendBreak, ...validDowntrendEntry }, length)
}

describe('detectBos -- uptrend break (-> SHORT)', () => {
  it('detects a valid BOS: two bearish closes fully below the Higher Low', () => {
    const bos = detectBos(uptrendBosAndEntryCandles())
    expect(bos).toEqual<BosEvent>({
      brokenDirection: 'UPTREND',
      newDirection: 'SHORT',
      level: 1.105,
      levelTime: 't7',
      breakCandleTimes: ['t12', 't13'],
    })
  })

  it('"partial closes do NOT count": wicks pierce the HL but closes stay above it -- no BOS', () => {
    const partialCloseBreak: Record<number, Partial<OhlcCandle>> = {
      12: { open: 1.107, high: 1.1075, low: 1.101, close: 1.1055 }, // wick to 1.101, close 1.1055 > level
      13: { open: 1.1058, high: 1.106, low: 1.1005, close: 1.1052 }, // wick to 1.1005, close 1.1052 > level
    }
    const candles = buildH4({ ...uptrendStructure, ...partialCloseBreak }, 20)
    expect(detectBos(candles)).toBeUndefined()
  })

  it('single-close-below (only one qualifying candle, not two consecutive) -- no BOS', () => {
    const singleClose: Record<number, Partial<OhlcCandle>> = {
      12: { open: 1.106, high: 1.1065, low: 1.101, close: 1.102 }, // bearish, closes below level
      13: { open: 1.1015, high: 1.1065, low: 1.101, close: 1.106 }, // bullish, closes above level -- breaks the streak
    }
    const candles = buildH4({ ...uptrendStructure, ...singleClose }, 20)
    expect(detectBos(candles)).toBeUndefined()
  })

  it('staleness bound: a break older than 30 completed H4 candles is not reported', () => {
    // Same break at t12/t13, but padded out to 50 candles -- age = 50 - 1 - 13 = 36 > 30.
    const candles = buildH4({ ...uptrendStructure, ...validBreak }, 50)
    expect(detectBos(candles)).toBeUndefined()
  })

  it('returns undefined when there is no fractal structure at all', () => {
    const flat: OhlcCandle[] = Array.from({ length: 15 }, (_, i) => ({ time: `t${i}`, high: 1, low: 1, open: 1, close: 1 }))
    expect(detectBos(flat)).toBeUndefined()
  })
})

describe('detectBos -- downtrend break (-> LONG), mirror', () => {
  it('detects a valid BOS: two bullish closes fully above the Lower High', () => {
    const bos = detectBos(downtrendBosAndEntryCandles())
    expect(bos).toEqual<BosEvent>({
      brokenDirection: 'DOWNTREND',
      newDirection: 'LONG',
      level: 1.128,
      levelTime: 't7',
      breakCandleTimes: ['t12', 't13'],
    })
  })
})

describe('findFirstEntryAfterBos -- SHORT (first Lower High after BOS)', () => {
  it('computes entry/stop/targets from the first confirmed swing high after the break', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD')
    expect(setup).toBeDefined()
    const s = setup as BosSetup
    expect(s.direction).toBe('SHORT')
    expect(s.entrySwing.index).toBe(17)
    expect(s.entrySwing.price).toBeCloseTo(1.125, 6)
    expect(s.entry).toBeCloseTo(1.12, 6) // close of the t17 candle
    // stop = entrySwing.price + 2 pips (pipSize('EUR_USD') = 0.0001) = 1.125 + 0.0002
    expect(s.stop).toBeCloseTo(1.1252, 6)
    // targets = [level, 2*level - entrySwing.price] = [1.105, 2*1.105 - 1.125] = [1.105, 1.085]
    expect(s.targets[0]).toBeCloseTo(1.105, 6)
    expect(s.targets[1]).toBeCloseTo(1.085, 6)
  })

  it('rejects a stale entry swing: confirmed more than 3 candles before the end of the array', () => {
    // Same break and entry swing, but padded to 25 candles -- freshCutoff = 25 - 3 = 22,
    // entrySwing.index (17) < 22, so it's stale even though the BOS itself is still fresh.
    const candles = uptrendBosAndEntryCandles(25)
    const bos = detectBos(candles) as BosEvent
    expect(bos).toBeDefined() // BOS itself is well within the 30-candle staleness bound
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeUndefined()
  })

  // Real-world case (2026-07-20): AUD_JPY and NZD_USD BOS alerts fired at 03:53 UTC Monday,
  // anchored on an entry swing from Friday 13:00 UTC. Bar-count freshness passed (only 2 real H4
  // candles print between a Friday-afternoon swing and Monday-morning "now" -- Friday 17:00 and
  // the Sunday-21:00 reopen candle -- so the swing still sat at array position length-3). Both
  // setups reversed within the first two H4 candles of the new week. This fixture reproduces the
  // exact bar-count/calendar-time mismatch: entrySwing.index passes the ENTRY_FRESHNESS_WINDOW
  // check, but the real gap between the swing and the last candle is ~63 hours, far past the
  // 12-hour (3 H4 bars) real-time bound the fix adds.
  it('rejects a bar-count-fresh entry swing whose real elapsed time spans a weekend gap', () => {
    const candles = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' } // entry swing, Friday
      if (i === 18) return { ...c, time: '2026-07-17T17:00:00Z' } // last pre-weekend candle
      if (i === 19) return { ...c, time: '2026-07-20T03:53:00Z' } // Monday "now" -- ~63h later
      return c
    })
    const bos = detectBos(candles) as BosEvent
    expect(bos).toBeDefined() // BOS itself (bar-count staleness, 30 bars) is unaffected
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeUndefined()
  })

  // Sanity check: the same fixture with normal 4h-spaced weekday timestamps (no weekend gap)
  // must still pass -- the real-time bound is a no-op mid-week, exactly as designed.
  it('still accepts the same bar-count-fresh swing when the elapsed real time is a normal weekday gap', () => {
    const candles = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' }
      if (i === 18) return { ...c, time: '2026-07-17T17:00:00Z' }
      if (i === 19) return { ...c, time: '2026-07-17T21:00:00Z' } // normal next H4 print, +8h total
      return c
    })
    const bos = detectBos(candles) as BosEvent
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeDefined()
  })

  it('returns undefined when the BOS cannot be located in the given candle set', () => {
    const candles = uptrendBosAndEntryCandles()
    const mismatchedBos: BosEvent = {
      brokenDirection: 'UPTREND',
      newDirection: 'SHORT',
      level: 1.105,
      levelTime: 't7',
      breakCandleTimes: ['tX', 'tY'],
    }
    expect(findFirstEntryAfterBos(candles, mismatchedBos, 'EUR_USD')).toBeUndefined()
  })
})

describe('findFirstEntryAfterBos -- LONG (first Higher Low after BOS), mirror', () => {
  it('computes entry/stop/targets from the first confirmed swing low after the break', () => {
    const candles = downtrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD')
    expect(setup).toBeDefined()
    const s = setup as BosSetup
    expect(s.direction).toBe('LONG')
    expect(s.entrySwing.index).toBe(17)
    expect(s.entrySwing.price).toBeCloseTo(1.108, 6)
    expect(s.entry).toBeCloseTo(1.112, 6) // close of the t17 candle
    // stop = entrySwing.price - 2 pips = 1.108 - 0.0002
    expect(s.stop).toBeCloseTo(1.1078, 6)
    // targets = [level, 2*level - entrySwing.price] = [1.128, 2*1.128 - 1.108] = [1.128, 1.148]
    expect(s.targets[0]).toBeCloseTo(1.128, 6)
    expect(s.targets[1]).toBeCloseTo(1.148, 6)
  })
})

describe('findBosSetup -- composed one-call form', () => {
  it('matches detectBos + findFirstEntryAfterBos for the SHORT case', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const expected = findFirstEntryAfterBos(candles, bos, 'EUR_USD')
    expect(findBosSetup('EUR_USD', candles)).toEqual(expected)
  })

  it('matches detectBos + findFirstEntryAfterBos for the LONG case', () => {
    const candles = downtrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const expected = findFirstEntryAfterBos(candles, bos, 'EUR_USD')
    expect(findBosSetup('EUR_USD', candles)).toEqual(expected)
  })

  it('returns undefined when there is no BOS at all', () => {
    const flat: OhlcCandle[] = Array.from({ length: 15 }, (_, i) => ({ time: `t${i}`, high: 1, low: 1, open: 1, close: 1 }))
    expect(findBosSetup('EUR_USD', flat)).toBeUndefined()
  })
})
