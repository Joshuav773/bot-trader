// SECOND FIX ATTEMPT for the realistic-fill gap (2026-07-21). Market-order chase: -0.167R/40
// trades. Limit-at-entry retest: -0.089R to -0.332R across all window sizes, WORSE in most cases
// (mechanism: BOS is a momentum/continuation signal, and waiting for a retrace to the stale entry
// price adversely selects for setups that lacked conviction -- the strong ones just run without
// ever coming back). This script tests the execution style that actually fits a momentum signal:
// a STOP-entry order, placed a small buffer beyond CURRENT price (at true detection time) in the
// confirming direction, so it only fills if price keeps moving the way BOS already says it's
// moving -- no chasing a stale historical price, no waiting for an adverse retracement.
//
// MECHANISM: at H4 step i (true detection time = h4[i]'s own close -- the earliest moment this
// setup is knowable, since fractal confirmation needs the entrySwing's own right-side candles to
// already exist within the slice), find the last H1 candle closed by that moment -- that candle's
// close is "current price now." Place a stop order `bufferPips` beyond it in the trade direction
// (SHORT: currentPrice - buffer; LONG: currentPrice + buffer). Stop/target stay anchored to the
// ORIGINAL setup's real structure (the broken level, the swing extreme) -- only the ENTRY
// mechanism changes. Scan forward through H1 candles for the stop to trigger (SHORT: candle low
// touches or breaches the stop-entry price; LONG: high touches or breaches it) within a wait
// window; if it never triggers, the order expires unfilled (not a loss, not counted). ONE
// SIMPLIFICATION DISCLOSED: assumes the stop-entry fills exactly at its trigger price (no further
// slippage on the trigger itself) -- optimistic in the same narrow sense every other fill-model
// test in this repo has been about the specific mechanism it isolates, not about spread (which IS
// deducted, same as everywhere else).
//
// Sweeps bufferPips (2/5/10/15/20 pips) x waitWindowHours (4/12/24) -- 15 combinations.
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-stop-entry.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'
import { pipSize, typicalSpreadPips, type Direction } from '../api/_lib/trade-math.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000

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

interface RawSignal { direction: Direction; stop: number; target: number; detectedAt: number; currentPrice: number }

function sessionOkAt(closeTimeMs: number, pair: string): boolean {
  const d = new Date(closeTimeMs)
  if (isFridayCutoff(d)) return false
  if (pairSessionFitness(pair, activeSessions(d)) === 'AVOID') return false
  return true
}

const BUFFERS_PIPS = [2, 5, 10, 15, 20]
const WAIT_WINDOWS_H = [4, 12, 24]

interface Agg { detected: number; filled: number; trades: number; wins: number; sumR: number }
function freshAgg(): Agg { return { detected: 0, filled: 0, trades: 0, wins: 0, sumR: 0 } }

const aggregate: Record<string, { raw: Agg; gated: Agg }> = {}
for (const b of BUFFERS_PIPS) for (const w of WAIT_WINDOWS_H) aggregate[`${b}_${w}`] = { raw: freshAgg(), gated: freshAgg() }

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([
      fetchCandlesDeep(pair, 'H4', H4_COUNT),
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
    ])
  } catch {
    continue
  }
  if (h4.length === 0 || h1.length === 0) continue
  const firstH1Ms = t(h1[0].time)
  const ps = pipSize(pair)
  const spread = typicalSpreadPips(pair)

  const rawSignals: RawSignal[] = []
  for (let i = 150; i < h4.length; i++) {
    const closeTime = t(h4[i].time) + H4_MS
    if (closeTime < firstH1Ms) continue
    const setup = findBosSetup(pair, h4.slice(0, i + 1))
    if (!setup) continue
    // "Current price now" = the close of the last H1 candle that has actually printed by detection time.
    let currentPrice: number | undefined
    for (let j = h1.length - 1; j >= 0; j--) {
      if (t(h1[j].time) <= closeTime) { currentPrice = h1[j].close; break }
    }
    if (currentPrice === undefined) continue
    rawSignals.push({ direction: setup.direction, stop: setup.stop, target: setup.targets[0], detectedAt: closeTime, currentPrice })
  }

  for (const bufferPips of BUFFERS_PIPS) {
    for (const waitHours of WAIT_WINDOWS_H) {
      const key = `${bufferPips}_${waitHours}`
      const rawAgg = aggregate[key].raw
      const gatedAgg = aggregate[key].gated
      const windowMs = waitHours * 3600 * 1000
      const buffer = bufferPips * ps

      for (const sig of rawSignals) {
        rawAgg.detected++
        const stopEntry = sig.direction === 'SHORT' ? sig.currentPrice - buffer : sig.currentPrice + buffer
        // Geometry guard: the stop-entry must remain on the correct side of both the setup's own
        // stop and target (never invert R:R by construction) -- skip if the buffer pushed the
        // trigger past either one already.
        const geometryOk =
          sig.direction === 'SHORT'
            ? stopEntry > sig.target && stopEntry < sig.stop
            : stopEntry < sig.target && stopEntry > sig.stop
        if (!geometryOk) continue

        const windowEnd = sig.detectedAt + windowMs
        let fillTime: number | undefined
        for (const c of h1) {
          const cMs = t(c.time)
          if (cMs <= sig.detectedAt) continue
          if (cMs > windowEnd) break
          const triggered = sig.direction === 'SHORT' ? c.low <= stopEntry : c.high >= stopEntry
          if (triggered) { fillTime = cMs; break }
        }
        if (fillTime === undefined) continue
        rawAgg.filled++

        let exitPrice: number | undefined
        let exitStatus: 'win' | 'loss' | undefined
        for (const c of h1) {
          if (t(c.time) <= fillTime) continue
          const hitStop = sig.direction === 'SHORT' ? c.high >= sig.stop : c.low <= sig.stop
          const hitTarget = sig.direction === 'SHORT' ? c.low <= sig.target : c.high >= sig.target
          if (hitStop) { exitPrice = sig.stop; exitStatus = 'loss'; break }
          if (hitTarget) { exitPrice = sig.target; exitStatus = 'win'; break }
        }
        if (exitPrice === undefined || !exitStatus) continue

        const riskPips = Math.abs(stopEntry - sig.stop) / ps
        const grossRewardPips = sig.direction === 'SHORT' ? (stopEntry - exitPrice) / ps : (exitPrice - stopEntry) / ps
        const rewardPips = grossRewardPips - spread
        const r = riskPips > 0 ? rewardPips / riskPips : 0

        rawAgg.trades++
        if (exitStatus === 'win') rawAgg.wins++
        rawAgg.sumR += r

        const { failures } = checkRR(stopEntry, sig.stop, [sig.target], sig.direction, pair)
        if (failures.length === 0 && sessionOkAt(fillTime, pair)) {
          gatedAgg.trades++
          if (exitStatus === 'win') gatedAgg.wins++
          gatedAgg.sumR += r
        }
      }
    }
  }
}

console.log('=== STOP-ENTRY RESULTS (buffer pips x wait window hours) ===')
for (const b of BUFFERS_PIPS) {
  for (const w of WAIT_WINDOWS_H) {
    const key = `${b}_${w}`
    const raw = aggregate[key].raw
    const gated = aggregate[key].gated
    gated.detected = raw.detected
    const fillRate = raw.detected ? (raw.filled / raw.detected) * 100 : 0
    const rawWinRate = raw.trades ? (raw.wins / raw.trades) * 100 : 0
    const rawExp = raw.trades ? raw.sumR / raw.trades : 0
    const gatedWinRate = gated.trades ? (gated.wins / gated.trades) * 100 : 0
    const gatedExp = gated.trades ? gated.sumR / gated.trades : 0
    console.log(
      `buffer=${String(b).padStart(2)}p window=${String(w).padStart(2)}h  detected ${raw.detected}  filled ${raw.filled} (${fillRate.toFixed(1)}%)  ` +
        `RAW: trades ${raw.trades} winRate ${rawWinRate.toFixed(1)}% expectancy ${rawExp.toFixed(3)}R  ` +
        `GATED: trades ${gated.trades} winRate ${gatedWinRate.toFixed(1)}% expectancy ${gatedExp.toFixed(3)}R`,
    )
  }
}
console.log(
  '\nCOMPARISON: market-order realistic-fill -0.167R/40 trades gated. Limit-at-entry retest: -0.089R to -0.332R gated. ' +
    'Optimistic zero-slippage reference: +1.109R/187 trades gated.',
)
process.exit(0)
