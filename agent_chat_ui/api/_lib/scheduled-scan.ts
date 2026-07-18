import { DEFAULT_PAIRS, scanPair, type PairScanResult } from './confluence.js'
import { activeSessions, isFxMarketClosed, sessionFavoredPairs } from './trading-sessions.js'
import { appendSignals, isDuplicateSignal, loadSignals, newSignalId, type StoredSignal } from './signals.js'
import { formatSignalDigest, sendSignalEmail, type SendResult } from './notify.js'
import { formatConviction } from './conviction.js'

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
  now: Date
}

const defaultDeps: ScheduledScanDeps = {
  scanPair,
  loadSignals,
  appendSignals,
  sendEmail: sendSignalEmail,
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
  email: SendResult | { sent: false; reason: 'no new signals' | 'market closed (weekend)' }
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

  const email = await d.sendEmail(formatSignalDigest(fresh, d.now))
  for (const s of fresh) s.notified = email.sent
  await d.appendSignals(fresh)

  summary.newSignals = fresh
  summary.email = email
  return summary
}
