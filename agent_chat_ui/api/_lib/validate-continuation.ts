import { fetchCandles } from './oanda.js'
import { fetchCalendar } from './forexfactory.js'
import { checkNews, checkRR } from './validate-setup.js'
import { newsPhaseGuard } from './news-phases.js'
import { findBreakRetest, type BreakRetestSetup } from './continuation.js'
import { activeSessions, isFridayCutoff, isFxMarketClosed, pairSessionFitness, type Fitness, type SessionName } from './trading-sessions.js'
import { pipSize, type Direction } from './trade-math.js'

// The code-enforced gate for break-retest continuation entries — the second sanctioned entry
// type, added 2026-07-16 after the walk-forward shootout (scripts/backtest-compare.mts) measured
// it at +0.151R over 212 trades while the reversal path measured −0.496R and the PRZ ladder
// −0.487R over the same year of candles. Mirrors validate-setup.ts's design: the model CLAIMS a
// setup, this module independently re-detects it from live candles and rejects when it can't —
// the model's narration is never the evidence. I/O is injected via `deps` for unit tests.

export interface ValidateBreakRetestInput {
  instrument: string
  direction: Direction
  entry: number
  stop: number
  targets: number[]
}

export interface ValidateBreakRetestResult {
  verdict: 'PASS' | 'FAIL'
  failures: string[]
  warnings: string[]
  computed: { rrT1: number | null; rrLast: number | null }
  setup?: BreakRetestSetup
  sessionFitness: Fitness
  activeSessions: SessionName[]
}

// The claimed entry must sit within this many pips of the server-detected setup's entry — wide
// enough for spread/slippage between the model's read and this re-detection, tight enough that a
// different trade can't be smuggled in under a real setup's name.
const ENTRY_TOLERANCE_PIPS = 10

export interface ValidateBreakRetestDeps {
  fetchCandles: typeof fetchCandles
  fetchCalendar: typeof fetchCalendar
  now: Date
}

const defaultDeps: ValidateBreakRetestDeps = { fetchCandles, fetchCalendar, now: new Date() }

export async function validateBreakRetest(
  input: ValidateBreakRetestInput,
  deps: Partial<ValidateBreakRetestDeps> = {},
): Promise<ValidateBreakRetestResult> {
  const d = { ...defaultDeps, ...deps }
  const instrument = input.instrument.toUpperCase()
  const failures: string[] = []
  const warnings: string[] = []

  // 1. Independent server-side re-detection. continuation.ts trusts the caller to pass only
  // closed candles, so forming candles are filtered here.
  let setup: BreakRetestSetup | undefined
  try {
    const [h4, h1] = await Promise.all([
      d.fetchCandles(instrument, 'H4', { count: 150 }),
      d.fetchCandles(instrument, 'H1', { count: 60 }),
    ])
    setup = findBreakRetest(
      instrument,
      h4.filter((c) => c.complete !== false),
      h1.filter((c) => c.complete !== false),
    )
  } catch (err) {
    failures.push(`Could not fetch candles for break-retest re-detection: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (!setup) {
    if (failures.length === 0) {
      failures.push('No fresh break-retest setup detected server-side (level break -> retest -> confirmation within the freshness window). The claimed setup does not exist in the candles.')
    }
  } else {
    if (setup.direction !== input.direction) {
      failures.push(`Detected break-retest setup is ${setup.direction}, claimed ${input.direction}.`)
    }
    const tolerance = ENTRY_TOLERANCE_PIPS * pipSize(instrument)
    if (Math.abs(input.entry - setup.entry) > tolerance) {
      failures.push(
        `Claimed entry ${input.entry} is more than ${ENTRY_TOLERANCE_PIPS} pips from the detected setup's entry ${setup.entry} — use the detected numbers.`,
      )
    }
  }

  // 2. R:R on the claimed numbers — same floors as the reversal gate (T1 >= 1:1, last >= 1:2).
  const { rrValues, failures: rrFailures } = checkRR(input.entry, input.stop, input.targets, input.direction, instrument)
  failures.push(...rrFailures)

  // 3. Session, Friday cutoff, news.
  //
  // Session fitness DOWNGRADED from a FAIL to a warning (2026-09-26, owner directive: "forex is a
  // 24hr market" -- mirrors validate-bos.ts's and validate-bos-intraday.ts's identical change made
  // earlier the same day; this gate was the one left out of that pass, closed here). Informational
  // only, same as every other conviction-style vote in this codebase -- session fitness affects HOW
  // GOOD a setup is, not whether it's a real, tradeable one, which the geometry re-detection and R:R
  // floors above already establish.
  //
  // The weekend guard (isFxMarketClosed) and the Friday cutoff below are UNCHANGED hard FAILs, and
  // deliberately NOT touched by this downgrade -- they are a genuinely different concern from session
  // fitness (which pair/session combination tends to trade well). isFxMarketClosed means candles
  // literally aren't printing right now, so nothing detected is a live setup at all; the Friday
  // cutoff exists so a position isn't opened right before the weekend gap (GBP_USD can rate BEST for
  // London and still get blocked at 18:00 UTC on a Friday) -- neither is a fitness preference, and
  // both stay blocking.
  const active = activeSessions(d.now)
  const sessionFitness = pairSessionFitness(instrument, active)
  if (sessionFitness === 'AVOID') {
    warnings.push(
      `Session fitness for ${instrument} is AVOID during the current session(s) [${active.join(', ')}] -- informational, not a block ("forex is a 24hr market").`,
    )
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
    // Post-event three-phase guard (news-phases.ts): a break-retest firing inside the impulse or
    // correction of a fresh high-impact release is momentum noise, not structure.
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
