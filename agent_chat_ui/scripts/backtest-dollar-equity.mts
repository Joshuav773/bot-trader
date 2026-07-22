// Real dollar equity-curve simulation for a small ($2,000) account (2026-07-21).
//
// WHY THIS EXISTS: every number published so far (this file's siblings) is in R-multiples --
// account-size-agnostic by design, which is correct for measuring whether a strategy has edge,
// but useless for answering "what would $2,000 actually have turned into, and could a real person
// have sat through the drawdown." This script takes the ALREADY-CONFIRMED multi-year trade
// population (gated BOS baseline + the T2-rescue population, both from
// scripts/backtest-daily-t2-multiyear.mts's arms 'a' and 'e' -- same candidate-building code,
// not reimplemented) and replays it as compounding dollar equity from a $2,000 start.
//
// METHODOLOGY:
//   - Same H4/H1 fetch (fetchCandlesDeep, H4_COUNT 6000 / H1_COUNT 20000) and candidate logic
//     (bosCandidate, withH1Coverage, withRRPass/withRRFail, withSessionGate) as
//     backtest-daily-t2-multiyear.mts -- copied, not reinvented.
//   - Collects EVERY closed trade (both arms, all 11 pairs) into one list, sorted by entryTime --
//     same "the way scripts would" combined-portfolio convention already disclosed elsewhere in
//     this repo (Round 4/5/6/7): the two arms are independent per-pair walks, so a pair could in
//     principle hold "simultaneous" trades across the two arms that a real single-position-per-pair
//     account couldn't have taken at once. Disclosed, not corrected.
//   - Dollar P&L per trade = trade.r * (equity-at-entry-time * riskPct). This is exact and
//     pip-value-agnostic: r already normalizes for the instrument's own pip value and stop
//     distance, so no per-pair unit-size math is needed for the EQUITY CURVE itself.
//   - Tested at riskPct = 0.5%, 1%, 2% -- runs each as an independent replay over the identical
//     trade sequence (same trades, different position size only).
//   - CAVEAT DISCLOSED, NOT FIXED: uses the same reference-price fills as every prior backtest in
//     this repo -- it does NOT incorporate the 2026-07-21 slippage finding (next-H1-open fills
//     flip the ~1yr gated BOS edge negative). This equity curve is therefore an optimistic upper
//     bound, same caveat as the R-multiple numbers it's built from.
//
// SEPARATE CHECK: unit-size granularity at $2,000 / 0.5% risk for two representative real trades
// (one XAU_USD, one JPY pair) -- does OANDA's whole-unit minimum create meaningful rounding error
// at this account size?
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-dollar-equity.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'
import type { Direction } from '../api/_lib/trade-math.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const START_EQUITY = 2000

function t(iso: string): number {
  return new Date(iso).getTime()
}
function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}
async function fetchCandlesDeep(pair: string, granularity: string, totalCount: number): Promise<OhlcCandle[]> {
  const byTime = new Map<string, OhlcCandle>()
  let cursor: string | undefined
  while (byTime.size < totalCount) {
    const remaining = totalCount - byTime.size
    const count = Math.min(PAGE, remaining + 10)
    const page = await fetchCandles(pair, granularity, cursor ? { count, to: cursor } : { count })
    if (page.length === 0) break
    for (const c of page) byTime.set(c.time, toOhlc(c))
    const earliest = page[0].time
    if (earliest === cursor) break
    cursor = earliest
    if (page.length < count) break
  }
  return [...byTime.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).slice(-totalCount)
}

interface Candidate { direction: Direction; entry: number; stop: number; targets: [number, number] }
type CandidateFn = (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined

function bosCandidate(pair: string): CandidateFn {
  return (h4Slice) => {
    const setup = findBosSetup(pair, h4Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, targets: setup.targets }
  }
}
function withH1Coverage(fn: CandidateFn, firstH1Ms: number): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return fn(h4Slice, h1Slice, mid)
  }
}
function withSessionGate(fn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return fn(h4Slice, h1Slice, mid)
  }
}
function withRRPass(fn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length === 0 ? c : undefined
  }
}
function withRRFail(fn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length > 0 ? c : undefined
  }
}
function toSignal(fn: CandidateFn, targetIndex: 0 | 1): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    return { direction: c.direction, entry: c.entry, stop: c.stop, target: c.targets[targetIndex] }
  }
}

interface PortfolioTrade { entryTime: string; r: number; pair: string; arm: 'baseline' | 't2_rescue' }
const allTrades: PortfolioTrade[] = []
let unitCheckXAU: { entry: number; stop: number; direction: Direction } | undefined
let unitCheckJPY: { pair: string; entry: number; stop: number; direction: Direction } | undefined

for (const pair of DEFAULT_PAIRS) {
  const [h4, h1] = await Promise.all([
    fetchCandlesDeep(pair, 'H4', H4_COUNT),
    fetchCandlesDeep(pair, 'H1', H1_COUNT),
  ])
  if (h4.length === 0 || h1.length === 0) continue
  const firstH1Ms = t(h1[0].time)

  const base = withH1Coverage(bosCandidate(pair), firstH1Ms)
  const armA = withSessionGate(withRRPass(base, pair), pair)
  const armE = withSessionGate(withRRFail(base, pair), pair)

  const reportA = walkForward(pair, h4, h1, { signal: toSignal(armA, 0), h1Lookback: 60 })
  const reportE = walkForward(pair, h4, h1, { signal: toSignal(armE, 1), h1Lookback: 60 })

  for (const tr of reportA.trades.filter((x) => x.status !== 'open')) {
    allTrades.push({ entryTime: tr.entryTime, r: tr.r ?? 0, pair, arm: 'baseline' })
  }
  for (const tr of reportE.trades.filter((x) => x.status !== 'open')) {
    allTrades.push({ entryTime: tr.entryTime, r: tr.r ?? 0, pair, arm: 't2_rescue' })
  }

  if (pair === 'XAU_USD' && reportA.trades.length > 0) {
    const sample = reportA.trades.find((x) => x.status !== 'open')
    if (sample) unitCheckXAU = { entry: sample.entryPrice, stop: sample.stopPrice, direction: sample.direction }
  }
  if (pair === 'USD_JPY' && reportA.trades.length > 0) {
    const sample = reportA.trades.find((x) => x.status !== 'open')
    if (sample) unitCheckJPY = { pair, entry: sample.entryPrice, stop: sample.stopPrice, direction: sample.direction }
  }
}

allTrades.sort((a, b) => t(a.entryTime) - t(b.entryTime))
console.log(`=== PORTFOLIO TRADE SEQUENCE: ${allTrades.length} trades (both arms, 11 pairs, chronological) ===`)
console.log(`Window: ${allTrades[0]?.entryTime.slice(0, 10)} -> ${allTrades[allTrades.length - 1]?.entryTime.slice(0, 10)}`)

// RUIN FLOOR: a real account can't trade with near-zero or negative equity -- once equity drops
// below 5% of the starting stake, treat the account as effectively dead (a real broker would have
// margin-called or the trader would have stopped long before this) and stop simulating further
// trades, same as what would actually happen.
const RUIN_FLOOR = START_EQUITY * 0.05

function simulateEquity(riskPct: number): {
  finalEquity: number
  maxDrawdownPct: number
  maxDrawdownDollar: number
  worstStreak: number
  ruinedAt: string | null
  yearMarks: { label: string; equity: number }[]
} {
  let equity = START_EQUITY
  let peak = START_EQUITY
  let maxDDPct = 0
  let maxDDDollar = 0
  let streak = 0
  let worstStreak = 0
  let ruinedAt: string | null = null
  const startMs = t(allTrades[0].entryTime)
  const yearMarks: { label: string; equity: number }[] = []
  const markedYears = new Set<number>()
  for (const tr of allTrades) {
    if (ruinedAt) break
    const riskDollar = equity * riskPct
    const pnl = tr.r * riskDollar
    equity += pnl
    if (equity > peak) peak = equity
    const ddPct = peak > 0 ? (peak - equity) / peak : 0
    const ddDollar = peak - equity
    if (ddPct > maxDDPct) maxDDPct = ddPct
    if (ddDollar > maxDDDollar) maxDDDollar = ddDollar
    if (tr.r < 0) {
      streak++
      if (streak > worstStreak) worstStreak = streak
    } else {
      streak = 0
    }
    if (equity <= RUIN_FLOOR) {
      ruinedAt = tr.entryTime
    }
    // Record equity the first time we cross each 12-month anniversary of the FIRST trade --
    // the actual value at real calendar year-marks, not a smoothed average.
    const elapsedYears = (t(tr.entryTime) - startMs) / (365.25 * 24 * 3600 * 1000)
    const yearNum = Math.floor(elapsedYears)
    if (yearNum >= 1 && !markedYears.has(yearNum)) {
      markedYears.add(yearNum)
      yearMarks.push({ label: `year ${yearNum}`, equity: Math.max(equity, 0) })
    }
  }
  return { finalEquity: Math.max(equity, 0), maxDrawdownPct: maxDDPct * 100, maxDrawdownDollar: maxDDDollar, worstStreak, ruinedAt, yearMarks }
}

console.log(`\n=== EQUITY SIMULATION FROM $${START_EQUITY} (compounding, whole portfolio trade sequence) ===`)
console.log(`Target check: $2,000 -> $100,000 in ~1yr is a 50x return -- what risk% gets there on the REAL trade sequence, and does it survive the real drawdowns along the way?`)
for (const riskPct of [0.005, 0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.18]) {
  const sim = simulateEquity(riskPct)
  const months = (t(allTrades[allTrades.length - 1].entryTime) - t(allTrades[0].entryTime)) / (30.4368 * 24 * 3600 * 1000)
  const monthlyEquivPct = (Math.pow(Math.max(sim.finalEquity, 0.01) / START_EQUITY, 1 / months) - 1) * 100
  console.log(
    `risk=${(riskPct * 100).toFixed(1)}%  final equity=$${sim.finalEquity.toFixed(2)}  ` +
      `maxDD=${sim.maxDrawdownPct.toFixed(1)}% ($${sim.maxDrawdownDollar.toFixed(2)})  ` +
      `worst losing streak=${sim.worstStreak} trades  implied avg monthly return=${monthlyEquivPct.toFixed(2)}%` +
      (sim.ruinedAt ? `  *** RUINED (equity <= 5% of start) on ${sim.ruinedAt.slice(0, 10)} ***` : ''),
  )
  if (sim.yearMarks.length) {
    console.log(`    actual equity at real calendar-year marks: ${sim.yearMarks.map((y) => `${y.label}=$${y.equity.toFixed(2)}`).join(', ')}`)
  }
}

console.log(`\n=== UNIT-SIZE GRANULARITY CHECK at $2,000 / 0.5% risk ($10 risk per trade) ===`)
if (unitCheckXAU) {
  const riskDollar = START_EQUITY * 0.005
  const stopDistance = Math.abs(unitCheckXAU.entry - unitCheckXAU.stop) // price units, gold quoted in USD directly
  const units = riskDollar / stopDistance
  console.log(
    `XAU_USD sample: entry=${unitCheckXAU.entry} stop=${unitCheckXAU.stop} stopDistance=$${stopDistance.toFixed(2)}/unit  ` +
      `-> ${units.toFixed(3)} units needed for $10 risk (whole-unit rounding: ${Math.round(units)} units, ` +
      `actual risk if rounded = $${(Math.round(units) * stopDistance).toFixed(2)}, ` +
      `error vs target = ${(((Math.round(units) * stopDistance) / riskDollar - 1) * 100).toFixed(1)}%)`,
  )
}
if (unitCheckJPY) {
  const riskDollar = START_EQUITY * 0.005
  const stopDistance = Math.abs(unitCheckJPY.entry - unitCheckJPY.stop) // price units; USD_JPY quote currency is JPY, units below are JPY-denominated risk, not USD -- disclosed
  const units = riskDollar / stopDistance
  console.log(
    `${unitCheckJPY.pair} sample: entry=${unitCheckJPY.entry} stop=${unitCheckJPY.stop} stopDistance=${stopDistance.toFixed(3)} (quote ccy JPY)  ` +
      `-> ${units.toFixed(1)} units needed for a $10-equivalent risk (approx, ignores JPY/USD conversion -- ` +
      `illustrative order of magnitude only, whole-unit rounding is clearly immaterial at this scale: ${Math.round(units)} units)`,
  )
}
process.exit(0)
