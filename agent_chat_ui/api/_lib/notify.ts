import { dualTimeLabel } from './clock.js'
import type { StoredSignal } from './signals.js'
import { pipSize, typicalSpreadPips } from './trade-math.js'

// Outbound notification channel for the scheduled scan (2026-07-16). Email via Resend's plain
// HTTP API (no SDK dependency), gated on RESEND_API_KEY + ALERT_EMAIL_TO — when either is
// missing, sends degrade to an explicit {sent: false, reason} that gets recorded on the signal,
// never a silent success. The XAU/USD miss this system exists to prevent was a latency problem:
// the signal was real, the gate PASSed, and nobody knew for 2.5 hours.

export interface SendResult {
  sent: boolean
  reason?: string
}

function prettyPair(pair: string): string {
  return pair.replace('_', '/')
}

const DIRECTION_STYLE: Record<'LONG' | 'SHORT', { label: string; color: string; bg: string; verb: string }> = {
  LONG: { label: 'LONG', color: '#0a7a3d', bg: '#e6f7ee', verb: 'buy' },
  SHORT: { label: 'SHORT', color: '#b3261e', bg: '#fdecea', verb: 'sell' },
}

const FITNESS_LABEL: Record<string, string> = {
  BEST: '🔥 Best session for this pair right now',
  OK: '🟡 Tradeable session, not peak',
  AVOID: '⚠️ Weak session for this pair',
}

// Per-signal-kind guidance: what the detector already confirmed, what to verify before acting,
// and the exact step order — the same discipline enforced in the system prompt (gate before
// trigger, never chase a stale price), written out for a human reading on a phone.
function signalGuidance(s: StoredSignal): { lookFor: string[]; steps: string[] } {
  if (s.kind === 'bos') {
    return {
      lookFor: [
        'A confirmed break of structure (two full candle closes through the level — wicks don\'t count) followed by the first counter-swing, already detected in code.',
        'This is the primary entry type — the only one with a measured post-cost edge (+0.219R over 160 backtested trades incl. realistic spread, 66% win rate) — but it decays fast: the entry swing must be within the last ~3 H4 candles.',
      ],
      steps: [
        'Open the chat and ask to re-verify this signal — do not act on the numbers in this email alone.',
        'The gate re-detects the structure break and entry swing independently from live candles; if price drifted too far, it FAILs on drift — the trade is gone, not wrong.',
        'If it PASSes, confirm no high-impact news in the next 30 minutes and that no fresh release is still in its impulse/correction phase.',
        'Only after you say "yes" / "place it" does an order get submitted — nothing executes automatically.',
        'Decide your exit before you enter, not while watching the position afterward — live-journal results for BOS specifically are a wash between holding to the final target and exiting at T1 (−0.02R over 14 trades), so there is no edge to lean on either way here. If the gate later rescues this ticket to a T2-only target on re-verification, T2 becomes the exit and T1 was never reachable for it.',
      ],
    }
  }
  if (s.kind === 'bos_intraday') {
    return {
      lookFor: [
        'An H1 structure break with the first counter-swing confirmed — the identical detector as H4 BOS, just run on H1 candles instead of H4.',
        'This decays roughly 4x faster than H4 BOS: the freshness window is ~3 H1 candles (≈3 hours) vs H4\'s ~12 hours, and the stop is floored at 3.0x ATR (INTRADAY_ATR_STOP_FLOOR, raised from 2.0x on 2026-09-10) — a floor the H4 path does not apply.',
      ],
      steps: [
        'Open the chat and ask to re-verify this signal — do not act on the numbers in this email alone.',
        'The gate re-detects the H1 structure break and entry swing independently from live candles; if price drifted too far, it FAILs on drift — the trade is gone, not wrong.',
        'If it PASSes, confirm no high-impact news in the next 30 minutes and that no fresh release is still in its impulse/correction phase.',
        'Only after you say "yes" / "place it" does an order get submitted — nothing executes automatically.',
        'Decide your exit before you enter — no live-journal T1-vs-target comparison exists yet for this kind specifically. Bigger caveat: since the ATR stop floor was raised to 3.0x (2026-09-10), the multi-year idealized-fill backtest is 131 trades, 42.0% win, +0.2704R avg, and the realistic-fill measurement — a market fill at the actual, structurally-stale entry price, same live gate re-applied — is now positive too: 96 trades, 37.5% win, +0.1610R avg, +15.5R total, 18.03R maxDD. That total is broader than the alternative floor tested (2.5x measured a higher total but only 6 of 11 pairs positive) — at 3.0x the top two pairs supply roughly 86% of the total and 8 of 11 pairs are net positive. Intraday stops are smaller, so fill quality matters more, not less. (No T2-only rescue on re-verification here — validate-bos-intraday.ts deliberately does not port the H4-BOS-specific rescue.)',
      ],
    }
  }
  if (s.kind === 'break_retest') {
    return {
      lookFor: [
        `A confirmed level break at ${s.level}, a retest, and a closing confirmation candle — already detected in code, not eyeballed.`,
        'This decays fast: the tradeable window is roughly 3 hourly candles from confirmation. The longer you wait, the more likely the entry price below has already drifted.',
      ],
      steps: [
        'Open the chat and ask to re-verify this signal — do not act on the numbers in this email alone.',
        'The gate re-detects the setup from live candles independently. If price has moved too far from the entry below, it will FAIL on drift — that means the trade is gone, not that the alert was wrong.',
        'If it PASSes, confirm there is no high-impact news in the next 30 minutes.',
        'Only after you say "yes" / "place it" does an order get submitted — nothing executes automatically.',
        'Decide your exit before you enter, not while watching the position afterward — the live journal favors holding break-retest setups to the final target over exiting at T1 (+0.445R over 23 trades, still a thin sample). (T2-only rescue on re-verification is a BOS-specific gate behavior and does not apply to break-retest tickets.)',
      ],
    }
  }
  return {
    lookFor: [
      `Price sitting inside the ${s.pair} confluence zone with a closed H1 candle that already showed a valid rejection wick.`,
      'This is a reversal-type zone alert — reversal ENTRIES are disabled (measured negative after real costs, 2026-07-17), so treat this strictly as zone/market context or watch-staging, never a trade candidate on its own.',
    ],
    steps: [
      'Open the chat and ask to re-verify this zone before doing anything — price may have already moved on.',
      'Confirm the R:R still clears the required minimum once re-gated.',
      'Check for news in the next 30 minutes to ~13 hours (the likely hold window).',
      'Only after you say "yes" / "place it" does an order get submitted — nothing executes automatically.',
      'Decide your exit before you enter, not while watching the position afterward — this zone alert is watch-only context since reversal entries are disabled, so apply this discipline to whichever validated BOS or break-retest setup actually gets you filled, using that kind\'s own exit numbers, not this zone\'s. (T2-only rescue on re-verification is a BOS-specific gate behavior and does not apply to zone alerts.)',
    ],
  }
}

// Display-only heuristic for the risk-quality row below: 20% is not a measured threshold and not
// a gate — none of validate-bos.ts/validate-bos-intraday.ts/validate-continuation.ts/validate-setup.ts
// enforce this number anywhere. It only decides whether the email appends a warning sentence.
const SPREAD_SHARE_WARN_PCT = 20

function ticketRows(pair: string, details: Record<string, unknown>): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = []
  const entry = typeof details.entry === 'number' ? details.entry : undefined
  const stop = typeof details.stop === 'number' ? details.stop : undefined
  if (entry !== undefined) rows.push({ label: 'Entry', value: String(entry) })
  if (stop !== undefined) rows.push({ label: 'Stop', value: String(stop) })
  const targets = details.targets
  if (Array.isArray(targets) && targets.length) rows.push({ label: 'T1', value: String(targets[0]) })
  if (Array.isArray(targets) && targets.length > 1) rows.push({ label: 'T2', value: String(targets[1]) })

  // Risk-quality readout (2026-09-08): stop distance in pips, and what share of that risk a
  // typical spread eats on its own — a signal with a tight stop can have a meaningful chunk of
  // its apparent edge consumed by the spread alone before price moves at all.
  if (entry !== undefined && stop !== undefined) {
    const riskPips = Math.abs(entry - stop) / pipSize(pair)
    if (Number.isFinite(riskPips) && riskPips > 0) {
      const sharePct = (typicalSpreadPips(pair) / riskPips) * 100
      const warning =
        sharePct >= SPREAD_SHARE_WARN_PCT
          ? ' — spread is a large share of this stop; R-multiples on setups this tight run flattered.'
          : ''
      rows.push({
        label: 'Risk',
        value: `${riskPips.toFixed(1)} pips (typical spread ≈ ${sharePct.toFixed(1)}% of risk)${warning}`,
      })
    }
  }
  return rows
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function signalCardHtml(s: StoredSignal, index: number): string {
  const dir = DIRECTION_STYLE[s.direction]
  const kindLabel =
    s.kind === 'break_retest'
      ? 'Break-Retest Continuation'
      : s.kind === 'bos'
        ? 'BOS First-Entry'
        : s.kind === 'bos_intraday'
          ? 'BOS Intraday (H1) First-Entry'
          : 'At-Zone Reversal'
  const rows = ticketRows(s.pair, s.details)
  const { lookFor, steps } = signalGuidance(s)
  const fitness = FITNESS_LABEL[s.sessionFitness] ?? s.sessionFitness

  const ticketHtml = rows.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;border-collapse:collapse;">
        ${rows
          .map(
            (r) =>
              `<tr>
                <td style="padding:8px 12px;background:#f5f5f7;border:1px solid #e2e2e6;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:13px;color:#666;width:90px;">${escapeHtml(r.label)}</td>
                <td style="padding:8px 12px;background:#fff;border:1px solid #e2e2e6;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:15px;font-weight:600;color:#1a1a1a;">${escapeHtml(r.value)}</td>
              </tr>`,
          )
          .join('')}
      </table>`
    : ''

  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:${index === 0 ? '0' : '28px'} 0 0;border:1px solid #e2e2e6;border-radius:10px;overflow:hidden;">
    <tr>
      <td style="background:${dir.bg};padding:16px 20px;border-bottom:3px solid ${dir.color};">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;">
            <span style="display:inline-block;background:${dir.color};color:#fff;font-weight:700;font-size:12px;letter-spacing:.04em;padding:3px 9px;border-radius:5px;">${dir.label}</span>
            <span style="font-size:20px;font-weight:700;color:#1a1a1a;margin-left:8px;">${escapeHtml(prettyPair(s.pair))}</span>
          </td>
          <td align="right" style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:13px;color:#555;">${escapeHtml(kindLabel)}</td>
        </tr></table>
      </td>
    </tr>
    <tr>
      <td style="padding:20px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#333;">
        <p style="margin:0 0 4px;font-size:13px;color:#666;">${escapeHtml(fitness)} · ${escapeHtml(s.activeSessions.join(', '))}</p>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">${escapeHtml(s.summary)}</p>

        ${ticketHtml}

        <p style="margin:20px 0 6px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:#444;">👀 What to look for</p>
        <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;line-height:1.6;color:#333;">
          ${lookFor.map((l) => `<li style="margin-bottom:4px;">${escapeHtml(l)}</li>`).join('')}
        </ul>

        <p style="margin:0 0 6px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:#444;">✅ What to do, in order</p>
        <ol style="margin:0;padding-left:20px;font-size:14px;line-height:1.6;color:#333;">
          ${steps.map((st) => `<li style="margin-bottom:4px;">${escapeHtml(st)}</li>`).join('')}
        </ol>
      </td>
    </tr>
  </table>`
}

function signalCardText(s: StoredSignal): string {
  const rows = ticketRows(s.pair, s.details)
  const { lookFor, steps } = signalGuidance(s)
  const ticket = rows.length ? rows.map((r) => `${r.label} ${r.value}`).join(' | ') : ''
  const kindLabel =
    s.kind === 'break_retest'
      ? 'break-retest'
      : s.kind === 'bos'
        ? 'BOS first-entry'
        : s.kind === 'bos_intraday'
          ? 'BOS intraday (H1) first-entry'
          : 'at-zone reversal'
  return (
    `${prettyPair(s.pair)} ${s.direction} — ${kindLabel} (session fitness ${s.sessionFitness})\n` +
    `${s.summary}\n` +
    (ticket ? `Ticket: ${ticket}\n` : '') +
    `\nWhat to look for:\n${lookFor.map((l) => `- ${l}`).join('\n')}\n` +
    `\nWhat to do:\n${steps.map((st, i) => `${i + 1}. ${st}`).join('\n')}`
  )
}

// ── Tier 2: below-R:R-floor, informational-only signals ──────────────────
//
// Added 2026-09-26. This REVERSES a deliberate owner decision recorded in scheduled-scan.ts
// (2026-07-27, right after the USD_CAD bos_intraday miss): "suppress entirely — no footer, no
// tally, no labeled section for a gate-failing setup in the email itself." That was the right call
// in the moment — the system had just emailed a trade the live gate would refuse outright. But the
// owner has since given the opposite directive (2026-09-26): the current cadence (~7 alerts/month
// against a 24/5 market) is too sparse, every trade is executed manually (there is no auto-
// execution path for this notify decision — see auto-execute.ts, which is gated separately and
// only ever consumes Tier 1), and they explicitly do not want this system to be "the most strict"
// — they'd rather see a borderline setup and judge it themselves than never know it existed.
//
// So: a signal that fails checkRR is no longer invisible, but it is also never relabeled as a
// green light. It gets its own section, clearly marked as informational, carrying the real
// computed numbers (not an adjective like "thin") plus an honest, unavoidable health warning about
// how this population performs. Tier 1 (checkRR PASS, or at_zone's unfiltered watch-only signals)
// is completely untouched by this change — same section, same wording, same confidence as before.

// Measured at realistic (next-candle-open, drift-gated) fill — see CLAUDE.md's Round 13/15
// entries for the methodology this mirrors. Both numbers are negative; the R:R floor is not the
// difference between a losing and a winning population, it's the difference between a worse-
// losing and a less-bad-losing one. That gap is the entire honest case for the floor, and it must
// never be softened into "these are fine, just less certain."
const TIER2_HEALTH_WARNING =
  'Measured at realistic fill, setups that FAIL this R:R floor average -0.21R per trade, versus ' +
  '-0.12R for setups that PASS it. Neither number describes a good trade on its own -- both are ' +
  'net negative -- but the passing population loses meaningfully less. Nothing below is a ' +
  'recommendation or a validated setup: it is what the detector actually saw, shown so you can ' +
  'judge a borderline call yourself instead of never seeing it.'

const TIER2_SECTION_TITLE = 'Below R:R floor — informational, not a green-light'

function tier2RRSummary(s: StoredSignal): string {
  const g = s.notifyGate
  if (!g) return 'R:R unavailable'
  const t1 = g.rrT1 !== null ? g.rrT1.toFixed(2) : 'n/a'
  const last = g.rrLast !== null ? g.rrLast.toFixed(2) : 'n/a'
  return `R:R ${t1} to T1, ${last} to final target`
}

function signalCardTextTier2(s: StoredSignal): string {
  const rows = ticketRows(s.pair, s.details)
  const ticket = rows.length ? rows.map((r) => `${r.label} ${r.value}`).join(' | ') : ''
  const kindLabel =
    s.kind === 'break_retest' ? 'break-retest' : s.kind === 'bos' ? 'BOS first-entry' : 'BOS intraday (H1) first-entry'
  return (
    `${prettyPair(s.pair)} ${s.direction} — ${kindLabel} (session fitness ${s.sessionFitness}) — BELOW R:R FLOOR\n` +
    `${s.summary}\n` +
    (ticket ? `Ticket: ${ticket}\n` : '') +
    `${tier2RRSummary(s)}\n` +
    `Why it's below the floor: ${s.notifyGate?.reason ?? 'unavailable'}\n` +
    `This did not clear the same R:R gate a real entry must pass. Re-verifying now in chat will very ` +
    `likely fail the same way unless price has since moved in your favor -- this is a lead, not a ticket.`
  )
}

function signalCardHtmlTier2(s: StoredSignal, index: number): string {
  const rows = ticketRows(s.pair, s.details)
  const kindLabel =
    s.kind === 'break_retest' ? 'Break-Retest Continuation' : s.kind === 'bos' ? 'BOS First-Entry' : 'BOS Intraday (H1) First-Entry'
  const ticketHtml = rows.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:12px 0;border-collapse:collapse;">
        ${rows
          .map(
            (r) =>
              `<tr>
                <td style="padding:6px 10px;background:#fff;border:1px solid #ecd9a3;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:12.5px;color:#7a6a35;width:90px;">${escapeHtml(r.label)}</td>
                <td style="padding:6px 10px;background:#fffdf5;border:1px solid #ecd9a3;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;font-weight:600;color:#3a3216;">${escapeHtml(r.value)}</td>
              </tr>`,
          )
          .join('')}
      </table>`
    : ''
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:${index === 0 ? '0' : '18px'} 0 0;border:2px dashed #c9971f;border-radius:10px;overflow:hidden;background:#fffdf5;">
    <tr>
      <td style="background:#fff3d1;padding:12px 18px;border-bottom:2px dashed #c9971f;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;">
            <span style="display:inline-block;background:#8a6d00;color:#fff;font-weight:700;font-size:11px;letter-spacing:.04em;padding:3px 9px;border-radius:5px;">BELOW FLOOR</span>
            <span style="font-size:16px;font-weight:700;color:#4a3c14;margin-left:8px;">${escapeHtml(s.direction)} ${escapeHtml(prettyPair(s.pair))}</span>
          </td>
          <td align="right" style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:12.5px;color:#7a6a35;">${escapeHtml(kindLabel)}</td>
        </tr></table>
      </td>
    </tr>
    <tr>
      <td style="padding:16px 18px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#4a3c14;">
        <p style="margin:0 0 8px;font-size:13.5px;line-height:1.5;">${escapeHtml(s.summary)}</p>
        ${ticketHtml}
        <p style="margin:8px 0 4px;font-size:13.5px;font-weight:700;">${escapeHtml(tier2RRSummary(s))}</p>
        <p style="margin:0 0 8px;font-size:12.5px;line-height:1.5;color:#7a6a35;">Why it's below the floor: ${escapeHtml(s.notifyGate?.reason ?? 'unavailable')}</p>
        <p style="margin:0;font-size:12.5px;line-height:1.5;color:#7a6a35;">This did not clear the same R:R gate a real entry must pass. Re-verifying now in chat will very likely fail the same way unless price has since moved in your favor — this is a lead, not a ticket.</p>
      </td>
    </tr>
  </table>`
}

function tier2SectionHeaderHtml(): string {
  return `
  <div style="margin:28px 0 0;padding:14px 16px;background:#fff3d1;border:1px solid #c9971f;border-radius:8px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;">
    <p style="margin:0 0 4px;font-size:13.5px;font-weight:700;color:#5c4a05;">⚠️ ${escapeHtml(TIER2_SECTION_TITLE)}</p>
    <p style="margin:0;font-size:12px;line-height:1.5;color:#6b5a1e;">${escapeHtml(TIER2_HEALTH_WARNING)}</p>
  </div>`
}

// Pure content builder — signals + timestamp in, subject/text/html out. Text is the plain-text
// fallback every email client falls back to; html is the version most people actually see.
//
// `tier2` is optional and appended, not interleaved — every existing call site that only ever
// passed one array of (all gate-passing, or gate-unfiltered) signals keeps producing byte-identical
// output, which is itself the strongest available proof that Tier 1 is unchanged by this addition.
export function formatSignalDigest(
  tier1: StoredSignal[],
  now: Date,
  tier2: StoredSignal[] = [],
): { subject: string; text: string; html: string } {
  const anchor = tier1[0] ?? tier2[0]
  const headline =
    tier1.length === 0
      ? `${tier2.length} below-floor setup${tier2.length === 1 ? '' : 's'} — informational only`
      : tier1.length === 1
        ? `${prettyPair(tier1[0].pair)} ${tier1[0].direction} ${
            tier1[0].kind === 'break_retest'
              ? 'break-retest'
              : tier1[0].kind === 'bos'
                ? 'BOS first-entry'
                : tier1[0].kind === 'bos_intraday'
                  ? 'BOS-intraday first-entry'
                  : 'at-zone reversal'
          }`
        : `${tier1.length} setups detected`
  const subject = `[bot-trader] ${headline}`
  const when = dualTimeLabel(now)
  const sessions = anchor?.activeSessions.join(', ') ?? ''

  const disclaimer =
    'These are code-detected signals, not orders — nothing executes without your explicit confirmation. ' +
    'Break-retest setups decay within a few hours; verify freshness through the gate before entering. ' +
    'The news calendar is best-effort and may have been unavailable at detection time.'

  const text =
    `Detected ${when} during [${sessions}].\n\n` +
    (tier1.length
      ? tier1.map(signalCardText).join('\n\n---\n\n')
      : 'No setups cleared the R:R floor this run — see the below-floor section.') +
    (tier2.length
      ? `\n\n${'='.repeat(60)}\n${TIER2_SECTION_TITLE.toUpperCase()}\n${TIER2_HEALTH_WARNING}\n${'='.repeat(60)}\n\n` +
        tier2.map(signalCardTextTier2).join('\n\n---\n\n')
      : '') +
    `\n\n${disclaimer}\n`

  const html = `
<div style="max-width:600px;margin:0 auto;padding:24px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;">
      <p style="margin:0 0 2px;font-size:12px;color:#888;text-transform:uppercase;letter-spacing:.06em;">Bot Trader — Signal Alert</p>
      <p style="margin:0;font-size:14px;color:#555;">Detected ${escapeHtml(when)} during <strong>${escapeHtml(sessions)}</strong></p>
    </td>
  </tr></table>

  ${tier1.map((s, i) => signalCardHtml(s, i)).join('')}

  ${
    tier2.length
      ? tier2SectionHeaderHtml() + tier2.map((s, i) => signalCardHtmlTier2(s, i)).join('')
      : ''
  }

  <p style="margin:24px 0 0;padding:14px 16px;background:#fff8e6;border:1px solid #f0dca0;border-radius:8px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:12.5px;line-height:1.5;color:#6b5a1e;">
    ⚠️ ${escapeHtml(disclaimer)}
  </p>
</div>`

  return { subject, text, html }
}

export async function sendSignalEmail(
  digest: { subject: string; text: string; html?: string },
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
      body: JSON.stringify({
        from,
        to: [to],
        subject: digest.subject,
        text: digest.text,
        ...(digest.html ? { html: digest.html } : {}),
      }),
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
