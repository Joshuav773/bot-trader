// Entry-slippage sensitivity for BOS (2026-07-21). Every published expectancy number for BOS
// (CLAUDE.md rounds 2-4) fills the simulated trade at EXACTLY the signal price — walkForward
// (api/_lib/backtest.ts) has zero slippage modeling. On 2026-07-20 a real OANDA market order on a
// BOS setup filled 6.3 pips adverse-relative-to-plan, degrading R:R from 1.23:1 to 0.57:1 on that
// one trade. BOS is specifically exposed to this: it enters right after a structure break, exactly
// when price is moving fastest and a market order is most likely to slip. This script measures how
// fast the BOS edge decays as a function of adverse entry slippage, so "the edge is real" can be
// qualified with "at what fill quality."
//
// METHODOLOGY (house conventions, read from scripts/backtest.mts, backtest-multiyear.mts,
// backtest-audit.mts, backtest-multiyear-all.mts before writing this):
//   - Universe: DEFAULT_PAIRS (11 pairs, confluence.ts). ~1 trading year window: H4_COUNT 1500,
//     H1_COUNT 5000, PLAIN fetchCandles (no `to`-param deep pagination — this is the same window
//     shape as scripts/backtest.mts and scripts/backtest-full.mts, not the multi-year scripts).
//   - Signal: BOS first-entry (findBosSetup, api/_lib/bos.ts).
//   - Candidate/CandidateFn/withRRGate/withSessionGate pattern copied from
//     scripts/backtest-multiyear-all.mts: a Candidate is the UNDECORATED, un-slipped ticket
//     (direction/entry/stop/targets); gates operate on the candidate BEFORE any slippage is
//     applied, then a final conversion step slips the entry and produces the engine's SignalResult.
//     This ordering is the whole point of the exercise: checkRR/session/Friday are evaluated
//     against the ORIGINAL ticket (that's what the live gate actually sees and approves), and only
//     AFTER that approval does the entry move — modeling the real failure mode, where the gate
//     green-lights a price you don't get filled at.
//   - Layers: raw (BOS detection only, H1-coverage guarded) and gated (+ checkRR net-of-spread
//     floors with the pair argument, evaluated on both targets like validate-bos.ts does, + Friday
//     cutoff + session AVOID, same convention as backtest-audit.mts's L2/L3 and
//     backtest-multiyear-all.mts's withSessionGate).
//   - H1-coverage guard: H1_COUNT 5000 (~10 trading months) is shorter than H4_COUNT 1500 (~1
//     trading year), so the tail of the H4 window has no H1 data to resolve exits against —
//     without a guard those trades get walked against candles from months later. Same
//     withH1Coverage wrapper as backtest-multiyear.mts/backtest-audit.mts/backtest-multiyear-all.mts.
//   - Slippage model: adverse entry drift of k pips, direction-aware (LONG: entry + k*pipSize;
//     SHORT: entry - k*pipSize), applied to the ENTRY ONLY — stop and target are left at their
//     original absolute prices. This is exactly the 2026-07-20 live failure mode: the plan's R:R
//     was computed against a price the market didn't actually give you: risk grows, reward shrinks,
//     nothing else about the trade changes. k in {0, 1, 2, 3, 5, 8} pips. k=0 is the sanity check —
//     it must reproduce the existing un-slipped BOS baselines (~+0.2R to +0.45R gated, per
//     CLAUDE.md's rounds 3-4) or the harness itself is wrong and nothing else here can be trusted.
//   - Realism variant (no k shift): entry = the open of the first H1 candle strictly after the
//     signal H4 candle's close, found from the FULL h1 array (not the truncated h1Slice the signal
//     function receives for its own decision — this is not signal lookahead: the BOS setup itself
//     is already fully determined from candles closed at/before the H4 step's close; we are only
//     asking "what does the very next real tick after the decision actually cost to get filled at,"
//     the same category of not-lookahead as walkForward's own post-decision exit walk). Trades
//     with no next H1 candle available (end of data) are skipped, not counted. Reported as its own
//     row, gated layer only (an ungated ticket was never going to be traded live in the first place,
//     so realistic fill delay on a rejected ticket answers no useful question).
//
// Run from agent_chat_ui/ (so oanda.ts's dotenv config, resolved via process.cwd(), picks up
// .env.local):
//   npx tsx scripts/backtest-slippage.mts

import { fetchCandles } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn } from '../api/_lib/backtest.js'
import { findBosSetup } from '../api/_lib/bos.js'
import { DEFAULT_PAIRS } from '../api/_lib/confluence.js'
import { checkRR } from '../api/_lib/validate-setup.js'
import { pipSize, type Direction } from '../api/_lib/trade-math.js'
import { activeSessions, pairSessionFitness, isFridayCutoff } from '../api/_lib/trading-sessions.js'
import type { OhlcCandle } from '../api/_lib/swings.js'

const H4_COUNT = 1500
const H1_COUNT = 5000
const H4_MS = 4 * 60 * 60 * 1000
const K_VALUES = [0, 1, 2, 3, 5, 8] as const
const LAYERS = ['raw', 'gated'] as const
type Layer = (typeof LAYERS)[number]

function t(iso: string): number {
  return new Date(iso).getTime()
}

// ── Candidate pattern (copied from scripts/backtest-multiyear-all.mts) ─────────────────────────
// A Candidate is the detected setup BEFORE any gating or slippage — the ORIGINAL ticket the gate
// actually evaluates.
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

// checkRR's net-of-spread floors, with the pair argument (same convention as validate-bos.ts:
// checkRR(entry, stop, targets, direction, instrument), both targets passed, not just T1).
function withRRGate(candidateFn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const { failures } = checkRR(c.entry, c.stop, c.targets, c.direction, pair)
    return failures.length > 0 ? undefined : c
  }
}

// Friday-18:00-UTC cutoff + session AVOID, evaluated at the H4 step's close time — identical
// convention to backtest-audit.mts's L3 / backtest-multiyear-all.mts's withSessionGate.
function withSessionGate(candidateFn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = new Date(t(h4Slice[h4Slice.length - 1].time) + H4_MS)
    if (isFridayCutoff(closeTime)) return undefined
    if (pairSessionFitness(pair, activeSessions(closeTime)) === 'AVOID') return undefined
    return candidateFn(h4Slice, h1Slice, mid)
  }
}

// H1-coverage guard (same as backtest-multiyear.mts/backtest-audit.mts/backtest-multiyear-all.mts):
// no signal for an H4 step whose close predates the pair's first available H1 candle — the exit
// walk would otherwise resolve the trade against candles from months later.
function withH1Coverage(inner: SignalFn, firstH1Ms: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const closeTime = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    if (closeTime < firstH1Ms) return undefined
    return inner(h4Slice, h1Slice, mid)
  }
}

// Adverse entry drift of kPips, direction-aware. LONG: you wanted to buy at `entry`, the market
// only gave you a higher price (worse). SHORT: you wanted to sell at `entry`, the market only gave
// you a lower price (worse). Stop/target are NEVER touched here — see header.
function slipEntry(entry: number, direction: Direction, kPips: number, pair: string): number {
  if (kPips === 0) return entry
  const shift = kPips * pipSize(pair)
  return direction === 'LONG' ? entry + shift : entry - shift
}

// Converts a (gate-already-applied-to-the-ORIGINAL-ticket) Candidate into the engine's
// SignalResult, applying the slippage shift to the entry AFTER gating — the gate approves a price
// you don't get filled at; this function is where that gap becomes a number.
function toSlippedSignal(candidateFn: CandidateFn, pair: string, kPips: number): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const entry = slipEntry(c.entry, c.direction, kPips, pair)
    return { direction: c.direction, entry, stop: c.stop, target: c.targets[0] }
  }
}

// Realism variant: entry = open of the first H1 candle strictly after the H4 step's close, read
// from the FULL h1 array (closed over here, not the truncated h1Slice param) — see header for why
// this isn't lookahead. Skips (returns undefined) when no later H1 candle exists.
function toNextH1OpenSignal(candidateFn: CandidateFn, fullH1: OhlcCandle[]): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = candidateFn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    const closeMs = t(h4Slice[h4Slice.length - 1].time) + H4_MS
    const nextH1 = fullH1.find((cand) => t(cand.time) > closeMs)
    if (!nextH1) return undefined
    return { direction: c.direction, entry: nextH1.open, stop: c.stop, target: c.targets[0] }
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

const aggByLayerK: Record<Layer, Record<number, Agg>> = { raw: {}, gated: {} }
for (const layer of LAYERS) for (const k of K_VALUES) aggByLayerK[layer][k] = emptyAgg()

// Per-pair breakdown at k=0 and k=3 only (per task spec) — keyed pair -> layer -> k -> Agg.
const perPairK0K3: Record<string, Record<Layer, Record<number, Agg>>> = {}

const nextH1OpenAgg = emptyAgg()
const nextH1OpenPerPair: Record<string, Agg> = {}

const coverageRows: string[] = []

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[]
  let h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([
      fetchCandles(pair, 'H4', { count: H4_COUNT }),
      fetchCandles(pair, 'H1', { count: H1_COUNT }),
    ])
  } catch (err) {
    coverageRows.push(`${pair}: FETCH FAILED — ${err instanceof Error ? err.message : String(err)}`)
    continue
  }
  if (h4.length === 0 || h1.length === 0) {
    coverageRows.push(`${pair}: NO DATA RETURNED`)
    continue
  }

  const firstH1Ms = t(h1[0].time)
  coverageRows.push(
    `${pair.padEnd(8)} H4 ${h4.length} candles (${h4[0].time.slice(0, 10)} -> ${h4[h4.length - 1].time.slice(0, 10)})  ` +
      `H1 ${h1.length} candles (${h1[0].time.slice(0, 10)} -> ${h1[h1.length - 1].time.slice(0, 10)})`,
  )

  const rawCandidate = bosCandidate(pair)
  const gatedCandidate = withSessionGate(withRRGate(rawCandidate, pair), pair)
  const candidateByLayer: Record<Layer, CandidateFn> = { raw: rawCandidate, gated: gatedCandidate }

  perPairK0K3[pair] = { raw: {}, gated: {} }

  for (const layer of LAYERS) {
    for (const k of K_VALUES) {
      const signal = withH1Coverage(toSlippedSignal(candidateByLayer[layer], pair, k), firstH1Ms)
      const r = walkForward(pair, h4, h1, { signal, h1Lookback: 60 })
      const agg = aggByLayerK[layer][k]
      agg.trades += r.count
      agg.wins += r.wins
      agg.sumR += r.avgR * r.count
      if (k === 0 || k === 3) {
        perPairK0K3[pair][layer][k] = { trades: r.count, wins: r.wins, sumR: r.avgR * r.count }
      }
    }
  }

  const nextR = walkForward(pair, h4, h1, {
    signal: withH1Coverage(toNextH1OpenSignal(gatedCandidate, h1), firstH1Ms),
    h1Lookback: 60,
  })
  nextH1OpenAgg.trades += nextR.count
  nextH1OpenAgg.wins += nextR.wins
  nextH1OpenAgg.sumR += nextR.avgR * nextR.count
  nextH1OpenPerPair[pair] = { trades: nextR.count, wins: nextR.wins, sumR: nextR.avgR * nextR.count }
}

console.log('=== DATA COVERAGE ===')
console.log(coverageRows.join('\n'))

console.log('\n=== PER-PAIR, k=0 and k=3 only (raw and gated) ===')
for (const pair of DEFAULT_PAIRS) {
  const row = perPairK0K3[pair]
  if (!row) continue
  for (const layer of LAYERS) {
    for (const k of [0, 3] as const) {
      const a = row[layer][k]
      if (!a) continue
      console.log(
        `${pair.padEnd(8)} ${layer.padEnd(5)} k=${String(k).padEnd(1)}  trades ${String(a.trades).padStart(3)}  ` +
          `winRate ${a.trades ? winRatePct(a).toFixed(1).padStart(5) : '  n/a'}%  expectancy ${a.trades ? expectancy(a).toFixed(3).padStart(7) : '    n/a'}R`,
      )
    }
  }
}

console.log('\n=== AGGREGATE (all 11 pairs, per layer x k) ===')
for (const layer of LAYERS) {
  for (const k of K_VALUES) {
    const a = aggByLayerK[layer][k]
    console.log(
      `${layer.padEnd(5)} k=${String(k).padStart(1)} pips  trades ${String(a.trades).padStart(4)}  ` +
        `winRate ${a.trades ? winRatePct(a).toFixed(1).padStart(5) : '  n/a'}%  expectancy ${a.trades ? expectancy(a).toFixed(3).padStart(7) : '    n/a'}R`,
    )
  }
}

console.log('\n=== REALISM VARIANT: next-H1-open fill (gated layer, no k shift) ===')
console.log(
  `ALL PAIRS  trades ${String(nextH1OpenAgg.trades).padStart(4)}  ` +
    `winRate ${nextH1OpenAgg.trades ? winRatePct(nextH1OpenAgg).toFixed(1).padStart(5) : '  n/a'}%  ` +
    `expectancy ${nextH1OpenAgg.trades ? expectancy(nextH1OpenAgg).toFixed(3).padStart(7) : '    n/a'}R`,
)
for (const pair of DEFAULT_PAIRS) {
  const a = nextH1OpenPerPair[pair]
  if (!a) continue
  console.log(
    `${pair.padEnd(8)} trades ${String(a.trades).padStart(3)}  winRate ${a.trades ? winRatePct(a).toFixed(1).padStart(5) : '  n/a'}%  ` +
      `expectancy ${a.trades ? expectancy(a).toFixed(3).padStart(7) : '    n/a'}R`,
  )
}

console.log('\n=== ZERO-CROSSING (gated layer): the k at which gated BOS expectancy crosses zero ===')
{
  const sortedK = [...K_VALUES]
  let found = false
  for (let i = 1; i < sortedK.length; i++) {
    const prevK = sortedK[i - 1]
    const curK = sortedK[i]
    const prevExp = expectancy(aggByLayerK.gated[prevK])
    const curExp = expectancy(aggByLayerK.gated[curK])
    if (Number.isFinite(prevExp) && Number.isFinite(curExp) && prevExp > 0 && curExp <= 0) {
      const frac = prevExp / (prevExp - curExp)
      const kCross = prevK + frac * (curK - prevK)
      console.log(
        `Gated BOS expectancy crosses zero between k=${prevK} (${prevExp.toFixed(3)}R) and k=${curK} (${curExp.toFixed(3)}R) ` +
          `-- linear-interpolated crossing at approximately k~=${kCross.toFixed(1)} pips (interpolation between two measured points, not itself a measured value).`,
      )
      found = true
    }
  }
  if (!found) {
    const allExp = sortedK.map((k) => expectancy(aggByLayerK.gated[k]))
    if (allExp.every((e) => Number.isFinite(e) && e > 0)) {
      console.log(`No zero-crossing in the tested range 0-8 pips — gated BOS expectancy stays positive at every k tested: ${allExp.map((e) => e.toFixed(3)).join(', ')}R.`)
    } else if (allExp.every((e) => Number.isFinite(e) && e <= 0)) {
      console.log('Gated BOS expectancy is already <= 0 at k=0 -- either the harness disagrees with the published baseline (investigate before trusting anything else here) or every k is non-positive.')
    } else {
      console.log(`No clean single crossing found (non-monotonic across k) -- raw values: ${allExp.map((e, idx) => `k=${sortedK[idx]}: ${Number.isFinite(e) ? e.toFixed(3) : 'n/a'}R`).join(', ')}.`)
    }
  }
}

console.log(
  '\nSANITY CHECK: k=0 gated should land near the published un-slipped BOS baselines (CLAUDE.md rounds 3-4: ' +
    '~+0.219R/160 trades over ~1yr at the gate stack, ~+1.109R/187 over the multi-year gated stack). ' +
    'If k=0 above is wildly different, the harness (not the slippage model) is the first thing to debug.',
)

process.exit(0)
