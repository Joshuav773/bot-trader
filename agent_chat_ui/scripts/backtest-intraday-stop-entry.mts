// INTRADAY STOP-ENTRY BACKTEST (2026-07-21) -- combines two findings from earlier today that had
// never been tested together:
//
//   1. Intraday BOS (H1-step detection, M15-exit resolution) is multi-year CONFIRMED at real
//      frequency: +0.954R over 719 trades, positive on ALL 11 pairs individually, 18.2 trades/
//      month portfolio-wide, entries on 51% of weekdays (scripts/backtest-intraday-multiyear.mts).
//      But that number assumes a zero-slippage market-order fill at the exact detected entry
//      price -- the same optimistic assumption Round 4's H4 BOS number made before
//      backtest-stop-entry.mts showed the H4 edge does NOT survive realistic fills (drifts to
//      -0.167R gated under a market-order chase).
//   2. Separately, on H4-stepped BOS, a STOP-ENTRY execution mechanic (trigger only when price
//      continues `bufferPips` PAST current price in the confirming direction, within a wait
//      window -- confirms the move instead of chasing or waiting for an adverse retrace) was the
//      only realistic-fill mechanic that stayed positive: raw +0.351R over 91 trades at
//      buffer=15p/window=4h (scripts/backtest-stop-entry.mts). Market-order chase and
//      limit-at-entry retest both failed (the retest case is adverse selection: waiting for a
//      pullback to a momentum breakout's own entry price selects for the weak setups that
//      retrace, not the strong ones that run away).
//
// Nobody has run the stop-entry mechanic against the higher-frequency intraday (H1/M15) detection
// before. THE BUSINESS QUESTION: does stop-entry fix intraday BOS's fill realism too, and if so,
// is the result both fillable AND meaningfully MORE frequent than the H4 stop-entry baseline (91
// trades / +0.351R gated over ~3.2yr, ~2.4 trades/month)? Frequency is the central question here,
// not just another expectancy number -- that's the entire reason to test the intraday variant.
//
// MECHANISM (adapted from backtest-stop-entry.mts's H4-step/H1-currentPrice pairing to this
// script's H1-step/M15-currentPrice pairing -- read that script's own header for the full
// rationale, unchanged here): at H1 step i, detection time = h1[i]'s own close = step time + 1h
// (NOT +4h -- the original script's H4 close offset does not apply to this H1/M15 pairing). Find
// the last M15 candle closed by that moment -- its close is "current price now." Place a stop
// order `bufferPips` beyond it in the confirming direction (SHORT: currentPrice - buffer; LONG:
// currentPrice + buffer). Stop/target stay anchored to the ORIGINAL BOS setup's real structure
// (the broken level, the swing extreme) -- only the ENTRY mechanism changes. Scan forward through
// M15 candles (not H1) for the trigger within `waitWindowHours`; an order that never triggers
// expires unfilled (not a loss, not counted). Same disclosed simplification as the H4 script: the
// stop-entry is assumed to fill exactly at its trigger price (no further slippage on the trigger
// itself) -- spread IS deducted from every resolved trade, same as everywhere else in this repo.
//
// DETECTION FIDELITY: same LIVE_STEP_WINDOW=150 convention as backtest-intraday-multiyear.mts --
// findBosSetup only ever sees the last 150 H1 candles at each step (the live scanner's own fetch
// depth), not an ever-growing prefix. This deliberately departs from backtest-stop-entry.mts's H4
// loop (which passes h4.slice(0, i + 1), the whole prefix) -- that's tolerable at H4's ~6000-
// candle scale but would make this script's ~20000-step H1 walk quadratic. Same M15-coverage
// guard as the multiyear script: no signal for a step whose close predates the first M15 candle
// actually in the fetched window (no trade is ever resolved against exit data the dataset doesn't
// have).
//
// SWEEP: bufferPips [5, 10, 15, 20, 25] x waitWindowHours [1, 2, 4] -- narrower windows than the
// H4 script's [4, 12, 24] on the hypothesis that H1-stepped signals should resolve faster. Tested
// empirically via the fill-rate column, not assumed.
//
// PERF: fill-scan and exit-walk use binary search into precomputed numeric M15 timestamp arrays
// to jump straight to the relevant index, rather than a linear scan from the start of the array
// per trade (which is what backtest-stop-entry.mts's H4/H1 version does -- tolerable at 6000/
// 20000 candles, not at this script's 20000-step x 78000-M15-candle scale: same class of problem
// api/_lib/backtest.ts's 2026-07-20 walkForward perf rewrite fixed for the engine itself). This
// script isn't built on walkForward -- the stop-entry fill/exit mechanic doesn't fit its
// enter-immediately-at-the-signal-price shape -- so it re-derives the same fix locally.
//
// Layers: raw = fill only (spread-adjusted, no other filter). gated = raw + checkRR floors
// (gross AND net-of-spread) + Friday-18:00-UTC cutoff + session-fitness-not-AVOID, ALL evaluated
// at FILL time, not detection time (a setup can detect on a Friday afternoon and fill Monday
// morning -- the gate must judge the moment capital actually goes on risk).
//
// Run from agent_chat_ui/ (oanda.ts's dotenv picks up .env.local via cwd):
//   npx tsx scripts/backtest-intraday-stop-entry.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import { pipSize, typicalSpreadPips, type Direction } from '../api/_lib/trade-math.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H1_COUNT = 20000 // ~3.2 trading years of H1 candles -- matches backtest-intraday-multiyear.mts
const M15_COUNT = 78000 // ~3.2 trading years of M15 candles (4x the H1 candle rate)
const PAGE = 5000
const STEP_MS = 60 * 60 * 1000 // H1 step candles (this script's "H4" role, per the task's framing)
const LIVE_STEP_WINDOW = 150
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000
const MS_PER_DAY = 24 * 60 * 60 * 1000

const BUFFERS_PIPS = [5, 10, 15, 20, 25]
const WAIT_WINDOWS_H = [1, 2, 4]

// Which pairs to run — override via CLI args for a partial run, e.g.:
//   npx tsx scripts/backtest-intraday-stop-entry.mts GBP_JPY XAU_USD EUR_USD
const argPairs = process.argv.slice(2).map((p) => p.toUpperCase())
const PAIRS = argPairs.length > 0 ? argPairs : DEFAULT_PAIRS

function t(iso: string): number {
  return new Date(iso).getTime()
}
function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical pagination helper to backtest-intraday-multiyear.mts / backtest-multiyear.mts.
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

// First index i such that times[i] > value (times is sorted ascending). Equivalently, the count
// of candles with time <= value -- so `firstIndexAfter(times, v) - 1` is the index of the LAST
// candle closed at or before v (or -1 if none).
function firstIndexAfter(times: number[], value: number): number {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (times[mid] <= value) lo = mid + 1
    else hi = mid
  }
  return lo
}

interface RawSignal {
  direction: Direction
  stop: number
  target: number
  detectedAt: number // ms — the H1 step's own close time
  currentPrice: number // last M15 close at/before detectedAt
}

interface ComboTrade {
  pair: string
  entryTimeMs: number // fill time
  r: number
  win: boolean
}

interface LayerAgg {
  detected: number
  filled: number
  trades: ComboTrade[]
}
function freshLayerAgg(): LayerAgg {
  return { detected: 0, filled: 0, trades: [] }
}

interface ComboAgg {
  raw: LayerAgg
  gated: LayerAgg
}

const comboAgg: Record<string, ComboAgg> = {}
for (const b of BUFFERS_PIPS) for (const w of WAIT_WINDOWS_H) comboAgg[`${b}_${w}`] = { raw: freshLayerAgg(), gated: freshLayerAgg() }

const coverageRows: string[] = []
let globalWindowStartMs = Infinity
let globalWindowEndMs = -Infinity

function sessionAndFridayOk(fillTimeMs: number, pair: string): boolean {
  const d = new Date(fillTimeMs)
  if (isFridayCutoff(d)) return false
  if (pairSessionFitness(pair, activeSessions(d)) === 'AVOID') return false
  return true
}

const runStart = Date.now()
for (const pair of PAIRS) {
  const pairStart = Date.now()
  let h1: OhlcCandle[], m15: OhlcCandle[]
  try {
    ;[h1, m15] = await Promise.all([
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
      fetchCandlesDeep(pair, 'M15', M15_COUNT),
    ])
  } catch (err) {
    coverageRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    console.error(`${pair}: fetch failed`, err)
    continue
  }
  if (h1.length === 0 || m15.length === 0) {
    coverageRows.push(`${pair}: NO DATA RETURNED`)
    continue
  }

  const h1Times = h1.map((c) => t(c.time))
  const m15Times = m15.map((c) => t(c.time))
  const firstM15Ms = m15Times[0]
  const ps = pipSize(pair)
  const spread = typicalSpreadPips(pair)

  const h1OnlySpanMonths = Math.max(0, (firstM15Ms - h1Times[0]) / MS_PER_MONTH)
  coverageRows.push(
    `${pair.padEnd(8)} H1 ${h1.length} candles (${h1[0].time.slice(0, 10)} -> ${h1[h1.length - 1].time.slice(0, 10)})  ` +
      `M15 ${m15.length} candles (${m15[0].time.slice(0, 10)} -> ${m15[m15.length - 1].time.slice(0, 10)})  ` +
      `H1-only span excluded from signals: ${h1OnlySpanMonths.toFixed(1)} months`,
  )
  globalWindowStartMs = Math.min(globalWindowStartMs, firstM15Ms)
  globalWindowEndMs = Math.max(globalWindowEndMs, h1Times[h1Times.length - 1], m15Times[m15Times.length - 1])

  // --- Raw BOS signal detection, stepping the H1 array (LIVE_STEP_WINDOW slice each call) ---
  const rawSignals: RawSignal[] = []
  for (let i = LIVE_STEP_WINDOW; i < h1.length; i++) {
    const closeTime = h1Times[i] + STEP_MS
    if (closeTime < firstM15Ms) continue // M15-coverage guard
    const stepSlice = h1.slice(Math.max(0, i + 1 - LIVE_STEP_WINDOW), i + 1)
    const setup = findBosSetup(pair, stepSlice)
    if (!setup) continue
    const cpIdx = firstIndexAfter(m15Times, closeTime) - 1
    if (cpIdx < 0) continue
    rawSignals.push({
      direction: setup.direction,
      stop: setup.stop,
      target: setup.targets[0],
      detectedAt: closeTime,
      currentPrice: m15[cpIdx].close,
    })
  }

  // --- Per (buffer, window) fill + exit simulation, sharing the raw-signal pool for this pair ---
  for (const bufferPips of BUFFERS_PIPS) {
    const buffer = bufferPips * ps
    for (const waitHours of WAIT_WINDOWS_H) {
      const key = `${bufferPips}_${waitHours}`
      const agg = comboAgg[key]
      const windowMs = waitHours * 3600 * 1000
      agg.raw.detected += rawSignals.length
      agg.gated.detected += rawSignals.length

      for (const sig of rawSignals) {
        const stopEntry = sig.direction === 'SHORT' ? sig.currentPrice - buffer : sig.currentPrice + buffer
        // Geometry guard: the stop-entry trigger must remain strictly between current price and
        // both the setup's own stop and target -- never invert R:R by construction. By
        // construction stopEntry is offset from currentPrice by `buffer` in the confirming
        // direction, so this check (same as backtest-stop-entry.mts's) is what actually bounds it.
        const geometryOk =
          sig.direction === 'SHORT'
            ? stopEntry > sig.target && stopEntry < sig.stop
            : stopEntry < sig.target && stopEntry > sig.stop
        if (!geometryOk) continue

        const windowEnd = sig.detectedAt + windowMs
        const startIdx = firstIndexAfter(m15Times, sig.detectedAt)
        const endIdx = firstIndexAfter(m15Times, windowEnd) - 1
        let fillIdx = -1
        for (let j = startIdx; j <= endIdx && j < m15.length; j++) {
          const c = m15[j]
          const triggered = sig.direction === 'SHORT' ? c.low <= stopEntry : c.high >= stopEntry
          if (triggered) {
            fillIdx = j
            break
          }
        }
        if (fillIdx === -1) continue // order expired unfilled -- not counted, not a loss
        agg.raw.filled++
        agg.gated.filled++
        const fillTimeMs = m15Times[fillIdx]

        // Exit walk: M15 candles strictly after the fill, first touch wins (stop checked first on
        // a same-candle ambiguity — same convention as evaluation.ts / backtest.ts).
        let exitPrice: number | undefined
        let exitStatus: 'win' | 'loss' | undefined
        for (let j = fillIdx + 1; j < m15.length; j++) {
          const c = m15[j]
          const hitStop = sig.direction === 'SHORT' ? c.high >= sig.stop : c.low <= sig.stop
          const hitTarget = sig.direction === 'SHORT' ? c.low <= sig.target : c.high >= sig.target
          if (hitStop) {
            exitPrice = sig.stop
            exitStatus = 'loss'
            break
          }
          if (hitTarget) {
            exitPrice = sig.target
            exitStatus = 'win'
            break
          }
        }
        if (exitPrice === undefined || !exitStatus) continue // still open at data end — excluded, same as backtest.ts

        const riskPips = Math.abs(stopEntry - sig.stop) / ps
        const grossRewardPips = sig.direction === 'SHORT' ? (stopEntry - exitPrice) / ps : (exitPrice - stopEntry) / ps
        const rewardPips = grossRewardPips - spread
        const r = riskPips > 0 ? rewardPips / riskPips : 0
        const win = exitStatus === 'win'

        agg.raw.trades.push({ pair, entryTimeMs: fillTimeMs, r, win })

        const { failures } = checkRR(stopEntry, sig.stop, [sig.target], sig.direction, pair)
        if (failures.length === 0 && sessionAndFridayOk(fillTimeMs, pair)) {
          agg.gated.trades.push({ pair, entryTimeMs: fillTimeMs, r, win })
        }
      }
    }
  }

  console.error(
    `${pair}: ${rawSignals.length} raw BOS signals, done in ${((Date.now() - pairStart) / 1000).toFixed(1)}s ` +
      `(elapsed ${((Date.now() - runStart) / 1000 / 60).toFixed(1)}m)`,
  )
}

// --- Reporting helpers ---

function maxDrawdown(rValuesChrono: number[]): number {
  let cumulative = 0
  let peak = 0
  let worst = 0
  for (const r of rValuesChrono) {
    cumulative += r
    if (cumulative > peak) peak = cumulative
    const drawdown = peak - cumulative
    if (drawdown > worst) worst = drawdown
  }
  return worst
}

function layerStats(trades: ComboTrade[]): { count: number; wins: number; winRate: number; expectancy: number; maxDD: number } {
  const sorted = [...trades].sort((a, b) => a.entryTimeMs - b.entryTimeMs)
  const count = sorted.length
  const wins = sorted.filter((tr) => tr.win).length
  const winRate = count ? (wins / count) * 100 : 0
  const expectancy = count ? sorted.reduce((s, tr) => s + tr.r, 0) / count : 0
  const maxDD = maxDrawdown(sorted.map((tr) => tr.r))
  return { count, wins, winRate, expectancy, maxDD }
}

function weekdaysInWindow(startMs: number, endMs: number): number {
  let count = 0
  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    const day = new Date(ms).getUTCDay()
    if (day !== 0 && day !== 6) count++
  }
  return count
}

const windowMonths = (globalWindowEndMs - globalWindowStartMs) / MS_PER_MONTH
const windowWeekdays = weekdaysInWindow(globalWindowStartMs, globalWindowEndMs)

function frequencyStats(trades: ComboTrade[]): { perMonth: number; pctWeekdays: number; distinctDays: number } {
  const perMonth = windowMonths > 0 ? trades.length / windowMonths : NaN
  const distinctDays = new Set(trades.map((tr) => new Date(tr.entryTimeMs).toISOString().slice(0, 10))).size
  const pctWeekdays = windowWeekdays > 0 ? (distinctDays / windowWeekdays) * 100 : NaN
  return { perMonth, pctWeekdays, distinctDays }
}

console.log('=== DATA COVERAGE (verify the window before trusting anything below) ===')
console.log(coverageRows.join('\n'))
console.log(
  `\nGlobal window: ${new Date(globalWindowStartMs).toISOString().slice(0, 10)} -> ` +
    `${new Date(globalWindowEndMs).toISOString().slice(0, 10)} (${windowMonths.toFixed(1)} months, ${windowWeekdays} weekdays).`,
)

console.log('\n=== INTRADAY STOP-ENTRY RESULTS (H1 detection step / M15 currentPrice+fill+exit, cost-corrected) ===')
console.log(
  'buffer=Xp window=Yh  detected  filled (rate%)  ' +
    'RAW: trades winRate expectancy maxDD  perMonth %weekdays  |  ' +
    'GATED: trades winRate expectancy maxDD  perMonth %weekdays',
)

interface ComboRow {
  buffer: number
  window: number
  detected: number
  filled: number
  fillRate: number
  raw: ReturnType<typeof layerStats> & ReturnType<typeof frequencyStats>
  gated: ReturnType<typeof layerStats> & ReturnType<typeof frequencyStats>
}
const rows: ComboRow[] = []

for (const b of BUFFERS_PIPS) {
  for (const w of WAIT_WINDOWS_H) {
    const key = `${b}_${w}`
    const agg = comboAgg[key]
    const rawStats = { ...layerStats(agg.raw.trades), ...frequencyStats(agg.raw.trades) }
    const gatedStats = { ...layerStats(agg.gated.trades), ...frequencyStats(agg.gated.trades) }
    const fillRate = agg.raw.detected ? (agg.raw.filled / agg.raw.detected) * 100 : 0
    rows.push({ buffer: b, window: w, detected: agg.raw.detected, filled: agg.raw.filled, fillRate, raw: rawStats, gated: gatedStats })

    console.log(
      `buffer=${String(b).padStart(2)}p window=${String(w).padStart(1)}h  ` +
        `detected ${String(agg.raw.detected).padStart(5)}  filled ${String(agg.raw.filled).padStart(5)} (${fillRate.toFixed(1).padStart(4)}%)  ` +
        `RAW: trades ${String(rawStats.count).padStart(4)} winRate ${rawStats.winRate.toFixed(1).padStart(5)}% ` +
        `expectancy ${rawStats.expectancy.toFixed(3).padStart(7)}R maxDD ${rawStats.maxDD.toFixed(2).padStart(5)}R ` +
        `${rawStats.perMonth.toFixed(1).padStart(5)}/mo ${rawStats.pctWeekdays.toFixed(0).padStart(3)}%wd  |  ` +
        `GATED: trades ${String(gatedStats.count).padStart(4)} winRate ${gatedStats.winRate.toFixed(1).padStart(5)}% ` +
        `expectancy ${gatedStats.expectancy.toFixed(3).padStart(7)}R maxDD ${gatedStats.maxDD.toFixed(2).padStart(5)}R ` +
        `${gatedStats.perMonth.toFixed(1).padStart(5)}/mo ${gatedStats.pctWeekdays.toFixed(0).padStart(3)}%wd`,
    )
  }
}

// Per-pair breakdown (gated layer) for the best candidate(s) by gated expectancy among combos with
// a sample size not thinner than the H4 baseline's own 91 trades -- avoids crowning a thin outlier.
const MIN_TRADES_FOR_CANDIDACY = 91
const candidates = rows.filter((r) => r.gated.count >= MIN_TRADES_FOR_CANDIDACY).sort((a, b) => b.gated.expectancy - a.gated.expectancy)
const best = candidates[0] ?? [...rows].sort((a, b) => b.gated.expectancy - a.gated.expectancy)[0]

console.log('\n=== PER-PAIR BREAKDOWN (gated layer, best candidate by gated expectancy) ===')
if (best) {
  console.log(`Best candidate: buffer=${best.buffer}p window=${best.window}h — gated ${best.gated.count} trades, ${best.gated.expectancy.toFixed(3)}R expectancy.`)
  const key = `${best.buffer}_${best.window}`
  const byPair = new Map<string, ComboTrade[]>()
  for (const tr of comboAgg[key].gated.trades) {
    if (!byPair.has(tr.pair)) byPair.set(tr.pair, [])
    byPair.get(tr.pair)!.push(tr)
  }
  let positivePairs = 0
  for (const pair of PAIRS) {
    const trades = byPair.get(pair) ?? []
    const stats = layerStats(trades)
    if (stats.count > 0 && stats.expectancy > 0) positivePairs++
    console.log(
      `${pair.padEnd(8)} trades ${String(stats.count).padStart(4)}  winRate ${stats.winRate.toFixed(1).padStart(5)}%  ` +
        `expectancy ${stats.expectancy.toFixed(3).padStart(7)}R`,
    )
  }
  console.log(`Positive expectancy on ${positivePairs} of ${PAIRS.length} pairs at the best candidate combo (gated layer).`)
} else {
  console.log('No combo produced any gated trades.')
}

console.log(
  '\nBASELINES FOR COMPARISON:\n' +
    '  H4 stop-entry (backtest-stop-entry.mts, 2026-07-21): buffer=15p window=4h RAW +0.351R/91 trades — ' +
    'the only positive realistic-execution result found before this script, ~2.4 trades/month over ~3.2yr.\n' +
    '  Intraday BOS, zero-slippage market-order fill (backtest-intraday-multiyear.mts, 2026-07-20/21): ' +
    '+0.954R/719 trades gated, 18.2 trades/month, entries on 51% of weekdays, positive on all 11 pairs — ' +
    'the frequency ceiling this script is testing whether stop-entry can approach under realistic fills.',
)

console.log(`\nTotal wall time: ${((Date.now() - runStart) / 1000 / 60).toFixed(1)} minutes.`)
process.exit(0)
