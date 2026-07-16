// The PRZ (Price Reversal Zone) fib ladder — the shallow retracement levels (38.2% / 50% / 61.8%)
// from 01_FUNDAMENTALS.md §8. The scanner (confluence.ts) anchors its ONE zone at the origin
// candle of the most recent swing low/high (the "zone-origin rule," non-negotiable since the
// 2026-07-10 incident) -- which structurally means a shallow fib retracement can never itself be
// that zone: it sits INSIDE the current leg, not at a real base/ceiling candle. That doesn't make
// the PRZ ladder worthless (01_FUNDAMENTALS §8 rates 38.2% as the "strongest PRZ... high
// conviction," and 02_CONFLUENCE_STRATEGY §3-4 lists Fibonacci PRZ as one of the 5 stackable
// confluence factors) -- it means a PRZ can never stand alone.
//
// HARD RULE (2026-07-10, non-negotiable): a PRZ level is NEVER a zone by itself. The trade that
// lost money was exactly this shape -- a fib pullback level near a topping sequence, dressed up
// as a zone, with no independent structural confirmation at the same price. So every PRZ here
// must clear at least one INDEPENDENT confluence factor at the same level -- a broken-structure
// S/R flip (findFlippedLevels) or a prior confirmed swing wick from an EARLIER leg -- or it is
// dropped, not returned as a candidate zone.
//
// Ratios: only 0.382 / 0.5 / 0.618 (01_FUNDAMENTALS §8's "PRZ Levels" table -- 38.2% "strongest,"
// 50% "neutral, avoid as sole signal," 61.8% "golden ratio, reliable"). NOT 0.786/0.886 -- those
// deeper retracements already flow through the existing scanner's origin-zone path
// (confluence.ts's FIB_RATIOS, checked as a factor INSIDE the swing-origin zone, not as a
// standalone zone) -- duplicating them here would double-count the same confirmation.
//
// Reuses findSwingHighs/findSwingLows from swings.ts rather than reimplementing fractals -- same
// convention as confluence.ts and validate-setup.ts.

import { findSwingHighs, findSwingLows, type OhlcCandle, type SwingPoint } from './swings.js'
import { pipSize, type Direction } from './trade-math.js'

const PRZ_RATIOS = [0.382, 0.5, 0.618] as const

// Zone band half-width around a PRZ level: the wider of a fixed 5-pip cushion (so tight legs on
// pairs like EUR/USD still get a workable band) and 8% of the leg's height (so legs measured in
// hundreds of pips get a proportionally wider band instead of an unrealistically tight one).
const MIN_BAND_PIPS = 5
const BAND_LEG_FRACTION = 0.08

export interface PrzZone {
  lo: number
  hi: number
  ratio: number
  przLevel: number
  factors: { name: string; level: number }[]
  legLo: number
  legHi: number
}

// Broken-structure S/R flips (01_FUNDAMENTALS §7's BOS rule -- "partial closes do NOT count" --
// and 02_CONFLUENCE_STRATEGY line 157, "once broken, the level flips"). For LONG: a prior
// confirmed fractal swing HIGH whose price has since been fully closed above (a completed
// candle's `close`, never a wick) becomes flipped support. Mirrored for SHORT: a prior confirmed
// swing LOW fully closed below becomes flipped resistance. `time` is the origin swing candle's
// time (identifies which level this is), not the time of the breaking close.
export function findFlippedLevels(
  candles: OhlcCandle[],
  direction: Direction,
): { level: number; time: string }[] {
  const flips: { level: number; time: string }[] = []
  if (direction === 'LONG') {
    for (const swing of findSwingHighs(candles)) {
      const closedAbove = candles.slice(swing.index + 1).some((c) => c.close > swing.price)
      if (closedAbove) flips.push({ level: swing.price, time: swing.time })
    }
    return flips
  }
  for (const swing of findSwingLows(candles)) {
    const closedBelow = candles.slice(swing.index + 1).some((c) => c.close < swing.price)
    if (closedBelow) flips.push({ level: swing.price, time: swing.time })
  }
  return flips
}

// The current leg: most recent confirmed swing low -> most recent confirmed swing high (LONG;
// mirrored high -> low for SHORT). Returns undefined unless the most recent swing of EITHER kind
// is the leg's end -- i.e. legEnd is strictly newer than legStart. If a fresher swing of the
// START kind exists past the would-be end (e.g. for LONG, a confirmed swing low forming AFTER the
// most recent swing high), the retracement has already run past where this leg's PRZ ladder would
// project, and treating it as "the current leg" would misdraw the ladder against stale structure.
function selectLeg(
  h4Candles: OhlcCandle[],
  direction: Direction,
): { legStart: SwingPoint; legEnd: SwingPoint } | undefined {
  const swingHighs = findSwingHighs(h4Candles)
  const swingLows = findSwingLows(h4Candles)
  if (swingHighs.length === 0 || swingLows.length === 0) return undefined

  const legStart = direction === 'LONG' ? swingLows[swingLows.length - 1] : swingHighs[swingHighs.length - 1]
  const legEnd = direction === 'LONG' ? swingHighs[swingHighs.length - 1] : swingLows[swingLows.length - 1]
  if (legEnd.index <= legStart.index) return undefined
  return { legStart, legEnd }
}

// Shallow-fib PRZ zones for the current leg, each gated on independent confluence. Returned
// nearest-to-price first, using the last candle's close as the current-price proxy (this module
// takes no live price input -- callers who have a fresher tick can re-sort by that instead).
export function findPrzZones(pair: string, h4Candles: OhlcCandle[], direction: Direction): PrzZone[] {
  const leg = selectLeg(h4Candles, direction)
  if (!leg) return []
  const { legStart, legEnd } = leg

  const legLo = Math.min(legStart.price, legEnd.price)
  const legHi = Math.max(legStart.price, legEnd.price)
  const legHeight = legHi - legLo
  if (legHeight <= 0) return []

  const band = Math.max(MIN_BAND_PIPS * pipSize(pair), BAND_LEG_FRACTION * legHeight)
  const flips = findFlippedLevels(h4Candles, direction)

  // Independent factor (b): a confirmed swing wick from an EARLIER leg -- strictly before the
  // current leg's start, so it can't just be legStart itself re-labeled. Swing lows for LONG
  // (prior demand), swing highs for SHORT (prior supply).
  const earlierWicks =
    direction === 'LONG'
      ? findSwingLows(h4Candles).filter((s) => s.index < legStart.index)
      : findSwingHighs(h4Candles).filter((s) => s.index < legStart.index)

  const currentPrice = h4Candles[h4Candles.length - 1].close

  const zones: PrzZone[] = []
  for (const ratio of PRZ_RATIOS) {
    // Retracement from the leg end back toward the leg start -- LONG pulls back down from the
    // high, SHORT pulls back up from the low (01_FUNDAMENTALS §8's draw convention).
    const przLevel = direction === 'LONG' ? legHi - legHeight * ratio : legLo + legHeight * ratio
    const zoneLo = przLevel - band
    const zoneHi = przLevel + band

    // Retracement-territory filter: a LONG PRZ zone must sit below the leg end (the swing high);
    // a SHORT PRZ zone must sit above the leg end (the swing low). Ratios in (0, 1) already put
    // przLevel on the correct side; this only matters when a wide band pushes the zone's edge
    // back across the leg end on a short/tight leg.
    if (direction === 'LONG' && zoneHi >= legEnd.price) continue
    if (direction === 'SHORT' && zoneLo <= legEnd.price) continue

    const factors: { name: string; level: number }[] = [
      { name: `Fibonacci ${(ratio * 100).toFixed(1)}% PRZ`, level: przLevel },
    ]

    for (const flip of flips) {
      if (flip.level >= zoneLo && flip.level <= zoneHi) {
        factors.push({
          name: direction === 'LONG' ? 'Flipped S/R (broken swing high)' : 'Flipped S/R (broken swing low)',
          level: flip.level,
        })
      }
    }
    for (const wick of earlierWicks) {
      if (wick.price >= zoneLo && wick.price <= zoneHi) {
        factors.push({ name: 'Wick S/R', level: wick.price })
      }
    }

    // HARD RULE (2026-07-10): the PRZ level itself never counts as its own confirmation -- at
    // least one INDEPENDENT factor (flip or earlier-leg wick) must land inside the band, or this
    // PRZ is dropped rather than returned as a candidate zone.
    if (factors.length < 2) continue

    zones.push({ lo: zoneLo, hi: zoneHi, ratio, przLevel, factors, legLo, legHi })
  }

  zones.sort((a, b) => Math.abs(a.przLevel - currentPrice) - Math.abs(b.przLevel - currentPrice))
  return zones
}
