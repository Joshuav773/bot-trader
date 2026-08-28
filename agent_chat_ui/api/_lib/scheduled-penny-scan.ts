import { marketClock } from './clock.js'
import { applyNumericScreen, type RawScanCandidate } from './penny-screen.js'
import {
  appendPennySignals,
  isDuplicatePennySignal,
  loadPennySignals,
  newPennySignalId,
  type PennyNumericCandidate,
} from './penny-signals.js'
import { formatPennySignalDigest, sendPennySignalEmail, type SendResult } from './penny-notify.js'

// Scheduled scan for penny-stock-trader (2026-08-27), mirroring forex's scheduled-scan.ts in
// STRUCTURE (injected deps, dedupe against a persistent journal, email digest) but deliberately
// narrower in SCOPE -- see penny-screen.ts's own comment for why. The one piece this file does
// NOT provide is `scanUniverse`: the function that actually calls Robinhood's run_scan/
// get_scanner_filter_specs. That call's real input/output schema has never been verified against
// a live capture (unlike get_equity_quotes/get_accounts/etc., which robinhood.ts documents as
// confirmed 2026-08-06) -- writing it against a guessed schema risks silently calling the wrong
// tool shape and returning nothing, which would look identical to "no candidates today" and could
// go unnoticed indefinitely. `scanUniverseNotYetImplemented` below throws loudly instead, so a
// misconfigured/premature deployment fails visibly rather than silently doing nothing.
//
// To finish this: verify run_scan/get_scanner_filter_specs live (e.g. via `vercel dev` + the chat
// UI, asking penny-stock-trader to call get_scanner_filter_specs then run_scan and reporting back
// the raw result), then implement a real `scanPennyStockUniverse()` in robinhood.ts against the
// confirmed schema and pass it as the `scanUniverse` dep here (or make it the default).

export interface ScheduledPennyScanDeps {
  scanUniverse: () => Promise<RawScanCandidate[]>
  loadSignals: typeof loadPennySignals
  appendSignals: typeof appendPennySignals
  sendEmail: (digest: { subject: string; text: string; html?: string }) => Promise<SendResult>
  now: Date
}

async function scanUniverseNotYetImplemented(): Promise<RawScanCandidate[]> {
  throw new Error(
    'scanPennyStockUniverse is not implemented: run_scan/get_scanner_filter_specs\' real schema has not been ' +
      "verified against a live capture. See CLAUDE.md's Penny Stock Trader scheduled-scan section for how to " +
      'verify it and wire the real implementation in as the scanUniverse dependency.',
  )
}

const defaultDeps: ScheduledPennyScanDeps = {
  scanUniverse: scanUniverseNotYetImplemented,
  loadSignals: loadPennySignals,
  appendSignals: appendPennySignals,
  sendEmail: sendPennySignalEmail,
  now: new Date(),
}

export interface ScheduledPennyScanSummary {
  at: string
  usEquities: string
  scanned: number
  passed: number
  newSignals: PennyNumericCandidate[]
  duplicatesSkipped: number
  email:
    | SendResult
    | { sent: false; reason: 'no new signals' | 'market closed' | 'scan not implemented' }
  error?: string
}

export async function runScheduledPennyScan(deps: Partial<ScheduledPennyScanDeps> = {}): Promise<ScheduledPennyScanSummary> {
  const d = { ...defaultDeps, ...deps }
  const clock = marketClock(d.now)

  const summary: ScheduledPennyScanSummary = {
    at: d.now.toISOString(),
    usEquities: clock.usEquities,
    scanned: 0,
    passed: 0,
    newSignals: [],
    duplicatesSkipped: 0,
    email: { sent: false, reason: 'no new signals' },
  }

  // Only 'closed' is skipped -- pre-market and after-hours stay in scope on purpose. Gap-and-go
  // (03_PATTERN_LIBRARY.md #1) is specifically a premarket phenomenon; skipping premarket would
  // blind the scan to the exact setup type it exists to catch.
  if (clock.usEquities === 'closed') {
    summary.email = { sent: false, reason: 'market closed' }
    return summary
  }

  let raw: RawScanCandidate[]
  try {
    raw = await d.scanUniverse()
  } catch (err) {
    summary.error = err instanceof Error ? err.message : String(err)
    summary.email = { sent: false, reason: 'scan not implemented' }
    return summary
  }
  summary.scanned = raw.length

  const passing = raw.map((c) => ({ raw: c, screen: applyNumericScreen(c) })).filter((r) => r.screen.passes)
  summary.passed = passing.length
  if (passing.length === 0) return summary

  const existing = await d.loadSignals()
  const fresh: PennyNumericCandidate[] = []
  for (const { raw: c, screen } of passing) {
    if (isDuplicatePennySignal(existing, { symbol: c.symbol, price: c.price }, d.now)) {
      summary.duplicatesSkipped++
      continue
    }
    fresh.push({
      id: newPennySignalId(),
      at: d.now.toISOString(),
      symbol: c.symbol,
      price: c.price,
      pctChangeOnDay: c.pctChangeOnDay,
      rvol: c.rvol,
      float: c.float,
      premarketVolume: c.premarketVolume,
      clearedFilters: screen.clearedFilters,
      notified: false,
    })
  }
  if (fresh.length === 0) return summary

  const email = await d.sendEmail(formatPennySignalDigest(fresh, d.now))
  for (const s of fresh) s.notified = email.sent
  await d.appendSignals(fresh)

  summary.newSignals = fresh
  summary.email = email
  return summary
}
