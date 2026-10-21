import { describe, expect, it } from 'vitest'
import { formatSignalDigest, type PriceQuote } from '../notify.js'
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

describe('formatSignalDigest — Tier 2 (below R:R floor, informational)', () => {
  function tier2Signal(overrides: Partial<StoredSignal> = {}): StoredSignal {
    return makeSignal({
      kind: 'bos_intraday',
      pair: 'USD_CAD',
      direction: 'LONG',
      summary: 'BOS-intraday (H1) first-entry LONG: H1 structure broke, first counter-swing confirmed.',
      details: { entry: 1.410125, stop: 1.40975, targets: [1.41027, 1.41059] },
      notifyGate: {
        passes: false,
        rrT1: 0.387,
        rrLast: 1.24,
        reason: 'rrT1 < 1.0 (computed 0.387, required >= 1.0). rrLastTarget < 2.0 (computed 1.240, required >= 2.0).',
      },
      ...overrides,
    })
  }

  it('Tier 1 output is byte-identical whether or not a third (empty or non-empty) tier2 arg is passed', () => {
    const signal = makeSignal({ kind: 'bos', details: EUR_USD_MODERATE_RISK })
    const withoutTier2Arg = formatSignalDigest([signal], NOW)
    const withEmptyTier2 = formatSignalDigest([signal], NOW, [])
    expect(withEmptyTier2).toEqual(withoutTier2Arg)
  })

  it('renders a below-floor signal in a separate, clearly labeled section with the real R:R numbers', () => {
    const signal = tier2Signal()
    const { subject, text, html } = formatSignalDigest([], NOW, [signal])
    // No Tier 1 signals -> the subject/headline says so plainly, never implying a green-light.
    expect(subject).toMatch(/informational only/i)
    for (const output of [text, html]) {
      expect(output).toMatch(/below r:r floor/i)
      expect(output).toMatch(/informational, not a green-light/i)
      // The real numbers, not a vague adjective ("thin"/"weak"/etc.) — verbatim rrT1/rrLast.
      expect(output).toMatch(/0\.39/) // rrT1 rendered to 2dp
      expect(output).toMatch(/1\.24/) // rrLast rendered to 2dp
      expect(output).toMatch(/computed 0\.387/) // the underlying checkRR reason, verbatim
      expect(output).toMatch(/required (>=|&gt;=) 1\.0/) // html-escapes >= to &gt;=
      // The health warning, present and not softened.
      expect(output).toMatch(/-0\.21R/)
      expect(output).toMatch(/-0\.12R/)
      expect(output).not.toMatch(/these are (good|solid|fine) trades/i)
    }
  })

  it('never renders a Tier 2 signal with Tier 1s "what to do, in order" / "yes / place it" green-light language', () => {
    const { text, html } = formatSignalDigest([], NOW, [tier2Signal()])
    for (const output of [text, html]) {
      expect(output).not.toMatch(/what to do, in order/i)
      expect(output).not.toMatch(/yes.*place it/i)
    }
  })

  it('keeps Tier 1 fully unchanged when a Tier 2 signal is also present, and orders Tier 1 before Tier 2', () => {
    const tier1 = makeSignal({ id: 'sig_tier1', kind: 'bos', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    const tier2 = tier2Signal({ id: 'sig_tier2' })
    const soloTier1 = formatSignalDigest([tier1], NOW)
    const { text, html, subject } = formatSignalDigest([tier1], NOW, [tier2])
    // Tier 1's own card content is untouched by Tier 2 existing alongside it.
    expect(text).toContain(signalCardTextFor(soloTier1.text))
    expect(subject).toBe(soloTier1.subject) // Tier 1 still drives the subject/headline
    for (const output of [text, html]) {
      const tier1Index = output.indexOf('EUR/USD')
      const tier2Index = output.indexOf('BELOW R:R FLOOR', 0) === -1 ? output.search(/below r:r floor/i) : output.indexOf('BELOW R:R FLOOR')
      expect(tier1Index).toBeGreaterThanOrEqual(0)
      expect(tier2Index).toBeGreaterThan(tier1Index)
    }
  })

  function signalCardTextFor(soloText: string): string {
    // Extract just the per-signal card (between the "Detected ..." header and the disclaimer) so
    // the comparison isn't sensitive to the shared header/disclaimer text.
    const start = soloText.indexOf('\n\n') + 2
    const end = soloText.lastIndexOf('\n\nThese are code-detected signals')
    return soloText.slice(start, end)
  }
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

// ── Live entry drift (2026-10-01) ───────────────────────────────────────────
// Verified against the real store/journal before this was built: Trade #8 (GBP/JPY bos) filled
// 11.2 pips beyond its alerted entry, Trade #9 (USD/JPY bos_intraday) drifted 28.6 pips and "the
// alert ticket never triggered," Trade #10 (EUR/USD break_retest) drifted near-zero. All three were
// real outcomes, not backtest. These tests exercise formatSignalDigest's new 4th (`prices`) arg,
// which lets the drift line be tested with no network — see scheduled-scan.test.ts for the
// live-price-resolution/degrade-on-failure half of this, which happens in runScheduledScan instead.
describe('formatSignalDigest — live entry drift', () => {
  // EUR_USD, pipSize 0.0001: entry 1.1000. A quote with mid 1.1005 is exactly 5.0 pips away --
  // inside ENTRY_TOLERANCE_PIPS (10).
  const WITHIN_TOLERANCE: PriceQuote = { bid: 1.10045, ask: 1.10055 }
  // A quote with mid 1.1015 is exactly 15.0 pips away -- past the 10-pip tolerance.
  const BEYOND_TOLERANCE: PriceQuote = { bid: 1.10145, ask: 1.10155 }

  it('renders the drift line with real pip numbers when a live quote is supplied, inside tolerance', () => {
    const signal = makeSignal({ kind: 'bos', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW, [], { EUR_USD: WITHIN_TOLERANCE })
    for (const output of [text, html]) {
      expect(output).toMatch(/Live drift/)
      expect(output).toMatch(/5\.0 pips/)
      expect(output).toMatch(/inside the 10-pip tolerance/)
      expect(output).not.toMatch(/FAIL on drift/)
    }
  })

  it('renders the explicit "likely to FAIL on drift / trade is gone" verdict when drift exceeds ENTRY_TOLERANCE_PIPS', () => {
    const signal = makeSignal({ kind: 'bos_intraday', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW, [], { EUR_USD: BEYOND_TOLERANCE })
    for (const output of [text, html]) {
      expect(output).toMatch(/15\.0 pips/)
      expect(output).toMatch(/past the 10-pip tolerance/)
      expect(output).toMatch(/re-verification will very likely FAIL on drift/i)
      expect(output).toMatch(/this trade is gone, not that the alert was wrong/i)
    }
  })

  it('degrades to "drift unknown" (not omitted, not a crash) when no live quote is available', () => {
    const signal = makeSignal({ kind: 'bos', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    // No 4th arg at all -- the default-{} path every pre-existing call site takes.
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/Live drift: unknown \(current price unavailable\)/)
      expect(output).toMatch(/re-verify in chat before acting/)
    }
  })

  it('also degrades to "drift unknown" when the prices map is passed but has no entry for this pair', () => {
    const signal = makeSignal({ kind: 'bos', pair: 'GBP_JPY', details: { entry: 190.0, stop: 189.5, targets: [191.0] } })
    const { text } = formatSignalDigest([signal], NOW, [], { EUR_USD: WITHIN_TOLERANCE })
    expect(text).toMatch(/Live drift: unknown/)
  })

  it('gives break_retest a structurally distinct, near-zero-drift note citing Trade #10, never the bos Trade #8/#9 note', () => {
    const signal = makeSignal({ kind: 'break_retest', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW)
    for (const output of [text, html]) {
      expect(output).toMatch(/Trade #10, 2026-10-01/)
      expect(output).toMatch(/near-zero live drift/)
      expect(output).not.toMatch(/Trades #8\/#9/)
    }
  })

  it('gives bos and bos_intraday the higher-drift structural note citing Trades #8/#9, never the break_retest Trade #10 note', () => {
    const bos = makeSignal({ id: 'sig_bos', kind: 'bos', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    const bosIntraday = makeSignal({ id: 'sig_bosi', kind: 'bos_intraday', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    for (const signal of [bos, bosIntraday]) {
      const { text, html } = formatSignalDigest([signal], NOW)
      for (const output of [text, html]) {
        expect(output).toMatch(/Trades #8\/#9, 2026-10-01: 11\.2 and 28\.6 pips/)
        expect(output).not.toMatch(/Trade #10, 2026-10-01\)/)
      }
    }
  })

  it('never renders a drift line for an at_zone signal, even if its details carry a numeric "entry" key', () => {
    const signal = makeSignal({ kind: 'at_zone', pair: 'EUR_USD', details: EUR_USD_MODERATE_RISK })
    const { text, html } = formatSignalDigest([signal], NOW, [], { EUR_USD: BEYOND_TOLERANCE })
    for (const output of [text, html]) {
      expect(output).not.toMatch(/Live drift/)
    }
  })

  it('renders the drift line in Tier 2 cards too, using the same prices map', () => {
    const signal = makeSignal({
      kind: 'bos_intraday',
      pair: 'USD_CAD',
      direction: 'LONG',
      details: { entry: 1.410125, stop: 1.40975, targets: [1.41027, 1.41059] },
      notifyGate: { passes: false, rrT1: 0.387, rrLast: 1.24, reason: 'rrT1 < 1.0' },
    })
    // USD_CAD pipSize 0.0001: entry 1.410125, mid 1.410425 is exactly 3.0 pips away.
    const { text, html } = formatSignalDigest([], NOW, [signal], { USD_CAD: { bid: 1.41042, ask: 1.41043 } })
    for (const output of [text, html]) {
      expect(output).toMatch(/Live drift/)
      expect(output).toMatch(/3\.0 pips/)
    }
  })
})
