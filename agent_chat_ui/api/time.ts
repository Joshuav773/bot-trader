import type { VercelRequest, VercelResponse } from '@vercel/node'
import { marketClock } from './_lib/clock.js'

// Server clock for the UI banner. Deliberately unauthenticated: it exposes nothing but the
// time and derived market-session labels, and the banner needs it before login. The client
// fetches once, computes an offset against its own clock, ticks locally, and re-syncs
// periodically — so the banner stays correct even if the user's device clock is wrong.
export default function handler(_req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  return res.json({ ok: true, clock: marketClock() })
}
