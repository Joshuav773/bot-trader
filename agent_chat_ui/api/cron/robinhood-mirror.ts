import type { VercelRequest, VercelResponse } from '@vercel/node'
import { runMirrorPoll, productionMirrorDeps, publicSummary } from '../_lib/robinhood-mirror.js'

// Trade-mirror poll (2026-12-14): the scheduled backstop. It checks the partner's Robinhood account
// for new option fills and emails any it finds. It reads only and never places an order (see
// robinhood-mirror.ts). Outside Mon-Fri 9:25-16:20 ET it returns before calling Robinhood at all.
//
// The primary trigger is the doorbell (api/webhooks/robinhood-mirror.ts), which runs this same
// poll the moment Robinhood's fill email arrives. This endpoint catches anything the doorbell
// missed, so it can run every 5-10 minutes instead of every minute:
//   curl -H "Authorization: Bearer $CRON_SECRET" https://<deployment>/api/cron/robinhood-mirror
// Same auth as /api/cron/scan: CRON_SECRET or AGENT_CHAT_API_KEY. `?force=1` skips the
// market-hours guard, for testing after the close.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ ok: false })

  const auth = req.headers.authorization ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  const accepted = [process.env.CRON_SECRET, process.env.AGENT_CHAT_API_KEY].filter(Boolean)
  if (accepted.length > 0 && !accepted.includes(token)) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' })
  }

  try {
    const summary = await runMirrorPoll(await productionMirrorDeps({ ignoreMarketHours: req.query.force === '1' }))
    return res.status(summary.ok ? 200 : 503).json(publicSummary(summary))
  } catch (err) {
    // The message can carry Robinhood response text; log it here, return only a generic error.
    console.error('[robinhood-mirror cron]', err)
    return res.status(500).json({ ok: false, message: 'Mirror poll failed; see the function logs.' })
  }
}
