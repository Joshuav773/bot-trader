import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionFavoredPairs } from '../trading-sessions.js'
import { formatSignalDigest, sendSignalEmail } from '../notify.js'
import { isDuplicateSignal, type StoredSignal } from '../signals.js'
import { extractSignals, runScheduledScan } from '../scheduled-scan.js'
import type { PairScanResult } from '../confluence.js'

// 17:33 UTC on a Wednesday — NY session only (overlap ends 16:00). The XAU/USD miss happened here.
const NY_ONLY = new Date('2026-07-16T17:33:00Z')
// 03:00 UTC — Tokyo + Sydney.
const ASIA = new Date('2026-07-16T03:00:00Z')

const UNIVERSE = ['GBP_USD', 'EUR_USD', 'GBP_JPY', 'EUR_JPY', 'USD_CHF', 'XAU_USD', 'USD_JPY', 'USD_CAD']

describe('sessionFavoredPairs — session-targeted scan universe', () => {
  it('rates XAU_USD, USD_JPY, USD_CAD BEST during NY and puts them first (the 2026-07-16 gold case)', () => {
    const favored = sessionFavoredPairs(UNIVERSE, NY_ONLY)
    const best = favored.filter((p) => p.fitness === 'BEST').map((p) => p.pair)
    expect(best).toContain('XAU_USD')
    expect(best).toContain('USD_JPY')
    expect(best).toContain('USD_CAD')
    // BEST pairs sort before OK pairs.
    const fitnessOrder = favored.map((p) => p.fitness)
    expect(fitnessOrder.indexOf('OK')).toBeGreaterThan(fitnessOrder.lastIndexOf('BEST'))
  })

  it('drops AVOID pairs from the universe entirely during Asia (GBP/EUR-USD, XAU)', () => {
    const favored = sessionFavoredPairs(UNIVERSE, ASIA).map((p) => p.pair)
    expect(favored).not.toContain('GBP_USD')
    expect(favored).not.toContain('EUR_USD')
    expect(favored).not.toContain('XAU_USD')
    expect(favored).toContain('USD_JPY') // tokyo OK
  })
})

function scanResult(overrides: Partial<PairScanResult>): PairScanResult {
  return {
    pair: 'XAU_USD',
    mid: 3990,
    structure: 'CONSOLIDATION',
    sessionFitness: 'BEST',
    activeSessions: ['ny'],
    factors: [],
    score: 0,
    atZoneNow: false,
    verdict: 'NO_TRADE',
    reasons: [],
    ...overrides,
  }
}

const XAU_BREAK_RETEST = {
  direction: 'SHORT' as const,
  level: 4017.475,
  levelTime: '2026-07-15T05:00:00Z',
  breakCandleTime: '2026-07-16T12:00:00Z',
  retestCandleTime: '2026-07-16T15:00:00Z',
  entry: 3992.05,
  stop: 4017.975,
  targets: [3953.43, 3921.4075],
  confirmation: { type: 'engulfing', pass: true },
}

// Widened 2026-07-27 (notify-gate suppression): the original [1.105, 1.11] sat exactly ON both
// R:R floors (risk 50 pips, T1 reward 50 pips -> gross rrT1 = 1.0, T2 reward 100 pips -> gross
// rrLast = 2.0) and would now FAIL the NET (spread-adjusted) check checkRR also enforces once an
// instrument is passed (EUR_USD spread 1.0 pip -> net rrT1 = (50-1)/50 = 0.98 < 1.0 floor). New
// targets clear both gross and net floors comfortably: T1 reward 80 pips -> gross 1.6 / net 1.58;
// T2 reward 160 pips -> gross 3.2 / net 3.18. The test's intent ("a bosSetupIntraday produces a
// bos_intraday signal") is unchanged.
const BOS_INTRADAY = {
  direction: 'LONG' as const,
  entry: 1.1,
  stop: 1.095,
  targets: [1.108, 1.116] as [number, number],
  entrySwing: { index: 145, price: 1.095, time: '2026-07-16T16:00:00Z' },
}

describe('extractSignals — what is journal/notify-worthy', () => {
  it('extracts a break-retest signal (the exact setup missed live on 2026-07-16)', () => {
    const signals = extractSignals([scanResult({ breakRetest: XAU_BREAK_RETEST })], NY_ONLY)
    expect(signals).toHaveLength(1)
    expect(signals[0].kind).toBe('break_retest')
    expect(signals[0].level).toBe(4017.475)
    expect(signals[0].direction).toBe('SHORT')
  })

  it('extracts an at-zone signal only with a CLOSED passing rejection candle and score >= 2', () => {
    const atZone = scanResult({
      pair: 'GBP_USD',
      verdict: 'AT_ZONE',
      direction: 'LONG',
      zone: { lo: 1.338, hi: 1.3428 },
      score: 3,
      rejectionCandle: { pass: true },
    })
    expect(extractSignals([atZone], NY_ONLY)).toHaveLength(1)
    // Forming/failed candle -> the normal waiting state, not a signal.
    const waiting = scanResult({ ...atZone, rejectionCandle: { pass: false, reason: 'still forming' } })
    expect(extractSignals([waiting], NY_ONLY)).toHaveLength(0)
    // Sub-minimum score -> not a signal even with a passing candle.
    const weak = scanResult({ ...atZone, score: 1 })
    expect(extractSignals([weak], NY_ONLY)).toHaveLength(0)
  })

  it('extracts a bos_intraday signal from bosSetupIntraday (Round 10 field, journaled since 2026-07-25)', () => {
    const signals = extractSignals([scanResult({ pair: 'EUR_USD', bosSetupIntraday: BOS_INTRADAY })], NY_ONLY)
    expect(signals).toHaveLength(1)
    expect(signals[0].kind).toBe('bos_intraday')
    expect(signals[0].direction).toBe('LONG')
    expect((signals[0].details as { entry?: number }).entry).toBe(1.1)
    // The widened fixture clears both the gross and net R:R floors (see the comment above
    // BOS_INTRADAY) -- it should come back notify-worthy.
    expect(signals[0].notifyGate?.passes).toBe(true)
  })

  it('flags the exact 2026-07-27 USD_CAD bos_intraday regression as gate-failing', () => {
    // Real numbers from the incident: risk 3.75 pips, T1 reward 1.45 pips, T2 reward 4.65 pips ->
    // rrT1 = 0.387 (floor 1.0), rrLast = 1.240 (floor 2.0). The real gate (validate-bos-intraday.ts)
    // FAILs this outright -- the whole point of this change is that it must never reach the email.
    const setup = {
      direction: 'LONG' as const,
      entry: 1.410125,
      stop: 1.40975,
      targets: [1.41027, 1.41059] as [number, number],
      entrySwing: { index: 145, price: 1.40975, time: '2026-07-27T10:00:00Z' },
    }
    const signals = extractSignals([scanResult({ pair: 'USD_CAD', bosSetupIntraday: setup })], NY_ONLY)
    expect(signals).toHaveLength(1)
    expect(signals[0].notifyGate?.passes).toBe(false)
    expect(signals[0].notifyGate?.rrT1).toBeCloseTo(0.387, 2)
    expect(signals[0].notifyGate?.rrLast).toBeCloseTo(1.24, 2)
  })

  it('mirrors the bos T2-exit rescue: a full-target-failing bos setup that clears on T2 alone is notify-worthy', () => {
    // EUR_USD, spread 1.0 pip, entry 1.1000, stop 1.0990 -> risk 10 pips.
    // T1 = 1.10095 -> reward 9.5 pips -> gross rrT1 = 0.95 < 1.0 floor -> full [T1,T2] check FAILS
    // immediately on T1, regardless of T2.
    // T2 = 1.1025 -> reward 25 pips -> gross rr = 2.5 (clears both the 1.0 and 2.0 floors), net rr
    // = (25 - 1) / 10 = 2.4 (also clears both net floors) -- T2 alone passes cleanly, so the
    // T2-exit rescue applies (mirrors validate-bos.ts lines ~111-141).
    const bos = {
      direction: 'LONG' as const,
      entry: 1.1,
      stop: 1.099,
      targets: [1.10095, 1.1025] as [number, number],
      entrySwing: { index: 100, price: 1.099, time: '2026-07-27T09:00:00Z' },
    }
    const signals = extractSignals([scanResult({ pair: 'EUR_USD', bosSetup: bos })], NY_ONLY)
    expect(signals).toHaveLength(1)
    expect(signals[0].kind).toBe('bos')
    expect(signals[0].notifyGate?.passes).toBe(true)
    expect(signals[0].notifyGate?.rescuedViaT2).toBe(true)
  })

  it('leaves at_zone signals without a notifyGate (unfiltered by design)', () => {
    const atZone = scanResult({
      pair: 'GBP_USD',
      verdict: 'AT_ZONE',
      direction: 'LONG',
      zone: { lo: 1.338, hi: 1.3428 },
      score: 3,
      rejectionCandle: { pass: true },
    })
    const signals = extractSignals([atZone], NY_ONLY)
    expect(signals).toHaveLength(1)
    expect(signals[0].notifyGate).toBeUndefined()
  })
})

describe('isDuplicateSignal — one notification per physical setup', () => {
  const stored: StoredSignal = {
    id: 'sig_1',
    at: '2026-07-16T15:30:00Z',
    pair: 'XAU_USD',
    kind: 'break_retest',
    direction: 'SHORT',
    level: 4017.475,
    summary: '',
    sessionFitness: 'BEST',
    activeSessions: ['ny'],
    details: {},
    notified: true,
  }

  it('suppresses the same setup re-detected within the window', () => {
    expect(isDuplicateSignal([stored], { pair: 'XAU_USD', kind: 'break_retest', level: 4017.475 }, NY_ONLY)).toBe(true)
    // Slightly different detected level (within 15 pips = 1.5 on XAU) is still the same setup.
    expect(isDuplicateSignal([stored], { pair: 'XAU_USD', kind: 'break_retest', level: 4018.2 }, NY_ONLY)).toBe(true)
  })

  it('does not suppress a different level, kind, pair, or an old signal', () => {
    expect(isDuplicateSignal([stored], { pair: 'XAU_USD', kind: 'break_retest', level: 4030 }, NY_ONLY)).toBe(false)
    expect(isDuplicateSignal([stored], { pair: 'XAU_USD', kind: 'at_zone', level: 4017.475 }, NY_ONLY)).toBe(false)
    expect(isDuplicateSignal([stored], { pair: 'GBP_USD', kind: 'break_retest', level: 4017.475 }, NY_ONLY)).toBe(false)
    const dayLater = new Date('2026-07-17T15:30:00Z')
    expect(isDuplicateSignal([stored], { pair: 'XAU_USD', kind: 'break_retest', level: 4017.475 }, dayLater)).toBe(false)
  })
})

describe('formatSignalDigest / sendSignalEmail', () => {
  const signal: StoredSignal = {
    id: 'sig_2',
    at: NY_ONLY.toISOString(),
    pair: 'XAU_USD',
    kind: 'break_retest',
    direction: 'SHORT',
    level: 4017.475,
    summary: 'Break-retest SHORT: level 4017.475 broken, retested, confirmed (engulfing).',
    sessionFitness: 'BEST',
    activeSessions: ['ny'],
    details: { entry: 3992.05, stop: 4017.975, targets: [3953.43] },
    notified: false,
  }

  it('formats a single-signal digest with the ticket numbers in both text and html', () => {
    const { subject, text, html } = formatSignalDigest([signal], NY_ONLY)
    expect(subject).toContain('XAU/USD SHORT break-retest')
    expect(text).toContain('Entry 3992.05 | Stop 4017.975 | T1 3953.43')
    expect(text).toContain('not orders')
    expect(text).toContain('What to do:')
    // HTML carries the same ticket numbers, direction badge, and step-by-step guidance.
    expect(html).toContain('3992.05')
    expect(html).toContain('4017.975')
    expect(html).toContain('SHORT')
    expect(html).toContain('XAU/USD')
    expect(html).toContain('What to look for')
    expect(html).toContain('What to do, in order')
    expect(html).toMatch(/<table/)
  })

  it('escapes HTML special characters in signal summaries', () => {
    const withMarkup: StoredSignal = { ...signal, summary: 'Price < zone & > level "test"' }
    const { html } = formatSignalDigest([withMarkup], NY_ONLY)
    expect(html).not.toContain('< zone')
    expect(html).toContain('&lt;')
    expect(html).toContain('&amp;')
  })

  it('gives at_zone signals different (reversal-appropriate) guidance than break_retest', () => {
    const atZone: StoredSignal = { ...signal, kind: 'at_zone', pair: 'GBP_USD', summary: 'At-zone LONG.' }
    const { text } = formatSignalDigest([atZone], NY_ONLY)
    expect(text).toContain('reversal-type zone alert')
    expect(text).toContain('disabled')
    expect(text).not.toContain('decays fast')
  })

  it('renders multiple signals as separate cards, each with its own guidance', () => {
    const second: StoredSignal = { ...signal, id: 'sig_3', pair: 'GBP_USD', kind: 'at_zone', summary: 'At-zone LONG.' }
    const { html, text } = formatSignalDigest([signal, second], NY_ONLY)
    expect(html).toContain('XAU/USD')
    expect(html).toContain('GBP/USD')
    expect(text).toContain('---') // card separator in the text fallback
  })

  it('reports unconfigured email as {sent: false} with the reason, never a silent success', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('ALERT_EMAIL_TO', '')
    const result = await sendSignalEmail({ subject: 's', text: 't' })
    expect(result.sent).toBe(false)
    expect(result.reason).toMatch(/not configured/)
    vi.unstubAllEnvs()
  })

  it('sends via the Resend API when configured, and surfaces API errors', async () => {
    vi.stubEnv('RESEND_API_KEY', 'key_test')
    vi.stubEnv('ALERT_EMAIL_TO', 'user@example.com')
    const okFetch = vi.fn().mockResolvedValue({ ok: true })
    expect((await sendSignalEmail({ subject: 's', text: 't' }, okFetch as unknown as typeof fetch)).sent).toBe(true)
    expect(okFetch).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({ method: 'POST' }))
    const errFetch = vi.fn().mockResolvedValue({ ok: false, status: 403, text: async () => 'forbidden' })
    const errResult = await sendSignalEmail({ subject: 's', text: 't' }, errFetch as unknown as typeof fetch)
    expect(errResult.sent).toBe(false)
    expect(errResult.reason).toMatch(/Resend 403/)
    vi.unstubAllEnvs()
  })
})

describe('runScheduledScan — orchestration with injected deps', () => {
  beforeEach(() => vi.stubEnv('REDIS_URL', ''))
  afterEach(() => vi.unstubAllEnvs())

  function makeDeps(overrides: Record<string, unknown> = {}) {
    const appended: StoredSignal[][] = []
    const deps = {
      now: NY_ONLY,
      scanPair: vi.fn(async (pair: string) =>
        pair === 'XAU_USD' ? scanResult({ pair, breakRetest: XAU_BREAK_RETEST }) : scanResult({ pair, verdict: 'NO_TRADE' }),
      ),
      loadSignals: vi.fn(async () => [] as StoredSignal[]),
      appendSignals: vi.fn(async (s: StoredSignal[]) => {
        appended.push(s)
      }),
      sendEmail: vi.fn(async () => ({ sent: true })),
      ...overrides,
    }
    return { deps, appended }
  }

  it('skips the entire run on a weekend — no scans, no signals, explicit reason (the triple XAU/USD weekend alert)', async () => {
    // 2026-07-18T08:20Z is a Saturday — the real timestamp of the second duplicate alert. With no
    // candles printing, the detector's candle-count freshness window froze and the Friday-close
    // setup kept re-alerting every time the 6h dedupe expired.
    const { deps, appended } = makeDeps({ now: new Date('2026-07-18T08:20:00Z') })
    const summary = await runScheduledScan(deps)
    expect(deps.scanPair).not.toHaveBeenCalled()
    expect(summary.scanned).toBe(0)
    expect(summary.newSignals).toHaveLength(0)
    expect(summary.email).toEqual({ sent: false, reason: 'market closed (weekend)' })
    expect(deps.sendEmail).not.toHaveBeenCalled()
    expect(appended).toHaveLength(0)
  })

  it('scans the full pair universe ordered BEST-fitness-first, journals the new signal, and notifies once', async () => {
    const { deps, appended } = makeDeps()
    const summary = await runScheduledScan(deps)
    // NY-only: every pair in DEFAULT_PAIRS rates BEST or OK (none AVOID), so all 11 are scanned —
    // but the BEST pairs (XAU_USD, USD_JPY, USD_CAD) come first in the scan order.
    const scannedPairs = deps.scanPair.mock.calls.map((c) => c[0])
    expect(scannedPairs).toHaveLength(11)
    expect(scannedPairs).toContain('XAU_USD')
    expect(['XAU_USD', 'USD_JPY', 'USD_CAD']).toContain(scannedPairs[0])
    expect(summary.newSignals).toHaveLength(1)
    expect(summary.newSignals[0].kind).toBe('break_retest')
    expect(summary.newSignals[0].notified).toBe(true)
    expect(summary.email).toEqual({ sent: true })
    expect(appended).toHaveLength(1)
  })

  it('scans EVERY pair every run, including ones rated AVOID for the current session (Goal 3, "forex is a 24hr market")', async () => {
    // ASIA: EUR_USD, GBP_USD, GBP_JPY, USD_CAD, USD_CHF, and XAU_USD all rate AVOID (sessionFavoredPairs
    // would drop every one of them) — before this change the scan would never have looked at them
    // at all during this window, and any BOS/break-retest signal on one of them would go undetected
    // until their session came back around, hours later.
    const { deps } = makeDeps({ now: ASIA })
    await runScheduledScan(deps)
    const scannedPairs = deps.scanPair.mock.calls.map((c) => c[0])
    expect(scannedPairs).toHaveLength(11)
    for (const avoidPair of ['EUR_USD', 'GBP_USD', 'GBP_JPY', 'USD_CAD', 'USD_CHF', 'XAU_USD']) {
      expect(scannedPairs).toContain(avoidPair)
    }
    // Still ordered BEST-first even though the whole universe is scanned — AUD_USD/AUD_JPY/NZD_USD
    // rate BEST during Sydney/Tokyo and should come ahead of the AVOID-rated pairs.
    expect(['AUD_USD', 'AUD_JPY', 'NZD_USD']).toContain(scannedPairs[0])
  })

  it('suppresses a duplicate of an already-journaled signal and sends nothing', async () => {
    const existing: StoredSignal = {
      id: 'sig_prev',
      at: '2026-07-16T15:30:00Z',
      pair: 'XAU_USD',
      kind: 'break_retest',
      direction: 'SHORT',
      level: 4017.475,
      summary: '',
      sessionFitness: 'BEST',
      activeSessions: ['ny'],
      details: {},
      notified: true,
    }
    const { deps } = makeDeps({ loadSignals: vi.fn(async () => [existing]) })
    const summary = await runScheduledScan(deps)
    expect(summary.duplicatesSkipped).toBe(1)
    expect(summary.newSignals).toHaveLength(0)
    expect(deps.sendEmail).not.toHaveBeenCalled()
  })

  it('dedupe is time-based, not run-count-based — tightening the cron cadence cannot spam duplicate emails (Goal 3/4)', async () => {
    // Simulates a real persisted signal store across three consecutive scans only 5 minutes apart
    // (a plausible cadence once the workflow schedule is tightened) all detecting the identical
    // XAU/USD break-retest. isDuplicateSignal's window is 6 hours regardless of how often the scan
    // runs, so a tighter cadence should mean the setup is caught SOONER, never that it re-notifies
    // more often.
    let store: StoredSignal[] = []
    const shared = {
      loadSignals: vi.fn(async () => store),
      appendSignals: vi.fn(async (s: StoredSignal[]) => {
        store = [...store, ...s]
      }),
      sendEmail: vi.fn(async () => ({ sent: true })),
    }
    const base = NY_ONLY
    const runs = [0, 5, 10].map((minutesLater) => new Date(base.getTime() + minutesLater * 60_000))

    const summaries = []
    for (const now of runs) {
      const { deps } = makeDeps({ ...shared, now })
      summaries.push(await runScheduledScan(deps))
    }

    expect(summaries[0].newSignals).toHaveLength(1) // first run: genuinely new
    expect(summaries[0].duplicatesSkipped).toBe(0)
    expect(summaries[1].newSignals).toHaveLength(0) // 5 min later: same setup, suppressed
    expect(summaries[1].duplicatesSkipped).toBe(1)
    expect(summaries[2].newSignals).toHaveLength(0) // 10 min later: still suppressed
    expect(summaries[2].duplicatesSkipped).toBe(1)
    expect(shared.sendEmail).toHaveBeenCalledOnce() // only the first run ever notified
    expect(store).toHaveLength(1) // the journal never accumulates duplicate copies
  })

  it('records signals with notified=false when email fails, and reports the failure', async () => {
    const { deps, appended } = makeDeps({ sendEmail: vi.fn(async () => ({ sent: false, reason: 'not configured' })) })
    const summary = await runScheduledScan(deps)
    expect(summary.newSignals[0].notified).toBe(false)
    expect(appended[0][0].notified).toBe(false)
    expect(summary.email).toEqual({ sent: false, reason: 'not configured' })
  })

  it('keeps scanning when one pair errors, and reports the error', async () => {
    const { deps } = makeDeps({
      scanPair: vi.fn(async (pair: string) => {
        if (pair === 'USD_JPY') throw new Error('OANDA 503')
        return pair === 'XAU_USD' ? scanResult({ pair, breakRetest: XAU_BREAK_RETEST }) : scanResult({ pair })
      }),
    })
    const summary = await runScheduledScan(deps)
    expect(summary.errors).toEqual([{ pair: 'USD_JPY', error: 'OANDA 503' }])
    expect(summary.newSignals).toHaveLength(1)
  })

  it('routes fresh BOS/intraday-BOS signals to the injected auto-executor with parsed fields', async () => {
    const autoExecute = vi.fn(async (cands: { pair: string; entryType: string }[]) =>
      cands.map((c) => ({ pair: c.pair, entryType: c.entryType, placed: true, reason: 'stub-placed' })),
    )
    const { deps } = makeDeps({
      scanPair: vi.fn(async (pair: string) =>
        pair === 'EUR_USD' ? scanResult({ pair, bosSetupIntraday: BOS_INTRADAY }) : scanResult({ pair, verdict: 'NO_TRADE' }),
      ),
      autoExecute,
    })
    const summary = await runScheduledScan(deps)
    expect(autoExecute).toHaveBeenCalledOnce()
    const cands = autoExecute.mock.calls[0][0] as { pair: string; entryType: string; entry: number; stop: number }[]
    const intraday = cands.find((c) => c.entryType === 'bos_intraday')
    expect(intraday).toBeDefined()
    expect(intraday!.pair).toBe('EUR_USD')
    expect(intraday!.entry).toBe(1.1)
    expect(intraday!.stop).toBe(1.095)
    expect(summary.autoExecuted.some((r) => r.placed)).toBe(true)
  })

  it('emails the exact 2026-07-27 USD_CAD bos_intraday regression in Tier 2, never as a Tier 1 green light (2026-09-26 tiering reverses the old suppress-entirely policy)', async () => {
    const badSetup = {
      direction: 'LONG' as const,
      entry: 1.410125,
      stop: 1.40975,
      targets: [1.41027, 1.41059] as [number, number],
      entrySwing: { index: 145, price: 1.40975, time: '2026-07-27T10:00:00Z' },
    }
    const digestSpy = vi.fn(async (digest: { subject: string; text: string }) => ({ sent: true, ...digest }))
    const { deps, appended } = makeDeps({
      scanPair: vi.fn(async (pair: string) =>
        pair === 'USD_CAD' ? scanResult({ pair, bosSetupIntraday: badSetup }) : scanResult({ pair, verdict: 'NO_TRADE' }),
      ),
      sendEmail: digestSpy,
    })
    const summary = await runScheduledScan(deps)
    // Journaled regardless of the gate outcome (unchanged).
    expect(summary.newSignals).toHaveLength(1)
    expect(summary.newSignals[0].notifyGate?.passes).toBe(false)
    expect(appended).toHaveLength(1)
    expect(appended[0]).toHaveLength(1)
    // Now DOES get emailed — but only ever in Tier 2, never presented as a green light.
    expect(deps.sendEmail).toHaveBeenCalledOnce()
    expect(summary.email.sent).toBe(true)
    const digest = digestSpy.mock.calls[0][0] as { subject: string; text: string }
    expect(digest.subject).toMatch(/informational only/)
    expect(digest.text).toContain('USD/CAD')
    expect(digest.text).toContain('BELOW R:R FLOOR')
    expect(digest.text).toMatch(/-0\.21R/)
    expect(summary.newSignals[0].notified).toBe(true)
    expect(summary.suppressedUnactionable).toBe(1)
  })

  it('emails a healthy setup exactly as before (no regression)', async () => {
    const { deps, appended } = makeDeps()
    const summary = await runScheduledScan(deps)
    expect(summary.newSignals).toHaveLength(1)
    expect(summary.newSignals[0].kind).toBe('break_retest')
    expect(summary.newSignals[0].notifyGate?.passes).toBe(true)
    expect(summary.newSignals[0].notified).toBe(true)
    expect(deps.sendEmail).toHaveBeenCalledOnce()
    expect(summary.email).toEqual({ sent: true })
    expect(summary.suppressedUnactionable).toBe(0)
    expect(appended).toHaveLength(1)
  })

  it('mixed batch: emails BOTH — the healthy signal in Tier 1, the gate-failing one in Tier 2 — journals both, and counts the Tier 2 population', async () => {
    const badSetup = {
      direction: 'LONG' as const,
      entry: 1.410125,
      stop: 1.40975,
      targets: [1.41027, 1.41059] as [number, number],
      entrySwing: { index: 145, price: 1.40975, time: '2026-07-27T10:00:00Z' },
    }
    const { deps, appended } = makeDeps({
      scanPair: vi.fn(async (pair: string) => {
        if (pair === 'XAU_USD') return scanResult({ pair, breakRetest: XAU_BREAK_RETEST })
        if (pair === 'USD_CAD') return scanResult({ pair, bosSetupIntraday: badSetup })
        return scanResult({ pair, verdict: 'NO_TRADE' })
      }),
    })
    const digestSpy = vi.fn(async (digest: { subject: string; text: string }) => ({ sent: true, ...digest }))
    const summary = await runScheduledScan({ ...deps, sendEmail: digestSpy })
    expect(summary.newSignals).toHaveLength(2)
    expect(summary.suppressedUnactionable).toBe(1)
    expect(appended[0]).toHaveLength(2) // both journaled
    // Both signals now reach the email formatter in ONE call — one tiered digest, not two.
    expect(digestSpy).toHaveBeenCalledOnce()
    const digest = digestSpy.mock.calls[0][0] as { subject: string; text: string }
    expect(digest.subject).toContain('XAU/USD') // Tier 1 still drives the headline/subject
    expect(digest.text).toContain('USD/CAD') // Tier 2 is no longer scrubbed from the email
    // Tier separation is real, not just presence: the healthy (Tier 1) signal renders BEFORE the
    // Tier 2 marker, the gate-failing one only AFTER it — Tier 2 is a distinct, later section.
    const tier2Marker = digest.text.indexOf('BELOW R:R FLOOR')
    expect(tier2Marker).toBeGreaterThan(-1)
    expect(digest.text.indexOf('XAU/USD')).toBeGreaterThanOrEqual(0)
    expect(digest.text.indexOf('XAU/USD')).toBeLessThan(tier2Marker)
    expect(digest.text.indexOf('USD/CAD')).toBeGreaterThan(tier2Marker)
    // Both are notified now — Tier 2 is emailed too, just never as a green light and never
    // auto-executed (see the autoCandidates test above, unaffected by this change).
    const tier2Record = summary.newSignals.find((s) => s.pair === 'USD_CAD')
    expect(tier2Record?.notified).toBe(true)
    const tier1Record = summary.newSignals.find((s) => s.pair === 'XAU_USD')
    expect(tier1Record?.notified).toBe(true)
  })

  it('dedupe still applies to Tier 2 — a re-detected gate-failing setup within the 6h/15-pip window does not re-notify', async () => {
    const badSetup = {
      direction: 'LONG' as const,
      entry: 1.410125,
      stop: 1.40975,
      targets: [1.41027, 1.41059] as [number, number],
      entrySwing: { index: 145, price: 1.40975, time: '2026-07-27T10:00:00Z' },
    }
    const existingTier2: StoredSignal = {
      id: 'sig_prev_tier2',
      at: '2026-07-16T15:30:00Z', // 2h before NY_ONLY — well inside the 6h dedupe window
      pair: 'USD_CAD',
      kind: 'bos_intraday',
      direction: 'LONG',
      level: badSetup.targets[0], // matches extractSignals' level for a bos_intraday signal
      summary: '',
      sessionFitness: 'BEST',
      activeSessions: ['ny'],
      details: {},
      notified: true,
      notifyGate: { passes: false, rrT1: 0.387, rrLast: 1.24, reason: 'rrT1 < 1.0' },
    }
    const { deps } = makeDeps({
      loadSignals: vi.fn(async () => [existingTier2]),
      scanPair: vi.fn(async (pair: string) =>
        pair === 'USD_CAD' ? scanResult({ pair, bosSetupIntraday: badSetup }) : scanResult({ pair, verdict: 'NO_TRADE' }),
      ),
    })
    const summary = await runScheduledScan(deps)
    expect(summary.duplicatesSkipped).toBe(1)
    expect(summary.newSignals).toHaveLength(0)
    expect(summary.suppressedUnactionable).toBe(0)
    expect(deps.sendEmail).not.toHaveBeenCalled()
  })

  it('still notifies an at_zone signal (unfiltered by design — it has no notifyGate)', async () => {
    const atZone = scanResult({
      pair: 'GBP_USD',
      verdict: 'AT_ZONE',
      direction: 'LONG',
      zone: { lo: 1.338, hi: 1.3428 },
      score: 3,
      rejectionCandle: { pass: true },
    })
    const { deps } = makeDeps({
      scanPair: vi.fn(async (pair: string) => (pair === 'GBP_USD' ? atZone : scanResult({ pair, verdict: 'NO_TRADE' }))),
    })
    const summary = await runScheduledScan(deps)
    expect(summary.newSignals).toHaveLength(1)
    expect(summary.newSignals[0].kind).toBe('at_zone')
    expect(summary.newSignals[0].notifyGate).toBeUndefined()
    expect(summary.newSignals[0].notified).toBe(true)
    expect(deps.sendEmail).toHaveBeenCalledOnce()
    expect(summary.suppressedUnactionable).toBe(0)
  })

  // ── Live entry drift (2026-10-01) — getCurrentPrice dep wiring ────────────
  // See notify.test.ts's own drift-line describe block for the pure-rendering cases (no network).
  // These exercise the half that lives here: resolving a live price per pair via the injected dep
  // and threading it into formatSignalDigest, and degrading safely when that resolution fails.
  it('resolves live price via the injected getCurrentPrice dep and threads the drift line into the sent digest', async () => {
    const digestSpy = vi.fn(async (digest: { subject: string; text: string }) => ({ sent: true, ...digest }))
    // XAU_USD pipSize 0.1: break-retest entry 3992.05, mid 3992.25 is exactly 2.0 pips away.
    const getCurrentPrice = vi.fn(async (pair: string) =>
      pair === 'XAU_USD' ? { bid: 3992.2, ask: 3992.3 } : undefined,
    )
    const { deps } = makeDeps({ sendEmail: digestSpy, getCurrentPrice })
    const summary = await runScheduledScan(deps)
    expect(getCurrentPrice).toHaveBeenCalledWith('XAU_USD')
    expect(summary.email.sent).toBe(true)
    const digest = digestSpy.mock.calls[0][0] as { text: string }
    expect(digest.text).toMatch(/Live drift/)
    expect(digest.text).toMatch(/2\.0 pips/)
    expect(digest.text).toMatch(/inside the 10-pip tolerance/)
  })

  it('degrades to "drift unknown" and still sends the email when getCurrentPrice rejects', async () => {
    const digestSpy = vi.fn(async (digest: { subject: string; text: string }) => ({ sent: true, ...digest }))
    const getCurrentPrice = vi.fn(async () => {
      throw new Error('OANDA 503')
    })
    const { deps } = makeDeps({ sendEmail: digestSpy, getCurrentPrice })
    const summary = await runScheduledScan(deps)
    expect(summary.email.sent).toBe(true)
    const digest = digestSpy.mock.calls[0][0] as { text: string }
    expect(digest.text).toMatch(/Live drift: unknown \(current price unavailable\)/)
  })

  it('never calls getCurrentPrice for a pair whose only fresh signal is at_zone (watch-only, not a ticket)', async () => {
    const atZone = scanResult({
      pair: 'GBP_USD',
      verdict: 'AT_ZONE',
      direction: 'LONG',
      zone: { lo: 1.338, hi: 1.3428 },
      score: 3,
      rejectionCandle: { pass: true },
    })
    const getCurrentPrice = vi.fn(async () => undefined)
    const { deps } = makeDeps({
      scanPair: vi.fn(async (pair: string) =>
        pair === 'GBP_USD' ? atZone : pair === 'XAU_USD' ? scanResult({ pair, breakRetest: XAU_BREAK_RETEST }) : scanResult({ pair, verdict: 'NO_TRADE' }),
      ),
      getCurrentPrice,
    })
    await runScheduledScan(deps)
    expect(getCurrentPrice).toHaveBeenCalledWith('XAU_USD')
    expect(getCurrentPrice).not.toHaveBeenCalledWith('GBP_USD')
  })
})
