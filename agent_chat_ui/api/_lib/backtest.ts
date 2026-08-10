import type { OhlcCandle } from './swings.js'
import type { Candle as OandaCandle } from './oanda.js'
import { scanPairFromCandles } from './confluence.js'
import { pips, typicalSpreadPips, type Direction } from './trade-math.js'

// Walk-forward backtest engine. Replays history through a signal function (the mechanical
// confluence scanner by default) and simulates the resulting trades mechanically against real
// candle data, so strategy expectancy is a computed number instead of a memory of a handful of
// live trades (the honest live record as of this writing is 0 wins). Pure — no network I/O, every
// candle is passed in by the caller (see scripts/backtest.mts for the OANDA-fetching CLI).
//
// THE CARDINAL SIN THIS FILE EXISTS TO AVOID IS LOOKAHEAD BIAS: at simulated H4 step i, the
// signal function is only ever given h4.slice(0, i + 1) (candles up to and including the one that
// just closed) and the H1 candles that had already closed by that same moment — never anything
// from later in either array. The exit walk afterwards reads *later* H1 candles, but that's not
// lookahead: it's simulating what actually happens after a trade is already committed, exactly
// like evaluateFromCandles in evaluation.ts does for real recommendations.

export interface SignalResult {
  direction: Direction
  entry: number
  stop: number
  target: number
}

// Injectable so the owner can plug in alternative entry modules (PRZ ladder, break-retest, etc.)
// against the same engine later without touching walkForward itself. h4Slice/h1Slice are always
// truncated to what was known at that simulated moment — see the lookahead note above.
export type SignalFn = (h4Slice: OhlcCandle[], h1Slice: OhlcCandle[], mid: number) => SignalResult | undefined

export interface WalkForwardOptions {
  // H4 candles of warmup context before the first simulated decision, matching the live scanner's
  // own H4 fetch count (150, in confluence.ts's scanPair / oanda.ts's fetch_live_price H4 leg).
  warmup?: number
  signal?: SignalFn
  // Round-trip spread cost in pips, deducted from every trade's realized P&L (see
  // typicalSpreadPips below for the default per-pair lookup). Override for sensitivity testing —
  // e.g. spreadPips: 0 reproduces the old (2026-07-16/17) spread-free numbers for comparison.
  spreadPips?: number
  // How many trailing H1 candles (as of each simulated H4 step's close) the signal function is
  // given. Defaults to 10 — the historical baseline every published measurement in this repo
  // (CLAUDE.md rounds 1-3) was taken at, so reproducing those numbers requires leaving this
  // unset. Pass 60 for parity with the LIVE scanner's own H1 fetch (confluence.ts's
  // scanPairFromCandles callers), which matters for signal functions that read H1 history —
  // e.g. continuation.ts's break-retest detector, whose failed-break rejection can scroll out of
  // a 10-candle window while still being visible live, letting the backtest take trades the live
  // system would refuse. Callers measuring anything H1-history-dependent should pass 60 and
  // disclose the difference from the older 10-candle baselines.
  h1Lookback?: number
  // Duration of one step candle in ms. Defaults to 4h (H4) — the granularity every published
  // measurement in this repo was taken at; leaving this unset reproduces those baselines exactly.
  // Pass the true step granularity when replaying other timeframes (e.g. 1h when the `h4` array
  // actually holds H1 candles and `h1` holds M15). Getting this wrong is not a tuning knob but a
  // correctness bug: the step-close time derived from it bounds which lower-timeframe candles the
  // signal may see — too long leaks future candles into the signal (lookahead), too short starts
  // the exit walk inside the entry candle.
  stepMs?: number
}

export interface SimTrade {
  pair: string
  direction: Direction
  entryTime: string
  entryPrice: number
  stopPrice: number
  targetPrice: number
  exitTime: string | null
  exitPrice: number | null
  status: 'win' | 'loss' | 'open'
  r: number | null
  pips: number | null
  // Spread cost already subtracted from `pips`/`r` above -- kept separately so a trade record is
  // auditable (gross pips = pips + costPips) rather than silently baking the deduction in.
  costPips: number | null
}

// The per-pair cost model itself moved to trade-math.ts on 2026-07-17 (same day it was added
// here) so the LIVE entry gates share the exact table without an import cycle -- a backtest that
// pays spread while the live gates pretend it's free would just move the honesty gap around.
// Re-exported so scripts/tests keep one import site.
export { typicalSpreadPips }

export interface BacktestReport {
  pair: string
  trades: SimTrade[]
  count: number // closed trades only; open trades are excluded from every stat below
  wins: number
  losses: number
  winRate: number
  avgR: number
  expectancyR: number
  maxDrawdownR: number
  grossPips: number
}

const DEFAULT_WARMUP = 150
// Default for WalkForwardOptions['h1Lookback'] — see that field's doc comment above for why 10
// stays the default despite the live scanner fetching 60.
const DEFAULT_H1_LOOKBACK = 10
const H4_MS = 4 * 60 * 60 * 1000

function t(iso: string): number {
  return new Date(iso).getTime()
}

// scanPairFromCandles's Candle type (from oanda.ts) carries `complete`/`volume` for live-feed
// bookkeeping this pure replay doesn't have. `complete: true` is honest here — a backtest only
// ever replays fully-closed historical candles, and checkRejectionCandle (inside the scanner)
// hard-fails on an incomplete one, so this must be true for a rejection candle to ever pass.
// `volume` is not read by any scanner logic; 0 is an inert placeholder.
function toOandaCandle(c: OhlcCandle): OandaCandle {
  return { ...c, complete: true, volume: 0 }
}

// The scanner behavior described in the task: run_confluence_scan's pure core, session fitness
// pinned to 'BEST' with active session ['london']. Session fitness/news/Friday-cutoff filtering is
// a separate, already-tested concern (trading-sessions.ts) — pinning it out here means a backtest
// run measures the confluence signal's own quality (structure/zone/factors/rejection-candle)
// without that filter confounding the result. A session-aware backtest can layer the same filter
// back on top of these results later without re-running the engine.
function defaultSignal(pair: string): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const scan = scanPairFromCandles(pair, h4Slice.map(toOandaCandle), h1Slice.map(toOandaCandle), mid, 'BEST', ['london'], undefined)
    if (scan.verdict !== 'AT_ZONE' || !scan.rejectionCandle?.pass || !scan.computed || !scan.direction) return undefined
    return { direction: scan.direction, entry: scan.computed.entry, stop: scan.computed.stop, target: scan.computed.t1 }
  }
}

function round(n: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

// Peak-to-trough drawdown on the cumulative-R equity curve, in the trades' own chronological
// order. Same algorithm as evaluation.ts's maxDrawdownFromRSequence, reimplemented (not imported)
// so this engine stays free of that module's Redis/file-store imports — this file has no I/O.
function maxDrawdown(rValues: number[]): number {
  let cumulative = 0
  let peak = 0
  let worst = 0
  for (const r of rValues) {
    cumulative += r
    if (cumulative > peak) peak = cumulative
    const drawdown = peak - cumulative
    if (drawdown > worst) worst = drawdown
  }
  return worst
}

function summarize(pair: string, trades: SimTrade[]): BacktestReport {
  const closed = trades.filter((tr) => tr.status !== 'open')
  const count = closed.length
  const wins = closed.filter((tr) => tr.status === 'win').length
  const losses = count - wins
  const winRate = count ? wins / count : 0
  const rValues = closed.map((tr) => tr.r as number)
  const avgR = count ? rValues.reduce((a, b) => a + b, 0) / count : 0
  // Expectancy in R is mathematically identical to avg R by construction (same convention as
  // evaluation.ts's performanceReport) — kept as a separate field for shape parity with that report.
  const expectancyR = avgR
  const grossPips = closed.reduce((sum, tr) => sum + (tr.pips ?? 0), 0)

  return {
    pair,
    trades,
    count,
    wins,
    losses,
    winRate: round(winRate, 4),
    avgR: round(avgR, 4),
    expectancyR: round(expectancyR, 4),
    maxDrawdownR: round(maxDrawdown(rValues), 4),
    grossPips: round(grossPips, 1),
  }
}

// Walk history forward one H4 candle at a time. At each step i (from `warmup` onward), the signal
// function sees only h4.slice(0, i + 1) and the H1 candles that had closed by h4[i]'s own close
// time (h4[i]'s open time + 4h, not a peek at h4[i + 1] — robust across weekend gaps) — never
// anything later, in either array. That is the entire lookahead-bias guard; everything else below
// is exit bookkeeping on a trade already committed.
export function walkForward(pair: string, h4: OhlcCandle[], h1: OhlcCandle[], opts: WalkForwardOptions = {}): BacktestReport {
  const warmup = opts.warmup ?? DEFAULT_WARMUP
  const signal = opts.signal ?? defaultSignal(pair)
  const spread = opts.spreadPips ?? typicalSpreadPips(pair)
  const h1Lookback = opts.h1Lookback ?? DEFAULT_H1_LOOKBACK
  const stepMs = opts.stepMs ?? H4_MS
  const trades: SimTrade[] = []

  // PERF (2026-07-20): at H4/H1 step/exit granularity the naive per-step `h1.filter(...)` and
  // per-trade future-`h1.filter(...)` (plus the repeated `new Date(...).getTime()` inside each) are
  // cheap. At H1-step/M15-exit scale over multiple years (tens of thousands of steps x tens of
  // thousands of exit candles) they are not -- this is what made the multi-year intraday run
  // intractable. Fix: parse every timestamp ONCE into parallel numeric arrays, and replace both
  // filters with index math against those arrays. This changes only how the same comparisons are
  // computed, never what they compare -- see the determinism check referenced in the PR that added
  // this for a byte-identical-output proof against the old filter-based version.
  const h4Times = h4.map((c) => t(c.time))
  const h1Times = h1.map((c) => t(c.time))

  // INVARIANT: h1Ptr is always the count of h1 candles with time < the current step's closeTime --
  // equivalently, the index of the first h1 candle whose OWN time is >= closeTime. (2026-08-05 fix:
  // this was `<=`, off by one candle -- a candle whose time equals closeTime has not closed yet, it
  // opens exactly AT closeTime and closes one bar-interval later, so `<=` handed the signal function
  // a full bar of price action that hadn't happened yet at the decision instant, AND excluded that
  // same real future candle from the exit walk below, which starts at h1Ptr -- misclassified in
  // both directions.) h4Times is strictly increasing (a real candle series) and stepMs is constant,
  // so closeTime = h4Times[i] + stepMs is monotonically non-decreasing as i advances -- and i only
  // ever increases through this loop
  // (either i++ on no-signal, or the skip-past-exit while loop below). That means h1Ptr only ever
  // needs to move FORWARD across the ENTIRE walk: one pointer, advanced a little further at each
  // step, does the job of a fresh O(h1.length) filter per step. It is not reset between iterations
  // on purpose -- resetting it would reintroduce the O(steps x h1.length) cost this exists to kill.
  let h1Ptr = 0

  let i = warmup
  while (i < h4.length) {
    const stepCandle = h4[i]
    const closeTime = h4Times[i] + stepMs
    const h4Slice = h4.slice(0, i + 1)
    // Advance the pointer past every h1 candle now known to have closed by closeTime. Equivalent to
    // `h1.filter((c) => t(c.time) < closeTime)` in the candles it selects (h1 is time-sorted, so
    // "count of candles < closeTime" and "filter < closeTime" select the same prefix) -- just
    // without re-scanning candles already counted on a prior step.
    while (h1Ptr < h1.length && h1Times[h1Ptr] < closeTime) h1Ptr++
    const h1Slice = h1.slice(Math.max(0, h1Ptr - h1Lookback), h1Ptr)
    const mid = stepCandle.close

    const sig = signal(h4Slice, h1Slice, mid)
    if (!sig) {
      i++
      continue
    }

    // ENTRY SIMULATION: one open trade per pair at a time (enforced structurally — we don't call
    // signal() again until this trade is resolved below and i has been advanced past it).
    // EXIT SIMULATION: walk H1 candles from this step's close onward, first touch wins. h1Ptr
    // already marks the first h1 candle with time >= closeTime -- the first candle that had not yet
    // closed (and, for the boundary candle whose time equals closeTime exactly, had not yet even
    // opened) at the decision instant, which is exactly the first candle available to resolve a
    // trade entered at that instant. Scanning forward from index h1Ptr visits exactly the candles
    // `h1.filter((c) => t(c.time) >= closeTime)` would produce, in the same order -- no array is
    // allocated to do it. A single H1 candle whose range spans
    // BOTH stop and target is a real OHLC ambiguity that can't be resolved from the candle alone —
    // same convention as evaluation.ts's evaluateFromCandles ("a single candle whose range spans
    // both stop and target ... conservatively assumes the adverse outcome (stop) happened first"),
    // applied here identically: stop is checked first.
    let exit: { time: string; price: number; status: 'win' | 'loss' } | undefined
    let exitIdx = -1
    for (let j = h1Ptr; j < h1.length; j++) {
      const c = h1[j]
      const hitStop = sig.direction === 'LONG' ? c.low <= sig.stop : c.high >= sig.stop
      const hitTarget = sig.direction === 'LONG' ? c.high >= sig.target : c.low <= sig.target
      if (hitStop) {
        exit = { time: c.time, price: sig.stop, status: 'loss' }
        exitIdx = j
        break
      }
      if (hitTarget) {
        exit = { time: c.time, price: sig.target, status: 'win' }
        exitIdx = j
        break
      }
    }

    const riskPips = Math.abs(pips(pair, sig.entry, sig.stop))

    if (exit) {
      // Realized pips convention from trade-math.ts: a LONG's realized pips are
      // pips(instrument, entry, exit); a SHORT's are pips(instrument, exit, entry).
      const grossPips = sig.direction === 'LONG' ? pips(pair, sig.entry, exit.price) : pips(pair, exit.price, sig.entry)
      // Spread cost (2026-07-17): a round trip always costs the spread regardless of direction or
      // outcome -- you cross it once entering, once exiting, whether that exit is a win or a
      // stop-out. Subtracted from realized pips/R, never from the raw stop/target LEVELS (those
      // are real market prices the candle data actually touched -- the cost only affects what you
      // net from having been filled, not whether the level was reached). `status` (win/loss) stays
      // tied to which level was touched first: a signal-quality label, not a net-of-cost one -- a
      // trade can show `status: 'win'` with `pips` still small or, in an extreme thin-target case,
      // negative after cost. Both fields are kept, not merged, so this is auditable rather than
      // silently baked in.
      const netPips = grossPips - spread
      trades.push({
        pair,
        direction: sig.direction,
        entryTime: stepCandle.time,
        entryPrice: sig.entry,
        stopPrice: sig.stop,
        targetPrice: sig.target,
        exitTime: exit.time,
        exitPrice: exit.price,
        status: exit.status,
        r: riskPips > 0 ? netPips / riskPips : 0,
        pips: netPips,
        costPips: spread,
      })
      // Skip signals while a trade is open: resume scanning only from the first H4 candle whose
      // own close comes after this trade's exit. exitIdx is the same candle exit.time came from, so
      // h1Times[exitIdx] is exit.time already parsed -- reuse it instead of re-parsing the string.
      const exitTime = h1Times[exitIdx]
      while (i < h4.length && h4Times[i] + stepMs <= exitTime) i++
    } else {
      // No future H1 data resolves this trade — still open when the data runs out. Excluded from
      // every expectancy stat (summarize() filters status !== 'open'), and since there's no more
      // H1 data left to resolve anything, simulation stops here.
      trades.push({
        pair,
        direction: sig.direction,
        entryTime: stepCandle.time,
        entryPrice: sig.entry,
        stopPrice: sig.stop,
        targetPrice: sig.target,
        exitTime: null,
        exitPrice: null,
        status: 'open',
        r: null,
        pips: null,
        costPips: null,
      })
      break
    }
  }

  return summarize(pair, trades)
}
