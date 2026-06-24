import type { VercelRequest, VercelResponse } from '@vercel/node'
import { recordAlert } from '../_lib/tradingview.js'

// TradingView alert webhooks are unauthenticated by default — TradingView doesn't support
// custom headers on the webhook action, so the shared secret must travel in the JSON body
// (configured in the alert's "Message" field) rather than as a bearer token.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false })

  const expectedSecret = process.env.TRADINGVIEW_WEBHOOK_SECRET
  const body = req.body ?? {}

  if (expectedSecret && body.secret !== expectedSecret) {
    return res.status(401).json({ ok: false, message: 'Invalid webhook secret' })
  }

  const symbol = typeof body.symbol === 'string' ? body.symbol : undefined
  if (!symbol) return res.status(400).json({ ok: false, message: 'symbol required' })

  await recordAlert({
    symbol,
    message: typeof body.message === 'string' ? body.message : '',
    timeframe: typeof body.timeframe === 'string' ? body.timeframe : undefined,
    price: typeof body.price === 'number' ? body.price : Number(body.price) || undefined,
    signal: typeof body.signal === 'string' ? body.signal : undefined,
    receivedAt: new Date().toISOString(),
  })

  return res.status(200).json({ ok: true })
}
