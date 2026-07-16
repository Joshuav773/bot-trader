import type { VercelRequest, VercelResponse } from '@vercel/node'
import { runScheduledScan } from '../_lib/scheduled-scan.js'

// Scheduled session-aware scan endpoint (2026-07-16) — the delivery half of the signal pipeline.
// Invoked by the vercel.json cron (every 30 min) in a real deployment, or manually/locally:
//   curl -H "Authorization: Bearer $AGENT_CHAT_API_KEY" http://localhost:3000/api/cron/scan
//
// Auth: Vercel sends `Authorization: Bearer ${CRON_SECRET}` on cron invocations when CRON_SECRET
// is set. Accept that, or the app's own AGENT_CHAT_API_KEY (manual triggers). If NEITHER env var
// exists (bare local dev), allow the call — there's nothing to authenticate against.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ ok: false })

  const auth = req.headers.authorization ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  const accepted = [process.env.CRON_SECRET, process.env.AGENT_CHAT_API_KEY].filter(Boolean)
  if (accepted.length > 0 && !accepted.includes(token)) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' })
  }

  try {
    const summary = await runScheduledScan()
    return res.status(200).json({ ok: true, summary })
  } catch (err) {
    return res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) })
  }
}
