import { fetchCandles } from './oanda.js'
import { fetchCalendar } from './forexfactory.js'
import { checkNews, checkRR } from './validate-setup.js'
import { newsPhaseGuard } from './news-phases.js'
import { findBosSetup, INTRADAY_ATR_STOP_FLOOR, INTRADAY_ENTRY_FRESHNESS_WINDOW, type BosSetup } from './bos.js'
import { activeSessions, isFridayCutoff, isFxMarketClosed, pairSessionFitness, type Fitness, type SessionName } from './trading-sessions.js'
import { pipSize, type Direction } from './trade-math.js'

// The code-enforced gate for the INTRADAY (H1) BOS variant — the only entry-type expansion this
// repo's backtesting ever validated with a durable, multi-year, all-pairs-positive edge (Round 5:
// +0.370R/767 raw, +0.846R/223 gated, ~1yr; Round 7 multi-year re-run: +0.954R/719, 59.0% win,
// positive on all 11 pairs, 18.2 trades/month vs the H4 system's ~5-10/month). Reuses bos.ts's
// detection logic completely unmodified — its constants are documented as bar-count rules that
// apply "the natural reading one timeframe down" (backtest-intraday.mts's own disclosure) — the
// only change here is which candle series gets fed in (H1, not H4) and how many (150, matching
// backtest-intraday.mts's LIVE_STEP_WINDOW so this gate re-detects against the same fidelity the
// backtest measured, not an arbitrarily different window).
//
// TWO THINGS DELIBERATELY NOT PORTED FROM validate-bos.ts, both because they were tested at this
// timeframe and did NOT hold up — not because they were forgotten:
//   1. The Daily-structure agreement filter. Round 6 tested the analogous "one timeframe up"
//      filter for H1 BOS (H4-structure agreement instead of Daily) and found it net negative:
//      win rate, expectancy, AND frequency all moved the wrong way (gated +0.826R/220/58.2% ->
//      gated_htf +0.713R/164/56.7%). Not wired here; do not re-add without new evidence.
//   2. The T2-exit rescue. Confirmed multi-year for H4 BOS (Round 7) but never measured at this
//      granularity — adding it without measurement would be exactly the kind of un-evidenced
//      transfer Round 6 just showed can go the wrong way. A claim that fails the full R:R check
//      is rejected outright here, not retried against T2 alone.
//
// UNRESOLVED CAVEAT (Round 8, disclosed at every call site that surfaces this entry type): modeling
// fills at the actual next-candle price instead of the signal reference price flips the analogous
// H4-gated BOS edge negative (-0.167R) even after the live drift gate (ENTRY_TOLERANCE_PIPS below)
// discards most of the affected trades. That realistic-fill test has NOT been re-run for the
// intraday variant, and intraday stops are smaller (~15-20 pips vs H4's ~24), so fill quality
// matters proportionally more, not less. Treat this gate's PASS as "backtest-validated detection",
// not as "proven to survive live execution."

export interface ValidateBosIntradayInput {
  instrument: string
  direction: Direction
  entry: number
  stop: number
  targets: number[]
}

export interface ValidateBosIntradayResult {
  verdict: 'PASS' | 'FAIL'
  failures: string[]
  warnings: string[]
  computed: { rrT1: number | null; rrLast: number | null }
  setup?: BosSetup
  sessionFitness: Fitness
  activeSessions: SessionName[]
}

const ENTRY_TOLERANCE_PIPS = 10
const H1_LOOKBACK = 150 // matches backtest-intraday.mts's LIVE_STEP_WINDOW

export interface ValidateBosIntradayDeps {
  fetchCandles: typeof fetchCandles
  fetchCalendar: typeof fetchCalendar
  now: Date
}

const defaultDeps: ValidateBosIntradayDeps = { fetchCandles, fetchCalendar, now: new Date() }

export async function validateBosIntraday(
  input: ValidateBosIntradayInput,
  deps: Partial<ValidateBosIntradayDeps> = {},
): Promise<ValidateBosIntradayResult> {
  const d = { ...defaultDeps, ...deps }
  const instrument = input.instrument.toUpperCase()
  const failures: string[] = []
  const warnings: string[] = []

  // 1. Independent server-side re-detection, off H1 candles (bos.ts trusts callers to pass closed
  // candles; it has no idea what granularity it's given).
  let setup: BosSetup | undefined
  try {
    const h1 = await d.fetchCandles(instrument, 'H1', { count: H1_LOOKBACK })
    // Must pass the SAME atrStopFloorMult confluence.ts uses to produce the ticket -- see
    // INTRADAY_ATR_STOP_FLOOR's doc in bos.ts. A mismatch here would reject every intraday ticket
    // the scanner emits.
    setup = findBosSetup(instrument, h1.filter((c) => c.complete !== false).slice(-H1_LOOKBACK), {
      atrStopFloorMult: INTRADAY_ATR_STOP_FLOOR,
      // These MUST stay identical to confluence.ts's scan-time call (see the rationale block
      // there). If the scan detects with these levers and this re-detection runs without them,
      // every intraday alert fails this gate as 'no fresh setup detected' -- the two calls are
      // one contract, not two independent choices.
      retryLaterSwings: true,
      entryFreshnessWindow: INTRADAY_ENTRY_FRESHNESS_WINDOW,
    })
  } catch (err) {
    failures.push(`Could not fetch H1 candles for intraday BOS re-detection: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (!setup) {
    if (failures.length === 0) {
      failures.push('No fresh intraday (H1) BOS first-entry setup detected server-side (structure break by two full H1 closes -> first counter-swing within the freshness window). The claimed setup does not exist in the candles.')
    }
  } else {
    if (setup.direction !== input.direction) {
      failures.push(`Detected intraday BOS setup is ${setup.direction}, claimed ${input.direction}.`)
    }
    const tolerance = ENTRY_TOLERANCE_PIPS * pipSize(instrument)
    if (Math.abs(input.entry - setup.entry) > tolerance) {
      failures.push(
        `Claimed entry ${input.entry} is more than ${ENTRY_TOLERANCE_PIPS} pips from the detected setup's entry ${setup.entry} — use the detected numbers.`,
      )
    }
  }

  // 2. R:R floors — same as every other gate (T1 >= 1:1, last target >= 1:2). No T2 rescue: see
  // header, that path is unmeasured at this timeframe and is deliberately not applied here.
  const fullCheck = checkRR(input.entry, input.stop, input.targets, input.direction, instrument)
  const rrValues = fullCheck.rrValues
  failures.push(...fullCheck.failures)

  // 3. Session, Friday cutoff, weekend market-closed, news (pre-event window + post-event
  // three-phase guard) — same universal floors every entry type is held to regardless of timeframe.
  //
  // Session fitness DOWNGRADED from a FAIL to a warning (2026-09-26, owner directive: "forex is a
  // 24hr market" -- see validate-bos.ts's matching change and its comment for the full reasoning).
  // The weekend guard (isFxMarketClosed) and the Friday cutoff below stay hard FAILs unchanged --
  // those are genuine market-closed/book-closing blocks, not a session-fitness preference.
  const active = activeSessions(d.now)
  const sessionFitness = pairSessionFitness(instrument, active)
  if (sessionFitness === 'AVOID') {
    warnings.push(`Session fitness for ${instrument} is AVOID during the current session(s) [${active.join(', ')}] -- informational, not a block ("forex is a 24hr market").`)
  }
  if (isFridayCutoff(d.now)) {
    failures.push('Friday cutoff: no new entries at or after 2:00 PM ET (18:00 UTC).')
  }
  if (isFxMarketClosed(d.now)) {
    failures.push('Market closed (weekend): no candles are printing, so freshness checks are frozen — nothing detected now is a live setup.')
  }
  try {
    const events = await d.fetchCalendar('this')
    const currencies = instrument.split('_')
    const newsCheck = checkNews(events, currencies, d.now)
    failures.push(...newsCheck.failures)
    warnings.push(...newsCheck.warnings)
    const phaseCheck = newsPhaseGuard(events, currencies, d.now)
    if (phaseCheck.blocked && phaseCheck.reason) failures.push(`News-phase guard: ${phaseCheck.reason}`)
  } catch (err) {
    warnings.push(`Could not fetch the economic calendar -- news proximity unchecked: ${err instanceof Error ? err.message : String(err)}`)
  }

  return {
    verdict: failures.length === 0 ? 'PASS' : 'FAIL',
    failures,
    warnings,
    computed: {
      rrT1: rrValues[0] ?? null,
      rrLast: rrValues.length ? rrValues[rrValues.length - 1] : null,
    },
    ...(setup ? { setup } : {}),
    sessionFitness,
    activeSessions: active,
  }
}
