// Direct answer to "backtest risking 15% per trade" (2026-07-21), modeled after Alpaca's own
// tiered risk policy (alpaca.ts's RISK_TIERS: 15% for a $1,000-5,000 account). Run on TWO
// different foundations, deliberately, not one -- presenting only the optimistic number would
// misrepresent what's actually been proven today:
//   (A) OPTIMISTIC: the reference (zero-slippage) gated BOS + T2-rescue trade sequence -- the
//       same population backtest-dollar-equity.mts already used, refetched fresh here.
//   (B) REALISTIC: the ONE execution style that survived realistic fills today -- stop-entry,
//       buffer=15 pips, 4h window, RAW layer (91 trades, +0.351R, the largest trustworthy sample
//       from that test). This is the honest foundation; (A) is the one every earlier "how
//       profitable" conversation this session was built on, now known to be unrealistic.
// Same $2,000 start, same compounding-equity mechanic, same ruin floor (5% of start) as
// backtest-dollar-equity.mts. Run from agent_chat_ui/:
//   npx tsx scripts/backtest-15pct-risk.mts

import { fetchCandles, type Candle as OandaCandle } from '../api/_lib/oanda.js'
import { walkForward, type SignalFn } from '../api/_lib/backtest.js'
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
const START_EQUITY = 2000
const RISK_PCT = 0.15
const RUIN_FLOOR = START_EQUITY * 0.05

function t(iso: string): number { return new Date(iso).getTime() }
function toOhlc(c: OandaCandle): OhlcCandle { return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close } }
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

interface PortfolioTrade { entryTime: string; r: number }

function simulateEquity(trades: PortfolioTrade[], riskPct: number) {
  let equity = START_EQUITY
  let peak = START_EQUITY
  let maxDDPct = 0
  let maxDDDollar = 0
  let streak = 0
  let worstStreak = 0
  let ruinedAt: string | null = null
  const yearMarks: { label: string; equity: number }[] = []
  const markedYears = new Set<number>()
  const startMs = trades.length ? t(trades[0].entryTime) : 0
  for (const tr of trades) {
    if (ruinedAt) break
    const riskDollar = equity * riskPct
    equity += tr.r * riskDollar
    if (equity > peak) peak = equity
    const ddPct = peak > 0 ? (peak - equity) / peak : 0
    const ddDollar = peak - equity
    if (ddPct > maxDDPct) maxDDPct = ddPct
    if (ddDollar > maxDDDollar) maxDDDollar = ddDollar
    if (tr.r < 0) { streak++; if (streak > worstStreak) worstStreak = streak } else streak = 0
    if (equity <= RUIN_FLOOR && !ruinedAt) ruinedAt = tr.entryTime
    const elapsedYears = (t(tr.entryTime) - startMs) / (365.25 * 24 * 3600 * 1000)
    const yearNum = Math.floor(elapsedYears)
    if (yearNum >= 1 && !markedYears.has(yearNum)) {
      markedYears.add(yearNum)
      yearMarks.push({ label: `year ${yearNum}`, equity: Math.max(equity, 0) })
    }
  }
  return { finalEquity: Math.max(equity, 0), maxDrawdownPct: maxDDPct * 100, maxDrawdownDollar: maxDDDollar, worstStreak, ruinedAt, yearMarks, tradeCount: trades.length }
}

function report(label: string, trades: PortfolioTrade[], dumpTradeLog = false) {
  trades.sort((a, b) => t(a.entryTime) - t(b.entryTime))
  const sim = simulateEquity(trades, RISK_PCT)
  if (dumpTradeLog) {
    console.log(`\n--- TRADE-BY-TRADE LOG (${label}) ---`)
    let equity = START_EQUITY
    for (const tr of trades) {
      const riskDollar = equity * RISK_PCT
      const pnl = tr.r * riskDollar
      equity += pnl
      console.log(`${tr.entryTime.slice(0, 10)}  r=${tr.r.toFixed(2)}  pnl=$${pnl.toFixed(2)}  equity=$${equity.toFixed(2)}`)
    }
  }
  console.log(`\n=== ${label} (risk=${(RISK_PCT * 100).toFixed(0)}%, ${trades.length} trades, $${START_EQUITY} start) ===`)
  console.log(`Final equity: $${sim.finalEquity.toFixed(2)}`)
  console.log(`Max drawdown: ${sim.maxDrawdownPct.toFixed(1)}% ($${sim.maxDrawdownDollar.toFixed(2)})`)
  console.log(`Worst losing streak: ${sim.worstStreak} trades in a row`)
  if (sim.ruinedAt) console.log(`*** RUINED (equity <= 5% of start, i.e. <= $${RUIN_FLOOR}) on ${sim.ruinedAt.slice(0, 10)} ***`)
  if (sim.yearMarks.length) console.log(`Equity at real calendar-year marks: ${sim.yearMarks.map((y) => `${y.label}=$${y.equity.toFixed(2)}`).join(', ')}`)
}

// ---------- FOUNDATION A: OPTIMISTIC (zero-slippage reference), gated baseline + T2 rescue ----------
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
    return checkRR(c.entry, c.stop, c.targets, c.direction, pair).failures.length === 0 ? c : undefined
  }
}
function withRRFail(fn: CandidateFn, pair: string): CandidateFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    if (!c) return undefined
    return checkRR(c.entry, c.stop, c.targets, c.direction, pair).failures.length > 0 ? c : undefined
  }
}
function toSignal(fn: CandidateFn, targetIndex: 0 | 1): SignalFn {
  return (h4Slice, h1Slice, mid) => {
    const c = fn(h4Slice, h1Slice, mid)
    return c ? { direction: c.direction, entry: c.entry, stop: c.stop, target: c.targets[targetIndex] } : undefined
  }
}

// ---------- FOUNDATION B: REALISTIC (stop-entry, buffer=15p, 4h window, raw) ----------
const STOP_ENTRY_BUFFER_PIPS = 15
const STOP_ENTRY_WAIT_HOURS = 4

const optimisticTrades: PortfolioTrade[] = []
const realisticTrades: PortfolioTrade[] = []

for (const pair of DEFAULT_PAIRS) {
  let h4: OhlcCandle[], h1: OhlcCandle[]
  try {
    ;[h4, h1] = await Promise.all([fetchCandlesDeep(pair, 'H4', H4_COUNT), fetchCandlesDeep(pair, 'H1', H1_COUNT)])
  } catch { continue }
  if (h4.length === 0 || h1.length === 0) continue
  const firstH1Ms = t(h1[0].time)
  const ps = pipSize(pair)
  const spread = typicalSpreadPips(pair)

  // --- Foundation A ---
  const base = withH1Coverage(bosCandidate(pair), firstH1Ms)
  const armA = withSessionGate(withRRPass(base, pair), pair)
  const armE = withSessionGate(withRRFail(base, pair), pair)
  const reportA = walkForward(pair, h4, h1, { signal: toSignal(armA, 0), h1Lookback: 60 })
  const reportE = walkForward(pair, h4, h1, { signal: toSignal(armE, 1), h1Lookback: 60 })
  for (const tr of reportA.trades.filter((x) => x.status !== 'open')) optimisticTrades.push({ entryTime: tr.entryTime, r: tr.r ?? 0 })
  for (const tr of reportE.trades.filter((x) => x.status !== 'open')) optimisticTrades.push({ entryTime: tr.entryTime, r: tr.r ?? 0 })

  // --- Foundation B: re-detect raw signals + stop-entry fill simulation ---
  const buffer = STOP_ENTRY_BUFFER_PIPS * ps
  const windowMs = STOP_ENTRY_WAIT_HOURS * 3600 * 1000
  for (let i = 150; i < h4.length; i++) {
    const closeTime = t(h4[i].time) + H4_MS
    if (closeTime < firstH1Ms) continue
    const setup = findBosSetup(pair, h4.slice(0, i + 1))
    if (!setup) continue
    let currentPrice: number | undefined
    for (let j = h1.length - 1; j >= 0; j--) {
      if (t(h1[j].time) <= closeTime) { currentPrice = h1[j].close; break }
    }
    if (currentPrice === undefined) continue
    const direction = setup.direction
    const stop = setup.stop
    const target = setup.targets[0]
    const stopEntry = direction === 'SHORT' ? currentPrice - buffer : currentPrice + buffer
    const geometryOk = direction === 'SHORT' ? stopEntry > target && stopEntry < stop : stopEntry < target && stopEntry > stop
    if (!geometryOk) continue
    const windowEnd = closeTime + windowMs
    let fillTime: number | undefined
    for (const c of h1) {
      const cMs = t(c.time)
      if (cMs <= closeTime) continue
      if (cMs > windowEnd) break
      const triggered = direction === 'SHORT' ? c.low <= stopEntry : c.high >= stopEntry
      if (triggered) { fillTime = cMs; break }
    }
    if (fillTime === undefined) continue
    let exitPrice: number | undefined
    let exitStatus: 'win' | 'loss' | undefined
    for (const c of h1) {
      if (t(c.time) <= fillTime) continue
      const hitStop = direction === 'SHORT' ? c.high >= stop : c.low <= stop
      const hitTarget = direction === 'SHORT' ? c.low <= target : c.high >= target
      if (hitStop) { exitPrice = stop; exitStatus = 'loss'; break }
      if (hitTarget) { exitPrice = target; exitStatus = 'win'; break }
    }
    if (exitPrice === undefined || !exitStatus) continue
    const riskPips = Math.abs(stopEntry - stop) / ps
    const grossRewardPips = direction === 'SHORT' ? (stopEntry - exitPrice) / ps : (exitPrice - stopEntry) / ps
    const rewardPips = grossRewardPips - spread
    const r = riskPips > 0 ? rewardPips / riskPips : 0
    realisticTrades.push({ entryTime: new Date(fillTime).toISOString(), r })
  }
}

report('FOUNDATION A -- OPTIMISTIC (zero-slippage reference, gated baseline + T2 rescue)', optimisticTrades)
report('FOUNDATION B -- REALISTIC (stop-entry buffer=15p/4h, the one execution style that survived realistic fills)', realisticTrades, true)

console.log('\nContext: Foundation A is the same data every earlier "how profitable" answer this session used, before the realistic-fill test proved it unachievable live. Foundation B is honest but thin (91 trades over 3.2yr).')
process.exit(0)
