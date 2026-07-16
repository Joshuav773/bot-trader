// Walk-forward backtest CLI -- the only file in this feature that touches the network. Fetches
// real historical OANDA candles and hands them to the pure engine in api/_lib/backtest.ts, so
// strategy expectancy is a computed number instead of the honest-but-anecdotal live record (0
// wins in 6 as of 2026-07-15 -- see CLAUDE.md). Run from agent_chat_ui/ so oanda.ts's own dotenv
// config (resolved via process.cwd()) picks up .env.local automatically:
//   npx tsx scripts/backtest.mts
//
// H4 count 1500 -> roughly 1 trading year (24/5 FX market, ~30 H4 candles per trading week).
// H1 count 5000 (OANDA's hard per-request cap) -> roughly 10 trading months on the same basis --
// noticeably SHORTER than the H4 window. That means the earliest ~2 months of the H4 window have
// no H1 coverage at all: the H1 exit walk (inside walkForward) can only resolve a trade whose
// entry falls inside the H1 window. Any trade opened before that point is dropped from every
// printed stat and counted separately below -- never resolved against H1 candles that don't
// actually cover that period, and never silently guessed.

import { fetchCandles } from '../api/_lib/oanda.js'
import { walkForward, type BacktestReport, type SimTrade } from '../api/_lib/backtest.js'

const PAIRS = ['GBP_USD', 'EUR_USD', 'GBP_JPY', 'EUR_JPY', 'USD_CHF', 'XAU_USD', 'USD_JPY', 'USD_CAD']
const H4_COUNT = 1500
const H1_COUNT = 5000

interface PairResult {
  pair: string
  report: BacktestReport
  droppedBeforeH1Window: number
  error?: string
}

function emptyReport(pair: string): BacktestReport {
  return { pair, trades: [], count: 0, wins: 0, losses: 0, winRate: 0, avgR: 0, expectancyR: 0, maxDrawdownR: 0, grossPips: 0 }
}

// Recomputes the same aggregate shape as backtest.ts's internal summarize(), over a trade subset.
// Used only to exclude trades whose entry predates H1 coverage (see the header comment) -- the
// per-trade R/pips backtest.ts already computed are reused as-is, nothing is recalculated from
// price.
function recompute(pair: string, trades: SimTrade[]): BacktestReport {
  const closed = trades.filter((tr) => tr.status !== 'open')
  const count = closed.length
  const wins = closed.filter((tr) => tr.status === 'win').length
  const losses = count - wins
  const winRate = count ? wins / count : 0
  const rValues = closed.map((tr) => tr.r as number)
  const avgR = count ? rValues.reduce((a, b) => a + b, 0) / count : 0
  let cumulative = 0
  let peak = 0
  let maxDrawdownR = 0
  for (const r of rValues) {
    cumulative += r
    if (cumulative > peak) peak = cumulative
    maxDrawdownR = Math.max(maxDrawdownR, peak - cumulative)
  }
  const grossPips = closed.reduce((sum, tr) => sum + (tr.pips ?? 0), 0)
  return { pair, trades, count, wins, losses, winRate, avgR, expectancyR: avgR, maxDrawdownR, grossPips }
}

async function runPair(pair: string): Promise<PairResult> {
  const [h4, h1] = await Promise.all([
    fetchCandles(pair, 'H4', { count: H4_COUNT }),
    fetchCandles(pair, 'H1', { count: H1_COUNT }),
  ])
  const raw = walkForward(pair, h4, h1)
  if (h1.length === 0) return { pair, report: raw, droppedBeforeH1Window: raw.trades.length }

  const h1WindowStart = h1[0].time
  const inWindow = raw.trades.filter((tr) => tr.entryTime >= h1WindowStart)
  const droppedBeforeH1Window = raw.trades.length - inWindow.length
  const report = droppedBeforeH1Window > 0 ? recompute(pair, inWindow) : raw
  return { pair, report, droppedBeforeH1Window }
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`
}

function printTable(results: PairResult[]): void {
  const headers = ['PAIR', 'TRADES', 'WINS', 'LOSSES', 'WIN%', 'AVG R', 'EXPECTANCY R', 'MAX DD R', 'GROSS PIPS', 'DROPPED']
  const rows = results.map((r) => {
    if (r.error) return [r.pair, 'ERROR', r.error, '-', '-', '-', '-', '-', '-', '-']
    const rep = r.report
    return [
      r.pair,
      String(rep.count),
      String(rep.wins),
      String(rep.losses),
      pct(rep.winRate),
      rep.avgR.toFixed(2),
      rep.expectancyR.toFixed(2),
      rep.maxDrawdownR.toFixed(2),
      rep.grossPips.toFixed(1),
      String(r.droppedBeforeH1Window),
    ]
  })
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)))
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join('  ')
  console.log(line(headers))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const row of rows) console.log(line(row))
}

async function main(): Promise<void> {
  const results: PairResult[] = []
  for (const pair of PAIRS) {
    try {
      console.log(`Fetching + backtesting ${pair}...`)
      results.push(await runPair(pair))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`  ${pair} failed: ${message}`)
      results.push({ pair, report: emptyReport(pair), droppedBeforeH1Window: 0, error: message })
    }
  }

  console.log('')
  printTable(results)

  const ok = results.filter((r) => !r.error)
  const allClosed = ok.flatMap((r) => r.report.trades.filter((tr) => tr.status !== 'open'))
  const totalCount = allClosed.length
  const totalWins = allClosed.filter((tr) => tr.status === 'win').length
  const totalWinRate = totalCount ? totalWins / totalCount : 0
  const totalExpectancyR = totalCount ? allClosed.reduce((sum, tr) => sum + (tr.r ?? 0), 0) / totalCount : 0
  const totalDropped = ok.reduce((sum, r) => sum + r.droppedBeforeH1Window, 0)

  console.log('')
  console.log(
    `AGGREGATE: ${totalCount} trades, win rate ${pct(totalWinRate)}, expectancy ${totalExpectancyR.toFixed(3)}R` +
      (totalDropped > 0 ? ` (${totalDropped} trade(s) dropped -- entry predated the H1 window)` : ''),
  )
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
