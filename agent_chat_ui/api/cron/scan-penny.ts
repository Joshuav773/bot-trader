import type { VercelRequest, VercelResponse } from '@vercel/node'
import { runScheduledPennyScan } from '../_lib/scheduled-penny-scan.js'

// Scheduled penny-stock scan endpoint (2026-08-27) -- mirrors api/cron/scan.ts's auth pattern
// exactly. Manual/local trigger:
//   curl -H "Authorization: Bearer $AGENT_CHAT_API_KEY" http://localhost:3000/api/cron/scan-penny
//
// NOTE: until scanPennyStockUniverse is implemented against a verified run_scan schema (see
// scheduled-penny-scan.ts's own comment), every invocation of this endpoint returns
// `summary.email.reason === 'scan not implemented'` with `summary.error` set -- this is expected,
// not a bug, and is why this endpoint is NOT yet wired into vercel.json's crons array.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ ok: false })

  const auth = req.headers.authorization ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  const accepted = [process.env.CRON_SECRET, process.env.AGENT_CHAT_API_KEY].filter(Boolean)
  if (accepted.length > 0 && !accepted.includes(token)) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' })
  }

  try {
    const summary = await runScheduledPennyScan()
    return res.status(200).json({ ok: true, summary })
  } catch (err) {
    return res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) })
  }
}
