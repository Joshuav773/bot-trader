import { describe, expect, it } from 'vitest'
import { detectBos, findBosSetup, findFirstEntryAfterBos, pickMoreRecentBreak, type BosEvent, type BosSetup } from '../bos.js'
import { checkRR } from '../validate-setup.js'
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
    // mult 3 (this fixture's ATR14 is ~0.008, so floorDistance ~0.024) clearly widens the stop past
    // the ~0.0052 structural distance without tripping the degenerate-geometry guard (rewardT1
    // 0.035 / risk 0.024 ~= 1.46, comfortably above MIN_T1_REWARD_TO_STOP_RATIO's 0.25) -- this
    // test is about the widening mechanism leaving targets alone, not about the guard, which gets
    // its own dedicated test below. (A mult of 50 used to be used here to "guarantee the floor
    // binds regardless of exact ATR" -- but at that size it now trips the new guard and the setup
    // is rejected outright; see 'rejects a degenerate ATR-floor-vs-tiny-leg ticket outright' below.)
    const floored = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 3 }) as BosSetup
    expect(Math.abs(floored.stop - floored.entry)).toBeGreaterThan(Math.abs(base.stop - base.entry))
    expect(floored.stop).toBeGreaterThan(base.stop) // SHORT: stop sits above entry, floor pushes it further up
    expect(floored.entry).toBe(base.entry)
    expect(floored.targets).toEqual(base.targets)
  })

  // DEGENERATE-GEOMETRY GUARD (the leg-vs-widened-stop defect): once the ATR floor pushes the stop
  // far enough out that reward(T1) is only a tiny fraction of the risk, the ticket is not "thin,"
  // it's nonsensical (a target a fraction of a pip from entry) -- bos.ts now rejects it outright
  // rather than emitting it for a caller to display or a downstream gate to merely FAIL. mult 50 on
  // this fixture drives risk to ~0.4 against a fixed rewardT1 of 0.035 (ratio ~0.0875, far under
  // the 0.25 MIN_T1_REWARD_TO_STOP_RATIO threshold) -- exactly the real live-journal shape
  // (risk 23-39 pips / T1 reward 0.5-9.9 pips) this guard exists to catch.
  it('rejects a degenerate ATR-floor-vs-tiny-leg ticket outright instead of emitting a nonsensical target', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeDefined() // sanity: valid without the floor
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 50 })).toBeUndefined()
  })

  // The guard is scoped to ONLY the case where the ATR floor actually widened the stop -- H4
  // callers (which never pass atrStopFloorMult) must see zero behavioral change from it, however
  // small `leg` happens to be relative to the plain structural stop.
  it('does NOT apply the degenerate-geometry guard when no ATR floor is in play (H4 path unaffected)', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeDefined()
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 0 })).toBeDefined()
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
    // mult 3 (this fixture's ATR14 is ~0.0073) widens the stop without tripping the degenerate
    // guard (rewardT1 0.036 / risk ~0.0218 ~= 1.65) -- see the SHORT-side test above for why 50 is
    // no longer used here.
    const floored = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 3 }) as BosSetup
    expect(floored.stop).toBeLessThan(base.stop) // LONG: stop below entry, floor pushes it further down
    expect(Math.abs(floored.stop - floored.entry)).toBeGreaterThan(Math.abs(base.stop - base.entry))
    expect(floored.entry).toBe(base.entry)
  })

  it('findBosSetup threads the option through to the entry derivation', () => {
    const candles = uptrendBosAndEntryCandles()
    const base = findBosSetup('EUR_USD', candles) as BosSetup
    const floored = findBosSetup('EUR_USD', candles, { atrStopFloorMult: 3 }) as BosSetup
    expect(floored.stop).not.toBe(base.stop)
    expect(floored.entry).toBe(base.entry)
  })
})

// T2-EXIT-RESCUE REACHABILITY (the defect-1 fix). validate-bos.ts's T2-exit rescue retries the R:R
// check against T2 ALONE when the full [T1, T2] check fails -- but under the OLD formula
// (T2 = level +/- 1.5*leg) that retry could never succeed while the full check was failing: the
// reward ratio reward(T2)/reward(T1) was a near-constant ~1.25x regardless of the setup's own
// geometry, and rr(T2)/rr(T1) equals that same ratio (the shared `risk` denominator cancels), so
// rr(T2) >= 2.0 always implied rr(T1) >= 1.6 -- already past the full check's own 1.0 floor. These
// tests prove the fix opens a real window using bos.ts's OWN computed output (not hand-picked
// numbers) fed through the actual checkRR gate function. atrStopFloorMult is used purely as a
// convenient, realistic way to grow `risk` independently of `leg` on this fixture -- see bos.ts's
// ATR-floor comment for why real intraday setups routinely have this exact shape (a structural
// stop far below the pair's real volatility).
describe('T2-exit rescue reachability (checkRR against real findFirstEntryAfterBos output)', () => {
  it('produces a geometry where the full [T1,T2] check fails but T2 alone clears both floors', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    // mult 5 on this fixture: risk 0.04, rewardT1 0.035 -> rrT1 = 0.875 (fails the 1.0 floor).
    // T2 falls back to entry - 2.5*rewardT1, so rewardT2 = 2.5*0.035 = 0.0875 -> rrT2 = 2.1875
    // (clears the 2.0 floor) -- exactly the [0.8, 1.0) rescue window T2_FALLBACK_REWARD_MULTIPLE
    // (2.5) is designed to open.
    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 5 }) as BosSetup
    expect(setup).toBeDefined()

    const full = checkRR(setup.entry, setup.stop, setup.targets, setup.direction)
    expect(full.failures.length).toBeGreaterThan(0)
    expect(full.rrValues[0]).not.toBeNull()
    expect((full.rrValues[0] as number)).toBeLessThan(1.0) // rrT1 fails the floor

    const t2Only = checkRR(setup.entry, setup.stop, [setup.targets[1]], setup.direction)
    expect(t2Only.failures).toEqual([]) // T2 alone clears BOTH floors (it's the sole/last target)
    expect((t2Only.rrValues[0] as number)).toBeGreaterThanOrEqual(2.0)
  })

  it('still fails both the full check and the T2-only retry when neither target clears the floors', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    // mult 10: risk 0.08, rewardT1 0.035 -> rrT1 = 0.4375 (fails 1.0). rrT2 = 2.5*0.4375 = 1.09375
    // (fails 2.0 too, since 0.4375 < 0.8) -- a genuinely un-rescuable setup, correctly left to the
    // downstream gate to reject outright rather than being force-rescued.
    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { atrStopFloorMult: 10 }) as BosSetup
    expect(setup).toBeDefined()

    const full = checkRR(setup.entry, setup.stop, setup.targets, setup.direction)
    expect(full.failures.length).toBeGreaterThan(0)

    const t2Only = checkRR(setup.entry, setup.stop, [setup.targets[1]], setup.direction)
    expect(t2Only.failures.length).toBeGreaterThan(0)
  })
})

// STRUCTURAL-VS-FALLBACK SELECTION. Both fixtures above (uptrendBosAndEntryCandles /
// downtrendBosAndEntryCandles) only ever exercise the FALLBACK branch of the T2 ternary --
// their swing lows/highs (1.1, 1.105, 1.096 for the SHORT fixture) never sit beyond T1 (1.085), so
// nextStructuralTarget always returns undefined and every T2 assertion in this file so far hits the
// `structuralT2 === undefined` arm only. That leaves the OTHER arm -- "a real structural swing
// exists, but the code must still pick the farther of it and the fallback" -- completely untested:
// a regression there (e.g. a flipped Math.min/Math.max, or preferring structure unconditionally
// once it exists) would silently kill the T2 rescue again exactly the way the OLD `level +/-
// 1.5*leg` formula did, and nothing above would catch it.
describe('T2 target selection -- a real structural candidate exists but sits CLOSER than the fallback', () => {
  it('still picks the farther guaranteed-ratio fallback over the closer real swing', () => {
    // idx16: one extra swing low at 1.084 -- just barely beyond T1 (1.085), so it legitimately
    // qualifies as a structural candidate for nextStructuralTarget -- but far closer to entry than
    // the fallback (reward ~0.036 vs the fallback's ~0.0875), so the "farther of the two" rule must
    // still choose the fallback. Placed AFTER the break (idx12/13) and BEFORE the entry swing
    // (idx17), deliberately NOT between idx7 (the level) and idx13: a low inserted there would
    // become idx13's new immediate predecessor in the swing-low list and could flip which swing
    // mostRecentHigherLow picks as the level itself (verified by hand this placement does not --
    // the BOS assertion just below confirms it stays byte-identical to the base fixture).
    const candles = buildH4({ ...uptrendStructure, ...validBreak, ...validEntry, 16: { low: 1.084 } }, 20)
    const bos = detectBos(candles) as BosEvent
    // Sanity: the extra anchor changed nothing about the detected break itself.
    expect(bos).toEqual<BosEvent>({
      brokenDirection: 'UPTREND',
      newDirection: 'SHORT',
      level: 1.105,
      levelTime: 't7',
      breakCandleTimes: ['t12', 't13'],
    })

    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD') as BosSetup
    expect(setup).toBeDefined()
    expect(setup.targets[0]).toBeCloseTo(1.085, 6) // T1 unaffected, same as the base fixture
    // T2 lands at the SAME guaranteed-fallback value as the no-structural-candidate case (1.0325),
    // not at the nearer real swing (1.084) -- proving the farther-of-the-two comparison actually
    // ran the structural branch and rejected it, rather than the fallback winning by default because
    // nextStructuralTarget never found anything.
    expect(setup.targets[1]).toBeCloseTo(1.0325, 6)

    // The invariant the whole T2 fix exists to guarantee, checked directly (not just via the
    // hardcoded target above): a regression that let the closer structural swing win would drop
    // this ratio to ~1.03 and fail here even if a future refactor changed the exact numeric targets.
    const rewardT1 = Math.abs(setup.entry - setup.targets[0])
    const rewardT2 = Math.abs(setup.entry - setup.targets[1])
    expect(rewardT2).toBeGreaterThanOrEqual(2.5 * rewardT1)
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
    // T1: leg = |level - entrySwing.price| = |1.105 - 1.125| = 0.02; t1 = level - leg = 1.085
    // (unchanged by the T2 fix -- see the target-ladder comment in bos.ts). T2: no confirmed swing
    // low in this fixture sits below t1 (the fixture's lows are 1.1, 1.105, 1.096 -- all above
    // 1.085), so nextStructuralTarget finds nothing and T2 falls back to the guaranteed-ratio
    // projection: entry - 2.5*rewardT1 = 1.12 - 2.5*(1.12-1.085) = 1.12 - 0.0875 = 1.0325.
    expect(s.targets[0]).toBeCloseTo(1.085, 6)
    expect(s.targets[1]).toBeCloseTo(1.0325, 6)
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
    // T1: leg = |level - entrySwing.price| = |1.128 - 1.108| = 0.02; t1 = level + leg = 1.148
    // (unchanged by the T2 fix). T2: no confirmed swing high in this fixture sits above t1 (the
    // fixture's highs are 1.132, 1.128, 1.133 -- all below 1.148), so T2 falls back to the
    // guaranteed-ratio projection: entry + 2.5*rewardT1 = 1.112 + 2.5*(1.148-1.112) = 1.112 + 0.09
    // = 1.202.
    expect(s.targets[0]).toBeCloseTo(1.148, 6)
    expect(s.targets[1]).toBeCloseTo(1.202, 6)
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

// ============================================================================================
// ALERT-VOLUME LEVERS (2026-09-26) -- Lever 1 (retryLaterSwings), Lever 2 (entryFreshnessWindow),
// Lever 3 (entrySwingRightLookaround). See the long comment above findFirstEntryAfterBos's
// candidate-search loop in bos.ts for the measured diagnosis these three levers target.
// ============================================================================================

describe('findFirstEntryAfterBos -- opts is a no-op when omitted (existing no-opts callers unchanged)', () => {
  it('produces byte-identical output whether opts is omitted, empty, or explicitly set to the defaults', () => {
    const candles = uptrendBosAndEntryCandles()
    const bos = detectBos(candles) as BosEvent
    const base = findFirstEntryAfterBos(candles, bos, 'EUR_USD') as BosSetup
    const empty = findFirstEntryAfterBos(candles, bos, 'EUR_USD', {}) as BosSetup
    const explicitDefaults = findFirstEntryAfterBos(candles, bos, 'EUR_USD', {
      retryLaterSwings: false,
      entryFreshnessWindow: 3,
      entrySwingRightLookaround: 2,
    }) as BosSetup
    expect(empty).toEqual(base)
    expect(explicitDefaults).toEqual(base)
  })
})

describe('findFirstEntryAfterBos -- Lever 1 (retryLaterSwings): multiple distinct entries from one BOS event', () => {
  // Adds a SECOND confirmed counter-trend swing (idx14, high 1.121 -- a genuine 5-bar fractal high,
  // well clear of the level and every neighbor) closer to the break than the existing idx17
  // (validEntry). Two real, independent candidates now exist after the same single BOS event --
  // exactly the measured defect (avg 3.93 correct-type swings exist per event, only the first is
  // ever considered). idx14 is stale under the default 3-bar freshness window (freshCutoff = 20-3 =
  // 17; 14 < 17); idx17 is fresh.
  const secondCandidate: Record<number, Partial<OhlcCandle>> = { 14: { high: 1.121 } }

  it('default (no opts): the FIRST (closest-to-break, stale) candidate is the only one tried, and the whole detection is lost even though a fresh one exists', () => {
    const candles = buildH4({ ...uptrendStructure, ...validBreak, ...validEntry, ...secondCandidate }, 20)
    const bos = detectBos(candles) as BosEvent
    expect(bos.breakCandleTimes).toEqual(['t12', 't13']) // sanity: unaffected by the extra candidate
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeUndefined()
  })

  it('retryLaterSwings: true recovers the fresh idx17 candidate, landing on the exact numbers a single-candidate detection at idx17 would produce', () => {
    const candles = buildH4({ ...uptrendStructure, ...validBreak, ...validEntry, ...secondCandidate }, 20)
    const bos = detectBos(candles) as BosEvent
    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { retryLaterSwings: true }) as BosSetup
    expect(setup).toBeDefined()
    expect(setup.entrySwing.index).toBe(17)
    expect(setup.entry).toBeCloseTo(1.12, 6)
    expect(setup.stop).toBeCloseTo(1.1252, 6)
    expect(setup.targets[0]).toBeCloseTo(1.085, 6)
    expect(setup.targets[1]).toBeCloseTo(1.0325, 6)
  })

  it('sanity: the older idx14 candidate is independently constructible on its own (proves it fails on FRESHNESS, not because it is somehow invalid)', () => {
    // Length must be EXACTLY 17, and the arithmetic is the whole point of this test: findSwingHighs'
    // rightLookaround=2 means the newest confirmable index is length-3, so idx14 needs length >= 17
    // to be confirmed at all; ENTRY_FRESHNESS_WINDOW=3 requires index >= length-3, so it needs
    // length <= 17 to still be fresh. 17 is the only value satisfying both -- the same one-bar
    // squeeze (confirmation lag eats 2 of the 3 freshness bars) that Lever 2 exists to widen.
    const candles = buildH4({ ...uptrendStructure, ...validBreak, ...secondCandidate }, 17) // no idx17 candidate at all
    const bos = detectBos(candles) as BosEvent
    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD') as BosSetup
    expect(setup).toBeDefined()
    expect(setup.entrySwing.index).toBe(14)
  })
})

describe('findFirstEntryAfterBos -- Lever 1 (retryLaterSwings) still enforces every invariant per candidate', () => {
  // A THIRD candidate, idx21, fresher than idx17 but on the WRONG side of the broken level (its
  // swing price, 1.095, sits below the level, 1.105 -- the geometry guard's job, per its own
  // comment, is exactly to reject an entry swing "on the level's far side"). Neighbors 19/20/22/23
  // are pushed below 1.095 so idx21 is a genuine fractal peak in its own right, not an artifact.
  const wrongSideCandidate: Record<number, Partial<OhlcCandle>> = {
    19: { open: 1.088, high: 1.09, low: 1.086, close: 1.089 },
    20: { open: 1.086, high: 1.088, low: 1.084, close: 1.087 },
    21: { open: 1.092, high: 1.095, low: 1.089, close: 1.09 },
    22: { open: 1.084, high: 1.085, low: 1.082, close: 1.083 },
    23: { open: 1.082, high: 1.082, low: 1.08, close: 1.081 },
  }

  it('rejects the fresher wrong-side candidate via the geometry guard and falls back to the older, valid one', () => {
    const candles = buildH4({ ...uptrendStructure, ...validBreak, ...validEntry, ...wrongSideCandidate }, 24)
    const bos = detectBos(candles) as BosEvent
    expect(bos.breakCandleTimes).toEqual(['t12', 't13']) // sanity: the tail doesn't disturb the break

    const opts = { entryFreshnessWindow: 8 } // widened so both idx17 and idx21 are bar-count-fresh
    // Without retry this happens to also land on idx17 (it's candidates[0], the closest to the
    // break) -- not the interesting case; the retry case below is what proves the guard still runs.
    const withoutRetry = findFirstEntryAfterBos(candles, bos, 'EUR_USD', opts) as BosSetup
    expect(withoutRetry.entrySwing.index).toBe(17)

    // With retry on, idx21 (freshest) is tried FIRST -- if the loop trusted it blindly, this would
    // return an invalid or undefined result. It must instead reject idx21 (geometry guard) and fall
    // through to idx17, landing on identical numbers to a plain single-candidate detection.
    const withRetry = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { ...opts, retryLaterSwings: true }) as BosSetup
    expect(withRetry.entrySwing.index).toBe(17)
    expect(withRetry.entry).toBeCloseTo(1.12, 6)
    expect(withRetry.stop).toBeCloseTo(1.1252, 6)
    expect(withRetry.targets[0]).toBeCloseTo(1.085, 6)
    expect(withRetry.targets[1]).toBeCloseTo(1.0325, 6)
  })

  it('sanity: idx21 in isolation really is geometrically invalid (proves the rejection above is the guard, not something else)', () => {
    const candles = buildH4({ ...uptrendStructure, ...validBreak, ...wrongSideCandidate }, 24)
    const bos = detectBos(candles) as BosEvent
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD', { entryFreshnessWindow: 8 })).toBeUndefined()
  })
})

describe('findFirstEntryAfterBos -- Lever 2 (entryFreshnessWindow) preserves the weekend real-time guard', () => {
  // Same fixture as the existing weekend-gap regression test above (Friday 13:00 entry swing,
  // Friday 17:00 last pre-weekend candle -- sets the derived 4h interval -- Monday 03:53 "now",
  // ~63h later), replayed at every window the task's sweep asks for (3/4/5/6/8). The real-time bound
  // scales as `window * intervalMs`, so at 4h intervals this stays 12h/16h/20h/24h/32h -- all still
  // far short of the real ~63h gap, so the weekend protection must keep firing at every one.
  it('still rejects the ~63h weekend-gap swing at every swept window (3/4/5/6/8)', () => {
    const candles = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' } // entry swing, Friday
      if (i === 18) return { ...c, time: '2026-07-17T17:00:00Z' } // +4h -- sets the derived interval
      if (i === 19) return { ...c, time: '2026-07-20T03:53:00Z' } // Monday "now" -- ~63h later
      return c
    })
    const bos = detectBos(candles) as BosEvent
    expect(bos).toBeDefined()
    for (const w of [3, 4, 5, 6, 8]) {
      expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD', { entryFreshnessWindow: w })).toBeUndefined()
    }
  })

  it('still accepts the same swing when the elapsed real gap is a normal weekday one, at a widened window', () => {
    const candles = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' }
      if (i === 18) return { ...c, time: '2026-07-17T17:00:00Z' }
      if (i === 19) return { ...c, time: '2026-07-17T21:00:00Z' } // normal +8h total, no weekend gap
      return c
    })
    const bos = detectBos(candles) as BosEvent
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD', { entryFreshnessWindow: 6 })).toBeDefined()
  })

  // Documents where the protection stops, rather than pretending it holds unconditionally at any
  // window: none of the sweep's proposed values (3/4/5/6/8) reach this regime.
  it('documents (does not endorse): a wide enough window eventually admits the weekend-gap swing -- outside the swept range', () => {
    const candles = uptrendBosAndEntryCandles(20).map((c, i) => {
      if (i === 17) return { ...c, time: '2026-07-17T13:00:00Z' }
      if (i === 18) return { ...c, time: '2026-07-17T17:00:00Z' }
      if (i === 19) return { ...c, time: '2026-07-20T03:53:00Z' } // ~63h later
      return c
    })
    const bos = detectBos(candles) as BosEvent
    // bound = 20 * 4h = 80h > ~63h real gap -- no longer caught. Bar-count freshness is trivially
    // satisfied too (freshCutoff = 20-20 = 0).
    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD', { entryFreshnessWindow: 20 })).toBeDefined()
  })
})

describe('findFirstEntryAfterBos -- Lever 3 (entrySwingRightLookaround)', () => {
  it('default (2-bar) right-side confirmation cannot see an entry swing only 1 bar past it; rightLookaround=1 detects it a bar earlier', () => {
    // idx18 (second-to-last candle in a 20-length array) is a genuine local peak against its left
    // neighbors AND its one existing right neighbor (idx19) -- but findSwingHighs' default
    // rightLookaround=2 loop bound (`i < candles.length - rightLookaround`) never even evaluates
    // idx18 as a candidate at all when only one candle has printed after it, exactly the "2-bar
    // confirmation lag consumes 2 of the 3 freshness bars" defect described in bos.ts.
    const candles = buildH4({ ...uptrendStructure, ...validBreak, 18: { open: 1.122, high: 1.125, low: 1.118, close: 1.12 } }, 20)
    const bos = detectBos(candles) as BosEvent
    expect(bos).toBeDefined()

    expect(findFirstEntryAfterBos(candles, bos, 'EUR_USD')).toBeUndefined()

    const relaxed = findFirstEntryAfterBos(candles, bos, 'EUR_USD', { entrySwingRightLookaround: 1 }) as BosSetup
    expect(relaxed).toBeDefined()
    expect(relaxed.entrySwing.index).toBe(18)
    expect(relaxed.entry).toBeCloseTo(1.12, 6)
    expect(relaxed.stop).toBeCloseTo(1.1252, 6)
    expect(relaxed.targets[0]).toBeCloseTo(1.085, 6)
    expect(relaxed.targets[1]).toBeCloseTo(1.0325, 6)
  })

  it('does NOT relax the BOS structural-break detection itself -- only entry-swing confirmation', () => {
    // The break level/timing (detectUptrendBreak -> mostRecentHigherLow -> findSwingLows at the
    // standard lookaround) must be identical regardless of entrySwingRightLookaround, since that
    // option only threads into the entry-swing search inside findFirstEntryAfterBos, never into
    // detectBos.
    const candles = buildH4({ ...uptrendStructure, ...validBreak, 18: { open: 1.122, high: 1.125, low: 1.118, close: 1.12 } }, 20)
    const bosDefault = detectBos(candles)
    expect(bosDefault).toEqual<BosEvent>({
      brokenDirection: 'UPTREND',
      newDirection: 'SHORT',
      level: 1.105,
      levelTime: 't7',
      breakCandleTimes: ['t12', 't13'],
    })
  })
})

describe('findFirstEntryAfterBos -- levers combined', () => {
  it('Lever 1 + Lever 2 + Lever 3 together still respect every candidate-level invariant', () => {
    // Combine the Lever-1 fixture (stale idx14 + fresh idx17) with a relaxed lookaround and a wider
    // freshness window -- proves the three options compose without interfering with each other.
    const secondCandidate: Record<number, Partial<OhlcCandle>> = { 14: { high: 1.121 } }
    const candles = buildH4({ ...uptrendStructure, ...validBreak, ...validEntry, ...secondCandidate }, 20)
    const bos = detectBos(candles) as BosEvent
    const setup = findFirstEntryAfterBos(candles, bos, 'EUR_USD', {
      retryLaterSwings: true,
      entryFreshnessWindow: 5,
      entrySwingRightLookaround: 2,
    }) as BosSetup
    expect(setup).toBeDefined()
    // Both idx14 and idx17 are now bar-count-fresh (freshCutoff = 20-5 = 15), so the freshest
    // (idx17) is tried first and succeeds immediately -- same numbers as the Lever-1-only case.
    expect(setup.entrySwing.index).toBe(17)
    expect(setup.entry).toBeCloseTo(1.12, 6)
    expect(setup.targets[0]).toBeCloseTo(1.085, 6)
  })
})
