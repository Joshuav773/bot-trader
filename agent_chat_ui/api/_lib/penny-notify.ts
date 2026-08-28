import { dualTimeLabel } from './clock.js'
import { sendSignalEmail, type SendResult } from './notify.js'
import type { PennyNumericCandidate } from './penny-signals.js'

// Email digest for the penny-stock scheduled scan (2026-08-27). Reuses notify.ts's
// sendSignalEmail as-is -- that function's signature is already generic ({subject, text, html?}),
// it doesn't know or care about forex's StoredSignal shape, so there's no need to fork or
// generalize it. Only the CONTENT builder is new, because forex's formatSignalDigest is written
// entirely in terms of pairs/pips/session-fitness/BOS-or-break-retest, none of which apply here.

export { sendSignalEmail as sendPennySignalEmail }
export type { SendResult }

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function candidateCardText(c: PennyNumericCandidate): string {
  return (
    `${c.symbol} — $${c.price} (${c.pctChangeOnDay >= 0 ? '+' : ''}${c.pctChangeOnDay}% on the day)\n` +
    `RVOL ${c.rvol}x` +
    (c.float !== null ? ` · float ${(c.float / 1_000_000).toFixed(1)}M` : ' · float unknown') +
    (c.premarketVolume !== null ? ` · premarket vol ${(c.premarketVolume / 1000).toFixed(0)}K` : '') +
    `\nCleared: ${c.clearedFilters.join(', ')}\n` +
    `This is a NUMERIC hit only -- no catalyst or chart-pattern check has run. Open the chat and ask The Float ` +
    `Hunter to run the full gate (catalyst, spread, tradability, pattern match) before treating this as a candidate.`
  )
}

function candidateCardHtml(c: PennyNumericCandidate, index: number): string {
  const pctColor = c.pctChangeOnDay >= 0 ? '#0a7a3d' : '#b3261e'
  const pctBg = c.pctChangeOnDay >= 0 ? '#e6f7ee' : '#fdecea'
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:${index === 0 ? '0' : '20px'} 0 0;border:1px solid #e2e2e6;border-radius:10px;overflow:hidden;">
    <tr>
      <td style="background:${pctBg};padding:14px 20px;border-bottom:3px solid ${pctColor};">
        <span style="font-size:18px;font-weight:700;color:#1a1a1a;">${escapeHtml(c.symbol)}</span>
        <span style="font-size:14px;color:#555;margin-left:8px;">$${c.price}</span>
        <span style="display:inline-block;background:${pctColor};color:#fff;font-weight:700;font-size:12px;letter-spacing:.03em;padding:2px 8px;border-radius:5px;margin-left:8px;">${c.pctChangeOnDay >= 0 ? '+' : ''}${c.pctChangeOnDay}%</span>
      </td>
    </tr>
    <tr>
      <td style="padding:16px 20px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#333;">
        <p style="margin:0 0 10px;font-size:13px;color:#666;">
          RVOL ${escapeHtml(String(c.rvol))}x
          ${c.float !== null ? ` · float ${(c.float / 1_000_000).toFixed(1)}M` : ' · float unknown'}
          ${c.premarketVolume !== null ? ` · premarket vol ${(c.premarketVolume / 1000).toFixed(0)}K` : ''}
        </p>
        <p style="margin:0 0 10px;font-size:13px;color:#444;">Cleared: ${escapeHtml(c.clearedFilters.join(', '))}</p>
        <p style="margin:0;padding:10px 12px;background:#fff8e6;border:1px solid #f0dca0;border-radius:6px;font-size:13px;line-height:1.5;color:#6b5a1e;">
          This is a NUMERIC hit only — no catalyst or chart-pattern check has run. Open the chat and ask The Float Hunter to run the full gate before treating this as a candidate.
        </p>
      </td>
    </tr>
  </table>`
}

export function formatPennySignalDigest(candidates: PennyNumericCandidate[], now: Date): { subject: string; text: string; html: string } {
  const headline = candidates.length === 1 ? `${candidates[0].symbol} cleared the numeric screen` : `${candidates.length} symbols cleared the numeric screen`
  const subject = `[bot-trader] ${headline}`
  const when = dualTimeLabel(now)

  const disclaimer =
    'These are NUMERIC hits only (price/RVOL/float/premarket-volume) — no catalyst check, spread check, tradability ' +
    'check, or chart-pattern match has run. Nothing here is a trade candidate until the full gate stack in ' +
    '01_SCREENING_FRAMEWORK.md / 02_RISK_AND_LIQUIDITY.md / 03_PATTERN_LIBRARY.md has been applied, and nothing ' +
    'executes without your explicit confirmation regardless.'

  const text = `Detected ${when}.\n\n` + candidates.map(candidateCardText).join('\n\n---\n\n') + `\n\n${disclaimer}\n`

  const html = `
<div style="max-width:600px;margin:0 auto;padding:24px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;">
      <p style="margin:0 0 2px;font-size:12px;color:#888;text-transform:uppercase;letter-spacing:.06em;">Bot Trader — Penny Stock Screen</p>
      <p style="margin:0;font-size:14px;color:#555;">Detected ${escapeHtml(when)}</p>
    </td>
  </tr></table>

  ${candidates.map((c, i) => candidateCardHtml(c, i)).join('')}

  <p style="margin:24px 0 0;padding:14px 16px;background:#fff8e6;border:1px solid #f0dca0;border-radius:8px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:12.5px;line-height:1.5;color:#6b5a1e;">
    ⚠️ ${escapeHtml(disclaimer)}
  </p>
</div>`

  return { subject, text, html }
}
