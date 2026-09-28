// Session engine — session windows and the pair-session fitness matrix from SESSION_PLAYBOOK.md.
// Backs validate_setup's session guard (Phase 2) and the confluence scanner's session-aware
// ordering (Phase 3). See docs/forex-reliability-plan.md.

import { dualTimeLabel } from './clock.js'

export type SessionName = 'sydney' | 'tokyo' | 'london' | 'ny' | 'overlap'
export type Fitness = 'BEST' | 'OK' | 'AVOID'

// UTC hour windows, from SESSION_PLAYBOOK.md "THE 4 SESSIONS — TIMES & CHARACTERISTICS".
// Sydney wraps midnight (21 -> 06); the rest are same-day.
const SESSION_WINDOWS: Record<SessionName, { startUtc: number; endUtc: number }> = {
  sydney: { startUtc: 21, endUtc: 6 },
  tokyo: { startUtc: 0, endUtc: 9 },
  london: { startUtc: 7, endUtc: 16 },
  ny: { startUtc: 13, endUtc: 22 },
  overlap: { startUtc: 13, endUtc: 16 },
}

function isInWindow(hourUtc: number, startUtc: number, endUtc: number): boolean {
  if (startUtc <= endUtc) return hourUtc >= startUtc && hourUtc < endUtc
  return hourUtc >= startUtc || hourUtc < endUtc // wraps midnight
}

export function activeSessions(now: Date = new Date()): SessionName[] {
  const hourUtc = now.getUTCHours()
  return (Object.keys(SESSION_WINDOWS) as SessionName[]).filter((s) =>
    isInWindow(hourUtc, SESSION_WINDOWS[s].startUtc, SESSION_WINDOWS[s].endUtc),
  )
}

// FAILs new entries Friday >= 18:00 UTC (2 PM ET) — end-of-week book-closing flow, the
// contributing factor (alongside the unenforced R:R gate) in the 2026-07-10 loss.
export function isFridayCutoff(now: Date = new Date()): boolean {
  return now.getUTCDay() === 5 && now.getUTCHours() >= 18
}

// The FX weekend close: Friday 21:00 UTC through Sunday 21:00 UTC. Added 2026-07-18 after the
// scheduled scan alerted the same Friday-close XAU/USD break-retest three times over a weekend:
// session windows above are hour-based and day-agnostic, so Saturday scans ran normally, and the
// detector's candle-count freshness window never ages while no candles print — a Friday setup
// stays "fresh" all weekend. This is the clock-truth guard both the scheduled scan and the entry
// gates check; isFridayCutoff already covers Friday 18:00-21:00, so together they block
// Friday 18:00 -> Sunday 21:00 continuously.
export function isFxMarketClosed(now: Date = new Date()): boolean {
  const day = now.getUTCDay()
  const hour = now.getUTCHours()
  if (day === 6) return true // Saturday
  if (day === 5 && hour >= 21) return true // Friday after close
  if (day === 0 && hour < 21) return true // Sunday before open
  return false
}

// Pair -> session fitness, derived from SESSION_PLAYBOOK.md's "PAIR MASTER LIST — SESSION
// ASSIGNMENT" table (Best/Secondary/Avoid columns). That table's granularity doesn't map 1:1
// onto these 5 session slots, so this is a documented interpretation, not a mechanical
// transcription:
//   - "Best" -> BEST for the matching session(s).
//   - "Secondary" -> OK for the matching session(s).
//   - "Avoid: Asia" -> AVOID for tokyo, and ALSO sydney unless the pair is one of the
//     Sydney-native pairs (AUD/NZD/JPY-cross) — matches this plan's own example ("GBP/EUR
//     pairs during Sydney/Tokyo" should be AVOID) and SESSION_PLAYBOOK's "Sydney = low
//     volume, avoid most pairs" framing.
//   - "Avoid: Late NY" has no matching slot here (NY isn't split into sub-windows) and is
//     left unmodeled rather than guessed.
//   - Anything not stated defaults to OK (unknown != bad).
const PAIR_SESSION_FITNESS: Record<string, Partial<Record<SessionName, Fitness>>> = {
  EUR_USD: { london: 'BEST', overlap: 'OK', ny: 'OK', tokyo: 'AVOID', sydney: 'AVOID' },
  GBP_USD: { london: 'BEST', overlap: 'OK', ny: 'OK', tokyo: 'AVOID', sydney: 'AVOID' },
  USD_JPY: { ny: 'BEST', tokyo: 'OK', sydney: 'OK', london: 'OK', overlap: 'OK' },
  GBP_JPY: { london: 'BEST', ny: 'OK', overlap: 'OK', tokyo: 'AVOID', sydney: 'AVOID' },
  EUR_JPY: { london: 'BEST', tokyo: 'OK', ny: 'OK', sydney: 'OK', overlap: 'OK' },
  AUD_USD: { sydney: 'BEST', tokyo: 'BEST', london: 'OK', ny: 'OK', overlap: 'OK' },
  AUD_JPY: { tokyo: 'BEST', sydney: 'OK', london: 'AVOID', ny: 'OK', overlap: 'OK' },
  NZD_USD: { sydney: 'BEST', london: 'OK', tokyo: 'OK', ny: 'OK', overlap: 'OK' },
  USD_CAD: { ny: 'BEST', london: 'OK', tokyo: 'AVOID', sydney: 'AVOID', overlap: 'OK' },
  USD_CHF: { london: 'BEST', ny: 'OK', tokyo: 'AVOID', sydney: 'AVOID', overlap: 'OK' },
  XAU_USD: { ny: 'BEST', london: 'OK', tokyo: 'AVOID', sydney: 'AVOID', overlap: 'OK' },
}

// Fitness across whichever sessions are CURRENTLY active (there can be more than one, e.g.
// London+NY+Overlap all active 13:00-16:00 UTC). Best-of-active wins: if any active session
// rates the pair BEST, the overall verdict is BEST, etc. Pairs with no matrix entry default
// to OK (no data isn't a reason to block).
export function pairSessionFitness(pair: string, sessions: SessionName[]): Fitness {
  const matrix = PAIR_SESSION_FITNESS[pair.toUpperCase()]
  if (!matrix || sessions.length === 0) return 'OK'
  const fitnesses = sessions.map((s) => matrix[s] ?? 'OK')
  if (fitnesses.includes('BEST')) return 'BEST'
  if (fitnesses.includes('OK')) return 'OK'
  return 'AVOID'
}

// Session-targeted scan universe (2026-07-16): rank a watchlist by fitness for the sessions
// active RIGHT NOW, dropping AVOID pairs entirely. This is what turns the fitness matrix from a
// per-setup gate into a scan-time targeting decision — the XAU/USD break-retest missed live on
// 2026-07-16 formed during NY, where XAU_USD rates BEST; a scheduled scan using this selection
// would have had it at the top of the list.
export function sessionFavoredPairs(
  universe: string[],
  now: Date = new Date(),
): { pair: string; fitness: Fitness }[] {
  const active = activeSessions(now)
  return universe
    .map((pair) => ({ pair, fitness: pairSessionFitness(pair, active) }))
    .filter((p) => p.fitness !== 'AVOID')
    .sort((a, b) => (a.fitness === b.fitness ? 0 : a.fitness === 'BEST' ? -1 : 1))
}

// Full-universe scan ordering (2026-09-26, "forex is a 24hr market" directive): sessionFavoredPairs
// above DROPS AVOID pairs entirely — the right behavior when the only thing being scanned for is
// session-sensitive mean-reversion zone entries (session fitness is fundamentally about whether
// THAT kind of setup makes sense right now). But the scheduled scan also detects BOS and
// break-retest signals, which read structure, not the clock — a pair rated AVOID for reversal
// entries this session can still throw a fresh BOS signal, and narrowing the scan universe by
// session fitness meant the scan would simply never look at it until its session came back around.
// This returns EVERY pair in the universe, unfiltered, ordered BEST-fitness-first (then OK, then
// AVOID last) purely for scan priority / disclosure ordering — sessionFavoredPairs is unchanged
// and still used wherever dropping AVOID pairs is the actually-correct behavior (see its own tests).
export function orderPairsBySessionFitness(
  universe: string[],
  now: Date = new Date(),
): { pair: string; fitness: Fitness }[] {
  const active = activeSessions(now)
  const order: Record<Fitness, number> = { BEST: 0, OK: 1, AVOID: 2 }
  return universe
    .map((pair) => ({ pair, fitness: pairSessionFitness(pair, active) }))
    .sort((a, b) => order[a.fitness] - order[b.fitness])
}

function hoursUntilSessionStart(now: Date, session: SessionName): number {
  const nowHour = now.getUTCHours() + now.getUTCMinutes() / 60
  let diff = SESSION_WINDOWS[session].startUtc - nowHour
  if (diff <= 0) diff += 24
  return diff
}

// For "dual-session awareness": when a pair's current fitness is AVOID (or the model wants to
// stage an alert instead of forcing a bad-session entry), this finds the next session where the
// pair rates BEST, so the response can say "stage an alert for London open" instead of just
// blocking.
export function nextBestSession(
  pair: string,
  now: Date = new Date(),
): { session: SessionName; startsInHours: number; startUtc: number; startsAt: string } | undefined {
  const matrix = PAIR_SESSION_FITNESS[pair.toUpperCase()]
  if (!matrix) return undefined
  const candidates = (Object.keys(SESSION_WINDOWS) as SessionName[])
    .filter((s) => matrix[s] === 'BEST')
    .map((s) => {
      const startsInHours = hoursUntilSessionStart(now, s)
      return {
        session: s,
        startsInHours,
        startUtc: SESSION_WINDOWS[s].startUtc,
        // User-zone-first label of the actual start instant, so "stage an alert for London
        // open" reads as e.g. "3:00 AM EDT (07:00 UTC)" instead of a bare UTC hour the user
        // has to convert.
        startsAt: dualTimeLabel(new Date(now.getTime() + startsInHours * 3600 * 1000)),
      }
    })
    .sort((a, b) => a.startsInHours - b.startsInHours)
  return candidates[0]
}
