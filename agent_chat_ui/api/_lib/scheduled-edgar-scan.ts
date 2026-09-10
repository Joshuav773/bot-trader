import { hasEdgarUserAgent, discoverEdgarSignals } from './edgar.js'
import { appendEdgarSignals, isDuplicateEdgarSignal, loadEdgarSignals, type EdgarSignal } from './edgar-signals.js'
import { formatEdgarSignalDigest, sendEdgarSignalEmail, type SendResult } from './edgar-notify.js'

// Scheduled EDGAR scan (2026-08-31), mirroring scheduled-penny-scan.ts's structure (injected deps,
// dedupe against a persistent journal, email digest) -- but see the KNOWN COVERAGE GAP below before
// wiring this into vercel.json's crons, which this file deliberately has NOT been (same
// "scaffolded, not yet live" convention as scan-penny.ts, for a different reason).
//
// KNOWN COVERAGE GAP -- read before enabling a cron: edgar.ts's fetchCurrentFeedEntries hits SEC's
// `getcurrent` endpoint, which is a LIVE SNAPSHOT of the most recent ~40-400 filings across ALL
// SEC filers network-wide at the instant of the call -- not a queryable archive of a full day.
// Verified live 2026-08-31: a count=100 pull of type=4 returned entries spanning only a few real
// minutes. This repo's existing cron (api/cron/scan.ts) runs ONCE DAILY (vercel.json:
// "0 13 * * *", not the "*/30" the forex section of CLAUDE.md describes -- that gap between
// documented and actual cadence is itself unresolved, see CLAUDE.md's own note on it). A once-daily
// invocation of THIS scan would see only that day's timestamp's live snapshot and silently miss
// the vast majority of the day's Form 4/13D filings -- not a bug in this code, a mismatch between
// what `getcurrent` can see and how infrequently a Hobby-plan cron can call it. Fixing this for
// real needs either (a) a much more frequent cron (every 10-30 min, so each poll's snapshot window
// comfortably covers the gap since the last one -- unverified whether the Vercel plan here supports
// that cadence, the same open question CLAUDE.md already flags for the forex cron), or (b) switching
// to SEC's full-day index files (e.g. daily-index/{YYYY}/QTR{n}/form.{YYYYMMDD}.idx) for a genuinely
// complete daily catch-up -- not attempted here, since fetching per-filing XML detail for a FULL
// day's Form 4 volume (hundreds to low thousands network-wide) cannot fit in one serverless
// invocation's duration budget either way; it would need a pre-filter (e.g. against a known
// small-cap ticker universe) before per-filing detail fetches, which does not exist in this repo.
//
// Until one of those is actually built and verified, this file is usable via manual/local trigger
// (api/cron/scan-edgar.ts) and, more importantly, via the always-live scan_insider_activity chat
// tool (edgar.ts) -- neither of those has this gap, since both call SEC fresh at the moment asked.

export interface ScheduledEdgarScanDeps {
  discover: typeof discoverEdgarSignals
  loadSignals: typeof loadEdgarSignals
  appendSignals: typeof appendEdgarSignals
  sendEmail: (digest: { subject: string; text: string; html?: string }) => Promise<SendResult>
  now: Date
}

const defaultDeps: ScheduledEdgarScanDeps = {
  discover: discoverEdgarSignals,
  loadSignals: loadEdgarSignals,
  appendSignals: appendEdgarSignals,
  sendEmail: sendEdgarSignalEmail,
  now: new Date(),
}

export interface ScheduledEdgarScanSummary {
  at: string
  clustersFound: number
  fresh13DsFound: number
  newSignals: EdgarSignal[]
  duplicatesSkipped: number
  email: SendResult | { sent: false; reason: 'no new signals' | 'EDGAR not configured' }
  error?: string
}

export async function runScheduledEdgarScan(deps: Partial<ScheduledEdgarScanDeps> = {}): Promise<ScheduledEdgarScanSummary> {
  const d = { ...defaultDeps, ...deps }

  const summary: ScheduledEdgarScanSummary = {
    at: d.now.toISOString(),
    clustersFound: 0,
    fresh13DsFound: 0,
    newSignals: [],
    duplicatesSkipped: 0,
    email: { sent: false, reason: 'no new signals' },
  }

  if (!hasEdgarUserAgent()) {
    summary.email = { sent: false, reason: 'EDGAR not configured' }
    return summary
  }

  let result: Awaited<ReturnType<typeof discoverEdgarSignals>>
  try {
    result = await d.discover({ now: d.now })
  } catch (err) {
    summary.error = err instanceof Error ? err.message : String(err)
    summary.email = { sent: false, reason: 'EDGAR not configured' }
    return summary
  }
  summary.clustersFound = result.clusters.length
  summary.fresh13DsFound = result.fresh13Ds.length

  const existing = await d.loadSignals()
  const fresh = result.candidates.filter((c) => !isDuplicateEdgarSignal(existing, { kind: c.kind, issuerCik: c.issuerCik }, d.now))
  summary.duplicatesSkipped = result.candidates.length - fresh.length
  if (fresh.length === 0) return summary

  const email = await d.sendEmail(formatEdgarSignalDigest(fresh, d.now))
  for (const s of fresh) s.notified = email.sent
  await d.appendSignals(fresh)

  summary.newSignals = fresh
  summary.email = email
  return summary
}
