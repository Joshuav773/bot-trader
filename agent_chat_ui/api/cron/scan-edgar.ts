import type { VercelRequest, VercelResponse } from '@vercel/node'
import { runScheduledEdgarScan } from '../_lib/scheduled-edgar-scan.js'

// Scheduled EDGAR insider-cluster / fresh-13D scan (2026-08-31) -- same auth pattern as
// api/cron/scan.ts and api/cron/scan-penny.ts. Manual/local trigger:
//   curl -H "Authorization: Bearer $AGENT_CHAT_API_KEY" http://localhost:3000/api/cron/scan-edgar
//
// NOT wired into vercel.json's crons yet -- see scheduled-edgar-scan.ts's own "KNOWN COVERAGE GAP"
// comment for why (SEC's getcurrent feed is a live snapshot, not a full-day archive; a once-daily
// invocation the way this repo's existing cron runs would systematically undersample).
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ ok: false })

  const auth = req.headers.authorization ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  const accepted = [process.env.CRON_SECRET, process.env.AGENT_CHAT_API_KEY].filter(Boolean)
  if (accepted.length > 0 && !accepted.includes(token)) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' })
  }

  try {
    const summary = await runScheduledEdgarScan()
    return res.status(200).json({ ok: true, summary })
  } catch (err) {
    return res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) })
  }
}
