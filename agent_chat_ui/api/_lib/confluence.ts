import type Anthropic from '@anthropic-ai/sdk'
import { pips, pipSize, rr, type Direction } from './trade-math.js'
import { fetchCandles, fetchPrice, type Candle } from './oanda.js'
import { fetchCalendar } from './forexfactory.js'
import { activeSessions, isFridayCutoff, nextBestSession, pairSessionFitness, type Fitness, type SessionName } from './trading-sessions.js'
import { checkZoneChopDecay, checkZoneReachability, checkZoneStructureBreak, deriveProvisionalSwingOriginZone, deriveSwingOriginZone, findSwingHighs, findSwingLows, isDistributing, structureDirection, type SwingPoint } from './swings.js'
import { checkNews, checkRejectionCandle } from './validate-setup.js'
import { findBreakRetest, type BreakRetestSetup } from './continuation.js'
import { findBosSetup, INTRADAY_ATR_STOP_FLOOR, INTRADAY_ENTRY_FRESHNESS_WINDOW, type BosSetup } from './bos.js'
import { findXabcdPatterns, type HarmonicPattern } from './harmonics.js'
import { formatConviction, gradeSetup, type ConvictionGrade } from './conviction.js'
import { checkMomentumContradiction } from './indicators.js'

// Mechanical confluence scanner — a second opinion the model can't out-talk. Ports the fractal
// swing -> structure -> zone -> fib/trendline/wick-S-R -> rejection-candle pipeline prototyped
// and verified live against OANDA on 2026-07-13 (confluence_scan.py, scan_v2.py). Output shape
// mirrors validate_setup's input shape closely on purpose, so a scan result flows straight into
// the gate without reshaping. See docs/forex-reliability-plan.md, Phase 3.
//
// Zone-origin rule (non-negotiable): a zone is ALWAYS anchored at the origin candle of the most
// recent swing low (longs) / swing high (shorts) — a real H4 demand/supply base — never at an
// intermediate fib level of the latest micro-leg. This is the fix for the 2026-07-10 killer: the
// agent's zone (1.34000-1.34180) was a fib pullback level near a descending swing-high sequence,
// not a genuine demand base (which sat down at ~1.338).

const FIB_RATIOS = [0.382, 0.5, 0.618, 0.786, 0.886]
const MIN_SCORE = 2
const STOP_BUFFER_PIPS = 5

export type ScanVerdict = 'NO_TRADE' | 'MARKUP_ONLY' | 'AT_ZONE' | 'SETUP_WATCH'

export interface PairScanResult {
  pair: string
  mid: number
  structure: 'BULLISH' | 'BEARISH' | 'CONSOLIDATION' | 'INSUFFICIENT'
  direction?: Direction
  // Daily-timeframe structure bias (structureDirection over Daily candles) — information only,
  // never a gate (2026-08-06 USD/CHF miss: scanPair's H4 fractal swings called SHORT while Daily
  // was unambiguously LONG — rising highs AND rising lows — and price broke the zone ceiling
  // within 2 hours with no caveat surfaced anywhere in the scan). undefined when the Daily fetch
  // failed (see the matching "unchecked" reason) or Daily itself has insufficient swing data.
  // Mirrors validate-bos.ts's Daily-structure warning, which is a code-enforced FAIL-to-warning
  // downgrade after a multi-year remeasurement found the hard-block gain was statistical noise —
  // this scanner-level annotation was never wired at all until now.
  dailyStructure?: Direction
  sessionFitness: Fitness
  activeSessions: SessionName[]
  nextBestSession?: { session: SessionName; startsInHours: number; startUtc: number }
  zone?: { lo: number; hi: number }
  // Which swing the zone is anchored at: 'confirmed' = full 5-bar fractal; 'provisional' = the
  // freshest swing (full left leg, only one right-side candle so far — real but not final).
  zoneBasis?: 'confirmed' | 'provisional'
  factors: { name: string; level: number }[]
  score: number
  distanceToZonePips?: number
  atZoneNow: boolean
  rejectionCandle?: { pass: boolean; reason?: string }
  distributionWarning?: string
  computed?: { entry: number; stop: number; t1: number; riskPips: number; t1Pips: number; rrT1: number | null }
  // Fresh break-retest continuation setup, detected in code (continuation.ts) — the second
  // sanctioned entry type (2026-07-16 shootout: +0.151R/212 trades vs −0.496R for reversal).
  // Independent of the zone verdict above; enterable only via log_recommendation with
  // entryType "break_retest", which re-detects it server-side.
  breakRetest?: BreakRetestSetup
  // Fresh BOS first-entry setup (bos.ts) — the third sanctioned entry type (2026-07-16 round-2
  // shootout: +0.308R/159 trades, 66% win rate, the strongest aggregate measured). Enterable
  // only via log_recommendation with entryType "bos" (validate-bos.ts re-detects server-side).
  bosSetup?: BosSetup
  // Intraday (H1) BOS first-entry setup — the only entry-type expansion this repo's backtesting
  // has ever validated with a durable, multi-year, ALL-11-PAIRS-positive edge (+0.954R/719 trades,
  // 59.0% win, 18.2 trades/month vs the H4 system's ~5-10/month). Detected the same way as
  // `bosSetup` (bos.ts, unmodified) but off H1 candles instead of H4. Enterable only via
  // log_recommendation entryType "bos_intraday" (validate-bos-intraday.ts re-detects server-side).
  // CAVEAT, disclosed every time this fires: the realistic-fill test that flipped the H4-gated
  // BOS edge negative (-0.167R, Round 8) has NOT been re-run for this variant, and intraday stops
  // are smaller (~15-20 pips vs H4's ~24) — fill quality matters proportionally more here, not less.
  bosSetupIntraday?: BosSetup
  // Harmonic XABCD pattern whose projected D zone contains current price (harmonics.ts).
  // PROVISIONAL: measured +0.103R over only 51 trades — positive but too thin to gate an entry
  // type on yet. Context only; never enterable on its own.
  harmonicD?: HarmonicPattern
  // Conviction grades for the detected setups (conviction.ts, 2026-07-17): how many independent
  // knowledge-base tools (MA momentum, Ichimoku, weekly pivots, Donchian-55, H1 candlestick
  // patterns, session fitness, harmonics) agree with the setup's direction. Grading only — a
  // low score never blocks a gate-PASSing setup, and a high score never bypasses a gate.
  bosConviction?: ConvictionGrade
  breakRetestConviction?: ConvictionGrade
  nextHighImpactNews?: { inHours: number; currency: string; title: string }
  verdict: ScanVerdict
  reasons: string[]
  error?: string
}

function fibLevels(legStart: number, legEnd: number): { ratio: number; price: number }[] {
  const diff = legEnd - legStart
  return FIB_RATIOS.map((ratio) => ({ ratio, price: legEnd - diff * ratio }))
}

function trendlineProjection(p1: SwingPoint, p2: SwingPoint, atIndex: number): number | undefined {
  if (p2.index === p1.index) return undefined
  const slope = (p2.price - p1.price) / (p2.index - p1.index)
  return p1.price + slope * (atIndex - p1.index)
}

export interface ScanDeps {
  fetchCandles: typeof fetchCandles
  fetchCalendar: typeof fetchCalendar
  fetchPrice: typeof fetchPrice
  now: Date
}

const defaultDeps: ScanDeps = { fetchCandles, fetchCalendar, fetchPrice, now: new Date() }

export async function scanPair(pair: string, deps: Partial<ScanDeps> = {}): Promise<PairScanResult> {
  const d = { ...defaultDeps, ...deps }
  const instrument = pair.toUpperCase()

  // H1 count 150 (was 60, raised further from the original 10): the break-retest detector needs
  // the break candle, which can sit a day or two behind the fresh retest confirmation; 150 also
  // matches backtest-intraday.mts's LIVE_STEP_WINDOW, the depth the intraday BOS variant was
  // actually measured against — feeding it less would re-detect against a shallower window than
  // the backtest that validated it.
  const [h4, h1, { bid, ask }] = await Promise.all([
    d.fetchCandles(instrument, 'H4', { count: 150 }),
    d.fetchCandles(instrument, 'H1', { count: 150 }),
    d.fetchPrice(instrument),
  ])
  const mid = (bid + ask) / 2

  const active = activeSessions(d.now)
  const sessionFitness = pairSessionFitness(instrument, active)
  const nextBest = sessionFitness !== 'BEST' ? nextBestSession(instrument, d.now) : undefined

  const result = scanPairFromCandles(instrument, h4, h1, mid, sessionFitness, active, nextBest)

  // Daily-structure annotation (the 2026-08-06 USD/CHF miss): scanPair called SHORT off descending
  // H4 fractal swings while Daily structure (structureDirection, swings.ts) was unambiguously LONG
  // and price broke the zone ceiling within 2 hours — the scan said SHORT with no caveat, and
  // confluence.ts never fetched Daily candles at all before this. Information only, mirroring
  // validate-bos.ts's own Daily-structure check (a hard veto measured multi-year and downgraded to
  // a warning after the gain collapsed to noise) — never a gate, never touches verdict/direction.
  // Only meaningful once H4 itself resolved to a direction; a fetch failure degrades to an
  // "unchecked" note rather than breaking the scan, same convention as the news block below.
  if (result.direction) {
    try {
      const daily = await d.fetchCandles(instrument, 'D', { count: 120 })
      const dailyBias = structureDirection(daily.filter((c) => c.complete !== false))
      if (dailyBias) {
        result.dailyStructure = dailyBias
        if (dailyBias !== result.direction) {
          result.reasons.push(
            `STRUCTURE CONFLICT: H4 reads ${result.structure} but Daily structure is ${dailyBias} — the H4 fractal read opposes the higher timeframe; treat the H4 direction as suspect.`,
          )
        }
      }
    } catch (err) {
      result.reasons.push(
        `STRUCTURE: could not fetch Daily candles — higher-timeframe structure agreement unchecked: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  // News (best-effort; a failure here degrades to no news info, doesn't block the scan)
  try {
    const events = await d.fetchCalendar('this')
    const currencies = instrument.split('_')
    const { warnings } = checkNews(events, currencies, d.now)
    if (warnings.length) result.reasons.push(...warnings)
    // surface the single nearest high-impact event on either currency, for display
    const upcoming = events
      .filter((e) => currencies.includes((e.country ?? '').toUpperCase()) && (e.impact ?? '').toLowerCase() === 'high')
      .map((e) => ({ e, t: new Date(e.date).getTime() }))
      .filter((x) => Number.isFinite(x.t) && x.t > d.now.getTime())
      .sort((a, b) => a.t - b.t)[0]
    if (upcoming) {
      result.nextHighImpactNews = {
        inHours: Math.round(((upcoming.t - d.now.getTime()) / 3600000) * 10) / 10,
        currency: upcoming.e.country,
        title: upcoming.e.title,
      }
    }
  } catch {
    // best-effort
  }

  return result
}

// Pure core (candles already fetched) — independently unit-testable, no I/O.
export function scanPairFromCandles(
  pair: string,
  h4: Candle[],
  h1: Candle[],
  mid: number,
  sessionFitness: Fitness,
  active: SessionName[],
  nextBest: { session: SessionName; startsInHours: number; startUtc: number } | undefined,
): PairScanResult {
  const base: PairScanResult = {
    pair,
    mid,
    structure: 'INSUFFICIENT',
    sessionFitness,
    activeSessions: active,
    ...(nextBest ? { nextBestSession: nextBest } : {}),
    factors: [],
    score: 0,
    atZoneNow: false,
    verdict: 'NO_TRADE',
    reasons: [],
  }

  // Session fitness AVOID DOWNGRADED to disclosure-only (2026-09-26, owner directive: "forex is a
  // 24hr market" -- mirrors the same-day downgrade in validate-bos.ts/validate-bos-intraday.ts/
  // validate-continuation.ts). It no longer forces the final verdict -- see the hasBlocks comment
  // near the bottom of this function for why, and for the distinction from Friday cutoff, which
  // stays a genuine hard block. It IS still baked into the two early-return branches just below
  // (insufficient swing data / CONSOLIDATION) as MARKUP_ONLY vs NO_TRADE -- that's not a re-block,
  // there's no zone or entry logic in those branches for AVOID to have blocked in the first place;
  // it's purely a display label for "nothing here, and the session doesn't favor this pair either."
  if (sessionFitness === 'AVOID') {
    base.reasons.push(
      `Session fitness AVOID during [${active.join(', ')}] — informational, not a block ("forex is a 24hr market"); zone/entry logic still runs.`,
    )
  }
  if (isFridayCutoff(new Date())) {
    base.reasons.push('Friday cutoff: no new entries at or after 2:00 PM ET (18:00 UTC).')
  }

  // Break-retest continuation detection — before the structure early-returns, because it derives
  // its own direction from the broken level and legitimately fires when the zone pipeline is
  // silent (CONSOLIDATION range breaks, or price running away from the base). It never affects
  // the zone verdict: 'BREAK-RETEST' is deliberately absent from the hard-block regex below.
  const br = findBreakRetest(
    pair,
    h4.filter((c) => c.complete !== false),
    h1.filter((c) => c.complete !== false),
  )
  if (br) {
    base.breakRetest = br
    base.reasons.push(
      `BREAK-RETEST: fresh ${br.direction} continuation setup at broken level ${br.level} (entry ${br.entry}, stop ${br.stop}, T1 ${br.targets[0]}) — enterable only via log_recommendation entryType "break_retest".`,
    )
  }

  // BOS first-entry detection (2026-07-16, +0.308R/159 backtested) — like break-retest, it
  // derives its own direction (from the broken structure) and runs before the early-returns.
  const closedH4 = h4.filter((c) => c.complete !== false)
  const bos = findBosSetup(pair, closedH4)
  if (bos) {
    base.bosSetup = bos
    base.reasons.push(
      `BOS: fresh ${bos.direction} first-entry after structure break (entry ${bos.entry}, stop ${bos.stop}, T1 ${bos.targets[0]}) — enterable only via log_recommendation entryType "bos".`,
    )
  }

  // Intraday (H1) BOS first-entry detection — same function as the H4 case above, fed H1 candles
  // instead. Independent of the H4 bosSetup: both can fire simultaneously on different structure.
  const closedH1 = h1.filter((c) => c.complete !== false)
  // INTRADAY_ATR_STOP_FLOOR: intraday-only, see bos.ts's stop-derivation note. Must stay in sync
  // with validate-bos-intraday.ts, which re-detects server-side and would reject every ticket this
  // produces if the two used different floors.
  // INTRADAY ALERT-VOLUME LEVERS (measured 2026-09-27, ~3yr x 11 pairs, H1 exit resolution).
  // A funnel audit found alert volume was capped by two architectural limits, not by the gates:
  // (1) findFirstEntryAfterBos considered only the FIRST counter-swing after a break and never
  // retried, while an average of 3.93 correct-type swings existed per event (2.93 ignored, on 99% of
  // events); (2) the freshness window was exactly ONE bar wide, because findSwingHighs' 2-bar
  // right-side confirmation lag consumes 2 of ENTRY_FRESHNESS_WINDOW's 3 bars. By contrast the R:R
  // floors killed only 242 H4 / 1,582 H1 candidates -- rounding error next to 41,482 lost at those
  // two stages. Measured at a realistic (next-H1-open, 10-pip-drift-skipped) fill, these two together
  // are Pareto-better than the shipped defaults on all three axes at once: 6.16 -> 10.60 trades/month
  // (+72%), avg R -0.0272 -> -0.0203, portfolio maxDD 25.9R -> 25.8R. One real cost, disclosed rather
  // than buried: pairs-positive slips 5/11 -> 4/11, so the gain is slightly less broad-based.
  // A THIRD lever was tested and REJECTED: entrySwingRightLookaround: 1 (relaxing the entry fractal's
  // confirmation the way deriveProvisionalSwingOriginZone does for zones) collapsed expectancy to
  // -0.1223R, nearly doubled maxDD to 49.2R and cut breadth to 2/11 -- a less-confirmed swing is a
  // weaker swing. Kept unset here, and kept in bos.ts as a documented negative result per this repo's
  // PRZ/reversal convention. DO NOT enable it without re-measuring.
  // Scoped deliberately to the INTRADAY call sites only: ENTRY_FRESHNESS_WINDOW is shared with the H4
  // path, which was NOT measured with these levers, so the constant itself is left at 3.
  const bosIntraday = findBosSetup(pair, closedH1.slice(-150), {
    atrStopFloorMult: INTRADAY_ATR_STOP_FLOOR,
    retryLaterSwings: true,
    entryFreshnessWindow: INTRADAY_ENTRY_FRESHNESS_WINDOW,
  })
  if (bosIntraday) {
    base.bosSetupIntraday = bosIntraday
    base.reasons.push(
      `BOS-INTRADAY (H1): fresh ${bosIntraday.direction} first-entry after structure break (entry ${bosIntraday.entry}, stop ${bosIntraday.stop}, T1 ${bosIntraday.targets[0]}) — enterable only via log_recommendation entryType "bos_intraday". CAVEAT: multi-year validated on raw/session-gated detection (+0.954R/719 trades, all 11 pairs positive), but the realistic-fill test that flipped the analogous H4 edge negative has not been re-run for this timeframe.`,
    )
  }

  // Harmonic D-completion visibility (PROVISIONAL — +0.103R/51 trades, context only, not
  // enterable): surfaced when current price sits inside a projected D zone.
  for (const dir of ['LONG', 'SHORT'] as Direction[]) {
    const pattern = findXabcdPatterns(pair, closedH4, dir).find((p) => mid >= p.dZone.lo && mid <= p.dZone.hi)
    if (pattern) {
      base.harmonicD = pattern
      base.reasons.push(
        `HARMONIC (provisional, not enterable): price inside ${pattern.name} ${dir} D-completion zone ${pattern.dZone.lo}-${pattern.dZone.hi} — context only, measured +0.103R over just 51 trades.`,
      )
      break
    }
  }

  // Conviction grading (2026-07-17): every independent knowledge-base tool votes on each detected
  // setup — the "more confirmations = stronger analysis" principle, as grading rather than gating
  // (the one measured hard-veto cut BOS's expectancy 64%). Uses the same candles the detection
  // used; new Date() matches the isFridayCutoff convention above.
  const closedH1ForGrade = closedH1
  if (base.bosSetup) {
    base.bosConviction = gradeSetup(pair, closedH4, closedH1ForGrade, base.bosSetup, new Date(), {
      sessionFitness,
      harmonic: base.harmonicD,
    })
    base.reasons.push(`BOS ${formatConviction(base.bosConviction)}.`)
  }
  if (base.breakRetest) {
    base.breakRetestConviction = gradeSetup(pair, closedH4, closedH1ForGrade, base.breakRetest, new Date(), {
      sessionFitness,
      harmonic: base.harmonicD,
    })
    base.reasons.push(`BREAK-RETEST ${formatConviction(base.breakRetestConviction)}.`)
  }

  // Still-forming-candle leak (audit finding, 2026-08-11): a fractal swing is confirmed by
  // comparing a candidate candle against its neighbors on both sides. h4's last candle can still
  // be forming (complete: false) with OHLC that keeps changing until the bar closes — if it's one
  // of those neighbors, the newest possible swing (and everything built on it: structure, the
  // confirmed zone, the distribution guard, reachability) can appear or disappear between two
  // scans minutes apart with zero new closed candles, pure noise presented as analysis. Every
  // newer detector in this file already filters to closed candles before reading structure
  // (findBreakRetest, findBosSetup, findXabcdPatterns, checkMomentumContradiction, the Daily-
  // structure read); this original zone/structure pipeline never did. Reuses closedH4 (already
  // computed above for BOS) rather than re-filtering. deriveProvisionalSwingOriginZone below is
  // deliberately NOT included in this fix — see the comment at its call site.
  const swingHighs = findSwingHighs(closedH4)
  const swingLows = findSwingLows(closedH4)
  if (swingHighs.length < 2 || swingLows.length < 2) {
    base.reasons.push('STRUCTURE: insufficient fractal swing data on H4.')
    base.verdict = sessionFitness === 'AVOID' ? 'MARKUP_ONLY' : 'NO_TRADE'
    return base
  }

  const [h1f, h2f] = swingHighs.slice(-2)
  const [l1f, l2f] = swingLows.slice(-2)
  const bullish = h2f.price > h1f.price && l2f.price > l1f.price
  const bearish = h2f.price < h1f.price && l2f.price < l1f.price
  base.structure = bullish ? 'BULLISH' : bearish ? 'BEARISH' : 'CONSOLIDATION'

  if (base.structure === 'CONSOLIDATION') {
    base.reasons.push('STRUCTURE: no HH/HL or LH/LL on H4 — hard block (Step 1 of the confluence protocol).')
    base.verdict = sessionFitness === 'AVOID' ? 'MARKUP_ONLY' : 'NO_TRADE'
    return base
  }

  const direction: Direction = base.structure === 'BULLISH' ? 'LONG' : 'SHORT'
  base.direction = direction

  // Momentum-contradiction annotation (the 2026-08-06 USD/CHF miss): the H4 structure call above
  // comes from two fractal swings that by construction lag price by several candles. When the
  // last 3 closed H4 candles are unanimously strong-bodied and closing hard against that read, the
  // label is probably stale — see indicators.ts for the exact mechanical definition. Information
  // only; does not touch structure/direction/verdict.
  const momentumCheck = checkMomentumContradiction(closedH4, direction)
  if (momentumCheck.fires && momentumCheck.reason) {
    base.reasons.push(momentumCheck.reason)
  }

  // Zone-origin rule: anchor at the origin candle of the most recent swing low (LONG) / high
  // (SHORT) — the real demand/supply base, never an intermediate fib level of the latest leg.
  // Shared with validate_setup's zone-origin check via deriveSwingOriginZone. When a FRESHER
  // swing exists that full fractal confirmation hasn't caught up to yet (H4 confirmation lags
  // ~8h), prefer its origin — on 2026-07-15 the confirmed zone pointed 170 pips below the real
  // intraday base (EUR/USD 1.1406) because the day's sweep low couldn't be a confirmed fractal
  // yet. The basis is reported so the model must label provisional zones as such.
  const confirmedZone = deriveSwingOriginZone(closedH4, direction)!
  // provisionalZone intentionally still gets the raw h4 (forming candle included), not closedH4.
  // Its whole mechanism (swings.ts) is relaxing the right-side confirmation to ONE candle and
  // explicitly counting that candle's still-forming extreme as real evidence — that's how it
  // catches a fresh base ~8h before the strict fractal can. Its instability is the documented,
  // disclosed tradeoff (zoneBasis: 'provisional'); the confirmed path above has no such
  // disclosure, which is exactly why ITS leak was the undisclosed bug.
  const provisionalZone = deriveProvisionalSwingOriginZone(h4, direction)
  const zone = provisionalZone ?? confirmedZone
  base.zoneBasis = provisionalZone ? 'provisional' : 'confirmed'
  const zoneLo = zone.lo
  const zoneHi = zone.hi
  const legLo = l2f.price
  const legHi = h2f.price
  const opposing = direction === 'LONG' ? h2f.price : l2f.price // T1 candidate = opposing swing
  base.zone = { lo: zoneLo, hi: zoneHi }

  const tol = mid * 0.0015 // zone-matching tolerance, generous enough for H4 granularity

  // Factor 1: wick S/R re-test (prior swing re-tests the same level as the current one).
  // The re-tested level must also sit INSIDE the zone — validate_setup drops out-of-zone
  // factors from the effective score, so counting one here would inflate the scan score
  // relative to what the gate will actually accept (observed on the 2026-07-14 EUR/USD scan:
  // "4/5" included a wick S/R above the zone that the validator would have dropped).
  if (direction === 'LONG' && Math.abs(l1f.price - l2f.price) <= tol * 3 && l1f.price >= zoneLo && l1f.price <= zoneHi) {
    base.factors.push({ name: 'Wick S/R re-test', level: l1f.price })
  } else if (direction === 'SHORT' && Math.abs(h1f.price - h2f.price) <= tol * 3 && h1f.price >= zoneLo && h1f.price <= zoneHi) {
    base.factors.push({ name: 'Wick S/R re-test', level: h1f.price })
  }

  // Factor 2: the S/D zone itself, anchored at a real swing origin (not narrated, structurally
  // guaranteed by construction above).
  base.factors.push({ name: 'S/D zone at swing origin', level: direction === 'LONG' ? zoneLo : zoneHi })

  // Factor 3: fib retracement landing INSIDE the zone (first match only)
  for (const { ratio, price } of fibLevels(legLo, legHi)) {
    if (price >= zoneLo && price <= zoneHi) {
      base.factors.push({ name: `Fibonacci ${(ratio * 100).toFixed(1)}% PRZ`, level: price })
      break
    }
  }

  // Factor 4: trendline from the last two swing lows (LONG) / highs (SHORT), projected to now,
  // landing INSIDE the zone. lastIdx uses closedH4 (not h4) because l1f/l2f/h1f/h2f are indices
  // into closedH4 post-fix — indexing against h4's length would silently misalign by one whenever
  // the forming candle exists, extrapolating the trendline one bar past what "now" means in this
  // coordinate space.
  const lastIdx = closedH4.length - 1
  const projected =
    direction === 'LONG' ? trendlineProjection(l1f, l2f, lastIdx) : trendlineProjection(h1f, h2f, lastIdx)
  if (projected !== undefined && projected >= zoneLo && projected <= zoneHi) {
    base.factors.push({ name: 'Trendline projection', level: projected })
  }

  base.score = base.factors.length
  if (base.score < MIN_SCORE) {
    base.reasons.push(`CONFLUENCE: only ${base.score} factor(s) inside the zone — below the minimum of ${MIN_SCORE}.`)
  }

  // Distribution/accumulation guard — closedH4, not h4 (2026-08-11 audit finding, see the
  // still-forming-candle comment above): both the swing-high/low read inside isDistributing and
  // its 60-candle range window should reflect confirmed bars only, not a bar that's still moving.
  if (isDistributing(closedH4, direction, mid)) {
    const msg =
      direction === 'LONG'
        ? 'DISTRIBUTION: 3 successively lower H4 swing highs with price in the top quarter of its recent range.'
        : 'ACCUMULATION: 3 successively higher H4 swing lows with price in the bottom quarter of its recent range.'
    base.distributionWarning = msg
    base.reasons.push(msg)
  }

  // R:R feasibility, computed not narrated — entry at the zone edge, stop a small buffer beyond
  // the zone extreme, target the opposing swing point.
  const pipSizeBuffer = STOP_BUFFER_PIPS * pipSize(pair)
  const entry = direction === 'LONG' ? zoneHi : zoneLo
  const zoneExtreme = direction === 'LONG' ? zoneLo : zoneHi
  const stop = direction === 'LONG' ? zoneExtreme - pipSizeBuffer : zoneExtreme + pipSizeBuffer
  let rrT1: number | null = null
  try {
    rrT1 = rr(entry, stop, opposing, direction)
  } catch {
    rrT1 = null
  }
  const riskPips = Math.abs(pips(pair, stop, entry))
  const t1Pips = Math.abs(pips(pair, entry, opposing))
  base.computed = { entry, stop, t1: opposing, riskPips, t1Pips, rrT1 }
  if (rrT1 === null || rrT1 < 1.0) {
    base.reasons.push(`R:R: computed rr(T1) = ${rrT1 === null ? 'invalid geometry' : rrT1.toFixed(2)} < 1.0 — hard block.`)
  }

  const distanceToZonePips = direction === 'LONG' ? pips(pair, mid, zoneHi) : pips(pair, zoneLo, mid)
  base.distanceToZonePips = distanceToZonePips
  base.atZoneNow = zoneLo <= mid && mid <= zoneHi

  // Distance disclosure (2026-09-26): distanceToZonePips was computed above but never read by
  // anything — a watch 90 pips away and a watch 3 pips away both just said "SETUP_WATCH" with no
  // sense of scale. Not a hard cap (the structure-break check below is the principled gate for
  // "can this even be reached"; distance alone doesn't mean a zone is bad) — this is disclosure
  // only, so a far-away zone is never read as equivalent to price already sitting at the level.
  if (!base.atZoneNow) {
    base.reasons.push(
      `DISTANCE: zone is ${Math.abs(distanceToZonePips)} pips from current price — this is a staged watch, not an imminent trigger.`,
    )
  }

  // Reachability (2026-07-15 GBP/JPY): a zone price can only reach by breaking the near-term
  // base/ceiling is not a watchable setup — reaching it invalidates the very structure the
  // trade direction depends on. Hard block, same tier as STRUCTURE. closedH4 (not h4) as of
  // 2026-08-11 — the same still-forming-candle leak: recentBars' "last 12 candles" window should
  // read confirmed range, not a bar whose high/low is still moving as it prints. Behavior note:
  // this narrows the window's real-time edge by up to one H4 bar (4h) versus before — a live
  // intra-candle move into the zone no longer counts as "reached" until that candle closes.
  if (!base.atZoneNow) {
    const reach = checkZoneReachability(closedH4, zone, direction)
    if (!reach.reachable) base.reasons.push(`REACHABILITY: ${reach.reason}`)

    // Structure-break reachability (2026-09-26): checkZoneReachability above only asks whether a
    // recent candle physically touched the zone -- no recency decay, no direction of travel, so
    // one graze days ago still passes even after every candle since has retreated from the zone.
    // This is the check that actually delivers what checkZoneReachability's OWN doc comment always
    // claimed ("would invalidate the structure") but never implemented: does reaching this zone
    // require price to first undo the swing that currently defines the trend? Independently
    // re-checked alongside the touch-based test above (same pattern as the chop-decay guard below,
    // and the same convention CLAUDE.md documents for checkZoneChopDecay: two gates that can't be
    // bypassed by going through only one of them). See swings.ts for the three real staged
    // watches (GBP/USD, AUD/USD, USD/JPY) this was built from.
    const structureBreak = checkZoneStructureBreak(closedH4, zone, direction)
    if (!structureBreak.reachable) base.reasons.push(`REACHABILITY: ${structureBreak.reason}`)
  }

  // Chop-decay (2026-07-16 USD/JPY false positive): a zone price has been oscillating through
  // for most of the recent session isn't a level anyone is defending — see swings.ts. Runs
  // regardless of atZoneNow (a zone chopped through an hour ago is still decayed now).
  const chop = checkZoneChopDecay(h1.filter((c) => c.complete !== false), zone)
  if (chop.decayed) base.reasons.push(`CHOP: ${chop.reason}`)

  if (base.atZoneNow && h1.length >= 2) {
    const last = h1[h1.length - 1]
    const prior = h1[h1.length - 2]
    base.rejectionCandle = checkRejectionCandle(last, prior, direction)
  }

  // hasBlocks: genuine blocks only. 'Session fitness AVOID' REMOVED from this regex and the verdict
  // override that used to sit here (2026-09-26, owner directive: "forex is a 24hr market" -- same
  // change as validate-bos.ts/validate-bos-intraday.ts/validate-continuation.ts made the same day;
  // this scanner was the one spot left over). Before this change, ANY AVOID-rated pair was forced to
  // MARKUP_ONLY unconditionally right here, no matter how clean the zone/structure/R:R read --
  // meaning a session-AVOID zone could NEVER produce an AT_ZONE alert, a real loss of signal on a
  // 24-hour market, not just a label. 'Friday cutoff' STAYS in this list -- it is a genuinely
  // different concern (not opening a position right before the weekend gap), not a session-fitness
  // preference, and remains a hard block here exactly as before.
  const hasBlocks = base.reasons.some((r) => /^(STRUCTURE|CONFLUENCE|R:R|REACHABILITY|CHOP|DISTRIBUTION|ACCUMULATION|Friday cutoff)/.test(r))

  if (hasBlocks) {
    base.verdict = 'NO_TRADE'
  } else if (base.atZoneNow) {
    base.verdict = 'AT_ZONE'
  } else {
    base.verdict = 'SETUP_WATCH'
  }

  return base
}

// ── Tool schema ──────────────────────────────────────────────────────────

export const CONFLUENCE_TOOLS: Anthropic.Tool[] = [
  {
    name: 'run_confluence_scan',
    description:
      'Mechanically scan pairs against the 5-step confluence protocol (H4 structure, swing-origin zone, in-zone ' +
      'factors, session fitness, news, distribution guard), plus BOS detection on both H4 (bosSetup) and H1 ' +
      '(bosSetupIntraday — the higher-frequency, multi-year all-pairs-positive variant, see CAVEAT in its own ' +
      'reasons string) and break-retest. Call this FIRST on every morning/session scan and present its results as ' +
      'the baseline; it also fetches all candles server-side, so do not call fetch_live_price per pair afterwards.',
    input_schema: {
      type: 'object' as const,
      properties: {
        pairs: {
          type: 'array',
          items: { type: 'string' },
          description: 'OANDA instrument codes to scan, e.g. ["GBP_USD", "EUR_USD", "USD_JPY"]. Defaults to the standard 8-pair watchlist if omitted.',
        },
      },
      required: [],
    },
  },
]

// AUD_USD/AUD_JPY/NZD_USD added 2026-07-16 to actually use the fitness matrix's own BEST ratings
// for Sydney/Tokyo (trading-sessions.ts already modeled them; they were just never scanned). A
// swarm backtest before adding them found sharply pair-dependent break-retest results — AUD_JPY
// +0.570R/23 trades (beats the 8-pair baseline), AUD_USD -0.030R/31, NZD_USD -0.168R/25 — see
// the per-pair caveats in claude.ts's recommendationSection and 02_CONFLUENCE_STRATEGY.md.
export const DEFAULT_PAIRS = ['GBP_USD', 'EUR_USD', 'GBP_JPY', 'EUR_JPY', 'USD_CHF', 'XAU_USD', 'USD_JPY', 'USD_CAD', 'AUD_USD', 'AUD_JPY', 'NZD_USD']

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeConfluenceTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name !== 'run_confluence_scan') return { content: `Unknown tool: ${name}`, is_error: true }
  try {
    const pairs = ((input.pairs as string[] | undefined) ?? DEFAULT_PAIRS).map((p) => p.toUpperCase())
    const results = await Promise.all(
      pairs.map(async (p) => {
        try {
          return await scanPair(p)
        } catch (err) {
          return { pair: p, error: err instanceof Error ? err.message : String(err) } as PairScanResult
        }
      }),
    )
    // Session-aware ordering: BEST-fitness pairs first, then OK, then AVOID (markup-only) last.
    // Secondary key (2026-09-26): within the same fitness bucket, closer zones sort first —
    // distanceToZonePips is disclosure, not a hard cap (see the comment at its call site), but a
    // 90-pip watch should never rank ahead of a 3-pip one just because they share a fitness tier.
    // Missing/undefined distance (no zone at all, e.g. INSUFFICIENT/CONSOLIDATION structure) sorts
    // last within its bucket rather than winning ties by array-position accident.
    const order: Record<Fitness, number> = { BEST: 0, OK: 1, AVOID: 2 }
    results.sort((a, b) => {
      const fitnessDiff = (order[a.sessionFitness] ?? 1) - (order[b.sessionFitness] ?? 1)
      if (fitnessDiff !== 0) return fitnessDiff
      const da = a.distanceToZonePips !== undefined ? Math.abs(a.distanceToZonePips) : Number.POSITIVE_INFINITY
      const db = b.distanceToZonePips !== undefined ? Math.abs(b.distanceToZonePips) : Number.POSITIVE_INFINITY
      return da - db
    })
    return { content: JSON.stringify(results) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `run_confluence_scan error: ${message}`, is_error: true }
  }
}

const CONFLUENCE_AGENTS = new Set(['forex-trader'])

export function getConfluenceTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!CONFLUENCE_AGENTS.has(agentId)) return undefined
  return CONFLUENCE_TOOLS
}
