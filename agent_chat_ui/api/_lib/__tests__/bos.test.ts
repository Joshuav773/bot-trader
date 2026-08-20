import { describe, expect, it } from 'vitest'
import { detectBos, findBosSetup, findFirstEntryAfterBos, pickMoreRecentBreak, type BosEvent, type BosSetup } from '../bos.js'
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

// ── COMBINED fixture: BOTH a SHORT and a LONG break qualify at once, LONG more recent ──────
//
// Real-world motivating case (live USD_CHF H1, 2026-08-06): price reversed from a downtrend into
// an uptrend, leaving a stale bearish structural break (14 bars old) sitting alongside a fresh
// bullish one (8 bars old), both within STALE_BOS_BARS. This is ordinary trending price action,
// not a synthetic/pathological edge case -- the pre-fix code checked the SHORT branch first and
// returned immediately, so it always reported the stale SHORT regardless of which break was
// actually more recent.
//
// LOW-field structure (Higher Low -> SHORT candidate): reuses the existing uptrend fixture's
// anchors (idx2 earlier low, idx7 genuine Higher Low at 1.105) and its break at idx12/13.
// HIGH-field structure (Lower High -> LONG candidate): layered on top in a value band (1.20+) far
// above the low-field's band (1.10-1.115) so the two fractal structures cannot cross-contaminate
// each other's swing detection -- idx4 (1.220, earlier high), idx9 (1.215, genuine Lower High),
// break at idx20/21 (more recent than the SHORT break at idx12/13).
const bothQualifyStructure: Record<number, Partial<OhlcCandle>> = {
  ...uptrendStructure, // idx2 (1.10), idx7 (1.105 HL)
  4: { open: 1.148, close: 1.149, low: 1.145, high: 1.22 }, // earlier high (LONG candidate)
  9: { open: 1.146, close: 1.147, low: 1.144, high: 1.215 }, // genuine Lower High (1.215 < 1.220)
}

const longBreakFresher: Record<number, Partial<OhlcCandle>> = {
  20: { open: 1.213, close: 1.217, low: 1.2125, high: 1.218 },
  21: { open: 1.217, close: 1.222, low: 1.216, high: 1.2225 },
}

function bothQualifyCandles(length = 26): OhlcCandle[] {
  return buildH4({ ...bothQualifyStructure, ...validBreak, ...longBreakFresher }, length)
}

describe('detectBos -- BOTH a SHORT and a LONG break qualify at once (ordinary trend reversal, not a synthetic edge case)', () => {
  // Age at length=26: SHORT break ends at idx13 -> age = 26-1-13 = 12. LONG break ends at idx21
  // -> age = 26-1-21 = 4. LONG is strictly more recent, so the FIXED detector must return it even
  // though the SHORT branch is evaluated too. (Pre-fix, this fixture reproduced the bug: SHORT was
  // checked first and returned immediately, ignoring the fresher LONG -- verified separately by
  // running this exact fixture against the pre-fix code, which returned the stale SHORT.)
  it('returns the LONG break because its second break candle is more recent, not the stale SHORT', () => {
    const candles = bothQualifyCandles()
    const bos = detectBos(candles)
    expect(bos).toEqual<BosEvent>({
      brokenDirection: 'DOWNTREND',
      newDirection: 'LONG',
      level: 1.215,
      levelTime: 't9',
      breakCandleTimes: ['t20', 't21'],
    })
  })

  // Isolates the SHORT candidate to prove it's a genuine qualifying break in its own right (not
  // an artifact of the fixture) -- trimming the array before the LONG break exists at all must
  // still detect and return the SHORT.
  it('sanity: trimmed to before the LONG break exists, the same SHORT structure is still detected', () => {
    const candles = bothQualifyCandles().slice(0, 18)
    expect(detectBos(candles)).toEqual<BosEvent>({
      brokenDirection: 'UPTREND',
      newDirection: 'SHORT',
      level: 1.105,
      levelTime: 't7',
      breakCandleTimes: ['t12', 't13'],
    })
  })

  // Regression: a lone SHORT break (no competing LONG candidate at all) must still return SHORT
  // after the fix -- evaluating both branches doesn't change the single-candidate case.
  it('regression: a lone SHORT break (no LONG candidate) still returns SHORT', () => {
    expect(detectBos(uptrendBosAndEntryCandles())).toEqual<BosEvent>({
      brokenDirection: 'UPTREND',
      newDirection: 'SHORT',
      level: 1.105,
      levelTime: 't7',
      breakCandleTimes: ['t12', 't13'],
    })
  })

  // Regression: a lone LONG break (no competing SHORT candidate) still returns LONG.
  it('regression: a lone LONG break (no SHORT candidate) still returns LONG', () => {
    expect(detectBos(downtrendBosAndEntryCandles())).toEqual<BosEvent>({
      brokenDirection: 'DOWNTREND',
      newDirection: 'LONG',
      level: 1.128,
      levelTime: 't7',
      breakCandleTimes: ['t12', 't13'],
    })
  })
})

describe('pickMoreRecentBreak -- the tie-break rule in isolation', () => {
  const shortEvent: BosEvent = { brokenDirection: 'UPTREND', newDirection: 'SHORT', level: 1.1, levelTime: 't1', breakCandleTimes: ['t5', 't6'] }
  const longEvent: BosEvent = { brokenDirection: 'DOWNTREND', newDirection: 'LONG', level: 1.2, levelTime: 't2', breakCandleTimes: ['t8', 't9'] }

  it('picks the candidate with the smaller age (more recent), regardless of direction', () => {
    expect(pickMoreRecentBreak({ event: shortEvent, age: 10 }, { event: longEvent, age: 3 })).toEqual(longEvent)
    expect(pickMoreRecentBreak({ event: shortEvent, age: 3 }, { event: longEvent, age: 10 })).toEqual(shortEvent)
  })

  // An exact age tie can't actually arise from detectBos's real candle scanning: it would require
  // both candidates' second break candle to be the SAME array index, which findConsecutiveBreak
  // can never produce for opposite directions -- that candle would have to be simultaneously
  // bearish (close < open, required for the SHORT/uptrend-break candidate) and bullish (close >
  // open, required for the LONG/downtrend-break candidate), a contradiction. Tested directly here
  // anyway since the rule itself (SHORT wins on a tie, preserving the pre-fix ordering for this
  // theoretical case) is real code that should stay deterministic and covered.
  it('on an exact age tie, SHORT wins (deterministic; unreachable via real candles, see comment above)', () => {
    expect(pickMoreRecentBreak({ event: shortEvent, age: 5 }, { event: longEvent, age: 5 })).toEqual(shortEvent)
  })

  it('returns the only candidate when the other is absent, and undefined when both are', () => {
    expect(pickMoreRecentBreak({ event: shortEvent, age: 5 }, undefined)).toEqual(shortEvent)
    expect(pickMoreRecentBreak(undefined, { event: longEvent, age: 5 })).toEqual(longEvent)
    expect(pickMoreRecentBreak(undefined, undefined)).toBeUndefined()
  })
})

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

// ATR STOP FLOOR (2026-08-20) -- opt-in, intraday-only. The critical invariant is that omitting
// opts reproduces the pre-change stop byte-for-byte, since every H4 caller omits it and the
// measurement found the floor makes H4 WORSE (baseline +0.054R -> -0.007R at 2.0x).
describe('findFirstEntryAfterBos -- ATR stop floor', () => {
  it('leaves the stop byte-identical when no options are passed (H4 path must not change)', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const withoutOpts = findFirstEntryAfterBos(candles, bos, 'EUR_USD') as BosSetup
    const withEmptyOpts = findFirstEntryAfterBos(candles, bos, 'EUR_USD', {}) as BosSetup
    const withZero = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 0 }) as BosSetup
    expect(withEmptyOpts.stop).toBe(withoutOpts.stop)
    expect(withZero.stop).toBe(withoutOpts.stop)
    // and the structural stop is still exactly swing + buffer
    expect(withoutOpts.stop).toBeCloseTo(1.1252, 6)
  })

  it('widens the stop to the ATR floor when the structural stop is tighter, leaving entry and targets untouched', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const base = findFirstEntryAfterBos(candles, bos, 'EUR_USD') as BosSetup
    // A deliberately large multiple guarantees the floor binds on this fixture regardless of its
    // exact ATR, which is what we want to assert -- the mechanism, not a magic number.
    const floored = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 50 }) as BosSetup
    expect(Math.abs(floored.stop - floored.entry)).toBeGreaterThan(Math.abs(base.stop - base.entry))
    expect(floored.stop).toBeGreaterThan(base.stop) // SHORT: stop sits above entry, floor pushes it further up
    expect(floored.entry).toBe(base.entry)
    expect(floored.targets).toEqual(base.targets)
  })

  it('does NOT tighten a stop that is already wider than the floor', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const base = findFirstEntryAfterBos(candles, bos, 'EUR_USD') as BosSetup
    const tinyFloor = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 0.001 }) as BosSetup
    expect(tinyFloor.stop).toBe(base.stop)
  })

  it('applies the floor on the LONG side in the opposite direction', () => {
    const candles = downtrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const base = findFirstEntryAfterBos(candles, bos, 'EUR_USD') as BosSetup
    expect(base.direction).toBe('LONG')
    const floored = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 50 }) as BosSetup
    expect(floored.stop).toBeLessThan(base.stop) // LONG: stop below entry, floor pushes it further down
    expect(Math.abs(floored.stop - floored.entry)).toBeGreaterThan(Math.abs(base.stop - base.entry))
    expect(floored.entry).toBe(base.entry)
  })

  it('findBosSetup threads the option through to the entry derivation', () => {
    const candles = uptrendBosAndEntryCandles()
    const base = findBosSetup('EUR_USD', candles) as BosSetup
    const floored = findBosSetup('EUR_USD', candles, { atrStopFloorMult: 50 }) as BosSetup
    expect(floored.stop).not.toBe(base.stop)
    expect(floored.entry).toBe(base.entry)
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
    // leg = |level - entrySwing.price| = |1.105 - 1.125| = 0.02
    // targets = [level - leg, level - 1.5*leg] = [1.105 - 0.02, 1.105 - 0.03] = [1.085, 1.075]
    expect(s.targets[0]).toBeCloseTo(1.085, 6)
    expect(s.targets[1]).toBeCloseTo(1.075, 6)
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

  // TIMEFRAME-DERIVED BOUND (2026-07-27): findBosSetup/findFirstEntryAfterBos is reused UNMODIFIED
  // on H1 candles for the intraday-BOS variant (confluence.ts's bosSetupIntraday,
  // validate-bos-intraday.ts). The real-time freshness bound used to be a hardcoded
  // ENTRY_FRESHNESS_WINDOW * 4 (an H4 bar width), which stayed a 12-hour bound even when the
  // candles passed in are H1 -- 4x too loose to catch the same weekend-defeat failure mode on that
  // timeframe. The bound is now derived from the candles' own minimum consecutive gap. This fixture
  // spaces indices 17-19 one hour apart (min gap 1h -> bound 3 * 1h = 3h) with the entry swing (t17)
  // ~5 real hours before the last candle (t19) -- bar-count-fresh (index 17 sits right at
  // freshCutoff), but real-time stale under the derived 3h bound. Under the OLD hardcoded 12h bound
  // this would have wrongly been accepted.
  it('rejects an H1-spaced entry swing that is bar-count-fresh but ~5 real hours old (the bug this fixes)', () => {
    const candles = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' } // entry swing
      if (i === 18) return { ...c, time: '2026-07-17T14:00:00Z' } // +1h -- sets the derived interval
      if (i === 19) return { ...c, time: '2026-07-17T18:00:00Z' } // +4h more -- last candle, ~5h after t17
      return c
    })
    const bos = detectBos(candles) as BosEvent
    expect(bos).toBeDefined()
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeUndefined()
  })

  // Control for the test above: same H1 spacing (derived bound stays 3h), but the entry swing is
  // only ~2 real hours old -- inside the bound, so it must still be accepted. Confirms the derived
  // bound isn't simply always-reject on a fine timeframe.
  it('accepts the same H1-spaced entry swing when it is only ~2 real hours old', () => {
    const candles = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' } // entry swing
      if (i === 18) return { ...c, time: '2026-07-17T14:00:00Z' } // +1h
      if (i === 19) return { ...c, time: '2026-07-17T15:00:00Z' } // +1h more -- last candle, ~2h after t17
      return c
    })
    const bos = detectBos(candles) as BosEvent
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeDefined()
  })

  // H4 regression: with genuinely H4-spaced candles the derived interval must still be 4h, giving
  // the ORIGINAL 12-hour bound (3 * 4h) -- no published H4 backtest number may change from this fix.
  // Explicit boundary check: ~8h old (inside 12h) accepted, ~16h old (outside 12h) rejected.
  it('H4 regression: derived bound stays 12h -- ~8h-old swing accepted, ~16h-old swing rejected', () => {
    const accepted = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' } // entry swing
      if (i === 18) return { ...c, time: '2026-07-17T17:00:00Z' } // +4h -- sets the derived interval
      if (i === 19) return { ...c, time: '2026-07-17T21:00:00Z' } // +4h more -- last candle, ~8h after t17
      return c
    })
    const acceptedBos = detectBos(accepted) as BosEvent
    expect(findFirstEntryAfterBos(accepted, acceptedBos, 'EUR_USD')).toBeDefined()

    const rejected = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' } // entry swing
      if (i === 18) return { ...c, time: '2026-07-17T17:00:00Z' } // +4h -- sets the derived interval (min gap)
      if (i === 19) return { ...c, time: '2026-07-18T05:00:00Z' } // +12h more -- last candle, ~16h after t17
      return c
    })
    const rejectedBos = detectBos(rejected) as BosEvent
    expect(findFirstEntryAfterBos(rejected, rejectedBos, 'EUR_USD')).toBeUndefined()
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
    // leg = |level - entrySwing.price| = |1.128 - 1.108| = 0.02
    // targets = [level + leg, level + 1.5*leg] = [1.128 + 0.02, 1.128 + 0.03] = [1.148, 1.158]
    expect(s.targets[0]).toBeCloseTo(1.148, 6)
    expect(s.targets[1]).toBeCloseTo(1.158, 6)
  })

  // 2026-08-03: targets must be a measured-move projection BEYOND the level, not the level itself
  // (the old formula's T1 was the level -- a zero-projection round trip back to the price the
  // trade already broke through). Both targets strictly beyond the level, on the correct side.
  it('projects both targets strictly beyond the level, in the direction of the trade', () => {
    const shortCandles = uptrendBosAndEntryCandles()
    const shortBos = detectBos(shortCandles) as BosEvent
    const shortSetup = findFirstEntryAfterBos(shortCandles, shortBos, 'EUR_USD') as BosSetup
    // SHORT: level 1.105 -- both targets below (further from entry than) the level.
    expect(shortSetup.targets[0]).toBeLessThan(shortBos.level)
    expect(shortSetup.targets[1]).toBeLessThan(shortSetup.targets[0])

    const longCandles = downtrendBosAndEntryCandles()
    const longBos = detectBos(longCandles) as BosEvent
    const longSetup = findFirstEntryAfterBos(longCandles, longBos, 'EUR_USD') as BosSetup
    // LONG: level 1.128 -- both targets above (further from entry than) the level.
    expect(longSetup.targets[0]).toBeGreaterThan(longBos.level)
    expect(longSetup.targets[1]).toBeGreaterThan(longSetup.targets[0])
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
