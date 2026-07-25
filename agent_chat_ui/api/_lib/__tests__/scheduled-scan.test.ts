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

const BOS_INTRADAY = {
  direction: 'LONG' as const,
  entry: 1.1,
  stop: 1.095,
  targets: [1.105, 1.11] as [number, number],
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

  it('scans only session-favored pairs, journals the new signal, and notifies once', async () => {
    const { deps, appended } = makeDeps()
    const summary = await runScheduledScan(deps)
    // NY-only: every pair in the universe rates BEST or OK (none AVOID), so all are scanned —
    // but the BEST pairs (XAU_USD, USD_JPY, USD_CAD) come first in the scan order.
    const scannedPairs = deps.scanPair.mock.calls.map((c) => c[0])
    expect(scannedPairs).toContain('XAU_USD')
    expect(['XAU_USD', 'USD_JPY', 'USD_CAD']).toContain(scannedPairs[0])
    expect(summary.newSignals).toHaveLength(1)
    expect(summary.newSignals[0].kind).toBe('break_retest')
    expect(summary.newSignals[0].notified).toBe(true)
    expect(summary.email).toEqual({ sent: true })
    expect(appended).toHaveLength(1)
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
})
