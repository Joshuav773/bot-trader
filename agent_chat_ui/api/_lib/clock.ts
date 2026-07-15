// Single source of truth for date/time across the app. Both agents' temporal reasoning
// (session timing, expiration math, "is the market open") must come from here — never from
// model training data, user-local clocks, or dates carried forward in conversation history.
// Used by: the system prompt time block, the per-tool-result time stamp (claude.ts), and
// the /api/time endpoint that drives the UI clock banner.
//
// USER TIMEZONE: every displayed time leads with the *user's* zone — the browser reports its
// IANA zone on each /api/chat request and chat.ts scopes it here via AsyncLocalStorage
// (withUserTimeZone). Nothing user-facing hardcodes Eastern; America/New_York is only the
// fallback (no zone sent — e.g. webhooks, tests) and the fixed reference for US-market facts
// (equity hours, the trading-day label), which genuinely live in ET regardless of the user.

import { AsyncLocalStorage } from 'node:async_hooks'

const DEFAULT_TZ = 'America/New_York'
const tzStorage = new AsyncLocalStorage<string>()

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

// Scopes all clock helpers to the given IANA zone for the duration of fn (including awaits
// and generator continuations driven inside it). Invalid/missing zones fall back to ET.
export function withUserTimeZone<T>(tz: string | undefined | null, fn: () => T): T {
  const zone = tz && isValidTimeZone(tz) ? tz : DEFAULT_TZ
  return tzStorage.run(zone, fn)
}

export function userTimeZone(): string {
  return tzStorage.getStore() ?? DEFAULT_TZ
}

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

function zoneParts(now: Date, tz: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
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

function etParts(now: Date): Record<string, string> {
  return zoneParts(now, DEFAULT_TZ)
}

// 24h wall-clock parts (numeric) in a given zone, for machine-facing labels and wall-time parsing.
function zoneParts24(now: Date, tz: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const map: Record<string, string> = {}
  for (const p of parts) map[p.type] = p.value
  return { y: Number(map.year), mo: Number(map.month), d: Number(map.day), h: Number(map.hour), mi: Number(map.minute) }
}

// Short zone name at a specific instant, e.g. "EDT", "CST", "GMT+5:30". DST-correct because
// it's derived from the instant, not the zone alone.
export function zoneAbbrev(at: Date | string, tz: string = userTimeZone()): string {
  const d = typeof at === 'string' ? new Date(at) : at
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(d)
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? tz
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

// Dual-labels a SPECIFIC timestamp (not "now") user-zone FIRST: "11:00 AM EDT (15:00 UTC)".
// This is the fix for the specific misread that corrupted the 2026-07-10 journal entry — the
// user's "I entered at 11am" (11 AM ET = 15:00 UTC) was read back as 11:00 UTC. The user's
// zone leads because that's the clock they live on; UTC stays as the unambiguous machine
// anchor. Any code that displays a recommendation/fill/close timestamp to the model or user
// should render it through this, not a bare ISO string or a single zone.
export function dualTimeLabel(at: Date | string): string {
  const d = typeof at === 'string' ? new Date(at) : at
  const tz = userTimeZone()
  const utcHHMM = d.toISOString().slice(11, 16)
  const p = zoneParts(d, tz)
  return `${p.hour}:${p.minute} ${p.dayPeriod} ${zoneAbbrev(d, tz)} (${utcHHMM} UTC)`
}

// Compact machine-facing user-zone timestamp with an explicit zone suffix: "2026-07-14 09:00EDT".
// Used for candle lines and calendar rows so the heaviest tool payloads read in the user's
// zone (the model narrates whatever zone its inputs are in — UTC-labeled candles were why
// the bot "talked in the future"). The suffix keeps it unambiguous and parseLabeledTime
// can round-trip it back to an exact instant.
export function localTimestampLabel(at: Date | string): string {
  const d = typeof at === 'string' ? new Date(at) : at
  const tz = userTimeZone()
  const p = zoneParts24(d, tz)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${p.y}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}${zoneAbbrev(d, tz)}`
}

// Converts a wall-clock time in a zone to the UTC instant, DST-aware, for any IANA zone:
// two-pass offset estimation (guess with the offset at the wall instant read as UTC, then
// re-read the offset at the guess). Ambiguous/nonexistent DST-transition wall times resolve
// to one of the two candidate readings — fine at this app's precision.
function wallToUtc(tz: string, y: number, mo: number, d: number, h: number, mi: number): Date {
  const wallMs = Date.UTC(y, mo - 1, d, h, mi)
  const offsetAt = (atMs: number): number => {
    const p = zoneParts24(new Date(atMs), tz)
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(atMs / 60000) * 60000
  }
  let guess = wallMs - offsetAt(wallMs)
  guess = wallMs - offsetAt(guess)
  return new Date(guess)
}

// Parses a timestamp the model quotes back from rendered output. Accepts:
//   "2026-07-14 09:00EDT" / "...09:00 ET" / any alpha zone suffix → wall clock in the
//     CURRENT user zone (the suffix is whatever this session rendered, so the request zone
//     is the right interpretation), DST-aware
//   "2026-07-14 13:00UTC" / "...Z" / "...GMT" / ISO offsets       → as labeled
//   "2026-07-14T13:00" (bare, no zone)                            → treated as UTC — NOT
//     server-local. This matters: `new Date("2026-07-14T13:00")` reads as LOCAL time, which
//     silently shifts by the server's zone (correct on Vercel where local=UTC, wrong on a
//     dev laptop).
export function parseLabeledTime(input: string): Date {
  const s = input.trim()
  // Zone token: an abbreviation ("EDT"), an Intl GMT-offset name ("GMT+1", "GMT+5:30"), or a
  // bare numeric offset ("+05:30"). Abbreviation-style tokens (including GMT+n, which is how
  // Intl names zones without a short abbreviation) are read as the request zone's wall time.
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([A-Za-z]{1,5}(?:[+-]\d{1,2}(?::?\d{2})?)?|[+-]\d{2}:?\d{2})?$/)
  if (m) {
    const [, y, mo, d, h, mi, sec, zone] = m
    const z = (zone ?? '').toUpperCase()
    if (z && z !== 'UTC' && z !== 'GMT' && z !== 'Z' && !/^[+-]/.test(z)) {
      return wallToUtc(userTimeZone(), Number(y), Number(mo), Number(d), Number(h), Number(mi))
    }
    if (/^[+-]/.test(z)) {
      const om = z.match(/^([+-])(\d{2}):?(\d{2})$/)!
      const offMin = (om[1] === '-' ? -1 : 1) * (Number(om[2]) * 60 + Number(om[3]))
      return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec ?? 0)) - offMin * 60000)
    }
    return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec ?? 0)))
  }
  const parsed = new Date(s)
  if (Number.isNaN(parsed.getTime())) throw new Error(`Unparseable timestamp: "${input}"`)
  return parsed
}

// The user's local clock rendered for the system prompt: date, time, zone abbreviation, and
// the IANA zone name the browser reported.
export function userClockLine(now: Date = new Date()): { tz: string; abbrev: string; clock: string; date: string; weekday: string } {
  const tz = userTimeZone()
  const p = zoneParts(now, tz)
  return {
    tz,
    abbrev: zoneAbbrev(now, tz),
    clock: `${p.hour}:${p.minute}:${p.second} ${p.dayPeriod}`,
    date: `${p.weekday}, ${p.month} ${p.day}, ${p.year}`,
    weekday: p.weekday,
  }
}

// One-line stamp prepended to every native tool result, user-zone first. ~30 tokens — cheap
// enough to pay on every call, and it re-grounds the model's clock at the exact moment it
// reads market data, which is where temporal reasoning actually happens. Appended results
// never mutate earlier history, so this does not disturb prefix caching of prior tool results.
export function toolTimeStamp(now: Date = new Date()): string {
  const c = marketClock(now)
  const u = userClockLine(now)
  return `[server_time ${u.clock} ${u.abbrev} ${u.weekday} (${c.utcISO}) | FX: ${c.fxSession} | US equities: ${c.usEquities}]`
}
