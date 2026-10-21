import type Anthropic from '@anthropic-ai/sdk'
import { pips, pipSize, rr, spreadPips as computeSpreadPips, typicalSpreadPips, type Direction } from './trade-math.js'
import { fetchCandles, fetchPrice, type Candle } from './oanda.js'
import { fetchCalendar, type CalendarEvent } from './forexfactory.js'
import { activeSessions, isFridayCutoff, isFxMarketClosed, nextBestSession, pairSessionFitness, type Fitness, type SessionName } from './trading-sessions.js'
import { checkZoneChopDecay, deriveProvisionalSwingOriginZone, deriveSwingOriginZone, isDistributing } from './swings.js'
import { checkPhase3Exhaustion, newsPhaseGuard } from './news-phases.js'
import { parseLabeledTime } from './clock.js'
import { isDoji } from './indicators.js'

// The code-enforced gate: pip arithmetic, R:R, and the strategy's hard blocks become code here.
// The model proposes a setup, this disposes of it. Built specifically to catch the failure mode
// of the 2026-07-10 GBP/USD loss -- a bad R:R and a distribution pattern both got waved through
// in prose. See docs/forex-reliability-plan.md.

export interface ValidateSetupInput {
  instrument: string
  direction: Direction
  structureClaim: string
  zone: { lo: number; hi: number }
  factors: { name: string; level: number }[]
  entry: number
  stop: number
  targets: number[]
  rejectionCandleTime: string
}

export interface ValidateSetupResult {
  verdict: 'PASS' | 'FAIL'
  effectiveScore: number
  failures: string[]
  warnings: string[]
  computed: {
    rrT1: number | null
    rrT2: number | null
    rrT3: number | null
    spreadPips: number | null
    stopPips: number
  }
  sessionFitness: Fitness
  activeSessions: SessionName[]
  nextBestSession?: { session: SessionName; startsInHours: number; startUtc: number; startsAt: string }
}

// ── Constants (tune later) ──────────────────────────────────────────────

// How far a claimed entry may sit from the gate's own independently re-detected entry before the
// setup is refused. EXPORTED as the single source of truth: this was independently redefined as a
// local `const` in FOUR files (validate-bos.ts, validate-bos-intraday.ts, validate-continuation.ts,
// and notify.ts when live drift disclosure was added 2026-10-01). Four copies of a threshold that
// must agree is a silent-divergence bug waiting to happen -- notify.ts tells the owner "past the
// N-pip tolerance the entry gate enforces", so if its copy ever drifts from the gates' copy the
// email states a falsehood about what the gate will do. Collapsed to one definition 2026-10-01.
// Live-observed drift for context (owner's own trades): break_retest ~0 pips (#10), bos/bos_intraday
// 11.2 and 28.6 pips (#8/#9 -- the latter's ticket never triggered at all).
export const ENTRY_TOLERANCE_PIPS = 10

const RR_T1_MIN = 1.0
const RR_LAST_TARGET_MIN = 2.0
const MIN_SCORE = 2
const MIN_SCORE_LIVE = 3
const NEWS_PRE_EVENT_MIN = 30
const NEWS_HOLD_WINDOW_HOURS = 13 // midpoint of the plan's "~12-14h" hold window
const REJECTION_WICK_MULTIPLE = 1.5
const REJECTION_TIME_TOLERANCE_MIN = 30

// ── Pure checks (independently unit-testable, no I/O) ───────────────────

export function checkRR(
  entry: number,
  stop: number,
  targets: number[],
  direction: Direction,
  // When the instrument is provided, the floors are ALSO enforced on spread-adjusted NET reward
  // (2026-07-17): the cost-corrected shootout's starkest finding was AUD_JPY BOS winning 64.3% of
  // trades and still losing money -- small target ranges eaten by a 3-pip spread the gates never
  // modeled. Gross R:R stays the reported number (it describes the market geometry); the net
  // check is what stops a thin-target setup from green-lighting on arithmetic that ignores the
  // broker. Optional so existing pure-math callers/tests are unaffected until they opt in.
  instrument?: string,
): { rrValues: (number | null)[]; failures: string[] } {
  const failures: string[] = []
  const rrValues = targets.map((t) => {
    try {
      return rr(entry, stop, t, direction)
    } catch {
      return null
    }
  })

  const rrT1 = rrValues[0] ?? null
  if (rrT1 === null || rrT1 < RR_T1_MIN) {
    failures.push(
      `rrT1 < 1.0 (computed ${rrT1 === null ? 'invalid geometry' : rrT1.toFixed(3)}, required >= ${RR_T1_MIN.toFixed(1)}).`,
    )
  }
  const lastRR = rrValues.length ? rrValues[rrValues.length - 1] : null
  if (lastRR === null || lastRR < RR_LAST_TARGET_MIN) {
    failures.push(
      `rrLastTarget < 2.0 (computed ${lastRR === null ? 'invalid geometry' : lastRR.toFixed(3)}, required >= ${RR_LAST_TARGET_MIN.toFixed(1)}).`,
    )
  }

  if (instrument && failures.length === 0) {
    const spread = typicalSpreadPips(instrument)
    const size = pipSize(instrument)
    const riskPips = Math.abs(entry - stop) / size
    const netRR = (t: number) => {
      const rewardPips = Math.abs(t - entry) / size
      return riskPips > 0 ? (rewardPips - spread) / riskPips : null
    }
    const netT1 = netRR(targets[0])
    if (netT1 === null || netT1 < RR_T1_MIN) {
      failures.push(
        `NET rrT1 < 1.0 after ~${spread}-pip round-trip spread (computed ${netT1 === null ? 'invalid' : netT1.toFixed(3)}) -- the target is too thin to survive real transaction cost.`,
      )
    }
    const netLast = netRR(targets[targets.length - 1])
    if (netLast === null || netLast < RR_LAST_TARGET_MIN) {
      failures.push(
        `NET rrLastTarget < 2.0 after ~${spread}-pip round-trip spread (computed ${netLast === null ? 'invalid' : netLast.toFixed(3)}).`,
      )
    }
  }

  return { rrValues, failures }
}

export function checkZoneFactors(
  factors: { name: string; level: number }[],
  zone: { lo: number; hi: number },
): { effectiveScore: number; droppedFactors: string[]; failures: string[] } {
  const lo = Math.min(zone.lo, zone.hi)
  const hi = Math.max(zone.lo, zone.hi)
  const inZone = factors.filter((f) => f.level >= lo && f.level <= hi)
  const dropped = factors.filter((f) => !(f.level >= lo && f.level <= hi))
  const effectiveScore = inZone.length
  const minScore = process.env.OANDA_TRADING_ENV === 'live' ? MIN_SCORE_LIVE : MIN_SCORE
  const failures: string[] = []
  if (effectiveScore < minScore) {
    failures.push(
      `Effective confluence score ${effectiveScore} < required ${minScore}` +
        (dropped.length ? ` (dropped ${dropped.length} factor(s) outside the zone: ${dropped.map((f) => f.name).join(', ')}).` : '.'),
    )
  }
  return { effectiveScore, droppedFactors: dropped.map((f) => f.name), failures }
}

export function checkRejectionCandle(
  candle: Candle,
  priorCandle: Candle,
  direction: Direction,
): { pass: boolean; reason?: string } {
  if (!candle.complete) {
    return { pass: false, reason: 'Claimed rejection candle is not yet complete (still forming) -- cannot confirm.' }
  }
  const body = Math.abs(candle.close - candle.open)
  // Doji gate (2026-07-29, agents/forex-trader/context/01_FUNDAMENTALS.md:174 "Doji = ignore --
  // no directional conviction"). isDoji (indicators.ts) is the SAME function all six candlestick
  // pattern detectors in that file already apply -- its threshold is body/range < 10%
  // (DOJI_BODY_RATIO), a STRICT less-than, so a candle sitting exactly at 10% is NOT flagged; a
  // zero-range candle (high === low) is always a doji since there's no ratio to compute. Before
  // this fix, the wick check below was the ONLY test applied here, and since body = |close -
  // open|, a near-zero body satisfies "wick >= 1.5x body" almost trivially -- a near-doji with a
  // marginally positive body passed this gate on essentially any wick length. This makes the gate
  // STRICTER (the conservative direction): a doji now fails outright, before the wick/close checks
  // even run. This is NOT the "engulfing OR long lower wick" relaxation measured and REJECTED
  // 2026-07-17 (-0.149R over 90 trades, see CLAUDE.md round-2 shootout) -- that would have ADMITTED
  // more candles (engulfing shapes without a long wick); this REJECTS more candles (dojis that were
  // previously sneaking through on a technicality). Blast radius is small: reversal-type entries
  // are already disabled in recommendations.ts (measured -0.458R, round 3), so today this only
  // affects at-zone scan display and the disabled reversal gate's own preview, not a live-enterable
  // path.
  if (isDoji(candle)) {
    const range = candle.high - candle.low
    const ratio = range === 0 ? 0 : body / range
    return {
      pass: false,
      reason:
        `Claimed rejection candle is a doji (body ${body.toFixed(5)} / range ${range.toFixed(5)} = ` +
        `${(ratio * 100).toFixed(1)}% of range, below the 10% doji threshold [DOJI_BODY_RATIO]) -- ` +
        `no directional conviction, cannot confirm a rejection.`,
    }
  }
  if (direction === 'LONG') {
    const lowerWick = Math.min(candle.open, candle.close) - candle.low
    const qualifies = lowerWick >= REJECTION_WICK_MULTIPLE * body && candle.close > candle.open && candle.close > priorCandle.open
    return qualifies
      ? { pass: true }
      : {
          pass: false,
          reason:
            `Claimed bullish rejection candle does not qualify (lower wick ${lowerWick.toFixed(5)} vs ` +
            `${(REJECTION_WICK_MULTIPLE * body).toFixed(5)} required [1.5x body ${body.toFixed(5)}], ` +
            `close ${candle.close} vs open ${candle.open}, prior open ${priorCandle.open}).`,
        }
  }
  const upperWick = candle.high - Math.max(candle.open, candle.close)
  const qualifies = upperWick >= REJECTION_WICK_MULTIPLE * body && candle.close < candle.open && candle.close < priorCandle.open
  return qualifies
    ? { pass: true }
    : {
        pass: false,
        reason:
          `Claimed bearish rejection candle does not qualify (upper wick ${upperWick.toFixed(5)} vs ` +
          `${(REJECTION_WICK_MULTIPLE * body).toFixed(5)} required [1.5x body ${body.toFixed(5)}], ` +
          `close ${candle.close} vs open ${candle.open}, prior open ${priorCandle.open}).`,
      }
}

export function checkStopBeyondZone(
  zoneCandles: Candle[],
  zone: { lo: number; hi: number },
  stop: number,
  direction: Direction,
): { pass: boolean; reason?: string } {
  const lo = Math.min(zone.lo, zone.hi)
  const hi = Math.max(zone.lo, zone.hi)
  const touching = zoneCandles.filter((c) => c.low <= hi && c.high >= lo)
  if (touching.length === 0) {
    return { pass: false, reason: "No candles found overlapping the claimed zone -- can't verify the stop is beyond the wick extreme." }
  }
  if (direction === 'LONG') {
    const extreme = Math.min(...touching.map((c) => c.low))
    return stop < extreme
      ? { pass: true }
      : { pass: false, reason: `Stop (${stop}) is not beyond the zone's wick extreme low (${extreme}) -- sits inside the zone's tested range.` }
  }
  const extreme = Math.max(...touching.map((c) => c.high))
  return stop > extreme
    ? { pass: true }
    : { pass: false, reason: `Stop (${stop}) is not beyond the zone's wick extreme high (${extreme}) -- sits inside the zone's tested range.` }
}

// Zone-drift guard: the model supplies the zone it's claiming, and on 2026-07-14 it silently
// widened a broken scanner zone (1.33839-1.34120 -> 1.34085-1.34509) mid-session to keep a
// short thesis alive after price closed above the original zone top. Tie the claimed zone to
// the mechanical swing-origin zone derived from the same H4 data: zero overlap is a FAIL,
// and a claimed zone mostly outside the mechanical one is a WARN (redrawn/widened).
// The claimed zone is accepted if it matches EITHER the confirmed swing-origin zone OR the
// provisional (freshest-swing) one — full fractal confirmation lags ~8h on H4, and on
// 2026-07-15 that lag made this check FAIL the day's one genuine base (EUR/USD 1.1406) while
// pointing at a stale zone 170 pips lower.
export function checkZoneOrigin(
  claimed: { lo: number; hi: number },
  derived: { lo: number; hi: number } | undefined,
  provisional?: { lo: number; hi: number },
): { failures: string[]; warnings: string[] } {
  const candidates = [derived, provisional].filter((z): z is { lo: number; hi: number } => !!z)
  if (candidates.length === 0) return { failures: [], warnings: [] }
  const cLo = Math.min(claimed.lo, claimed.hi)
  const cHi = Math.max(claimed.lo, claimed.hi)
  const overlaps = candidates.map((z) => Math.max(0, Math.min(cHi, z.hi) - Math.max(cLo, z.lo)))
  const bestOverlap = Math.max(...overlaps)
  const zonesStr = candidates.map((z) => `${z.lo}-${z.hi}`).join(' or ')
  if (bestOverlap === 0) {
    return {
      failures: [
        `Zone-origin rule: claimed zone ${cLo}-${cHi} does not overlap any mechanical swing-origin zone (${zonesStr}) derived from current H4 candles — this is not a real demand/supply base.`,
      ],
      warnings: [],
    }
  }
  const claimedHeight = cHi - cLo
  if (claimedHeight > 0 && bestOverlap / claimedHeight < 0.5) {
    return {
      failures: [],
      warnings: [
        `Zone-origin: claimed zone ${cLo}-${cHi} extends well beyond the mechanical swing-origin zone(s) (${zonesStr}) — it looks redrawn/widened. Justify the extension explicitly or use the scanner's zone.`,
      ],
    }
  }
  return { failures: [], warnings: [] }
}

export function checkNews(
  events: CalendarEvent[],
  currencies: string[],
  now: Date,
): { failures: string[]; warnings: string[] } {
  const failures: string[] = []
  const warnings: string[] = []
  const upperCurrencies = currencies.map((c) => c.toUpperCase())
  for (const e of events) {
    if (!upperCurrencies.includes((e.country ?? '').toUpperCase())) continue
    if ((e.impact ?? '').toLowerCase() !== 'high') continue
    const eventTime = new Date(e.date)
    if (Number.isNaN(eventTime.getTime())) continue
    const minutesUntil = (eventTime.getTime() - now.getTime()) / 60000
    if (minutesUntil >= 0 && minutesUntil <= NEWS_PRE_EVENT_MIN) {
      failures.push(`High-impact ${e.country} event "${e.title}" fires in ${minutesUntil.toFixed(0)} min -- inside the ${NEWS_PRE_EVENT_MIN}-min no-entry window.`)
    } else if (minutesUntil > NEWS_PRE_EVENT_MIN && minutesUntil <= NEWS_HOLD_WINDOW_HOURS * 60) {
      warnings.push(
        `High-impact ${e.country} event "${e.title}" lands within the likely hold window (in ${(minutesUntil / 60).toFixed(1)}h) -- do not hold through news without a plan.`,
      )
    }
  }
  return { failures, warnings }
}

// ── Orchestrator ─────────────────────────────────────────────────────────
// I/O is injected via `deps` so the pure logic above can be exercised deterministically in
// tests without live OANDA/ForexFactory calls; the real implementations are the defaults.

export interface ValidateSetupDeps {
  fetchCandles: typeof fetchCandles
  fetchCalendar: typeof fetchCalendar
  fetchPrice: typeof fetchPrice
  now: Date
}

const defaultDeps: ValidateSetupDeps = {
  fetchCandles,
  fetchCalendar,
  fetchPrice,
  now: new Date(),
}

export async function validateSetup(
  input: ValidateSetupInput,
  deps: Partial<ValidateSetupDeps> = {},
): Promise<ValidateSetupResult> {
  const d = { ...defaultDeps, ...deps }
  const instrument = input.instrument.toUpperCase()
  const failures: string[] = []
  const warnings: string[] = []

  // 1. R:R
  const { rrValues, failures: rrFailures } = checkRR(input.entry, input.stop, input.targets, input.direction, instrument)
  failures.push(...rrFailures)

  // 2. Zone-factor score
  const { effectiveScore, failures: scoreFailures } = checkZoneFactors(input.factors, input.zone)
  failures.push(...scoreFailures)

  // 3. Rejection candle (H1, fetched around the claimed timestamp)
  try {
    // parseLabeledTime, not new Date(): candle lines are rendered in the user's zone with a
    // suffix ("2026-07-14 09:00EDT") and the model copies them verbatim — a bare `new Date`
    // would read the wall time as server-local.
    const rejTime = parseLabeledTime(input.rejectionCandleTime)
    const from = new Date(rejTime.getTime() - 2 * 3600 * 1000).toISOString()
    const to = new Date(rejTime.getTime() + 3600 * 1000).toISOString()
    const h1Candles = (await d.fetchCandles(instrument, 'H1', { from, to })).sort(
      (a, b) => new Date(a.time).getTime() - new Date(b.time).getTime(),
    )
    const targetIdx = h1Candles.findIndex((c) => Math.abs(new Date(c.time).getTime() - rejTime.getTime()) < REJECTION_TIME_TOLERANCE_MIN * 60 * 1000)
    if (targetIdx <= 0) {
      failures.push("Could not locate the claimed rejection candle (or its prior candle) from OANDA H1 data.")
    } else {
      const rejCheck = checkRejectionCandle(h1Candles[targetIdx], h1Candles[targetIdx - 1], input.direction)
      if (!rejCheck.pass) failures.push(rejCheck.reason!)
    }
  } catch (err) {
    failures.push(`Rejection-candle check errored: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 4 & 8. Stop-beyond-zone-extreme and distribution guard both read recent H4 candles.
  let h4Candles: Candle[] = []
  try {
    h4Candles = await d.fetchCandles(instrument, 'H4', { count: 100 })
  } catch (err) {
    failures.push(`Could not fetch H4 candles for zone/distribution checks: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (h4Candles.length > 0) {
    const zoneCheck = checkStopBeyondZone(h4Candles, input.zone, input.stop, input.direction)
    if (!zoneCheck.pass) failures.push(zoneCheck.reason!)

    const originCheck = checkZoneOrigin(
      input.zone,
      deriveSwingOriginZone(h4Candles, input.direction),
      deriveProvisionalSwingOriginZone(h4Candles, input.direction),
    )
    failures.push(...originCheck.failures)
    warnings.push(...originCheck.warnings)

    const currentPrice = h4Candles[h4Candles.length - 1].close
    if (isDistributing(h4Candles, input.direction, currentPrice)) {
      failures.push(
        `Distribution guard: the last 3 H4 swing ${input.direction === 'LONG' ? 'highs are successively lower' : 'lows are successively higher'} ` +
          `while price sits within 25% of the most recent swing extreme -- this reads as ${input.direction === 'LONG' ? 'distribution' : 'accumulation'}, not a healthy ${input.direction === 'LONG' ? 'demand' : 'supply'} base.`,
      )
    }
  }

  // 4b. Chop-decay: independent re-check (a model could claim a zone directly via
  // log_recommendation without it ever passing through run_confluence_scan's own chop filter).
  // Separate H1 fetch (count, not the rejection-candle's narrow from/to window) — see swings.ts.
  // Hoisted to outer scope (not just try-local) because section 6 below reuses this SAME H1 series
  // for the Phase-3 exhaustion check (news-phases.ts) instead of issuing a second fetch for data
  // this function already has.
  let recentH1: Candle[] = []
  try {
    recentH1 = await d.fetchCandles(instrument, 'H1', { count: 30 })
    const chop = checkZoneChopDecay(recentH1, input.zone)
    if (chop.decayed) failures.push(`Chop-decay guard: ${chop.reason}`)
  } catch (err) {
    warnings.push(`Could not fetch recent H1 candles for the chop-decay check: ${err instanceof Error ? err.message : String(err)}`)
  }

  // 5. Session + Friday cutoff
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
  const nextBest = sessionFitness !== 'BEST' ? nextBestSession(instrument, d.now) : undefined

  // 6. News proximity — upcoming events (checkNews: 30-min pre-event FAIL, hold-window WARN)
  // plus the post-event three-phase guard (news-phases.ts, added 2026-07-16): entering during
  // the IMPULSE or CORRECTION phase of a just-released high-impact event is the exact shape of
  // the 2026-07-02 NFP loss ("the peak is NOT the finish").
  try {
    const currencies = instrument.split('_')
    const events = await d.fetchCalendar('this')
    const newsCheck = checkNews(events, currencies, d.now)
    failures.push(...newsCheck.failures)
    warnings.push(...newsCheck.warnings)
    const phaseCheck = newsPhaseGuard(events, currencies, d.now)
    if (phaseCheck.blocked && phaseCheck.reason) failures.push(`News-phase guard: ${phaseCheck.reason}`)

    // Phase-3 exhaustion (2026-07-29): checkPhase3Exhaustion (news-phases.ts) implements the check
    // named in the strategy doc's own hard-blocks table (02_CONFLUENCE_STRATEGY.md:97 -- block a
    // news-day spike-direction entry mid-correction when there's "no confirmed higher-low/
    // exhaustion") but was fully built and unit-tested and never called by anything (verified zero
    // non-test importers). Today `newsPhaseGuard` above applies a blanket block across the whole
    // IMPULSE/CORRECTION window regardless of exhaustion. Wiring checkPhase3Exhaustion as a REAL
    // relaxation -- permitting entry once exhaustion IS confirmed -- would LOOSEN that blanket
    // block and is explicitly OUT OF SCOPE: it needs its own measurement first, same as every
    // other gate change in this codebase (see the round-by-round backtest log in CLAUDE.md). So
    // this only ever pushes a warning -- visible and auditable for the model/journal, NEVER a
    // failures[] entry, and it can never flip `verdict` since the blanket block above (or its
    // absence) is computed independently and first. Only evaluated when there's a relevant
    // fresh/continuation-window high-impact event for this pair (phaseCheck.phase is set) --
    // outside a news context "is a higher-low forming" is just noise about an irrelevant chart
    // read. Reuses `recentH1` (the same H1 series already fetched for the chop-decay check above)
    // rather than a second fetch.
    if (phaseCheck.phase && recentH1.length > 0) {
      const phase3 = checkPhase3Exhaustion(input.direction, recentH1, input.zone)
      warnings.push(
        phase3.confirmed
          ? `Phase-3 exhaustion confirmed (zone reached, H1 rejection candle closed at it, ${input.direction === 'LONG' ? 'higher-low' : 'lower-high'} forming) -- informational only, does not override the news-phase block above if one applies.`
          : `Phase-3 exhaustion NOT confirmed (missing: ${phase3.missing.join(', ')}) -- informational only.`,
      )
    }
  } catch (err) {
    warnings.push(`Could not fetch the economic calendar -- news proximity unchecked: ${err instanceof Error ? err.message : String(err)}`)
  }

  // Spread readout -- best-effort, not gating.
  let spreadPipsValue: number | null = null
  try {
    const { bid, ask } = await d.fetchPrice(instrument)
    if (Number.isFinite(bid) && Number.isFinite(ask)) spreadPipsValue = computeSpreadPips(instrument, bid, ask)
  } catch {
    // best-effort
  }

  const stopPips = Math.abs(pips(instrument, input.entry, input.stop))

  return {
    verdict: failures.length === 0 ? 'PASS' : 'FAIL',
    effectiveScore,
    failures,
    warnings,
    computed: {
      rrT1: rrValues[0] ?? null,
      rrT2: rrValues[1] ?? null,
      rrT3: rrValues[2] ?? null,
      spreadPips: spreadPipsValue,
      stopPips,
    },
    sessionFitness,
    activeSessions: active,
    ...(nextBest ? { nextBestSession: nextBest } : {}),
  }
}

// ── Tool schema ──────────────────────────────────────────────────────────

export const VALIDATE_SETUP_TOOLS: Anthropic.Tool[] = [
  {
    name: 'validate_setup',
    description:
      'Run the code-enforced gate on a proposed setup (R:R, in-zone factor score, rejection candle + zone wick ' +
      'extremes from real OANDA data, session fitness, Friday cutoff, news proximity, distribution guard). Use it ' +
      'to preview/iterate before log_recommendation. FAIL = the setup cannot be presented as enterable; the gate ' +
      'outranks your own read.',
    input_schema: {
      type: 'object' as const,
      properties: {
        instrument: { type: 'string', description: 'OANDA instrument code, e.g. GBP_USD.' },
        direction: { type: 'string', enum: ['LONG', 'SHORT'] },
        structureClaim: { type: 'string', description: 'Your H4/Daily structure read, e.g. "HH/HL" or "LH/LL".' },
        zone: {
          type: 'object',
          properties: { lo: { type: 'number' }, hi: { type: 'number' } },
          required: ['lo', 'hi'],
        },
        factors: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, level: { type: 'number' } },
            required: ['name', 'level'],
          },
          description: 'Each confluence factor and the exact price level it sits at.',
        },
        entry: { type: 'number' },
        stop: { type: 'number' },
        targets: { type: 'array', items: { type: 'number' }, description: '[T1, T2, T3] in order.' },
        rejectionCandleTime: { type: 'string', description: 'Timestamp of the H1 candle you are claiming as the rejection trigger — copy the candle line\'s timeLocal verbatim including its zone suffix (e.g. "2026-07-14 09:00EDT"); ISO UTC also accepted.' },
      },
      required: ['instrument', 'direction', 'structureClaim', 'zone', 'factors', 'entry', 'stop', 'targets', 'rejectionCandleTime'],
    },
  },
]

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeValidateSetupTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name !== 'validate_setup') return { content: `Unknown tool: ${name}`, is_error: true }
  try {
    const result = await validateSetup(input as unknown as ValidateSetupInput)
    return { content: JSON.stringify(result), is_error: result.verdict === 'FAIL' }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `validate_setup error: ${message}`, is_error: true }
  }
}

const VALIDATE_SETUP_AGENTS = new Set(['forex-trader'])

export function getValidateSetupTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!VALIDATE_SETUP_AGENTS.has(agentId)) return undefined
  return VALIDATE_SETUP_TOOLS
}
