import { DEFAULT_PAIRS, scanPair, type PairScanResult } from './confluence.js'
import { activeSessions, isFxMarketClosed, sessionFavoredPairs } from './trading-sessions.js'
import { appendSignals, isDuplicateSignal, loadSignals, newSignalId, type StoredSignal } from './signals.js'
import { formatSignalDigest, sendSignalEmail, type SendResult } from './notify.js'
import { formatConviction } from './conviction.js'
import { autoExecuteBosSetups, type AutoExecCandidate, type AutoExecResult, type AutoExecDeps } from './auto-execute.js'
import { fetchOpenTradeInstruments, fetchSizingInputs, placeOrderProgrammatic, tradingEnv } from './oanda.js'
import { executeRecommendationTool } from './recommendations.js'
import { checkRR } from './validate-setup.js'
import type { Direction } from './trade-math.js'

// The scheduled session-aware scan (2026-07-16): scans only the pairs the fitness matrix favors
// for the sessions active right now, journals every notable signal, and notifies once per new
// physical setup. Built after the XAU/USD break-retest formed during NY (where XAU_USD rates
// BEST), gate-PASSed, and expired unobserved between manual scans — detection worked, delivery
// didn't exist. Pure orchestration over injected deps so the selection/dedupe/notify logic is
// unit-testable without OANDA or Resend.

export interface ScheduledScanDeps {
  scanPair: typeof scanPair
  loadSignals: typeof loadSignals
  appendSignals: typeof appendSignals
  sendEmail: (digest: { subject: string; text: string }) => Promise<SendResult>
  // Auto paper-executor. Injected (default = the real one below) so the scan is testable without
  // OANDA. The default is env-gated OFF and hard practice-only — see auto-execute.ts's four layers.
  autoExecute: (candidates: AutoExecCandidate[]) => Promise<AutoExecResult[]>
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

const defaultDeps: ScheduledScanDeps = {
  scanPair,
  loadSignals,
  appendSignals,
  sendEmail: sendSignalEmail,
  autoExecute: (candidates) => autoExecuteBosSetups(candidates, realAutoExecDeps()),
  now: new Date(),
}

export interface ScheduledScanSummary {
  at: string
  activeSessions: string[]
  favored: { pair: string; fitness: string }[]
  scanned: number
  errors: { pair: string; error: string }[]
  newSignals: StoredSignal[]
  duplicatesSkipped: number
  email: SendResult | { sent: false; reason: 'no new signals' | 'market closed (weekend)' | 'no notify-worthy signals' }
  // Auto paper-execute outcomes for the fresh BOS / intraday-BOS signals (empty unless
  // AUTO_PAPER_EXECUTE is set and practice-mode; see auto-execute.ts).
  autoExecuted: AutoExecResult[]
  // Fresh signals that were journaled but withheld from the email because they FAIL the same R:R
  // floors the real entry gates enforce (evaluateNotifyGate, added 2026-07-27). Journaled always;
  // never emailed.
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
  const favored = sessionFavoredPairs(DEFAULT_PAIRS, d.now)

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
  // skip the whole run and say so.
  if (isFxMarketClosed(d.now)) {
    summary.email = { sent: false, reason: 'market closed (weekend)' }
    return summary
  }
  if (favored.length === 0) return summary // every pair AVOID for this session mix — nothing to scan

  const results: PairScanResult[] = []
  for (const { pair } of favored) {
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

  // Filter which fresh signals are worth putting in front of the user. A signal with no
  // notifyGate (at_zone — watch-only, unfiltered by design) stays notify-worthy; one whose gate
  // ran and explicitly failed is suppressed from the email but still journaled below. Owner
  // decision (2026-07-27): suppress entirely — no footer, no tally, no labeled section for a
  // gate-failing setup in the email itself.
  const notifyWorthy = fresh.filter((s) => s.notifyGate?.passes !== false)
  const suppressed = fresh.filter((s) => s.notifyGate?.passes === false)
  summary.suppressedUnactionable = suppressed.length

  let email: SendResult | { sent: false; reason: 'no notify-worthy signals' }
  if (notifyWorthy.length > 0) {
    email = await d.sendEmail(formatSignalDigest(notifyWorthy, d.now))
  } else {
    email = { sent: false, reason: 'no notify-worthy signals' }
  }
  for (const s of fresh) s.notified = notifyWorthy.includes(s) && email.sent
  await d.appendSignals(fresh)

  summary.newSignals = fresh
  summary.email = email

  // Auto paper-execute the fresh BOS / intraday-BOS signals (no-op unless AUTO_PAPER_EXECUTE is set
  // and practice-mode — see auto-execute.ts). Built from the journaled signal's own details, which
  // carry the setup's entry/stop/targets verbatim from the detector. Numbers that don't parse cleanly
  // sink to computeUnits -> 0 -> skipped, so a malformed detail can never place a bad order.
  // Also restricted to notify-worthy signals (2026-07-27): a gate-failing setup would just get
  // rejected by log_recommendation's own re-detection anyway (auto-execute.ts routes through the
  // same gates as a manual entry), so filtering here is behaviour-neutral — it only avoids a
  // wasted OANDA API round-trip for a setup already known to fail.
  const autoCandidates: AutoExecCandidate[] = notifyWorthy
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
