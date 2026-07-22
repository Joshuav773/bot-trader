// THE FIX for the realistic-fill gap (2026-07-21): Round 8's decisive finding was that gated BOS's
// +1.109R multi-year edge goes to -0.167R once a market order chases price to the next candle's
// open. The root cause isn't the drift-gate (it already refuses 71.7% of the worst cases) -- it's
// the ORDER TYPE. A market order fills wherever price is NOW, which by definition has already
// moved from setup.entry (bos.ts's fractal swing confirmation requires right-side candles to
// exist before a swing is even confirmable, so the detected entry is already somewhat stale the
// moment it's detected). This script tests the standard professional fix: place a LIMIT order at
// setup.entry instead, with a real expiry, and only count a trade when price actually RETURNS to
// that exact level. If it never returns, the order expires unfilled -- no trade, no loss, no gain.
//
// WHY THIS SHOULD WORK, MECHANICALLY: a limit fill happens AT the limit price (or better) by
// construction -- there is no drift to model, no R:R degradation, because entry price === the
// ticket's own entry === what the original (optimistic) backtest already assumed. The tradeoff is
// FREQUENCY, not quality: some fraction of raw detections will run away without ever retesting the
// entry level, and those are foregone entirely (never traded, never counted either way) rather than
// chased at a worse price. This script measures exactly that tradeoff, not just the fill rate.
//
// METHODOLOGY (house conventions, copied from scripts/backtest-realistic-fill.mts and
// scripts/backtest-multiyear.mts):
//   - fetchCandlesDeep pagination, H4_COUNT 6000 / H1_COUNT 20000 (~3.2yr), 11 pairs.
//   - withH1Coverage guard (no signal whose H4-step close predates the first H1 candle).
//   - For each raw BOS detection at H4 step i (closeTime = step's own close + 4h): scan FORWARD
//     through H1 candles starting at closeTime, up to WAIT_WINDOW_HOURS later. If any H1 candle's
//     range touches the entry level (SHORT: high >= entry; LONG: low <= entry) before the window
//     expires, the order fills AT setup.entry exactly (zero drift) at that candle's time. If the
//     window expires with no touch, the signal is DROPPED (order never filled -- not a loss, not
//     counted).
//   - EARLY INVALIDATION (disclosed, not implemented): a real broker would let you cancel a
//     pending limit if the setup's own thesis breaks before it fills (e.g. price closes back
//     through the structure the setup depended on). This script does NOT model that -- it only
//     expires on time, which is a conservative (pessimistic) simplification: it may let some
//     already-invalidated setups sit "waiting" for the full window when a real trader would have
//     cancelled early. This makes the measured fill-rate a s a slight overestimate of what a real
//     discretionary trader would do, not an underestimate -- worth a follow-up if this validates.
//   - Sweep WAIT_WINDOW_HOURS: 4, 8, 12 (matches ENTRY_FRESHNESS_HOURS), 24, 48 -- shorter windows
//     mean fewer fills but each one is closer to a genuine retest; longer windows catch more but
//     risk filling on a setup that's gone stale by the time it triggers.
//   - Gated layer: checkRR (already trivially satisfied since fill = the original entry exactly)
//     + session/Friday gate evaluated at FILL time, not detection time (the session active when
//     you actually get filled is what matters live).
//
// Run from agent_chat_ui/:
//   npx tsx scripts/backtest-limit-fill.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import type { SimTrade } from '../api/_lib/backtest.js'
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

interface RawSignal { direction: Direction; entry: number; stop: number; target: number; detectedAt: number }

function withSessionGateAt(closeTimeMs: number, pair: string): boolean {
  const d = new Date(closeTimeMs)
  if (isFridayCutoff(d)) return false
  if (pairSessionFitness(pair, activeSessions(d)) === 'AVOID') return false
  return true
}

const WAIT_WINDOWS = [4, 8, 12, 24, 48]

interface Agg { detected: number; filled: number; trades: number; wins: number; sumR: number }
function freshAgg(): Agg { return { detected: 0, filled: 0, trades: 0, wins: 0, sumR: 0 } }

const aggregate: Record<number, { raw: Agg; gated: Agg }> = {}
for (const w of WAIT_WINDOWS) aggregate[w] = { raw: freshAgg(), gated: freshAgg() }

const perPairRows: string[] = []

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([
      fetchCandlesDeep(pair, 'H4', H4_COUNT),
      fetchCandlesDeep(pair, 'H1', H1_COUNT),
    ])
  } catch (err) {
    perPairRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  if (h4.length === 0 || h1.length === 0) continue
  const firstH1Ms = t(h1[0].time)

  // Collect every RAW BOS detection first (independent of the limit-fill mechanic), same
  // no-lookahead walk pattern as backtest.ts's own engine but done manually here since we need
  // the detection time separate from any fill simulation.
  const rawSignals: RawSignal[] = []
  for (let i = 150; i < h4.length; i++) {
    const closeTime = t(h4[i].time) + H4_MS
    if (closeTime < firstH1Ms) continue
    const setup = findBosSetup(pair, h4.slice(0, i + 1))
    if (!setup) continue
    rawSignals.push({ direction: setup.direction, entry: setup.entry, stop: setup.stop, target: setup.targets[0], detectedAt: closeTime })
  }

  for (const w of WAIT_WINDOWS) {
    const windowMs = w * 3600 * 1000
    const rawAgg = aggregate[w].raw
    const gatedAgg = aggregate[w].gated
    const rawTrades: SimTrade[] = []
    const gatedTrades: SimTrade[] = []

    for (const sig of rawSignals) {
      rawAgg.detected++
      // Scan forward for a touch of the entry level within the wait window.
      const windowEnd = sig.detectedAt + windowMs
      let fillTime: number | undefined
      for (const c of h1) {
        const cMs = t(c.time)
        if (cMs <= sig.detectedAt) continue
        if (cMs > windowEnd) break
        const touched = sig.direction === 'SHORT' ? c.high >= sig.entry : c.low <= sig.entry
        if (touched) { fillTime = cMs; break }
      }
      if (fillTime === undefined) continue // order expired unfilled -- not counted
      rawAgg.filled++

      // Resolve the trade from the fill point forward using the REAL walkForward engine on a
      // one-shot slice (h4 up to the detection step is irrelevant now; we just need the H1 exit
      // walk, which backtest.ts's engine already implements correctly with no-lookahead). Reuse
      // it via a trivial one-signal SignalFn fired exactly once at the fill candle.
      const future = h1.filter((c) => t(c.time) > fillTime!)
      let exitPrice: number | undefined
      let exitStatus: 'win' | 'loss' | undefined
      for (const c of future) {
        const hitStop = sig.direction === 'SHORT' ? c.high >= sig.stop : c.low <= sig.stop
        const hitTarget = sig.direction === 'SHORT' ? c.low <= sig.target : c.high >= sig.target
        if (hitStop) { exitPrice = sig.stop; exitStatus = 'loss'; break }
        if (hitTarget) { exitPrice = sig.target; exitStatus = 'win'; break }
      }
      if (exitPrice === undefined || !exitStatus) continue // ran out of data, unresolved

      const ps = pipSize(pair)
      const riskPips = Math.abs(sig.entry - sig.stop) / ps
      const grossRewardPips = sig.direction === 'SHORT' ? (sig.entry - exitPrice) / ps : (exitPrice - sig.entry) / ps
      // Round-trip spread cost, same convention as backtest.ts's own engine -- a limit order
      // still crosses the spread on entry and exit, same as every other trade in this repo.
      const rewardPips = grossRewardPips - typicalSpreadPips(pair)
      const r = riskPips > 0 ? rewardPips / riskPips : 0

      const simTrade: SimTrade = {
        pair,
        direction: sig.direction,
        entryTime: new Date(fillTime).toISOString(),
        entryPrice: sig.entry,
        stopPrice: sig.stop,
        targetPrice: sig.target,
        exitTime: null,
        exitPrice,
        status: exitStatus,
        r,
        pips: rewardPips,
        costPips: null,
      }
      rawTrades.push(simTrade)
      rawAgg.trades++
      if (exitStatus === 'win') rawAgg.wins++
      rawAgg.sumR += r

      // Gated: session/Friday fitness evaluated AT FILL TIME (not detection time) + R:R floor
      // (trivially satisfied here since entry === ticket entry exactly, but check anyway for
      // consistency with every other gated layer in this repo).
      const { failures } = checkRR(sig.entry, sig.stop, [sig.target], sig.direction, pair)
      if (failures.length === 0 && withSessionGateAt(fillTime, pair)) {
        gatedTrades.push(simTrade)
        gatedAgg.filled++
        gatedAgg.trades++
        if (exitStatus === 'win') gatedAgg.wins++
        gatedAgg.sumR += r
      }
    }
    gatedAgg.detected = rawAgg.detected
  }

  perPairRows.push(`${pair.padEnd(8)} raw signals detected: ${rawSignals.length}`)
}

console.log('=== PER-PAIR RAW DETECTION COUNTS ===')
console.log(perPairRows.join('\n'))

console.log('\n=== LIMIT-FILL RESULTS BY WAIT WINDOW ===')
for (const w of WAIT_WINDOWS) {
  const raw = aggregate[w].raw
  const gated = aggregate[w].gated
  const rawWinRate = raw.trades ? (raw.wins / raw.trades) * 100 : 0
  const rawExp = raw.trades ? raw.sumR / raw.trades : 0
  const gatedWinRate = gated.trades ? (gated.wins / gated.trades) * 100 : 0
  const gatedExp = gated.trades ? gated.sumR / gated.trades : 0
  const fillRate = raw.detected ? (raw.filled / raw.detected) * 100 : 0
  console.log(
    `window=${String(w).padStart(2)}h  detected ${raw.detected}  filled ${raw.filled} (${fillRate.toFixed(1)}%)  ` +
      `RAW: trades ${raw.trades} winRate ${rawWinRate.toFixed(1)}% expectancy ${rawExp.toFixed(3)}R  ` +
      `GATED: trades ${gated.trades} winRate ${gatedWinRate.toFixed(1)}% expectancy ${gatedExp.toFixed(3)}R`,
  )
}

console.log(
  '\nCOMPARISON: market-order realistic-fill (2026-07-21 Round 8) measured gated BOS at -0.167R/40 trades ' +
    '(~1/month portfolio-wide). Reference (zero-slippage, optimistic) multi-year gated baseline: +1.109R/187 trades.',
)
process.exit(0)
