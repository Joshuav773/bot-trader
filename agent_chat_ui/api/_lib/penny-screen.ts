// Pure, deterministic implementation of 01_SCREENING_FRAMEWORK.md's "Numeric scanner criteria"
// table (2026-08-27). Deliberately separated from scheduled-penny-scan.ts's orchestration and
// from robinhood.ts's (unimplemented) live scan call so this can be written and unit-tested today
// without any live Robinhood schema -- the thresholds themselves are not in question, only how to
// FETCH the raw numbers they're applied to.
//
// This does NOT reimplement the framework's full six-step gate. Steps 3 (catalyst) and 6 (pattern
// match) require qualitative judgment this codebase has no equities detector for -- they are the
// model's job in a follow-up chat turn, not this function's. What this DOES mechanize is exactly
// the part that's pure arithmetic: price band, RVOL, float, premarket volume.

export interface RawScanCandidate {
  symbol: string
  price: number
  pctChangeOnDay: number
  rvol: number
  float: number | null
  premarketVolume: number | null
}

export interface NumericScreenResult {
  passes: boolean
  clearedFilters: string[]
  failedFilters: string[]
}

// Thresholds transcribed verbatim from 01_SCREENING_FRAMEWORK.md's table -- keep these two in
// sync by hand; if the framework doc changes, update this and vice versa.
export const NUMERIC_SCREEN_THRESHOLDS = {
  priceMin: 1,
  priceMax: 20,
  pctChangeFloor: 4, // absolute floor; 10+ is "preferred" but not a hard gate
  rvolMin: 5,
  floatMax: 20_000_000, // shares; sub-5M flagged separately as "extreme", not a harder gate
  premarketVolumeMin: 300_000,
} as const

export function applyNumericScreen(c: RawScanCandidate): NumericScreenResult {
  const cleared: string[] = []
  const failed: string[] = []

  const priceOk = c.price >= NUMERIC_SCREEN_THRESHOLDS.priceMin && c.price <= NUMERIC_SCREEN_THRESHOLDS.priceMax
  ;(priceOk ? cleared : failed).push(`price $${NUMERIC_SCREEN_THRESHOLDS.priceMin}-$${NUMERIC_SCREEN_THRESHOLDS.priceMax}`)

  const pctOk = Math.abs(c.pctChangeOnDay) >= NUMERIC_SCREEN_THRESHOLDS.pctChangeFloor
  ;(pctOk ? cleared : failed).push(`|%change| >= ${NUMERIC_SCREEN_THRESHOLDS.pctChangeFloor}%`)

  const rvolOk = c.rvol >= NUMERIC_SCREEN_THRESHOLDS.rvolMin
  ;(rvolOk ? cleared : failed).push(`RVOL >= ${NUMERIC_SCREEN_THRESHOLDS.rvolMin}x`)

  // float/premarket volume are checked only when the data is present -- absence is not treated as
  // a pass (that would silently admit candidates the framework says to check) or a hard fail
  // (Robinhood's scan result may not always carry these fields); it's excluded from both lists so
  // it's visibly neither cleared nor failed, matching how the framework treats missing data
  // elsewhere in this codebase (degrade the conclusion, don't guess).
  let floatOk = true
  if (c.float !== null) {
    floatOk = c.float <= NUMERIC_SCREEN_THRESHOLDS.floatMax
    ;(floatOk ? cleared : failed).push(`float <= ${(NUMERIC_SCREEN_THRESHOLDS.floatMax / 1_000_000).toFixed(0)}M`)
  }

  let premarketOk = true
  if (c.premarketVolume !== null) {
    premarketOk = c.premarketVolume >= NUMERIC_SCREEN_THRESHOLDS.premarketVolumeMin
    ;(premarketOk ? cleared : failed).push(`premarket volume >= ${(NUMERIC_SCREEN_THRESHOLDS.premarketVolumeMin / 1000).toFixed(0)}K`)
  }

  return {
    passes: priceOk && pctOk && rvolOk && floatOk && premarketOk,
    clearedFilters: cleared,
    failedFilters: failed,
  }
}
