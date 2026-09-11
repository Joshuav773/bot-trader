import { describe, expect, it } from 'vitest'
import { formatSignalDigest } from '../notify.js'
import type { StoredSignal } from '../signals.js'

const NOW = new Date('2026-09-08T14:00:00Z')

function makeSignal(overrides: Partial<StoredSignal>): StoredSignal {
  return {
    id: 'sig_test_1',
    at: '2026-09-08T13:55:00Z',
    pair: 'EUR_USD',
    kind: 'bos',
    direction: 'LONG',
    level: 1.1,
    summary: 'Test signal summary.',
    sessionFitness: 'BEST',
    activeSessions: ['ny'],
    details: {},
    notified: false,
    ...overrides,
  }
}

// Known EUR_USD ticket: entry 1.1000, stop 1.0990 -> risk 10.0 pips. typicalSpreadPips(EUR_USD)
// is 1.0, so spread share is 1.0 / 10.0 * 100 = 10.0% -- comfortably below the 20% display
// warning threshold.
const EUR_USD_MODERATE_RISK = { entry: 1.1, stop: 1.099, targets: [1.102, 1.104] }

// Tight-stop EUR_USD ticket: entry 1.1000, stop 1.0997 -> risk 3.0 pips. Spread share
// 1.0 / 3.0 * 100 ~= 33.3%, above the 20% threshold -> warning expected.
const EUR_USD_TIGHT_RISK = { entry: 1.1, stop: 1.0997, targets: [1.102, 1.104] }

// Wide-stop EUR_USD ticket: entry 1.1000, stop 1.098 -> risk 20.0 pips. Spread share
// 1.0 / 20.0 * 100 = 5% -> no warning expected.
const EUR_USD_WIDE_RISK = { entry: 1.1, stop: 1.098, targets: [1.13, 1.15] }

describe('formatSignalDigest — exit guidance', () => {
  it('includes post-fill exit guidance for a bos signal, framed as a wash (not a directive to hold)', () => {
    const signal = makeSignal({ kind: 'bos', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/decide your exit before you enter/i)
      // The live-journal wash figure must be present verbatim, not paraphrased away.
      expect(output).toMatch(/−0\.02R over 14 trades|-0\.02R over 14 trades/)
      // The T2-rescue mention must be explicitly conditional.
      expect(output).toMatch(/if the gate later rescues this ticket to a t2-only target/i)
    }
  })

  it('includes post-fill exit guidance for a break_retest signal, citing the live-journal benefit as thin-sample', () => {
    const signal = makeSignal({
      kind: 'break_retest',
      details: { ...EUR_USD_MODERATE_RISK, level: 1.1 },
    })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/decide your exit before you enter/i)
      expect(output).toMatch(/\+0\.445R over 23 trades/)
      expect(output).toMatch(/thin sample/i)
      // Break-retest tickets never get the BOS-only T2 rescue -- the email must say so, not imply it.
      expect(output).toMatch(/bos-specific gate behavior and does not apply to break-retest/i)
    }
  })

  it('includes post-fill exit guidance for an at_zone signal, deferring to whichever entry type actually fills', () => {
    const signal = makeSignal({ kind: 'at_zone', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/decide your exit before you enter/i)
      expect(output).toMatch(/watch-only context/i)
      expect(output).toMatch(/bos-specific gate behavior and does not apply to zone alerts/i)
    }
  })

  it('labels a bos_intraday signal distinctly, never as an at-zone reversal', () => {
    const signal = makeSignal({ kind: 'bos_intraday', details: EUR_USD_MODERATE_RISK })
    const { subject, text, html } = formatSignalDigest([signal], NOW)
    for (const output of [subject, text, html]) {
      expect(output).not.toMatch(/at-zone/i)
      expect(output).not.toMatch(/reversal/i)
    }
  })

  it('does not give a bos_intraday signal the at-zone guidance text', () => {
    const signal = makeSignal({ kind: 'bos_intraday', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).not.toMatch(/confluence zone/i)
      expect(output).not.toMatch(/reversal entries are disabled/i)
      expect(output).not.toMatch(/never a trade candidate/i)
    }
  })

  it('discloses the 3-hour freshness window and the realistic-fill finding for bos_intraday', () => {
    const signal = makeSignal({ kind: 'bos_intraday', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      // Freshness: ~3 H1 candles / ~3 hours, roughly 4x faster than H4 BOS's ~12h window.
      expect(output).toMatch(/3 H1 candles|≈3 hours|3 hours/)
      expect(output).toMatch(/H4.*~12 hours|~12 hours/)
      // Realistic-fill disclosure, matching claude.ts's mandatory-disclosure figures verbatim
      // (post-Round-15: ATR stop floor raised 2.0x -> 3.0x on 2026-09-10 -- 3.0x was shipped over
      // the also-positive 2.5x alternative for breadth, see CLAUDE.md's Round 15 entry).
      expect(output).toMatch(/\+0\.1610R|\+15\.5R/)
      expect(output).toMatch(/\+0\.2704R/)
      // Breadth caveat: 8 of 11 pairs positive / ~86% concentration in the top two, at the
      // shipped 3.0x floor.
      expect(output).toMatch(/86%|8 of 11/)
      // No BOS(H4)-specific T2 rescue for this kind.
      expect(output).toMatch(/does not port the h4-bos-specific rescue|no t2-only rescue/i)
    }
  })

  it('leaves a genuine at_zone signal on the unchanged fallback branch', () => {
    const signal = makeSignal({ kind: 'at_zone', details: EUR_USD_MODERATE_RISK })
    const { subject, text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/confluence zone/i)
      expect(output).toMatch(/reversal entries are disabled/i)
      expect(output).toMatch(/never a trade candidate/i)
    }
    expect(subject).toMatch(/at-zone reversal/i)
  })

  it('never contains an unconditional instruction to hold to T2', () => {
    const bos = makeSignal({ id: 'sig_bos', kind: 'bos', details: EUR_USD_MODERATE_RISK })
    const breakRetest = makeSignal({ id: 'sig_br', kind: 'break_retest', details: EUR_USD_MODERATE_RISK })
    const atZone = makeSignal({ id: 'sig_az', kind: 'at_zone', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([bos, breakRetest, atZone], NOW)
    for (const output of [text, html]) {
      // No bare "hold to T2" / "always hold" phrasing anywhere in the digest.
      expect(output).not.toMatch(/\bhold(?:ing)? to t2\b/i)
      expect(output).not.toMatch(/always hold/i)
      expect(output).not.toMatch(/\byou should hold\b/i)
      // The Round 7 backtest figure (+0.598R/198 trades, R:R-failing BOS population only) must
      // not be quoted as if it applied to all BOS setups generally.
      expect(output).not.toMatch(/\+0\.598R/)
    }
  })
})

describe('formatSignalDigest — risk-quality readout', () => {
  it('shows stop distance in pips and spread share for a known entry/stop/pair, no warning below 20%', () => {
    const signal = makeSignal({ pair: 'EUR_USD', kind: 'bos', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/10\.0 pips/)
      expect(output).toMatch(/10\.0% of risk/)
      expect(output).not.toMatch(/large share of this stop/i)
    }
  })

  it('appends a warning when spread is >= 20% of the stop distance (tight stop)', () => {
    const signal = makeSignal({ pair: 'EUR_USD', kind: 'bos', details: EUR_USD_TIGHT_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/3\.0 pips/)
      expect(output).toMatch(/large share of this stop/i)
    }
  })

  it('shows no warning when spread is a small share of a wide stop', () => {
    const signal = makeSignal({ pair: 'EUR_USD', kind: 'bos', details: EUR_USD_WIDE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/20\.0 pips/)
      expect(output).toMatch(/5\.0% of risk/)
      expect(output).not.toMatch(/large share of this stop/i)
    }
  })

  it('omits the risk row entirely when stop is missing', () => {
    const signal = makeSignal({ pair: 'EUR_USD', kind: 'bos', details: { entry: 1.1, targets: [1.12] } })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).not.toMatch(/pips \(typical spread/)
      expect(output).not.toMatch(/Risk/)
    }
  })

  it('omits the risk row entirely when entry is missing', () => {
    const signal = makeSignal({ pair: 'EUR_USD', kind: 'bos', details: { stop: 1.099, targets: [1.12] } })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).not.toMatch(/pips \(typical spread/)
      expect(output).not.toMatch(/Risk/)
    }
  })

  it('omits the risk row when entry equals stop (zero risk distance)', () => {
    const signal = makeSignal({ pair: 'EUR_USD', kind: 'bos', details: { entry: 1.1, stop: 1.1, targets: [1.12] } })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).not.toMatch(/pips \(typical spread/)
    }
  })
})
