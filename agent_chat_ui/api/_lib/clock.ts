// Single source of truth for date/time across the app. Both agents' temporal reasoning
// (session timing, expiration math, "is the market open") must come from here — never from
// model training data, user-local clocks, or dates carried forward in conversation history.
// Used by: the system prompt time block, the per-tool-result time stamp (claude.ts), and
// the /api/time endpoint that drives the UI clock banner.

export interface MarketClock {
  epochMs: number
  utcISO: string // 2026-07-03T14:52:07Z
  utcClock: string // 14:52:07
  etClock: string // 10:52 AM
  weekday: string // Friday (ET — the trading day label)
  dateET: string // Friday, July 3, 2026
  fxSession: string // e.g. "London/NY overlap", "Tokyo", "FX CLOSED (weekend)"
  fxOpen: boolean
  usEquities: 'open' | 'pre-market' | 'after-hours' | 'closed'
}

function etParts(now: Date): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).formatToParts(now)
  const map: Record<string, string> = {}
  for (const p of parts) map[p.type] = p.value
  return map
}

// FX session ladder in UTC, per SESSION_PLAYBOOK.md. Ranges overlap; the ladder picks the
// most tradeable label (overlap > London > NY > Sydney > Tokyo). FX weekend: closed from
// Fri 22:00 UTC to Sun 21:00 UTC. US market holidays are NOT modeled here — the model
// layers holiday knowledge on top of these raw facts.
function fxSessionAt(utcDay: number, utcHour: number): { label: string; open: boolean } {
  const closed =
    utcDay === 6 || // Saturday
    (utcDay === 5 && utcHour >= 22) || // late Friday
    (utcDay === 0 && utcHour < 21) // Sunday before Sydney open
  if (closed) return { label: 'FX CLOSED (weekend)', open: false }
  // Sunday after 21:00 UTC is the weekly open — Sydney only, no London/NY sessions exist yet.
  if (utcDay === 0) return { label: 'Sydney', open: true }
  if (utcHour >= 13 && utcHour < 16) return { label: 'London/NY overlap', open: true }
  if (utcHour >= 7 && utcHour < 13) return { label: 'London', open: true }
  if (utcHour >= 16 && utcHour < 22) return { label: 'New York', open: true }
  if (utcHour >= 22) return { label: 'Sydney', open: true }
  return { label: 'Tokyo', open: true } // 00:00–07:00
}

function usEquitiesAt(etWeekday: string, etHour24: number, etMinute: number): MarketClock['usEquities'] {
  if (etWeekday === 'Saturday' || etWeekday === 'Sunday') return 'closed'
  const mins = etHour24 * 60 + etMinute
  if (mins >= 570 && mins < 960) return 'open' // 9:30–16:00
  if (mins >= 240 && mins < 570) return 'pre-market' // 4:00–9:30
  if (mins >= 960 && mins < 1200) return 'after-hours' // 16:00–20:00
  return 'closed'
}

export function marketClock(now: Date = new Date()): MarketClock {
  const et = etParts(now)
  const etHour24 = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }).format(now),
  )
  const fx = fxSessionAt(now.getUTCDay(), now.getUTCHours())

  return {
    epochMs: now.getTime(),
    utcISO: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    utcClock: now.toISOString().slice(11, 19),
    etClock: `${et.hour}:${et.minute}:${et.second} ${et.dayPeriod}`,
    weekday: et.weekday,
    dateET: `${et.weekday}, ${et.month} ${et.day}, ${et.year}`,
    fxSession: fx.label,
    fxOpen: fx.open,
    usEquities: usEquitiesAt(et.weekday, etHour24, Number(et.minute)),
  }
}

// Dual-labels a SPECIFIC timestamp (not "now") in both zones, e.g. "15:00 UTC (11:00 AM ET)".
// This is the fix for the specific misread that corrupted the 2026-07-10 journal entry — the
// user's "I entered at 11am" (11 AM ET = 15:00 UTC) was read back as 11:00 UTC. Any code that
// displays a recommendation/fill/close timestamp to the model or user should render it through
// this, not a bare ISO string or a single zone.
export function dualTimeLabel(at: Date | string): string {
  const d = typeof at === 'string' ? new Date(at) : at
  const utcHHMM = d.toISOString().slice(11, 16)
  const et = etParts(d)
  return `${utcHHMM} UTC (${et.hour}:${et.minute} ${et.dayPeriod} ET)`
}

// One-line stamp prepended to every native tool result. ~30 tokens — cheap enough to pay on
// every call, and it re-grounds the model's clock at the exact moment it reads market data,
// which is where temporal reasoning actually happens. Appended results never mutate earlier
// history, so this does not disturb prefix caching of prior tool results.
export function toolTimeStamp(now: Date = new Date()): string {
  const c = marketClock(now)
  return `[server_time ${c.utcISO} | ET ${c.etClock} ${c.weekday} | FX: ${c.fxSession} | US equities: ${c.usEquities}]`
}
