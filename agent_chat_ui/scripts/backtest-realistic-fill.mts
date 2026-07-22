// Realistic-fill BOS backtest, multi-year, with the live drift-gate simulated (2026-07-21).
//
// THE OPEN QUESTION THIS SCRIPT ANSWERS: every published BOS expectancy number (CLAUDE.md rounds
// 2-4) fills the simulated trade at EXACTLY the signal's reference price (walkForward has no fill
// model at all -- see api/_lib/backtest.ts). scripts/backtest-slippage.mts (same-day, 2026-07-21,
// ~1 trading year window) measured that filling at the actual OPEN of the next H1 candle after the
// signal's H4 step closes -- not a smooth pip-shift -- flips the GATED BOS edge from the published
// +0.650R (its own k=0 sanity-check number) to -0.045R. But that measurement did not model the
// live gate's OWN drift protection: validate-bos.ts's ENTRY_TOLERANCE_PIPS = 10 rejects any claimed
// entry more than 10 pips from the setup the gate re-detects server-side -- meaning in reality, the
// worst-drifted fills (the ones dragging that number negative) would simply be REFUSED before ever
// being taken, not silently eaten as a loss. This script simulates that refusal and re-measures,
// over the SAME multi-year window scripts/backtest-multiyear.mts uses, so the result is directly
// comparable to the already-published +0.583R raw / +1.109R gated multi-year BOS baselines.
//
// METHODOLOGY:
//   - Universe: DEFAULT_PAIRS (11 pairs, confluence.ts).
//   - Data depth: H4_COUNT 6000 / H1_COUNT 20000, fetchCandlesDeep pagination (OANDA's `to` param,
//     5000-candle-per-request cap), withH1Coverage guard -- all copied verbatim from
//     scripts/backtest-multiyear.mts, this script's template, so the window is the SAME ~3.2-year
//     span (H4 from ~2022-09, H1 coverage from ~2023-05) as the published multi-year BOS numbers.
//   - Signal: BOS first-entry (findBosSetup, api/_lib/bos.ts) -- the only entry type this script
//     measures (break-retest/reversal are out of scope for this question; the drift-gate question
//     is specifically about BOS, the type with the +1.109R multi-year gated baseline at stake).
//   - Candidate/CandidateFn pattern (copied from backtest-multiyear-all.mts / backtest-slippage.mts):
//     a Candidate is the UNDECORATED setup (direction/entry/stop/targets) straight out of
//     findBosSetup -- this IS "the detected entry" (setup.entry) the live gate compares an actual
//     fill against.
//   - THE DRIFT-GATE SIMULATION (withDriftGate below) -- the mechanism new to this script:
//       1. detected entry = setup.entry (what validate-bos.ts's ENTRY_TOLERANCE_PIPS check would
//          have been given as "the claimed entry" if the model logged the ticket price -- which is
//          also exactly what a market order sent immediately on signal would be TARGETING).
//       2. fill price = the OPEN of the first H1 candle whose time is strictly AFTER the H4 step's
//          close time (closeTime = step time + 4h) -- the actual next real tick available to fill
//          at, read from the FULL h1 array (not the truncated h1Slice the signal function receives
//          for its own decision -- this is not signal lookahead: the BOS setup is already fully
//          determined from candles closed at/before the H4 step's close; this only asks "what does
//          the very next real tick after the decision cost to get filled at," the same category of
//          not-lookahead as walkForward's own post-decision exit walk, and the same convention
//          backtest-slippage.mts's toNextH1OpenSignal already used). No such candle (end of data) ->
//          signal skipped entirely (not counted as a trade either way).
//       3. drift = |fill price - detected entry| in pips (trade-math.ts's pips(), pipSize-aware --
//          correct for JPY pairs and XAU_USD, not a hardcoded 0.0001).
//       4. drift > ENTRY_TOLERANCE_PIPS (10, mirrors validate-bos.ts's own constant of the same
//          name) -> DROP the signal entirely. This is the simulated live refusal: a market order
//          that would have drifted more than 10 pips from the ticket the gate approved never
//          becomes a live trade, because validate-bos.ts's re-detection check would reject a
//          `log_recommendation` call quoting that fill as "the entry" (or, in the fillPrice-mode
//          path, the position still gets recorded -- but the point of this script is the ENTRY
//          gate specifically, the one the task in question is about).
//       5. drift <= 10 -> emit a trade using the FILL PRICE as entry (not setup.entry) but
//          setup.stop and setup.targets UNCHANGED (the absolute prices the ticket specified) -- this
//          reproduces the EXACT mechanism that degraded the real 2026-07-20 AUD_USD trade from
//          1.23:1 to 0.57:1 R:R: the stop/target don't move just because the fill did, so risk grows
//          and reward shrinks by the same drift amount.
//   - REFERENCE layer: identical harness, same drift-gate code path, but fill price is forced equal
//     to the detected entry (mode: 'reference') -- drift is then always exactly 0, so the gate never
//     trips and entry is untouched. This exists purely so this script's own harness can be sanity-
//     checked against the already-published +0.583R raw / +1.109R gated multi-year numbers before
//     trusting the fill-degraded ("realistic") numbers below it.
//   - Layers, applied AFTER the drift-gate (drift-gate runs first in both):
//       raw:   drift-gate + H1-coverage guard only. No R:R, no session/Friday filtering.
//       gated: additionally rejects any (fill-adjusted) candidate failing checkRR(entry, stop,
//              targets, direction, pair) -- the SAME net-of-spread R:R floors every live gate
//              enforces, evaluated on the FILL-based numbers (not the original ticket) per this
//              task's explicit spec: this asks "is the position you actually ended up in still a
//              valid R:R," not "was the original ticket valid" (that's a different, already-answered
//              question -- see backtest-slippage.mts, which gates on the pre-slip ticket instead).
//              Also rejects when isFridayCutoff(closeTime) or pairSessionFitness(pair,
//              activeSessions(closeTime)) === 'AVOID' (closeTime = H4 step close), same convention
//              as every other multi-year script's withSessionGate.
//   - Drop-rate accounting: instrumented on the REALISTIC-mode RAW-layer walk only (per pair), since
//     raw+realistic is the closest thing to "pure detection, pure drift-gate" -- gated-layer walks
//     visit a different sequence of H4 steps (different trades taken -> different skip-ahead
//     pattern), so their own detected/dropped counts would not be a clean "% of raw detections"
//     figure. REFERENCE-mode counters are tracked too (as a sanity check -- droppedByDrift must be
//     0 there, since drift is always 0 by construction) but not featured in the report.
//   - Aggregate maxDD: BacktestReport's own maxDrawdownR is per-pair only (walkForward has no
//     portfolio view). For an aggregate maxDD across all 11 pairs, this script merges every pair's
//     closed trades (per mode x layer) into one chronologically-sorted sequence and reimplements
//     backtest.ts's own peak-to-trough-on-cumulative-R algorithm over that merged sequence (not
//     imported -- maxDrawdown is a private, unexported helper in backtest.ts).
//
// Run from agent_chat_ui/ (so oanda.ts's dotenv config, resolved via process.cwd(), picks up
// .env.local):
//   npx tsx scripts/backtest-realistic-fill.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn, type SimTrade } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { pips, type Direction } from '../api/_lib/trade-math.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H4_COUNT = 6000
const H1_COUNT = 20000
const PAGE = 5000
const H4_MS = 4 * 60 * 60 * 1000
const MS_PER_MONTH = 30.4368 * 24 * 60 * 60 * 1000 // display only, not a boundary

// Mirrors validate-bos.ts's ENTRY_TOLERANCE_PIPS exactly -- the live gate's own drift refusal
// threshold this script exists to simulate.
const ENTRY_TOLERANCE_PIPS = 10

const MODES = ['reference', 'realistic'] as const
type Mode = (typeof MODES)[number]
const LAYERS = ['raw', 'gated'] as const
type Layer = (typeof LAYERS)[number]

function t(iso: string): number {
  return new Date(iso).getTime()
}

function toOhlc(c: OandaCandle): OhlcCandle {
  return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }
}

// Identical pagination helper to scripts/backtest-multiyear.mts -- see that file's header for the
// full de-dupe-by-timestamp-map rationale. Copied, not imported (it's a private helper there too).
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

// Identical guard to backtest-multiyear.mts -- an H4 step whose close time predates the pair's
// first available H1 candle gets no signal, since the engine's exit walk would otherwise resolve
// the trade against H1 candles from months later.
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// A detected setup BEFORE drift/R:R/session filtering -- the undecorated ticket findBosSetup
// itself produces, i.e. "the detected entry."
interface Candidate {
  direction: Direction
  entry: number
  stop: number
  targets: number[]
}
type CandidateFn = (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => Candidate | undefined

function bosCandidate(pair: string): CandidateFn {
  return (h4Slice) => {
    const setup = findBosSetup(pair, h4Slice)
    if (!setup) return undefined
    return { direction: setup.direction, entry: setup.entry, stop: setup.stop, targets: setup.targets }
  }
}

interface DriftStats {
  detected: number // BOS fired at all, before any fill/drift/gate consideration
  noFillData: number // realistic mode only: no next-H1 candle available (end of data) -- skipped
  droppedByDrift: number // fill (or, in reference mode, the forced-equal fill) drifted > 10 pips -- refused
  emitted: number // survived the drift gate -- becomes a candidate for raw/gated layering
}
function emptyDriftStats(): DriftStats {
  return { detected: 0, noFillData: 0, droppedByDrift: 0, emitted: 0 }
}

// THE DRIFT-GATE SIMULATION (see header). mode 'reference' forces fill = detected entry (drift
// always 0, inert gate -- the harness sanity-check baseline). mode 'realistic' fills at the open of
// the first H1 candle strictly after the H4 step's close, read from the FULL h1 array closed over
// here (fullH1), not the truncated h1Slice param -- see header for why this isn't lookahead.
function withDriftGate(
  candidateFn: CandidateFn,
  pair: string,
  fullH1: OhlcCandle[],
  mode: Mode,
  stats: DriftStats,
): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    stats.detected++
    const detectedEntry = c.entry

    let fillPrice: number
    if (mode === 'reference') {
      fillPrice = detectedEntry
    } else {
      const closeMs = t(h4Slice[h4Slice.length - 1].time) + H4_MS
      const nextH1 = fullH1.find((cand) => t(cand.time) > closeMs)
      if (!nextH1) {
        stats.noFillData++
        return undefined
      }
      fillPrice = nextH1.open
    }

    const drift = Math.abs(pips(pair, detectedEntry, fillPrice))
    if (drift > ENTRY_TOLERANCE_PIPS) {
      stats.droppedByDrift++
      return undefined
    }
    stats.emitted++
    // Fill price becomes the new entry; stop/targets are left at their original ABSOLUTE prices --
    // this is the exact mechanism that degraded the real 2026-07-20 AUD_USD trade's R:R (see header).
    return { direction: c.direction, entry: fillPrice, stop: c.stop, targets: c.targets }
  }
}

// checkRR's net-of-spread floors, evaluated on the FILL-based entry/stop/targets (per this script's
// spec -- deliberately NOT the pre-fill ticket; see header's gated-layer note for why this differs
// from backtest-slippage.mts's ticket-first convention).
function withRRGate(candidateFn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length > 0 ? undefined : c
  }
}

// Friday-18:00-UTC cutoff + session AVOID at the H4 step's close time -- identical convention to
// backtest-multiyear-all.mts's withSessionGate / backtest-slippage.mts's withSessionGate.
function withSessionGate(candidateFn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return candidateFn(h4Slice, h1Slice, mid)
  }
}

// Converts a Candidate into the engine's SignalResult. Only targets[0] (T1) is passed to
// walkForward as the simulated exit target -- same convention as every other BOS backtest script in
// this repo (bosSignal in backtest-multiyear.mts, bosCandidate's consumer in backtest-slippage.mts),
// so results stay comparable to the published T1-only BOS baselines.
function toEngineSignal(candidateFn: CandidateFn): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    return c ? { direction: c.direction, entry: c.entry, stop: c.stop, target: c.targets[0] } : undefined
  }
}

interface Agg {
  trades: number
  wins: number
  sumR: number
}
function emptyAgg(): Agg {
  return { trades: 0, wins: 0, sumR: 0 }
}
function expectancy(a: Agg): number {
  return a.trades ? a.sumR / a.trades : NaN
}
function winRatePct(a: Agg): number {
  return a.trades ? (a.wins / a.trades) * 100 : NaN
}
function fmtR(n: number): string {
  return Number.isFinite(n) ? `${n.toFixed(3)}R` : 'n/a'
}
function fmtPct(n: number): string {
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : 'n/a'
}

// Portfolio-level max drawdown: merges every pair's closed trades (already time-ordered per pair)
// into one chronologically-sorted sequence and reimplements backtest.ts's own peak-to-trough
// algorithm over cumulative R -- NOT imported, since maxDrawdown is a private, unexported helper
// there. Same algorithm, applied across the combined 11-pair trade sequence instead of one pair.
function portfolioMaxDrawdown(trades: SimTrade[]): number {
  const sorted = [...trades].filter((tr) => tr.status !== 'open' && tr.r !== null).sort((a, b) => t(a.entryTime) - t(b.entryTime))
  let cumulative = 0
  let peak = 0
  let worst = 0
  for (const tr of sorted) {
    cumulative += tr.r as number
    if (cumulative > peak) peak = cumulative
    const drawdown = peak - cumulative
    if (drawdown > worst) worst = drawdown
  }
  return worst
}

// aggregate[mode][layer] across all 11 pairs.
const aggregate: Record<Mode, Record<Layer, Agg>> = {
  reference: { raw: emptyAgg(), gated: emptyAgg() },
  realistic: { raw: emptyAgg(), gated: emptyAgg() },
}
// allTrades[mode][layer]: every pair's closed trades, for the portfolio maxDD calculation.
const allTrades: Record<Mode, Record<Layer, SimTrade[]>> = {
  reference: { raw: [], gated: [] },
  realistic: { raw: [], gated: [] },
}
// Per-pair rows for the detailed table.
const perPairRows: string[] = []
const coverageRows: string[] = []
// Drift-gate accounting, realistic-mode raw-layer walk only (see header) -- per pair and totals.
const driftRows: string[] = []
const driftTotal: DriftStats = emptyDriftStats()

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([fetchCandlesDeep(pair, 'H4', H4_COUNT), fetchCandlesDeep(pair, 'H1', H1_COUNT)])
  } catch (err) {
    coverageRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  if (h4.length === 0 || h1.length === 0) {
    coverageRows.push(`${pair}: NO DATA RETURNED`)
    continue
  }

  const firstH1Ms = t(h1[0].time)
  const h4OnlySpanMonths = Math.max(0, (firstH1Ms - t(h4[0].time)) / MS_PER_MONTH)
  coverageRows.push(
    `${pair.padEnd(8)} H4 ${h4.length} candles (${h4[0].time.slice(0, 10)} -> ${h4[h4.length - 1].time.slice(0, 10)})  ` +
      `H1 ${h1.length} candles (${h1[0].time.slice(0, 10)} -> ${h1[h1.length - 1].time.slice(0, 10)})  ` +
      `H4-only span excluded from signals: ${h4OnlySpanMonths.toFixed(1)} months`,
  )

  const rawCandidateBase = bosCandidate(pair)

  for (const mode of MODES) {
    // Two INDEPENDENT withDriftGate instances, each with its own stats object -- raw and gated are
    // separate walkForward walks (different trades taken -> different H4-step skip-ahead sequence
    // once a trade is open), so sharing one drift-gate closure/stats object across both would double-
    // count detections against a single "% dropped" denominator that only makes sense for one walk.
    // Only the RAW instance's stats are reported (see header: raw is the canonical counting pass —
    // closest to "pure detection, pure drift-gate," uncomplicated by R:R/session filtering).
    const statsRaw = emptyDriftStats()
    const statsGated = emptyDriftStats() // tracked for symmetry/debugging only, not reported

    const rawSignal = withH1Coverage(toEngineSignal(withDriftGate(rawCandidateBase, pair, h1, mode, statsRaw)), firstH1Ms)
    const gatedCandidate = withSessionGate(withRRGate(withDriftGate(rawCandidateBase, pair, h1, mode, statsGated), pair), pair)
    const gatedSignal = withH1Coverage(toEngineSignal(gatedCandidate), firstH1Ms)

    const signals: Record<Layer, SignalFn> = { raw: rawSignal, gated: gatedSignal }
    for (const layer of LAYERS) {
      const r = walkForward(pair, h4, h1, { signal: signals[layer], h1Lookback: 60 })
      perPairRows.push(
        `${pair.padEnd(8)} ${mode.padEnd(10)} ${layer.padEnd(5)} trades ${String(r.count).padStart(4)}  wins ${String(r.wins).padStart(4)}  ` +
          `winRate ${(r.winRate * 100).toFixed(1).padStart(5)}%  expectancy ${r.expectancyR.toFixed(3).padStart(7)}R  ` +
          `maxDD ${r.maxDrawdownR.toFixed(2).padStart(6)}R  pips ${r.grossPips.toFixed(1).padStart(9)}`,
      )
      const agg = aggregate[mode][layer]
      agg.trades += r.count
      agg.wins += r.wins
      agg.sumR += r.avgR * r.count
      allTrades[mode][layer].push(...r.trades.filter((tr) => tr.status !== 'open'))
    }

    if (mode === 'realistic') {
      driftRows.push(
        `${pair.padEnd(8)} detected ${String(statsRaw.detected).padStart(4)}  ` +
          `droppedByDrift ${String(statsRaw.droppedByDrift).padStart(4)}  ` +
          `noFillData ${String(statsRaw.noFillData).padStart(3)}  ` +
          `emitted ${String(statsRaw.emitted).padStart(4)}  ` +
          `dropRate ${statsRaw.detected ? ((statsRaw.droppedByDrift / statsRaw.detected) * 100).toFixed(1) : 'n/a'}%`,
      )
      driftTotal.detected += statsRaw.detected
      driftTotal.droppedByDrift += statsRaw.droppedByDrift
      driftTotal.noFillData += statsRaw.noFillData
      driftTotal.emitted += statsRaw.emitted
    } else {
      // Reference-mode sanity check: drift is always 0 by construction (fill forced equal to
      // detected entry), so droppedByDrift must be exactly 0 and detected === emitted. Surface a
      // loud warning if that invariant is ever violated -- it would mean the drift-gate wrapper
      // itself has a bug, not that the market genuinely drifted in "reference" mode (impossible).
      if (statsRaw.droppedByDrift !== 0 || statsRaw.detected !== statsRaw.emitted) {
        console.error(
          `INVARIANT VIOLATION (${pair}, reference mode): expected droppedByDrift=0 and detected===emitted, got ` +
            `droppedByDrift=${statsRaw.droppedByDrift}, detected=${statsRaw.detected}, emitted=${statsRaw.emitted}. ` +
            'The drift-gate wrapper has a bug -- debug before trusting any number in this report.',
        )
      }
    }
  }
}

console.log('=== DATA COVERAGE (verify this is actually multi-year before trusting anything below) ===')
console.log(coverageRows.join('\n'))

console.log('\n=== DRIFT-GATE ACCOUNTING (realistic-fill, RAW layer only -- see header for why raw is the canonical counting pass) ===')
console.log(driftRows.join('\n'))
console.log(
  `\nTOTAL     detected ${driftTotal.detected}  droppedByDrift ${driftTotal.droppedByDrift}  noFillData ${driftTotal.noFillData}  ` +
    `emitted ${driftTotal.emitted}  dropRate ${driftTotal.detected ? ((driftTotal.droppedByDrift / driftTotal.detected) * 100).toFixed(1) : 'n/a'}% of raw detections`,
)

console.log('\n=== PER-PAIR RESULTS (mode x layer) ===')
console.log(perPairRows.join('\n'))

console.log('\n=== AGGREGATE (all 11 pairs) — FOUR-WAY COMPARISON ===')
for (const mode of MODES) {
  for (const layer of LAYERS) {
    const a = aggregate[mode][layer]
    const dd = portfolioMaxDrawdown(allTrades[mode][layer])
    console.log(
      `${mode.padEnd(10)} ${layer.padEnd(5)} trades ${String(a.trades).padStart(4)}  winRate ${fmtPct(winRatePct(a)).padStart(6)}  ` +
        `expectancy ${fmtR(expectancy(a)).padStart(8)}  portfolioMaxDD ${dd.toFixed(2).padStart(6)}R`,
    )
  }
}

console.log(
  '\nSANITY CHECK: reference/raw and reference/gated above should land near the published un-slipped multi-year BOS ' +
    'baselines (CLAUDE.md Round 4: +0.583R/589 raw, 72.3% win, positive all 11 pairs; +1.109R/187 gated). ' +
    'If reference is wildly different from those, this harness (not the fill-degradation model) is the first thing to debug.',
)
console.log(
  '\nDIRECT ANSWER: compare realistic/gated (fill-degraded, drift-gate-refused, R:R re-checked on the fill price) against ' +
    'reference/gated (the published baseline) above -- this is the live-simulated number the drift-gate-adjusted question asked for.',
)

process.exit(0)
