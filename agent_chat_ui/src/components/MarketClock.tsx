import { useState, useEffect, useRef } from 'react'

// Server-anchored market clock for the header. Fetches /api/time once, computes the offset
// between the server clock and the device clock, then ticks locally on that offset and
// re-syncs every 5 minutes — so the display is correct regardless of the user's timezone
// AND survives a wrong device clock. The agents read the same clock (api/_lib/clock.ts)
// via their system prompt and tool-result stamps, so what you see here is exactly what
// the agents are reasoning from.

// Presentational duplicate of the FX session ladder in api/_lib/clock.ts (source of truth).
// Duplicated so the badge flips exactly on session boundaries between re-syncs.
function fxSession(d: Date): { label: string; open: boolean } {
  const day = d.getUTCDay()
  const h = d.getUTCHours()
  const closed = day === 6 || (day === 5 && h >= 22) || (day === 0 && h < 21)
  if (closed) return { label: 'FX CLOSED', open: false }
  if (day === 0) return { label: 'SYDNEY', open: true } // Sunday weekly open — Sydney only
  if (h >= 13 && h < 16) return { label: 'LONDON/NY', open: true }
  if (h >= 7 && h < 13) return { label: 'LONDON', open: true }
  if (h >= 16 && h < 22) return { label: 'NEW YORK', open: true }
  if (h >= 22) return { label: 'SYDNEY', open: true }
  return { label: 'TOKYO', open: true }
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export default function MarketClock() {
  const offsetRef = useRef(0) // serverEpochMs - deviceEpochMs; 0 until first sync
  const [now, setNow] = useState<Date>(() => new Date())

  useEffect(() => {
    let alive = true

    async function sync() {
      try {
        const res = await fetch('/api/time')
        if (!res.ok) return
        const data = await res.json()
        if (alive && data?.clock?.epochMs) offsetRef.current = data.clock.epochMs - Date.now()
      } catch {
        // API unreachable (e.g. vite-only dev) — fall back to the device clock; times are
        // still rendered through fixed zones (ET/UTC), so only clock drift can skew them.
      }
    }

    sync()
    const resync = setInterval(sync, 5 * 60 * 1000)
    const tick = setInterval(() => setNow(new Date(Date.now() + offsetRef.current)), 1000)
    return () => {
      alive = false
      clearInterval(resync)
      clearInterval(tick)
    }
  }, [])

  // The user's own zone is the primary display — the same zone the browser reports to the
  // backend on every chat request, so what the agents say matches this headline exactly.
  // UTC stays as a secondary reference (hidden on small screens), not the headline.
  const utc = `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}`
  const localDate = `${now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`
  const local = now.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  })
  const localZone =
    new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
      .formatToParts(now)
      .find((p) => p.type === 'timeZoneName')?.value ?? 'local'
  const session = fxSession(now)

  return (
    <div className="ml-auto flex items-center gap-2 md:gap-3 text-[11px] font-mono whitespace-nowrap" title="Server-anchored clock — the agents reason from this exact time">
      <span className="text-text-secondary hidden sm:inline">{localDate}</span>
      <span className="text-text-secondary">
        <span className="text-text-muted">{localZone}</span> {local}
      </span>
      <span className="text-text-secondary hidden md:inline">
        <span className="text-text-muted">UTC</span> {utc}
      </span>
      <span
        className={`px-1.5 py-0.5 rounded border text-[10px] tracking-wide ${
          session.open
            ? 'border-green-500/30 text-green-400 bg-green-500/10'
            : 'border-red-500/30 text-red-400 bg-red-500/10'
        }`}
      >
        {session.label}
      </span>
    </div>
  )
}
