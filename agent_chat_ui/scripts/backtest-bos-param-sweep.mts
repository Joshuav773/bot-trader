// BOS constant sweep (2026-07-21) -- bos.ts (api/_lib/bos.ts) hardcodes three module-level
// constants as "reasonable but never tuned" defaults, each documented in bos.ts as its own
// arbitrary-but-deterministic design choice:
//   STOP_BUFFER_PIPS = 5        -- stop sits this many pips beyond the entry swing's wick extreme
//   STALE_BOS_BARS = 30         -- how old (in closed H4 candles) a break can be before detectBos
//                                  treats it as a history report, not a live setup
//   ENTRY_FRESHNESS_WINDOW = 3  -- the entry swing must be confirmed within the last N closed H4
//                                  candles (bar-count freshness)
// This script sweeps each of those three, ONE AT A TIME (holding the other two at their current
// defaults), to check whether the shipped defaults are actually good or whether a value nobody
// tried is better. ENTRY_FRESHNESS_HOURS (the real-time freshness bound added 2026-07-20 to catch
// weekend-suppressed candle counts) is NOT swept -- it's a correctness fix, not a tuning knob, and
// stays fixed at its real value (12) regardless of which ENTRY_FRESHNESS_WINDOW value is under
// test in that table, per the task brief.
//
// bos.ts's detectBos/findFirstEntryAfterBos read these three as closed-over module consts, not
// function parameters, so there is no way to sweep them by importing bos.ts -- this file ports
// both functions verbatim (structure, comments trimmed) with the three values exposed as
// parameters. Swing detection itself is NOT reimplemented: findSwingHighs/findSwingLows come from
// swings.ts, exactly as bos.ts itself does. Everything else (mostRecentHigherLow/
// mostRecentLowerHigh/findConsecutiveBreak, the target/stop geometry, the geometry guard) is a
// line-for-line port of bos.ts as it stood on 2026-07-21 -- see api/_lib/bos.ts for the original
// with its full design-choice commentary, not repeated here.
//
// GATING: "gated" here means the same L3 stack scripts/backtest-audit.mts measures BOS at --
// withH1Coverage (no entry before the pair's H1 data starts, so exits are never resolved against
// candles from months later) -> checkRR's gross+net R:R floors (validate-setup.ts, same function
// the live validate-bos gate calls) -> session-fitness AVOID + Friday-18:00-UTC cutoff
// (trading-sessions.ts). withSessionGate below is copied verbatim from
// scripts/backtest-multiyear-all.mts (same convention backtest-audit.mts also uses). News-phase
// and cross-pair discipline gates are not replayable historically (no historical calendar/
// portfolio-state archive) -- same disclosed gap every other backtest script in this repo has.
//
// WINDOW: primary sweep uses H4_COUNT 1500 / H1_COUNT 5000 via plain fetchCandles (~1 trading
// year on H4, ~10 months on H1 -- scripts/backtest.mts's own constants/convention). If a
// parameter value shows a meaningfully better aggregate expectancy without collapsing the trade
// count to a thin sample, that ONE value is re-run alone (other two pinned at their current
// defaults) over the ~3-year fetchCandlesDeep window (H4_COUNT 6000 / H1_COUNT 20000, the
// pagination helper copied verbatim from scripts/backtest-multiyear.mts) to rule out a 1-year
// regime artifact before trusting it.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-bos-param-sweep.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { findSwingHighs, findSwingLows, type OhlcCandle, type SwingPoint } from '../api/_lib/swings.js'
import { pipSize, type Direction } from '../api/_lib/trade-math.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'

const H4_COUNT = 1500
const H1_COUNT = 5000
const H4_COUNT_DEEP = 6000
const H1_COUNT_DEEP = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000

// Fixed, never swept -- see header. Matches bos.ts's ENTRY_FRESHNESS_HOURS = ENTRY_FRESHNESS_WINDOW
// (3, the CURRENT default) * 4. Decoupled here from whatever ENTRY_FRESHNESS_WINDOW value is under
// test in the sweep table below, exactly as the task brief specifies.
const ENTRY_FRESHNESS_HOURS = 12

interface BosParams {
  stopBufferPips: number
  staleBosBars: number
  entryFreshnessWindow: number
}

const DEFAULTS: BosParams = { stopBufferPips: 5, staleBosBars: 30, entryFreshnessWindow: 3 }

interface BosEventP {
  brokenDirection: 'UPTREND' | 'DOWNTREND'
  newDirection: Direction
  level: number
  levelTime: string
  breakCandleTimes: [string, string]
}

interface BosSetupP {
  direction: Direction
  entry: number
  stop: number
  targets: [number, number]
  entrySwing: SwingPoint
}

// ---- Ported verbatim from bos.ts (structure/logic identical; only the three constants moved to
// parameters) ----

function mostRecentHigherLow(lows: SwingPoint[]): SwingPoint | undefined {
  for (let i = lows.length - 1; i >= 1; i--) {
    if (lows[i].price > lows[i - 1].price) return lows[i]
  }
  return undefined
}

function mostRecentLowerHigh(highs: SwingPoint[]): SwingPoint | undefined {
  for (let i = highs.length - 1; i >= 1; i--) {
    if (highs[i].price < highs[i - 1].price) return highs[i]
  }
  return undefined
}

function findConsecutiveBreak(
  candles: OhlcCandle[],
  fromIndex: number,
  level: number,
  bearish: boolean,
): [number, number] | undefined {
  for (let i = fromIndex; i < candles.length - 1; i++) {
    const a = candles[i]
    const b = candles[i + 1]
    const aOk = bearish ? a.close < a.open && a.close < level : a.close > a.open && a.close > level
    const bOk = bearish ? b.close < b.open && b.close < level : b.close > b.open && b.close > level
    if (aOk && bOk) return [i, i + 1]
  }
  return undefined
}

function detectBosParam(h4Candles: OhlcCandle[], staleBosBars: number): BosEventP | undefined {
  const lows = findSwingLows(h4Candles)
  const hl = mostRecentHigherLow(lows)
  if (hl) {
    const brk = findConsecutiveBreak(h4Candles, hl.index + 1, hl.price, true)
    if (brk) {
      const [, i2] = brk
      const age = h4Candles.length - 1 - i2
      if (age <= staleBosBars) {
        return {
          brokenDirection: 'UPTREND',
          newDirection: 'SHORT',
          level: hl.price,
          levelTime: hl.time,
          breakCandleTimes: [h4Candles[brk[0]].time, h4Candles[i2].time],
        }
      }
    }
  }

  const highs = findSwingHighs(h4Candles)
  const lh = mostRecentLowerHigh(highs)
  if (lh) {
    const brk = findConsecutiveBreak(h4Candles, lh.index + 1, lh.price, false)
    if (brk) {
      const [, i2] = brk
      const age = h4Candles.length - 1 - i2
      if (age <= staleBosBars) {
        return {
          brokenDirection: 'DOWNTREND',
          newDirection: 'LONG',
          level: lh.price,
          levelTime: lh.time,
          breakCandleTimes: [h4Candles[brk[0]].time, h4Candles[i2].time],
        }
      }
    }
  }

  return undefined
}

function findFirstEntryAfterBosParam(
  h4Candles: OhlcCandle[],
  bos: BosEventP,
  pair: string,
  params: BosParams,
): BosSetupP | undefined {
  const breakEndIndex = h4Candles.findIndex((c) => c.time === bos.breakCandleTimes[1])
  if (breakEndIndex === -1) return undefined

  const direction = bos.newDirection
  const swings = direction === 'SHORT' ? findSwingHighs(h4Candles) : findSwingLows(h4Candles)
  const entrySwing = swings.find((s) => s.index > breakEndIndex)
  if (!entrySwing) return undefined

  // Bar-count freshness (the swept parameter).
  const freshCutoff = h4Candles.length - params.entryFreshnessWindow
  if (entrySwing.index < freshCutoff) return undefined

  // Real-time freshness bound -- fixed at 12h regardless of the bar-count window under test.
  const lastCandleMs = Date.parse(h4Candles[h4Candles.length - 1].time)
  const swingMs = Date.parse(entrySwing.time)
  if (Number.isFinite(lastCandleMs) && Number.isFinite(swingMs)) {
    const ageHours = (lastCandleMs - swingMs) / (3600 * 1000)
    if (ageHours > ENTRY_FRESHNESS_HOURS) return undefined
  }

  const swingCandle = h4Candles[entrySwing.index]
  const entry = swingCandle.close
  const buffer = params.stopBufferPips * pipSize(pair)
  const stop = direction === 'SHORT' ? entrySwing.price + buffer : entrySwing.price - buffer

  const level = bos.level
  const targets: [number, number] = [level, 2 * level - entrySwing.price]

  if (direction === 'SHORT' && !(stop > entry && targets.every((tg) => tg < entry))) return undefined
  if (direction === 'LONG' && !(stop < entry && targets.every((tg) => tg > entry))) return undefined

  return { direction, entry, stop, targets, entrySwing }
}

function findBosSetupParam(pair: string, h4Candles: OhlcCandle[], params: BosParams): BosSetupP | undefined {
  const bos = detectBosParam(h4Candles, params.staleBosBars)
  if (!bos) return undefined
  return findFirstEntryAfterBosParam(h4Candles, bos, pair, params)
}

// ---- Gating (L3 stack, same as scripts/backtest-audit.mts) ----

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

function withRRFloors(pair: string, params: BosParams): SignalFn {
  return (h4Slice) => {
    const setup = findBosSetupParam(pair, h4Slice, params)
    if (!setup) return undefined
    const { failures } = checkRR(setup.entry, setup.stop, setup.targets, setup.direction, pair)
    if (failures.length > 0) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0] }
  }
}

// Copied verbatim from scripts/backtest-multiyear-all.mts / backtest-audit.mts.
function withSessionGate(inner: SignalFn, pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

function buildGatedSignal(pair: string, params: BosParams, firstH1Ms: number): SignalFn {
  return withSessionGate(withH1Coverage(withRRFloors(pair, params), firstH1Ms), pair)
}

// ---- Data loading ----

interface PairData {
  pair: string
  h4: OhlcCandle[]
  h1: OhlcCandle[]
  firstH1Ms: number
}

// Paginates backward past OANDA's 5000-candle-per-request cap -- copied verbatim from
// scripts/backtest-multiyear.mts (same de-dupe-by-timestamp-map approach).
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

async function loadPairData(pair: string, deep: boolean): Promise<PairData> {
  const h4Count = deep ? H4_COUNT_DEEP : H4_COUNT
  const h1Count = deep ? H1_COUNT_DEEP : H1_COUNT
  let h4: OhlcCandle[]
  let h1: OhlcCandle[]
  if (deep) {
    ;[h4, h1] = await Promise.all([fetchCandlesDeep(pair, 'H4', h4Count), fetchCandlesDeep(pair, 'H1', h1Count)])
  } else {
    ;[h4, h1] = await Promise.all([
      fetchCandles(pair, 'H4', { count: h4Count }).then((cs) => cs.map(toOhlc)),
      fetchCandles(pair, 'H1', { count: h1Count }).then((cs) => cs.map(toOhlc)),
    ])
  }
  const firstH1Ms = h1.length ? t(h1[0].time) : Infinity
  return { pair, h4, h1, firstH1Ms }
}

// ---- Aggregation ----

// Same peak-to-trough drawdown algorithm as backtest.ts's maxDrawdown, reimplemented (not
// imported, backtest.ts doesn't export it) so this script stays a single self-contained file.
// Applied here to the PORTFOLIO's combined, chronologically-sorted trade stream across all 11
// pairs (backtest.ts/CLI scripts in this repo report per-pair maxDD only; the task asks for an
// aggregate maxDD, which requires this combined equity-curve treatment).
function maxDrawdown(rValues: number[]): number {
  let cumulative = 0
  let peak = 0
  let worst = 0
  for (const r of rValues) {
    cumulative += r
    if (cumulative > peak) peak = cumulative
    const dd = peak - cumulative
    if (dd > worst) worst = dd
  }
  return worst
}

interface SweepAgg {
  trades: number
  wins: number
  winRate: number
  expectancy: number
  maxDD: number
}

function runSweepValue(pairsData: PairData[], params: BosParams): SweepAgg {
  let trades = 0
  let wins = 0
  let sumR = 0
  const allTrades: SimTrade[] = []
  for (const pd of pairsData) {
    const signal = buildGatedSignal(pd.pair, params, pd.firstH1Ms)
    const r = walkForward(pd.pair, pd.h4, pd.h1, { signal })
    trades += r.count
    wins += r.wins
    sumR += r.avgR * r.count
    allTrades.push(...r.trades.filter((tr) => tr.status !== 'open'))
  }
  allTrades.sort((a, b) => t(a.entryTime) - t(b.entryTime))
  const winRate = trades ? wins / trades : 0
  const expectancy = trades ? sumR / trades : 0
  const dd = maxDrawdown(allTrades.map((tr) => tr.r as number))
  return { trades, wins, winRate, expectancy, maxDD: dd }
}

function fmtRow(label: string, agg: SweepAgg, isDefault: boolean): string {
  return (
    `${label.padEnd(22)} trades ${String(agg.trades).padStart(4)}  wins ${String(agg.wins).padStart(4)}  ` +
    `winRate ${(agg.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${agg.expectancy.toFixed(3).padStart(7)}R  ` +
    `maxDD ${agg.maxDD.toFixed(2).padStart(6)}R` +
    (isDefault ? '  <- CURRENT DEFAULT' : '')
  )
}

// "Meaningfully better without collapsing to a thin sample": at least MIN_SAMPLE_RATIO of the
// default's trade count (so the comparison isn't a handful of lucky trades), and expectancy
// improved over the default by at least IMPROVEMENT_MARGIN R.
const MIN_SAMPLE_RATIO = 0.6
const IMPROVEMENT_MARGIN = 0.05

interface SweepResult {
  paramName: keyof BosParams
  values: number[]
  aggs: SweepAgg[]
  defaultIndex: number
}

function findBestCandidate(result: SweepResult): { value: number; agg: SweepAgg } | undefined {
  const defaultAgg = result.aggs[result.defaultIndex]
  let best: { value: number; agg: SweepAgg } | undefined
  for (let i = 0; i < result.values.length; i++) {
    if (i === result.defaultIndex) continue
    const agg = result.aggs[i]
    if (agg.trades < MIN_SAMPLE_RATIO * defaultAgg.trades) continue
    if (agg.expectancy < defaultAgg.expectancy + IMPROVEMENT_MARGIN) continue
    if (!best || agg.expectancy > best.agg.expectancy) best = { value: result.values[i], agg }
  }
  return best
}

async function main(): Promise<void> {
  console.log(`Loading ~1yr candles (H4 ${H4_COUNT} / H1 ${H1_COUNT}) for ${DEFAULT_PAIRS.length} pairs...`)
  const pairsData: PairData[] = []
  for (const pair of DEFAULT_PAIRS) {
    console.log(`  fetching ${pair}...`)
    pairsData.push(await loadPairData(pair, false))
  }

  const tables: SweepResult[] = []

  async function sweepParam(paramName: keyof BosParams, values: number[]): Promise<SweepResult> {
    const aggs: SweepAgg[] = []
    let defaultIndex = -1
    for (const value of values) {
      const params: BosParams = { ...DEFAULTS, [paramName]: value }
      if (value === DEFAULTS[paramName]) defaultIndex = values.indexOf(value)
      aggs.push(runSweepValue(pairsData, params))
    }
    return { paramName, values, aggs, defaultIndex }
  }

  console.log('\nRunning STOP_BUFFER_PIPS sweep (2, 5, 8, 12, 20)...')
  tables.push(await sweepParam('stopBufferPips', [2, 5, 8, 12, 20]))

  console.log('Running STALE_BOS_BARS sweep (15, 30, 45, 60)...')
  tables.push(await sweepParam('staleBosBars', [15, 30, 45, 60]))

  console.log('Running ENTRY_FRESHNESS_WINDOW sweep (2, 3, 5, 8)...')
  tables.push(await sweepParam('entryFreshnessWindow', [2, 3, 5, 8]))

  console.log('\n=== 1YR SWEEP RESULTS (H4 1500 / H1 5000, plain fetchCandles, L3-gated: H1-coverage + checkRR + session/Friday) ===\n')
  const constLabel: Record<keyof BosParams, string> = {
    stopBufferPips: 'STOP_BUFFER_PIPS',
    staleBosBars: 'STALE_BOS_BARS',
    entryFreshnessWindow: 'ENTRY_FRESHNESS_WINDOW',
  }
  for (const table of tables) {
    console.log(`-- ${constLabel[table.paramName]} --`)
    for (let i = 0; i < table.values.length; i++) {
      console.log(fmtRow(`${table.paramName}=${table.values[i]}`, table.aggs[i], i === table.defaultIndex))
    }
    console.log('')
  }

  // Sanity check against the task brief's expected neighborhood for the current-default row.
  const defaultTable = tables[0] // stopBufferPips table includes the default row too
  const defaultRow = defaultTable.aggs[defaultTable.defaultIndex]
  console.log(
    `SANITY CHECK: current-default row (STOP_BUFFER_PIPS=5 / STALE_BOS_BARS=30 / ENTRY_FRESHNESS_WINDOW=3) ` +
      `measured ${defaultRow.expectancy.toFixed(3)}R over ${defaultRow.trades} trades (task brief expects the neighborhood of +0.6-0.8R).`,
  )

  console.log('\n=== CANDIDATE SEARCH (meaningfully better = trades >= 60% of default AND expectancy >= default + 0.05R) ===')
  const candidates: { paramName: keyof BosParams; value: number; agg: SweepAgg }[] = []
  for (const table of tables) {
    const best = findBestCandidate(table)
    if (best) {
      candidates.push({ paramName: table.paramName, value: best.value, agg: best.agg })
      console.log(
        `${constLabel[table.paramName]}: candidate found -- ${best.value} beats default ` +
          `(${table.aggs[table.defaultIndex].expectancy.toFixed(3)}R/${table.aggs[table.defaultIndex].trades}) ` +
          `with ${best.agg.expectancy.toFixed(3)}R/${best.agg.trades} trades.`,
      )
    } else {
      console.log(`${constLabel[table.paramName]}: no candidate beats the current default by the margin/sample bar above.`)
    }
  }

  if (candidates.length === 0) {
    console.log('\nNo parameter showed a meaningfully better value at the 1yr window. Current defaults stand as tested-and-not-beaten.')
    process.exit(0)
  }

  console.log('\n=== MULTI-YEAR CONFIRMATION (H4 6000 / H1 20000, fetchCandlesDeep, ~3yr) ===')
  console.log('Loading multi-year candles (this takes longer -- paginated fetch across 11 pairs x 2 timeframes)...')
  const pairsDataDeep: PairData[] = []
  for (const pair of DEFAULT_PAIRS) {
    console.log(`  fetching ${pair} (deep)...`)
    pairsDataDeep.push(await loadPairData(pair, true))
  }

  for (const candidate of candidates) {
    const candidateParams: BosParams = { ...DEFAULTS, [candidate.paramName]: candidate.value }
    const defaultAggDeep = runSweepValue(pairsDataDeep, DEFAULTS)
    const candidateAggDeep = runSweepValue(pairsDataDeep, candidateParams)
    console.log(`\n-- ${constLabel[candidate.paramName]}: default (${DEFAULTS[candidate.paramName]}) vs candidate (${candidate.value}), 3yr window --`)
    console.log(fmtRow(`${candidate.paramName}=${DEFAULTS[candidate.paramName]} (default)`, defaultAggDeep, true))
    console.log(fmtRow(`${candidate.paramName}=${candidate.value} (candidate)`, candidateAggDeep, false))
    const held =
      candidateAggDeep.trades >= MIN_SAMPLE_RATIO * defaultAggDeep.trades &&
      candidateAggDeep.expectancy >= defaultAggDeep.expectancy + IMPROVEMENT_MARGIN
    console.log(held ? 'VERDICT: candidate HOLDS UP multi-year -- not a 1yr artifact.' : 'VERDICT: candidate did NOT hold up multi-year -- looks like a 1yr regime artifact.')
  }

  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
