// Deterministic multi-leg options spread classification and risk math. Every number that gates a
// real-money spread order must come from here, not from the model's own arithmetic or its
// self-reported "strategy_hint" -- same principle as trade-math.ts for forex (see that file's own
// header) and the same "re-derive, never trust the caller's label" discipline validate-bos.ts uses
// for structural detection.
//
// This is a leaf module deliberately: no imports from robinhood.ts (which owns the actual broker
// call and carries process-level config/env side effects), so it stays a pure, independently
// testable unit and there's no import-cycle risk if robinhood.ts imports this file.
//
// Scope (deliberate, not exhaustive): only strategies whose maximum loss is provably bounded by
// construction are classified at all. Naked short combinations (e.g. a short straddle/strangle, or
// a short leg with no covering long) are rejected outright, not priced -- see classifySpread's
// "no long leg to cover" checks. Calendars and diagonals are additionally restricted to the
// standard near-short/far-long shape, whose max loss is rigorously bounded by the net debit paid
// regardless of when the position is closed (the long leg can never be worth less than zero) --
// closing before the front leg's own expiration is still required operationally (assignment risk
// on the short leg), but that is a monitoring rule surfaced in the ticket/docs, not something this
// module's max-loss bound depends on.

export type OptionRight = 'call' | 'put'
export type LegSide = 'buy' | 'sell'

export interface SpreadLegInput {
  occSymbol: string
  side: LegSide
}

interface ParsedLeg {
  occSymbol: string
  side: LegSide
  underlying: string
  expiration: string // YYYY-MM-DD
  strike: number
  right: OptionRight
}

// Same OCC encoding robinhood.ts's own parseOccSymbol uses, deliberately duplicated (not imported)
// to keep this module a leaf with zero dependency on robinhood.ts -- see module header.
const OCC_PATTERN = /^([A-Z]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/

function parseOccSymbol(occSymbol: string): { underlying: string; expiration: string; strike: number; right: OptionRight } | undefined {
  const match = OCC_PATTERN.exec(occSymbol)
  if (!match) return undefined
  const [, underlying, yy, mm, dd, cp, strikeDigits] = match
  return {
    underlying,
    expiration: `20${yy}-${mm}-${dd}`,
    strike: Number(strikeDigits) / 1000,
    right: cp === 'C' ? 'call' : 'put',
  }
}

export type StrategyType =
  | 'vertical_debit'
  | 'vertical_credit'
  | 'iron_condor'
  | 'iron_butterfly'
  | 'calendar'
  | 'diagonal'
  | 'straddle'
  | 'strangle'

export interface ClassifiedSpread {
  type: StrategyType
  underlying: string
  // Earliest leg expiration -- the hard-exit-by date a calendar/diagonal must be closed before
  // (assignment-risk/operational rule, not a max-loss dependency -- see module header).
  frontExpiration: string
  legs: ParsedLeg[]
}

export type ClassifyResult = { ok: true; spread: ClassifiedSpread } | { ok: false; reason: string }

function parseLegs(legInputs: SpreadLegInput[]): { ok: true; parsed: ParsedLeg[] } | { ok: false; reason: string } {
  const parsed: ParsedLeg[] = []
  for (const leg of legInputs) {
    const p = parseOccSymbol(leg.occSymbol)
    if (!p) {
      return { ok: false, reason: `"${leg.occSymbol}" is not a recognizable OCC option symbol (expected e.g. AAPL241220C00150000).` }
    }
    parsed.push({ occSymbol: leg.occSymbol, side: leg.side, ...p })
  }
  return { ok: true, parsed }
}

const legKey = (l: ParsedLeg): string => `${l.expiration}|${l.strike}|${l.right}`

// Structural classification only -- never sees a price, so it cannot and does not determine
// debit-vs-credit for calendars/diagonals/straddles/strangles (those are always debit by
// construction in the shapes this function accepts) or validate a supplied net price (computeRisk
// does that, separately, once a price is known).
export function classifySpread(legInputs: SpreadLegInput[]): ClassifyResult {
  if (legInputs.length !== 2 && legInputs.length !== 4) {
    return { ok: false, reason: `A spread must have exactly 2 or 4 legs (got ${legInputs.length}).` }
  }

  const parseResult = parseLegs(legInputs)
  if (!parseResult.ok) return parseResult
  const legs = parseResult.parsed

  const underlyings = new Set(legs.map((l) => l.underlying))
  if (underlyings.size !== 1) {
    return { ok: false, reason: `All legs must share the same underlying (got ${[...underlyings].join(', ')}).` }
  }
  const underlying = legs[0].underlying

  if (legs.length === 2) {
    const [a, b] = legs

    if (a.side === 'sell' && b.side === 'sell') {
      return {
        ok: false,
        reason:
          'Two short legs with no long leg to cover them is a naked short combination (e.g. a short straddle/' +
          'strangle) -- undefined risk, not supported by this tool.',
      }
    }

    if (legKey(a) === legKey(b)) {
      return { ok: false, reason: 'Both legs reference the identical contract (same strike/expiration/right) -- that is a wash, not a position.' }
    }

    if (a.side === 'buy' && b.side === 'buy') {
      if (a.right === b.right) {
        return {
          ok: false,
          reason: 'Two long legs of the same type (both calls or both puts) is not a recognized combo -- place these as two separate robinhood_place_order calls instead.',
        }
      }
      if (a.expiration !== b.expiration) {
        return { ok: false, reason: 'A long call + long put combo requires the same expiration to classify as a straddle/strangle.' }
      }
      const type: StrategyType = a.strike === b.strike ? 'straddle' : 'strangle'
      return { ok: true, spread: { type, underlying, frontExpiration: a.expiration, legs } }
    }

    // Exactly one buy, one sell.
    const long = a.side === 'buy' ? a : b
    const short = a.side === 'buy' ? b : a

    if (long.right !== short.right) {
      return { ok: false, reason: 'A one-long-one-short combo with different option types (one call, one put) is not a recognized 2-leg strategy.' }
    }

    if (long.expiration === short.expiration) {
      const isCall = long.right === 'call'
      const isDebit = isCall ? long.strike < short.strike : long.strike > short.strike
      return {
        ok: true,
        spread: { type: isDebit ? 'vertical_debit' : 'vertical_credit', underlying, frontExpiration: long.expiration, legs },
      }
    }

    // Different expirations: calendar (same strike) or diagonal (different strike). Both require
    // the standard near-short/far-long shape -- see module header for why that's what keeps max
    // loss rigorously bounded by the net debit.
    if (short.expiration >= long.expiration) {
      return {
        ok: false,
        reason:
          'A calendar/diagonal spread requires the SHORT leg to be the nearer-dated expiration and the LONG leg to ' +
          'be the farther-dated one (selling near-term time value against a longer-dated long) -- this integration ' +
          'only supports that standard, bounded-risk shape.',
      }
    }
    const type: StrategyType = long.strike === short.strike ? 'calendar' : 'diagonal'
    return { ok: true, spread: { type, underlying, frontExpiration: short.expiration, legs } }
  }

  // 4 legs -- iron condor / iron butterfly only.
  const puts = legs.filter((l) => l.right === 'put')
  const calls = legs.filter((l) => l.right === 'call')
  if (puts.length !== 2 || calls.length !== 2) {
    return { ok: false, reason: 'A 4-leg spread must have exactly 2 put legs and 2 call legs to classify as an iron condor/butterfly.' }
  }
  const expirations = new Set(legs.map((l) => l.expiration))
  if (expirations.size !== 1) {
    return { ok: false, reason: 'All 4 legs of an iron condor/butterfly must share the same expiration.' }
  }

  const [longPut, shortPut] = [...puts].sort((x, y) => x.strike - y.strike)
  const [shortCall, longCall] = [...calls].sort((x, y) => x.strike - y.strike)

  if (longPut.side !== 'buy' || shortPut.side !== 'sell') {
    return { ok: false, reason: 'The lower-strike put must be long and the higher-strike put must be short (a put credit spread) for an iron condor/butterfly.' }
  }
  if (shortCall.side !== 'sell' || longCall.side !== 'buy') {
    return { ok: false, reason: 'The lower-strike call must be short and the higher-strike call must be long (a call credit spread) for an iron condor/butterfly.' }
  }
  if (shortPut.strike > shortCall.strike) {
    return { ok: false, reason: 'The short put strike must not exceed the short call strike -- this leg structure is inverted/crossed and not a valid iron condor/butterfly.' }
  }

  const type: StrategyType = shortPut.strike === shortCall.strike ? 'iron_butterfly' : 'iron_condor'
  return { ok: true, spread: { type, underlying, frontExpiration: legs[0].expiration, legs } }
}

export interface RiskResult {
  maxLoss: number // dollars, already scaled by 100x/contract and by quantity
  maxProfit: number | null // null when not cleanly bounded/computable (e.g. long straddle upside)
  breakevens: number[]
  netDebit: number | null // dollars paid per share (pre-100x), null when this is a credit structure
  netCredit: number | null // dollars received per share (pre-100x), null when this is a debit structure
}

function breakevensForVertical(spread: ClassifiedSpread, netPrice: number): number[] {
  const long = spread.legs.find((l) => l.side === 'buy')!
  const short = spread.legs.find((l) => l.side === 'sell')!
  const isCall = long.right === 'call'
  if (spread.type === 'vertical_debit') {
    // Bull call debit: BE = long strike + debit. Bear put debit: BE = long strike - debit.
    return [isCall ? long.strike + netPrice : long.strike - netPrice]
  }
  // Bear call credit: BE = short strike + credit. Bull put credit: BE = short strike - credit.
  return [isCall ? short.strike + netPrice : short.strike - netPrice]
}

// Never trusts the caller's own risk arithmetic -- recomputes max loss/profit/breakevens purely
// from the already-independently-classified structure and a supplied net price. netPricePerShare
// is always >= 0; whether it means "paid" or "received" is dictated entirely by spread.type, not by
// its sign, so there is no sign convention for a caller to get backwards.
export function computeRisk(
  spread: ClassifiedSpread,
  netPricePerShare: number,
  quantity: number,
): { ok: true; result: RiskResult } | { ok: false; reason: string } {
  if (!Number.isFinite(netPricePerShare) || netPricePerShare < 0) {
    return { ok: false, reason: `net_price must be a non-negative number (got ${netPricePerShare}).` }
  }
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(quantity)) {
    return { ok: false, reason: `quantity must be a positive integer (got ${quantity}).` }
  }
  const mult = 100 * quantity

  switch (spread.type) {
    case 'vertical_debit':
    case 'vertical_credit': {
      const long = spread.legs.find((l) => l.side === 'buy')!
      const short = spread.legs.find((l) => l.side === 'sell')!
      const width = Math.abs(long.strike - short.strike)
      if (netPricePerShare >= width) {
        return {
          ok: false,
          reason: `${spread.type} net_price ($${netPricePerShare}) can't exceed the spread width ($${width}) -- this pricing is impossible for this structure.`,
        }
      }
      const isDebit = spread.type === 'vertical_debit'
      return {
        ok: true,
        result: {
          maxLoss: (isDebit ? netPricePerShare : width - netPricePerShare) * mult,
          maxProfit: (isDebit ? width - netPricePerShare : netPricePerShare) * mult,
          breakevens: breakevensForVertical(spread, netPricePerShare),
          netDebit: isDebit ? netPricePerShare : null,
          netCredit: isDebit ? null : netPricePerShare,
        },
      }
    }
    case 'iron_condor':
    case 'iron_butterfly': {
      const puts = [...spread.legs.filter((l) => l.right === 'put')].sort((a, b) => a.strike - b.strike)
      const calls = [...spread.legs.filter((l) => l.right === 'call')].sort((a, b) => a.strike - b.strike)
      const putWidth = puts[1].strike - puts[0].strike
      const callWidth = calls[1].strike - calls[0].strike
      const wingWidth = Math.max(putWidth, callWidth)
      if (netPricePerShare >= wingWidth) {
        return {
          ok: false,
          reason: `${spread.type} net_price ($${netPricePerShare}) can't exceed the wider wing width ($${wingWidth}) -- this pricing is impossible for this structure.`,
        }
      }
      return {
        ok: true,
        result: {
          maxLoss: (wingWidth - netPricePerShare) * mult,
          maxProfit: netPricePerShare * mult,
          breakevens: [puts[1].strike - netPricePerShare, calls[0].strike + netPricePerShare].sort((a, b) => a - b),
          netDebit: null,
          netCredit: netPricePerShare,
        },
      }
    }
    case 'calendar':
    case 'diagonal': {
      // Rigorously bounded by the debit paid regardless of when closed -- see module header. No
      // closed-form max profit/breakeven (depends on IV and time decay at the front leg's
      // expiration), so those are left null/empty rather than fabricated.
      return {
        ok: true,
        result: { maxLoss: netPricePerShare * mult, maxProfit: null, breakevens: [], netDebit: netPricePerShare, netCredit: null },
      }
    }
    case 'straddle':
    case 'strangle': {
      const call = spread.legs.find((l) => l.right === 'call')!
      const put = spread.legs.find((l) => l.right === 'put')!
      return {
        ok: true,
        result: {
          maxLoss: netPricePerShare * mult,
          maxProfit: null, // unbounded upside on whichever side moves
          breakevens: [put.strike - netPricePerShare, call.strike + netPricePerShare].sort((a, b) => a - b),
          netDebit: netPricePerShare,
          netCredit: null,
        },
      }
    }
  }
}

export type EvaluateResult = { ok: true; spread: ClassifiedSpread; risk: RiskResult } | { ok: false; reason: string }

// The one entry point robinhood.ts should call: classify, then price, in one round trip. Any
// failure at either stage rejects with a reason and never reaches a partially-evaluated state.
export function evaluateSpread(legInputs: SpreadLegInput[], netPricePerShare: number, quantity: number): EvaluateResult {
  const classified = classifySpread(legInputs)
  if (!classified.ok) return classified
  const risk = computeRisk(classified.spread, netPricePerShare, quantity)
  if (!risk.ok) return risk
  return { ok: true, spread: classified.spread, risk: risk.result }
}
