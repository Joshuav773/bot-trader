import { dualTimeLabel } from './clock.js'
import type { StoredSignal } from './signals.js'

// Outbound notification channel for the scheduled scan (2026-07-16). Email via Resend's plain
// HTTP API (no SDK dependency), gated on RESEND_API_KEY + ALERT_EMAIL_TO — when either is
// missing, sends degrade to an explicit {sent: false, reason} that gets recorded on the signal,
// never a silent success. The XAU/USD miss this system exists to prevent was a latency problem:
// the signal was real, the gate PASSed, and nobody knew for 2.5 hours.

export interface SendResult {
  sent: boolean
  reason?: string
}

// Pure digest formatting — one email per scan tick, covering every new signal in it.
export function formatSignalDigest(signals: StoredSignal[], now: Date): { subject: string; text: string } {
  const headline =
    signals.length === 1
      ? `${signals[0].pair} ${signals[0].direction} ${signals[0].kind === 'break_retest' ? 'break-retest' : 'at-zone rejection'}`
      : `${signals.length} setups detected`
  const subject = `[bot-trader] ${headline}`
  const lines = signals.map((s) => {
    const d = s.details as { entry?: number; stop?: number; targets?: number[] }
    const ticket =
      d.entry !== undefined && d.stop !== undefined
        ? ` | entry ${d.entry} stop ${d.stop}${Array.isArray(d.targets) && d.targets.length ? ` T1 ${d.targets[0]}` : ''}`
        : ''
    return `- ${s.pair} ${s.direction} ${s.kind} @ level ${s.level} (session fitness ${s.sessionFitness})${ticket}\n  ${s.summary}`
  })
  const text =
    `Detected ${dualTimeLabel(now)} during [${signals[0]?.activeSessions.join(', ') ?? ''}].\n\n` +
    `${lines.join('\n\n')}\n\n` +
    `These are code-detected signals, not orders. Break-retest setups decay fast (~3h freshness window) — ` +
    `verify with the gate before entering, and check news: the calendar feed is best-effort and may have been unavailable at detection time.\n`
  return { subject, text }
}

export async function sendSignalEmail(
  digest: { subject: string; text: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY
  const to = process.env.ALERT_EMAIL_TO
  if (!apiKey || !to) {
    return { sent: false, reason: 'Email not configured (RESEND_API_KEY and ALERT_EMAIL_TO required).' }
  }
  const from = process.env.ALERT_EMAIL_FROM ?? 'Bot Trader <onboarding@resend.dev>'
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: digest.subject, text: digest.text }),
    })
    if (!res.ok) {
      const body = await res.text()
      return { sent: false, reason: `Resend ${res.status}: ${body.slice(0, 200)}` }
    }
    return { sent: true }
  } catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
