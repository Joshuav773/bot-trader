import type Anthropic from '@anthropic-ai/sdk'
import { localTimestampLabel } from './clock.js'

// ── Free economic calendar feed ─────────────────────────────────────────
// Forex Factory doesn't publish an official free API, but its calendar widget pulls from
// a public, unauthenticated JSON feed (nfs.faireconomy.media) that's widely used by the
// retail trading community for exactly this purpose. No key required.

const FEED_BASE = 'https://nfs.faireconomy.media'

export interface CalendarEvent {
  title: string
  country: string
  date: string
  impact: string
  forecast: string
  previous: string
}

async function fetchCalendarUncached(week: 'this' | 'next'): Promise<CalendarEvent[]> {
  const url = `${FEED_BASE}/ff_calendar_${week}week.json`
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Forex Factory feed ${res.status}: ${text}`)
  }
  try {
    return JSON.parse(text) as CalendarEvent[]
  } catch {
    throw new Error('Forex Factory feed returned non-JSON payload')
  }
}

// TTL cache (2026-07-16): FF's feed updates once per HOUR and aggressively 429s repeat pulls —
// their block page says so explicitly, and we proved it live: scanPair fetches the calendar
// per-pair, so one 8-pair scan fired 8 concurrent pulls and every manual scan that day ran
// rate-limited, silently degrading the news gate to "unverified". The 30-min cron would have
// made that permanent (384 pulls/day). 15 minutes is fresh enough for a feed that changes
// hourly while cutting the cron's pull count to ~30/day.
//
// The PROMISE is cached synchronously (not the resolved value) so concurrent callers — the
// scanner's Promise.all over 8 pairs — share a single in-flight request. Failures are evicted
// immediately (a 429 must not poison the cache for 15 min); if a refresh fails while an older
// successful copy exists, the stale copy is served — hour-stale news beats no news, and the
// per-check "calendar unavailable" warnings only fire when there's truly nothing to serve.
const CALENDAR_CACHE_TTL_MS = 15 * 60 * 1000
const calendarCache = new Map<string, { at: number; promise: Promise<CalendarEvent[]> }>()

// Exported for direct use by validate-setup.ts's news-proximity checks (not just the tool wrapper).
export async function fetchCalendar(week: 'this' | 'next'): Promise<CalendarEvent[]> {
  const cached = calendarCache.get(week)
  if (cached && Date.now() - cached.at < CALENDAR_CACHE_TTL_MS) return cached.promise

  const promise = fetchCalendarUncached(week)
  calendarCache.set(week, { at: Date.now(), promise })
  try {
    return await promise
  } catch (err) {
    calendarCache.delete(week)
    if (cached) return cached.promise // expired-but-successful copy beats nothing
    throw err
  }
}

// ── Tool schemas ─────────────────────────────────────────────────────────

export const FOREXFACTORY_TOOLS: Anthropic.Tool[] = [
  {
    name: 'forexfactory_get_calendar',
    description:
      'Get the macro economic calendar (NFP, CPI, FOMC, GDP, central bank decisions, etc.) for this week or ' +
      'next week. Use this as the macro-trigger input for the macro filter step — never to override a ' +
      'technical setup, only to confirm or flag risk around upcoming high-impact events.',
    input_schema: {
      type: 'object' as const,
      properties: {
        week: {
          type: 'string',
          enum: ['this', 'next'],
          description: 'Which week to fetch. Defaults to "this".',
        },
        currency: {
          type: 'string',
          description: 'Optional 3-letter currency filter, e.g. "USD" or "JPY". Matches the event\'s country/currency code.',
        },
        min_impact: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: 'Minimum impact filter. Defaults to "medium" — pass "low" only when you genuinely need the full calendar.',
        },
        include_past: {
          type: 'boolean',
          description: 'By default only events from 12h ago onward are returned (recent releases matter for the post-news three-phase framework; older ones are noise). Pass true to include the whole week.',
        },
      },
      required: [],
    },
  },
]

const IMPACT_RANK: Record<string, number> = { low: 1, medium: 2, high: 3 }

// ── Tool execution ───────────────────────────────────────────────────────

export interface ToolResult {
  content: string
  is_error?: boolean
}

export async function executeForexFactoryTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case 'forexfactory_get_calendar': {
        const week = (input.week as 'this' | 'next') ?? 'this'
        const currency = input.currency ? String(input.currency).toUpperCase() : undefined
        // Defaults trimmed for token cost: medium+ impact, events from 12h ago onward. Low-impact
        // noise and long-past releases were the bulk of the raw week feed and never influence
        // the macro filter.
        const minImpact = IMPACT_RANK[String(input.min_impact ?? 'medium').toLowerCase()] ?? IMPACT_RANK.medium
        const includePast = input.include_past === true
        const cutoff = Date.now() - 12 * 3600 * 1000

        let events = await fetchCalendar(week)
        if (currency) {
          events = events.filter((e) => e.country?.toUpperCase() === currency)
        }
        events = events.filter((e) => (IMPACT_RANK[e.impact?.toLowerCase()] ?? 0) >= minImpact)
        if (!includePast) {
          events = events.filter((e) => {
            const t = new Date(e.date).getTime()
            return Number.isNaN(t) || t >= cutoff
          })
        }
        const lines = events.map((e) => {
          // Feed dates carry their own offset (e.g. 2026-07-15T08:30:00-04:00) — re-render
          // user-zone-first with a UTC anchor instead of dumping the raw string on the model.
          const t = new Date(e.date).getTime()
          const when = Number.isFinite(t)
            ? `${localTimestampLabel(e.date)} (${new Date(t).toISOString().slice(11, 16)} UTC)`
            : e.date
          return (
            `${when} ${e.country} [${e.impact}] ${e.title}` +
            (e.forecast || e.previous ? ` (fcst ${e.forecast || '—'}, prev ${e.previous || '—'})` : '')
          )
        })
        return {
          content: lines.length
            ? `${events.length} event(s), ${week} week, impact >= ${input.min_impact ?? 'medium'}:\n${lines.join('\n')}`
            : 'No matching calendar events.',
        }
      }
      default:
        return { content: `Unknown Forex Factory tool: ${name}`, is_error: true }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: `Forex Factory error: ${message}`, is_error: true }
  }
}

// ── Per-agent tool gating ────────────────────────────────────────────────

const FOREXFACTORY_AGENTS = new Set(['forex-trader'])

export function getForexFactoryTools(agentId: string): Anthropic.Tool[] | undefined {
  if (!FOREXFACTORY_AGENTS.has(agentId)) return undefined
  return FOREXFACTORY_TOOLS
}
