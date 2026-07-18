import { fetchCandles } from './oanda.js'
import { fetchCalendar } from './forexfactory.js'
import { checkNews, checkRR } from './validate-setup.js'
import { newsPhaseGuard } from './news-phases.js'
import { findBosSetup, type BosSetup } from './bos.js'
import { activeSessions, isFridayCutoff, isFxMarketClosed, pairSessionFitness, type Fitness, type SessionName } from './trading-sessions.js'
import { pipSize, type Direction } from './trade-math.js'

// The code-enforced gate for BOS first-entry setups — the third sanctioned entry type, enabled
// 2026-07-16 after the round-2 shootout (scripts/backtest-full.mts) measured it at +0.308R over
// 159 trades / 66% win rate — the strongest aggregate of any entry type tested (break-retest:
// +0.151R; reversal: −0.496R). Same design as validate-continuation.ts: the model CLAIMS a
// setup, this re-detects it independently from live candles and rejects what it can't verify.

export interface ValidateBosInput {
  instrument: string
  direction: Direction
  entry: number
  stop: number
  targets: number[]
}

export interface ValidateBosResult {
  verdict: 'PASS' | 'FAIL'
  failures: string[]
  warnings: string[]
  computed: { rrT1: number | null; rrLast: number | null }
  setup?: BosSetup
  sessionFitness: Fitness
  activeSessions: SessionName[]
}

const ENTRY_TOLERANCE_PIPS = 10

export interface ValidateBosDeps {
  fetchCandles: typeof fetchCandles
  fetchCalendar: typeof fetchCalendar
  now: Date
}

const defaultDeps: ValidateBosDeps = { fetchCandles, fetchCalendar, now: new Date() }

export async function validateBos(
  input: ValidateBosInput,
  deps: Partial<ValidateBosDeps> = {},
): Promise<ValidateBosResult> {
  const d = { ...defaultDeps, ...deps }
  const instrument = input.instrument.toUpperCase()
  const failures: string[] = []
  const warnings: string[] = []

  // 1. Independent server-side re-detection (bos.ts trusts callers to pass closed candles).
  let setup: BosSetup | undefined
  try {
    const h4 = await d.fetchCandles(instrument, 'H4', { count: 150 })
    setup = findBosSetup(instrument, h4.filter((c) => c.complete !== false))
  } catch (err) {
    failures.push(`Could not fetch candles for BOS re-detection: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (!setup) {
    if (failures.length === 0) {
      failures.push('No fresh BOS first-entry setup detected server-side (structure break by two full closes -> first counter-swing within the freshness window). The claimed setup does not exist in the candles.')
    }
  } else {
    if (setup.direction !== input.direction) {
      failures.push(`Detected BOS setup is ${setup.direction}, claimed ${input.direction}.`)
    }
    const tolerance = ENTRY_TOLERANCE_PIPS * pipSize(instrument)
    if (Math.abs(input.entry - setup.entry) > tolerance) {
      failures.push(
        `Claimed entry ${input.entry} is more than ${ENTRY_TOLERANCE_PIPS} pips from the detected setup's entry ${setup.entry} — use the detected numbers.`,
      )
    }
  }

  // 2. R:R floors — same as every other gate (T1 >= 1:1, last target >= 1:2).
  const { rrValues, failures: rrFailures } = checkRR(input.entry, input.stop, input.targets, input.direction, instrument)
  failures.push(...rrFailures)

  // 3. Session, Friday cutoff, news (pre-event window + post-event three-phase guard).
  const active = activeSessions(d.now)
  const sessionFitness = pairSessionFitness(instrument, active)
  if (sessionFitness === 'AVOID') {
    failures.push(`Session fitness for ${instrument} is AVOID during the current session(s) [${active.join(', ')}].`)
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
