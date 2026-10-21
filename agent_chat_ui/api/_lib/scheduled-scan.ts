import { DEFAULT_PAIRS, scanPair, type PairScanResult } from './confluence.js'
import { activeSessions, isFxMarketClosed, orderPairsBySessionFitness, sessionFavoredPairs } from './trading-sessions.js'
import { appendSignals, isDuplicateSignal, loadSignals, newSignalId, type StoredSignal } from './signals.js'
import { formatSignalDigest, sendSignalEmail, type PriceQuote, type SendResult } from './notify.js'
import { formatConviction } from './conviction.js'
import { autoExecuteBosSetups, type AutoExecCandidate, type AutoExecResult, type AutoExecDeps } from './auto-execute.js'
import { fetchOpenTradeInstruments, fetchPrice, fetchSizingInputs, placeOrderProgrammatic, tradingEnv } from './oanda.js'
import { executeRecommendationTool } from './recommendations.js'
import { checkRR } from './validate-setup.js'
import type { Direction } from './trade-math.js'

// The scheduled session-aware scan (2026-07-16). Built after the XAU/USD break-retest formed
// during NY (where XAU_USD rates BEST), gate-PASSed, and expired unobserved between manual scans
// — detection worked, delivery didn't exist. Pure orchestration over injected deps so the
// selection/dedupe/notify logic is unit-testable without OANDA or Resend.
//
// Scan universe (CHANGED 2026-09-26, "forex is a 24hr market" directive): every run now scans
// ALL of DEFAULT_PAIRS, not just the session-favored subset. The original design (scan only what
// sessionFavoredPairs returns, dropping AVOID pairs entirely) made sense when this scan only
// looked for session-sensitive mean-reversion zone entries — but BOS and break-retest read
// structure, not the session clock, and a pair rated AVOID for reversal entries this session could
// still throw a fresh BOS signal that a filtered scan would simply never see until its session came
// back around, hours later. `favored` (sessionFavoredPairs, AVOID-dropped) is still computed below
// for disclosure/summary purposes; `orderPairsBySessionFitness` (unfiltered, BEST-first) is what
// actually drives the scan loop now.

export interface ScheduledScanDeps {
  scanPair: typeof scanPair
  loadSignals: typeof loadSignals
  appendSignals: typeof appendSignals
  sendEmail: (digest: { subject: string; text: string }) => Promise<SendResult>
  // Auto paper-executor. Injected (default = the real one below) so the scan is testable without
  // OANDA. The default is env-gated OFF and hard practice-only — see auto-execute.ts's four layers.
  autoExecute: (candidates: AutoExecCandidate[]) => Promise<AutoExecResult[]>
  // Live price resolution for the email's drift line (2026-10-01 — see notify.ts's driftLine doc
  // comment for the Trade #8/#9/#10 forensics this fixes). Injected so the scan stays
  // unit-testable without OANDA; the default wraps oanda.ts's fetchPrice. MUST resolve to
  // `undefined`, never reject/throw, on any failure — runScheduledScan also wraps every call in its
  // own try/catch (belt-and-suspenders: a test or future caller that supplies a throwing
  // implementation must not be able to take down the whole digest/send), but the contract here is
  // "no price" on failure, not "no email." One pair's bad fetch must only ever degrade that pair's
  // ticket to "drift unknown" — it must never suppress or fail the signals it has no bearing on.
  getCurrentPrice: (pair: string) => Promise<PriceQuote | undefined>
  now: Date
}

// The real auto-executor deps, assembled from env + the OANDA/recommendation functions. enabled is
// read per-call from the env so flipping AUTO_PAPER_EXECUTE doesn't require a redeploy of the module.
function realAutoExecDeps(): AutoExecDeps {
  const riskPct = Number(process.env.AUTO_PAPER_RISK_PCT)
  const maxUnits = Number(process.env.AUTO_PAPER_MAX_UNITS)
  return {
    enabled: !!process.env.AUTO_PAPER_EXECUTE,
    tradingEnv,
    riskFraction: (Number.isFinite(riskPct) && riskPct > 0 ? riskPct : 0.5) / 100,
    maxUnits: Number.isFinite(maxUnits) && maxUnits >= 1 ? maxUnits : 100000,
    getOpenPairs: fetchOpenTradeInstruments,
    getSizingInputs: async (pair) => {
      const s = await fetchSizingInputs(pair)
      return 'error' in s ? s : { balance: s.balance, quoteAccountLoss: s.quoteAccountLoss }
    },
    logRecommendation: (input) => executeRecommendationTool('log_recommendation', input),
    placeOrder: (input) => placeOrderProgrammatic(input),
    updateRecommendation: (input) => executeRecommendationTool('update_recommendation', input),
  }
}

// Default live-price resolution for the email's drift line. Caught here AND wrapped again at the
// call site in runScheduledScan below — see the interface doc comment on getCurrentPrice for why
// both layers exist. fetchPrice throws when OANDA_API_KEY/OANDA_ACCOUNT_ID are unset (the same
// precondition every other OANDA read in this app has); that must degrade this one ticket's drift
// line to "unknown," never take down the scan or the send.
async function defaultGetCurrentPrice(pair: string): Promise<PriceQuote | undefined> {
  try {
    const q = await fetchPrice(pair)
    if (!Number.isFinite(q.bid) || !Number.isFinite(q.ask)) return undefined
    return q
  } catch (err) {
    console.warn(`[scheduled-scan] live price fetch failed for ${pair}, drift will render as unknown: ${err instanceof Error ? err.message : String(err)}`)
    return undefined
  }
}

const defaultDeps: ScheduledScanDeps = {
  scanPair,
  loadSignals,
  appendSignals,
  sendEmail: sendSignalEmail,
  autoExecute: (candidates) => autoExecuteBosSetups(candidates, realAutoExecDeps()),
  getCurrentPrice: defaultGetCurrentPrice,
  now: new Date(),
}

export interface ScheduledScanSummary {
  at: string
  activeSessions: string[]
  // Session-favored subset (sessionFavoredPairs, AVOID pairs dropped) — disclosure only as of
  // 2026-09-26; it no longer describes what got scanned (that's now every pair, see `scanned`).
  favored: { pair: string; fitness: string }[]
  scanned: number
  errors: { pair: string; error: string }[]
  newSignals: StoredSignal[]
  duplicatesSkipped: number
  // 'no notify-worthy signals' retired 2026-09-26 (Tier 2 change below) — every fresh signal now
  // gets emailed in one tier or the other, so this branch is no longer reachable. Left documented
  // rather than silently deleted from history: if `fresh.length > 0`, an email is always attempted.
  email: SendResult | { sent: false; reason: 'no new signals' | 'market closed (weekend)' }
  // Auto paper-execute outcomes for the fresh BOS / intraday-BOS signals (empty unless
  // AUTO_PAPER_EXECUTE is set and practice-mode; see auto-execute.ts).
  autoExecuted: AutoExecResult[]
  // RENAMED IN SPIRIT, KEPT AS THE SAME FIELD (2026-09-26 tiered-alert change, see the comment
  // above the tier split below): this used to count signals withheld from the email entirely. It
  // now counts fresh signals that FAIL the same R:R floors the real entry gates enforce
  // (evaluateNotifyGate, added 2026-07-27) and therefore land in the Tier 2 "below R:R floor"
  // section of the email — still journaled, now ALSO emailed (just never as a green light, and
  // never fed to the auto-executor below, which only ever consumes Tier 1).
  suppressedUnactionable: number
}

// Evaluates the SAME R:R floors the real entry gates (validate-bos.ts / validate-bos-intraday.ts /
// validate-continuation.ts) enforce, at signal-extraction time — added 2026-07-27 after a
// bos_intraday alert was emailed for a USD_CAD LONG that the real gate would have FAILed outright
// (rrT1 0.387 against a 1.0 floor). The journal still records every signal regardless; this only
// decides whether it's worth putting in front of the user. Policy per entry type mirrors its gate
// exactly:
//   - 'bos': full [T1, ...] check; if it fails and there's a T2, retry against T2 alone (the
//     T2-exit rescue in validate-bos.ts) — a setup the real gate would rescue must not be
//     suppressed here.
//   - 'bos_intraday': strict single check, no rescue (validate-bos-intraday.ts deliberately does
//     not port the rescue — untested at this timeframe).
//   - 'break_retest': strict single check, no rescue (validate-continuation.ts).
function evaluateNotifyGate(
  kind: 'bos' | 'bos_intraday' | 'break_retest',
  pair: string,
  direction: Direction,
  entry: number,
  stop: number,
  targets: number[],
): StoredSignal['notifyGate'] {
  const full = checkRR(entry, stop, targets, direction, pair)
  if (full.failures.length === 0) {
    return { passes: true, rrT1: full.rrValues[0] ?? null, rrLast: full.rrValues[full.rrValues.length - 1] ?? null }
  }
  if (kind === 'bos' && targets.length >= 2) {
    const t2Only = checkRR(entry, stop, [targets[1]], direction, pair)
    if (t2Only.failures.length === 0) {
      return {
        passes: true,
        rrT1: full.rrValues[0] ?? null,
        rrLast: t2Only.rrValues[0] ?? null,
        rescuedViaT2: true,
      }
    }
  }
  return {
    passes: false,
    rrT1: full.rrValues[0] ?? null,
    rrLast: full.rrValues[full.rrValues.length - 1] ?? null,
    reason: full.failures.join(' '),
  }
}

// Which scan results are worth journaling + notifying. Break-retest setups are fresh by
// construction (the detector's own 3-candle window); at-zone signals additionally need a
// CLOSED, passing rejection candle and a qualifying score — "at zone, candle still forming"
// is the normal waiting state, not a signal.
export function extractSignals(results: PairScanResult[], now: Date): Omit<StoredSignal, 'id' | 'notified'>[] {
  const out: Omit<StoredSignal, 'id' | 'notified'>[] = []
  for (const r of results) {
    if (r.breakRetest) {
      out.push({
        at: now.toISOString(),
        pair: r.pair,
        kind: 'break_retest',
        direction: r.breakRetest.direction,
        level: r.breakRetest.level,
        summary: `Break-retest ${r.breakRetest.direction}: level ${r.breakRetest.level} broken, retested, confirmed (${r.breakRetest.confirmation.type})${r.breakRetestConviction ? ` — ${formatConviction(r.breakRetestConviction)}` : ''}. Gate it with entryType "break_retest" (≈breakeven after costs — disclose) before any entry.`,
        sessionFitness: r.sessionFitness,
        activeSessions: r.activeSessions,
        details: { ...r.breakRetest, conviction: r.breakRetestConviction } as unknown as Record<string, unknown>,
        notifyGate: evaluateNotifyGate(
          'break_retest',
          r.pair,
          r.breakRetest.direction,
          r.breakRetest.entry,
          r.breakRetest.stop,
          r.breakRetest.targets,
        ),
      })
    }
    if (r.bosSetup) {
      out.push({
        at: now.toISOString(),
        pair: r.pair,
        kind: 'bos',
        direction: r.bosSetup.direction,
        level: r.bosSetup.targets[0], // T1 = the broken structure level — the setup's anchor
        summary: `BOS first-entry ${r.bosSetup.direction}: structure broke, first counter-swing confirmed${r.bosConviction ? ` — ${formatConviction(r.bosConviction)}` : ''}. Gate it with entryType "bos" before any entry.`,
        sessionFitness: r.sessionFitness,
        activeSessions: r.activeSessions,
        details: { ...r.bosSetup, conviction: r.bosConviction } as unknown as Record<string, unknown>,
        notifyGate: evaluateNotifyGate('bos', r.pair, r.bosSetup.direction, r.bosSetup.entry, r.bosSetup.stop, r.bosSetup.targets),
      })
    }
    // Intraday (H1) BOS — Round 10's scan field, journaled here since 2026-07-25 so the cron sees it
    // (and the auto-executor can act on it). Same shape as the H4 BOS above, off H1 structure.
    if (r.bosSetupIntraday) {
      out.push({
        at: now.toISOString(),
        pair: r.pair,
        kind: 'bos_intraday',
        direction: r.bosSetupIntraday.direction,
        level: r.bosSetupIntraday.targets[0],
        summary: `BOS-intraday (H1) first-entry ${r.bosSetupIntraday.direction}: H1 structure broke, first counter-swing confirmed. Gate it with entryType "bos_intraday" (multi-year backtest-positive, realistic-fill unvalidated — disclose) before any entry.`,
        sessionFitness: r.sessionFitness,
        activeSessions: r.activeSessions,
        details: { ...r.bosSetupIntraday } as unknown as Record<string, unknown>,
        notifyGate: evaluateNotifyGate(
          'bos_intraday',
          r.pair,
          r.bosSetupIntraday.direction,
          r.bosSetupIntraday.entry,
          r.bosSetupIntraday.stop,
          r.bosSetupIntraday.targets,
        ),
      })
    }
    if (r.verdict === 'AT_ZONE' && r.rejectionCandle?.pass && r.direction && r.zone && r.score >= 2) {
      out.push({
        at: now.toISOString(),
        pair: r.pair,
        kind: 'at_zone',
        direction: r.direction,
        level: r.zone.lo,
        summary: `At-zone ${r.direction}: price in ${r.zone.lo}-${r.zone.hi} (${r.score}/5, basis ${r.zoneBasis ?? 'confirmed'}) with a closed rejection candle. Run the full gate before any entry.`,
        sessionFitness: r.sessionFitness,
        activeSessions: r.activeSessions,
        details: { zone: r.zone, score: r.score, factors: r.factors, computed: r.computed } as Record<string, unknown>,
      })
    }
  }
  return out
}

export async function runScheduledScan(deps: Partial<ScheduledScanDeps> = {}): Promise<ScheduledScanSummary> {
  const d = { ...defaultDeps, ...deps }
  const active = activeSessions(d.now)
  // Disclosure-only subset (AVOID pairs dropped) — see the interface comment on `favored` above.
  const favored = sessionFavoredPairs(DEFAULT_PAIRS, d.now)
  // What actually gets scanned: every pair, every run, ordered BEST-fitness-first so the
  // highest-priority pairs are still journaled/notified first within a run — see the module
  // comment above (Goal 3, 2026-09-26) for why AVOID pairs are no longer dropped from the scan.
  const scanOrder = orderPairsBySessionFitness(DEFAULT_PAIRS, d.now)

  const summary: ScheduledScanSummary = {
    at: d.now.toISOString(),
    activeSessions: active,
    favored,
    scanned: 0,
    errors: [],
    newSignals: [],
    duplicatesSkipped: 0,
    email: { sent: false, reason: 'no new signals' },
    autoExecuted: [],
    suppressedUnactionable: 0,
  }
  // Weekend guard (2026-07-18): no candles print while the market is closed, so the detectors'
  // candle-count freshness windows freeze and Friday's setups re-alert every time the 6h dedupe
  // expires (the triple XAU/USD weekend alert). Nothing scanned on a closed market is actionable;
  // skip the whole run and say so. Unaffected by the Goal 3 universe change above — the market
  // being shut is a fact about the clock, not about which pairs' sessions currently favor them.
  if (isFxMarketClosed(d.now)) {
    summary.email = { sent: false, reason: 'market closed (weekend)' }
    return summary
  }

  const results: PairScanResult[] = []
  for (const { pair } of scanOrder) {
    try {
      results.push(await d.scanPair(pair))
      summary.scanned++
    } catch (err) {
      summary.errors.push({ pair, error: err instanceof Error ? err.message : String(err) })
    }
  }

  const candidates = extractSignals(results, d.now)
  if (candidates.length === 0) return summary

  const existing = await d.loadSignals()
  const fresh: StoredSignal[] = []
  for (const c of candidates) {
    if (isDuplicateSignal(existing, c, d.now)) {
      summary.duplicatesSkipped++
      continue
    }
    fresh.push({ ...c, id: newSignalId(), notified: false })
  }
  if (fresh.length === 0) return summary

  // TIERED ALERTS (2026-09-26). This REVERSES the owner decision recorded here on 2026-07-27:
  // "suppress entirely — no footer, no tally, no labeled section for a gate-failing setup in the
  // email itself." That was right for its moment — a bos_intraday alert had just gone out for a
  // USD_CAD setup the live gate would have FAILed outright (rrT1 0.387 against a 1.0 floor), and
  // the fix was to make sure a rejected setup could never look like a green light.
  //
  // The owner has since given the opposite directive: the current cadence (~7 alerts/month against
  // a 24/5 market) is too sparse, every trade here is executed manually (there is no auto-execution
  // on this notify path — the auto-executor below only ever consumes Tier 1), and they explicitly
  // do not want this system to be "the most strict" — they'd rather see a borderline setup and
  // judge it themselves than have it silently vanish. So: gate-failing setups are no longer
  // invisible, but they are ALSO never relabeled as a green light. They get a second, clearly
  // marked, health-warned section (formatSignalDigest's Tier 2) — still never fed to the
  // auto-executor, still never rendered with Tier 1's "yes/place it" confidence.
  //
  // Tier 1 = passes (or has no gate at all — at_zone is watch-only and unfiltered by design,
  // unchanged from before this split). Tier 2 = the gate ran and explicitly FAILed the R:R floor.
  const tier1 = fresh.filter((s) => s.notifyGate?.passes !== false)
  const tier2 = fresh.filter((s) => s.notifyGate?.passes === false)
  summary.suppressedUnactionable = tier2.length

  // Live-price resolution for the drift line (2026-10-01, see notify.ts's driftLine). Only the
  // single-price-ticket kinds (bos/bos_intraday/break_retest) need a live quote at all —
  // at_zone is a watch-only zone range, not a ticket to drift from (notify.ts's driftLine already
  // excludes it independently; skipping the fetch here too just avoids a wasted OANDA round-trip
  // for a pair whose only fresh signal is an at_zone alert). Per-pair, not per-signal: two fresh
  // signals on the same pair share one quote. Wrapped in its own try/catch even though
  // defaultGetCurrentPrice already catches internally — an injected test/future dep that throws
  // instead of resolving to undefined must degrade that one pair's ticket, not the whole send.
  const pairsNeedingPrice = Array.from(new Set(fresh.filter((s) => s.kind !== 'at_zone').map((s) => s.pair)))
  const priceEntries = await Promise.all(
    pairsNeedingPrice.map(async (pair): Promise<[string, PriceQuote | undefined]> => {
      try {
        return [pair, await d.getCurrentPrice(pair)]
      } catch (err) {
        console.warn(`[scheduled-scan] getCurrentPrice threw for ${pair}, drift will render as unknown: ${err instanceof Error ? err.message : String(err)}`)
        return [pair, undefined]
      }
    }),
  )
  const prices: Record<string, PriceQuote | undefined> = Object.fromEntries(priceEntries)

  // Every fresh signal lands in one tier or the other, so an email is now always attempted here
  // (fresh.length > 0 is already guaranteed by the return above) — the old "no notify-worthy
  // signals" skip branch is gone, see the ScheduledScanSummary.email doc comment.
  const email = await d.sendEmail(formatSignalDigest(tier1, d.now, tier2, prices))
  for (const s of fresh) s.notified = email.sent
  await d.appendSignals(fresh)

  summary.newSignals = fresh
  summary.email = email

  // Auto paper-execute the fresh BOS / intraday-BOS signals (no-op unless AUTO_PAPER_EXECUTE is set
  // and practice-mode — see auto-execute.ts). Built from the journaled signal's own details, which
  // carry the setup's entry/stop/targets verbatim from the detector. Numbers that don't parse cleanly
  // sink to computeUnits -> 0 -> skipped, so a malformed detail can never place a bad order.
  // Restricted to Tier 1 ONLY (unchanged by the 2026-09-26 tiering split above): a Tier 2 setup
  // failed the exact same R:R floor log_recommendation's own re-detection enforces, so it would
  // just be rejected there anyway (auto-execute.ts routes through the same gates as a manual
  // entry) — filtering here is behaviour-neutral, it only avoids a wasted OANDA API round-trip for
  // a setup already known to fail, and keeps the auto-executor from ever touching a Tier 2 lead.
  const autoCandidates: AutoExecCandidate[] = tier1
    .filter((s) => s.kind === 'bos' || s.kind === 'bos_intraday')
    .map((s) => ({
      pair: s.pair,
      entryType: s.kind as 'bos' | 'bos_intraday',
      direction: s.direction,
      entry: Number((s.details as { entry?: unknown }).entry),
      stop: Number((s.details as { stop?: unknown }).stop),
      targets: (((s.details as { targets?: unknown }).targets as number[]) ?? []).map(Number),
    }))
  if (autoCandidates.length > 0) {
    summary.autoExecuted = await d.autoExecute(autoCandidates)
  }
  return summary
}
