import type { VercelRequest, VercelResponse } from '@vercel/node'
import { requireAuth, handleError } from './_lib/claude.js'
import { loadUsage, summarizeUsage } from './_lib/usage.js'

// GET /api/usage?days=7 — token and estimated-cost totals for chat turns in the last N days
// (default 7, max 90): overall, per agent, per model, per UTC day, and the ten most expensive
// conversations. Costs are list-price estimates (see usage.ts), not a bill.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ ok: false })
  try {
    requireAuth(req)
    const raw = Number(req.query.days ?? 7)
    const days = Number.isFinite(raw) ? Math.min(90, Math.max(1, Math.round(raw))) : 7
    return res.json({ ok: true, ...summarizeUsage(await loadUsage(), days) })
  } catch (err) {
    return handleError(res, err)
  }
}
