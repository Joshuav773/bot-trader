import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  runMirrorPoll,
  getMirrorSourceClient,
  mirrorStateStore,
  mirrorJournalStore,
  mirrorSourceLabel,
} from '../_lib/robinhood-mirror.js'
import { sendSignalEmail } from '../_lib/notify.js'

// Trade-mirror poll (2026-12-14). Robinhood has no webhooks, so this endpoint IS the webhook: call
// it on a short clock and it checks the partner's Robinhood account for new option fills and emails
// any it finds. It reads only and never places an order (see robinhood-mirror.ts).
//
// Cadence matters: an options fill copied 30 minutes late is a different trade. GitHub Actions'
// scheduler runs hours apart on this repo (see .github/workflows/scheduled-scan.yml) and Vercel
// Hobby allows only daily crons, so point an external 1-minute pinger at this URL:
//   curl -H "Authorization: Bearer $CRON_SECRET" https://<deployment>/api/cron/robinhood-mirror
// Same auth as /api/cron/scan: CRON_SECRET or AGENT_CHAT_API_KEY.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ ok: false })

  const auth = req.headers.authorization ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  const accepted = [process.env.CRON_SECRET, process.env.AGENT_CHAT_API_KEY].filter(Boolean)
  if (accepted.length > 0 && !accepted.includes(token)) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' })
  }

  try {
    const summary = await runMirrorPoll({
      client: getMirrorSourceClient(),
      stateStore: mirrorStateStore,
      journalStore: mirrorJournalStore,
      sendEmail: (digest) => sendSignalEmail(digest),
      now: () => new Date(),
      accountFilter: process.env.ROBINHOOD_MIRROR_SOURCE_ACCOUNT || undefined,
      sourceLabel: mirrorSourceLabel(),
    })
    // rawOrder stays in the journal; keep the HTTP response small.
    const newFills = summary.newFills.map((s) => ({ ...s, rawOrder: undefined }))
    return res.status(summary.ok ? 200 : 503).json({ ...summary, newFills })
  } catch (err) {
    return res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) })
  }
}
