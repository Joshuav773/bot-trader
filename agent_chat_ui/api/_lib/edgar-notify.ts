import { dualTimeLabel } from './clock.js'
import { sendSignalEmail, type SendResult } from './notify.js'
import type { EdgarSignal } from './edgar-signals.js'

// Email digest for the EDGAR scheduled scan (2026-08-31). Reuses notify.ts's sendSignalEmail
// as-is (already generic) -- only the content builder is new, mirroring penny-notify.ts's split.

export { sendSignalEmail as sendEdgarSignalEmail }
export type { SendResult }

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function kindLabel(kind: EdgarSignal['kind']): string {
  return kind === 'insider_cluster' ? 'Insider Cluster Buy' : 'Fresh Schedule 13D'
}

function candidateCardText(s: EdgarSignal): string {
  return (
    `${kindLabel(s.kind)}: ${s.ticker ?? s.issuerName}${s.price !== null ? ` — $${s.price}` : ''}\n` +
    `${s.summary}\n` +
    `This is a real SEC filing, not a catalyst or pattern-match confirmation -- research WHY before treating it as a candidate.`
  )
}

function candidateCardHtml(s: EdgarSignal, index: number): string {
  const color = s.kind === 'insider_cluster' ? '#0a7a3d' : '#7a4b0a'
  const bg = s.kind === 'insider_cluster' ? '#e6f7ee' : '#fff3e6'
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:${index === 0 ? '0' : '20px'} 0 0;border:1px solid #e2e2e6;border-radius:10px;overflow:hidden;">
    <tr>
      <td style="background:${bg};padding:14px 20px;border-bottom:3px solid ${color};">
        <span style="display:inline-block;background:${color};color:#fff;font-weight:700;font-size:11px;letter-spacing:.03em;padding:2px 8px;border-radius:5px;">${escapeHtml(kindLabel(s.kind))}</span>
        <span style="font-size:18px;font-weight:700;color:#1a1a1a;margin-left:8px;">${escapeHtml(s.ticker ?? s.issuerName)}</span>
        ${s.price !== null ? `<span style="font-size:14px;color:#555;margin-left:8px;">$${s.price}</span>` : ''}
      </td>
    </tr>
    <tr>
      <td style="padding:16px 20px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#333;">
        <p style="margin:0 0 10px;font-size:13px;line-height:1.5;">${escapeHtml(s.summary)}</p>
        <p style="margin:0;padding:10px 12px;background:#fff8e6;border:1px solid #f0dca0;border-radius:6px;font-size:13px;line-height:1.5;color:#6b5a1e;">
          This is a real SEC filing, not a catalyst or pattern-match confirmation — research WHY before treating it as a candidate.
        </p>
      </td>
    </tr>
  </table>`
}

export function formatEdgarSignalDigest(signals: EdgarSignal[], now: Date): { subject: string; text: string; html: string } {
  const headline =
    signals.length === 1
      ? `${signals[0].ticker ?? signals[0].issuerName} — ${signals[0].kind === 'insider_cluster' ? 'insider cluster buy' : 'fresh 13D'}`
      : `${signals.length} EDGAR pre-catalyst signals`
  const subject = `[bot-trader] ${headline}`
  const when = dualTimeLabel(now)

  const disclaimer =
    'These are real SEC filings (Form 4 insider Code-P purchases, Schedule 13D activist stakes), price-filtered to ' +
    'penny-stock range where a live price was resolvable -- not catalyst confirmation, not a chart-pattern match, ' +
    'and not a trade candidate until the full gate stack has been applied.'

  const text = `Detected ${when}.\n\n` + signals.map(candidateCardText).join('\n\n---\n\n') + `\n\n${disclaimer}\n`

  const html = `
<div style="max-width:600px;margin:0 auto;padding:24px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;">
      <p style="margin:0 0 2px;font-size:12px;color:#888;text-transform:uppercase;letter-spacing:.06em;">Bot Trader — EDGAR Pre-Catalyst Screen</p>
      <p style="margin:0;font-size:14px;color:#555;">Detected ${escapeHtml(when)}</p>
    </td>
  </tr></table>

  ${signals.map((s, i) => candidateCardHtml(s, i)).join('')}

  <p style="margin:24px 0 0;padding:14px 16px;background:#fff8e6;border:1px solid #f0dca0;border-radius:8px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:12.5px;line-height:1.5;color:#6b5a1e;">
    ⚠️ ${escapeHtml(disclaimer)}
  </p>
</div>`

  return { subject, text, html }
}
