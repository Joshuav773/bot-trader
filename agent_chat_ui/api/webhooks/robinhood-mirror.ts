import type { VercelRequest, VercelResponse } from '@vercel/node'
import { timingSafeEqual } from 'node:crypto'
import { runMirrorPoll, productionMirrorDeps, publicSummary, type MirrorPollSummary } from '../_lib/robinhood-mirror.js'

// The mirror's DOORBELL (2026-12-14). Robinhood has no webhooks, but it does email the account
// holder when an order executes. Forward that email here (an inbound-email service, a Gmail
// filter, or an iPhone Shortcuts "Email" automation) and this endpoint runs the mirror poll at once.
//
// The email is ONLY a trigger. Nothing in its body is parsed or trusted: the fill itself is read
// fresh from Robinhood's own API by the same read-only poll the cron runs, and the poll's seen-set
// makes extra or duplicate rings harmless. So a forged ring can, at worst, cause one extra read.
//
// Auth: ROBINHOOD_MIRROR_WEBHOOK_SECRET, as `?secret=` in the URL (email-forwarding services can't
// set headers) or as a Bearer token. With the secret unset, the endpoint refuses every call.
//
// A fill can take a few seconds to show as `filled` in the order list after the email goes out, so
// an empty first read is retried, up to twice, 8 seconds apart. Every retry must fit the function's
// time limit (vercel.json maxDuration: 60s): a retry starts only if its wait plus one worst-case
// poll still ends before RETRY_DEADLINE_MS. A poll is a token refresh plus two Robinhood reads,
// normally a few seconds; POLL_ALLOWANCE_MS is deliberately generous. If the deadline cuts the
// retries short, the backstop cron still catches the fill.
const RETRY_DELAYS_MS = [8_000, 8_000]
const RETRY_DEADLINE_MS = 45_000
const POLL_ALLOWANCE_MS = 12_000

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ ok: false })

  const expected = process.env.ROBINHOOD_MIRROR_WEBHOOK_SECRET
  if (!expected) {
    return res.status(503).json({ ok: false, message: 'ROBINHOOD_MIRROR_WEBHOOK_SECRET is not set; the doorbell is disabled.' })
  }
  const auth = req.headers.authorization ?? ''
  const given = typeof req.query.secret === 'string' ? req.query.secret : auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!given || !secretMatches(given, expected)) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' })
  }

  try {
    const startedAt = Date.now()
    const deps = await productionMirrorDeps({ ignoreMarketHours: req.query.force === '1' })
    let summary: MirrorPollSummary = await runMirrorPoll(deps)
    for (const delay of RETRY_DELAYS_MS) {
      if (!summary.ok || summary.skipped || summary.baselined !== undefined || summary.newFills.length > 0) break
      if (Date.now() - startedAt + delay + POLL_ALLOWANCE_MS > RETRY_DEADLINE_MS) break
      await new Promise((r) => setTimeout(r, delay))
      summary = await runMirrorPoll(deps)
    }
    return res.status(summary.ok ? 200 : 503).json(publicSummary(summary))
  } catch (err) {
    // The message can carry Robinhood response text; log it here, return only a generic error.
    console.error('[robinhood-mirror webhook]', err)
    return res.status(500).json({ ok: false, message: 'Mirror poll failed; see the function logs.' })
  }
}
