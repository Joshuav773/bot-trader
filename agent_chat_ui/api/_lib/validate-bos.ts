import { fetchCandles } from './oanda.js'
import { fetchCalendar } from './forexfactory.js'
import { checkNews, checkRR } from './validate-setup.js'
import { newsPhaseGuard } from './news-phases.js'
import { findBosSetup, type BosSetup } from './bos.js'
import { structureDirection } from './swings.js'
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
  // True when the standard T1/T2 R:R check failed but a T2-only exit rescued the setup (see the
  // R:R block below). Callers that log this recommendation should record `targets` as [T2] only,
  // not the original [T1, T2] — T1 was never cleared as tradeable.
  rescuedViaT2?: boolean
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

  // 1b. Daily-structure agreement (added as a hard FAIL 2026-07-21, DOWNGRADED to a warning the
  // same day after multi-year re-measurement). The ~1yr backtest that justified the veto measured
  // +0.242R/65.5% win (148 trades, unfiltered) -> +0.367R/71.0% win (100 trades, filtered) -- a
  // real-looking +0.125R gain. Re-run over ~3.2 years (scripts/backtest-daily-t2-multiyear.mts):
  // the gain collapses to +0.021R (statistical noise, not the +0.125R the 1yr window showed) while
  // still cutting 35% of trades (175 -> 113) and costing ~66R of total profit over the window --
  // the 1yr result was a regime-specific artifact (that year happened to be a historically weak
  // BOS year overall, +0.242R vs the multi-year baseline's +1.107R), not a durable edge. The one
  // thing that DID hold up: per-pair max drawdown improved in 8 of 11 pairs (e.g. AUD_JPY 5.89R ->
  // 1.19R) -- a real risk-shape effect, just not a returns one. So this stays wired as INFORMATION
  // (a warning the model and the recommendation record can see), never a block, matching every
  // other conviction-style vote in this codebase (conviction.ts's own hard rule: nothing gates
  // except independently re-detecting the claimed setup and the R:R/session/news floors). Network
  // failure also degrades to a warning, same as the calendar fetch below.
  if (setup) {
    try {
      const daily = await d.fetchCandles(instrument, 'D', { count: 120 })
      const bias = structureDirection(daily.filter((c) => c.complete !== false))
      if (bias && bias !== setup.direction) {
        warnings.push(
          `Daily structure is ${bias} (last two swing highs and lows both ${bias === 'LONG' ? 'rising' : 'falling'}) -- ` +
            `this ${setup.direction} setup opposes it. Historically this narrows drawdowns more than it changes expectancy (multi-year measured) -- context, not a block.`,
        )
      }
    } catch (err) {
      warnings.push(`Could not fetch Daily candles -- higher-timeframe structure agreement unchecked: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 2. R:R floors — same as every other gate (T1 >= 1:1, last target >= 1:2). T2-EXIT RESCUE
  // (added 2026-07-21, multi-year confirmed): setups that fail this floor on the full [T1, T2]
  // array were previously discarded outright. Measured population (~3.2yr, 11 pairs, session-
  // gated exactly as this rescue applies): that population wins 83.5% at T1 but pays only
  // +0.122R — thin targets are exactly what the floor exists to catch — yet the IDENTICAL trades
  // exited at T2 instead pay +0.598R over 198 trades (65.7% win), positive on 9 of 11 pairs
  // (USD_CAD and GBP_JPY negative — disclosed, not excluded). So: if the full-target check fails,
  // retry treating T2 alone as the only target; if THAT clears the same floors, rescue the setup
  // rather than discard it — but the ticket becomes T2-only (T1 is never presented as reachable).
  let rrValues: (number | null)[]
  const fullCheck = checkRR(input.entry, input.stop, input.targets, input.direction, instrument)
  let rescuedViaT2 = false
  if (fullCheck.failures.length === 0) {
    rrValues = fullCheck.rrValues
  } else if (input.targets.length >= 2) {
    const t2Only = checkRR(input.entry, input.stop, [input.targets[1]], input.direction, instrument)
    if (t2Only.failures.length === 0) {
      rescuedViaT2 = true
      rrValues = t2Only.rrValues
      warnings.push(
        `Rescued via T2: the full T1/T2 R:R check failed, but T2 alone clears the floors. Ticket target is T2 only (${input.targets[1]}) — ` +
          `T1 is not a reachable exit for this entry. MEASURED WARNING, disclose this whenever you present a rescued ticket: ` +
          `Round 7's +0.598R/65.7%-win figure for this population was an IDEALIZED-FILL number and did not survive ` +
          `realistic-fill re-measurement. Re-measured 2026-09-26 over ~3.3yr/11 pairs on the corrected target ladder, ` +
          `the rescued subgroup pays +1.151R/45.5% win at an idealized fill but -0.772R at only 10.0% win once filled at ` +
          `the next candle's open with the 10-pip drift gate applied (20 trades, -15.4R total) — and that subgroup alone ` +
          `accounts for the ENTIRE realistic-fill gap between the old and new target ladders on H4 (the 91 non-rescued ` +
          `trades are unchanged at -0.002R avg). Mechanism: a rescued ticket is by construction the thinnest geometry ` +
          `(rrT1 just under 1.0) aiming at the farthest target, so a few pips of entry drift destroys it. Treat a rescued ` +
          `ticket as INFORMATION, not as a green-light of the same standing as an unrescued PASS.`,
      )
    } else {
      rrValues = fullCheck.rrValues
      failures.push(...fullCheck.failures)
    }
  } else {
    rrValues = fullCheck.rrValues
    failures.push(...fullCheck.failures)
  }

  // 3. Session, Friday cutoff, news (pre-event window + post-event three-phase guard).
  //
  // Session fitness DOWNGRADED from a FAIL to a warning (2026-09-26, owner directive: "forex is a
  // 24hr market" -- signals should surface across all sessions, not be silently dropped at the
  // gate for trading a pair outside its historically-favored window). This is informational, same
  // as the Daily-structure-agreement check above and every other conviction-style vote in this
  // codebase -- session fitness affects HOW GOOD a setup is, not whether it's a real, tradeable
  // setup, which is what the geometry re-detection and R:R floors above already establish. The
  // weekend guard (isFxMarketClosed) and the Friday cutoff below are UNCHANGED hard FAILs -- those
  // are genuine "the market context makes this not a live setup at all" blocks, not a fitness
  // preference, and stay that way.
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
    ...(rescuedViaT2 ? { rescuedViaT2 } : {}),
  }
}
