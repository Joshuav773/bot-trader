import type { Direction } from './trade-math.js'

// AUTO PAPER-EXECUTOR (2026-07-25) — the forward-tester. Backtesting has told us everything it can
// about BOS: strongly positive on paper (all 11 pairs), breakeven-to-negative under a PESSIMISTIC
// next-candle-open fill model. The one number no backtest can produce is what price BOS orders
// ACTUALLY fill at — that requires placing real orders. This module auto-places gate-PASS BOS (H4)
// and intraday-BOS setups on the OANDA PRACTICE account, sized to a small fixed risk, so a real
// fill record accumulates (which is exactly what the live-money gate — evaluation.ts's
// MIN_TRACK_RECORD — is waiting for).
//
// This is a deliberate, contained departure from the codebase's confirm-then-execute pattern
// (deferred until now precisely because auto-placing without per-trade confirmation deserved its
// own build). It is fenced by FOUR independent safety layers:
//   1. env-gated OFF by default — does nothing unless AUTO_PAPER_EXECUTE is set.
//   2. HARD practice-only guard — refuses outright if OANDA_TRADING_ENV=live, regardless of the flag.
//   3. one-position-per-pair — never stacks a second entry on a pair with an open trade.
//   4. it still routes through the SAME gates as a manual entry: log_recommendation runs
//      validate-bos / validate-bos-intraday (reject-on-FAIL), and placeOrder enforces the
//      recommendation-PASS + live-money-track-record guards. Nothing here bypasses a gate.
// Plus: fixed small risk (default 0.5%), a hard max-units cap, and fail-safe sizing (skip, never
// guess, when the conversion factor is unavailable).
//
// I/O is fully injected (deps) so the orchestration is unit-testable without OANDA or the stores.
//
// DEFECT 1 FIX (audit finding, 2026-08-11): recommendations.ts's log_recommendation used to
// hard-require zone.lo/hi on EVERY call, including this module's. A BOS candidate has no zone —
// it sits at a post-break counter-swing, not a demand/supply base — so every candidate built
// below always hit "zone.lo and zone.hi are required numbers" and got folded into
// `skipped: gate rejected`, indistinguishable from a healthy quiet-market day unless you actually
// read the reason string. AUTO_PAPER_EXECUTE could never place a single trade the entire time it
// was live. Fixed at the source: recommendations.ts now treats zone as optional for entryType
// "bos"/"bos_intraday"/"break_retest" (see its ZONE comment). Deliberately NOT fixed by fabricating
// a zone here — a BOS setup genuinely has none, and inventing one to satisfy a schema would just
// re-hide the same class of bug behind a plausible-looking number. See also the distinct
// INPUT_ERROR tag recommendations.ts now uses for this exact class of caller-side bug (missing/
// malformed fields), so it can never again masquerade as a real gate rejection in the reasons
// recorded below.

export interface AutoExecCandidate {
  pair: string
  entryType: 'bos' | 'bos_intraday'
  direction: Direction
  entry: number
  stop: number
  targets: number[]
  // Deliberately no `zone` field — see the module doc comment above. Do not add a fabricated one
  // to satisfy a future schema check; fix the schema/validator instead, the way this one was fixed.
}

export interface AutoExecResult {
  pair: string
  entryType: string
  placed: boolean
  reason: string
  units?: number
  recommendationId?: string
  fillPrice?: number
}

// Pure, testable position sizing. Risk (home currency) = balance * riskFraction. The home-currency
// loss if the stop is hit = units * stopDistance * quoteAccountLoss (quoteAccountLoss converts a
// quote-currency amount to home — 1 for USD-quoted pairs, ~0.0066 for JPY-quoted, from OANDA's
// homeConversions). Solve for units, floor it (OANDA wants whole units here), cap it, and sign it:
// long (stop below entry) positive, short negative. Returns 0 when inputs are invalid or the risk
// budget can't cover a single unit — the caller treats 0 as "skip", never places a 0/!finite order.
export function computeUnits(
  balanceHome: number,
  riskFraction: number,
  entry: number,
  stop: number,
  quoteAccountLoss: number,
  maxUnits: number,
): number {
  if (![balanceHome, entry, stop, quoteAccountLoss, riskFraction, maxUnits].every((n) => Number.isFinite(n))) return 0
  if (balanceHome <= 0 || riskFraction <= 0 || quoteAccountLoss <= 0 || maxUnits < 1) return 0
  const stopDistance = Math.abs(entry - stop)
  if (stopDistance <= 0) return 0
  const riskHome = balanceHome * riskFraction
  const raw = Math.floor(riskHome / (stopDistance * quoteAccountLoss))
  if (raw < 1) return 0
  const capped = Math.min(raw, Math.floor(maxUnits))
  return stop < entry ? capped : -capped
}

export interface AutoExecDeps {
  enabled: boolean
  tradingEnv: () => 'practice' | 'live'
  riskFraction: number
  maxUnits: number
  getOpenPairs: () => Promise<Set<string>>
  getSizingInputs: (pair: string) => Promise<{ balance: number; quoteAccountLoss: number } | { error: string }>
  logRecommendation: (input: Record<string, unknown>) => Promise<{ content: string; is_error?: boolean }>
  placeOrder: (input: Record<string, unknown>) => Promise<{ content: string; is_error?: boolean }>
  updateRecommendation: (input: Record<string, unknown>) => Promise<{ content: string; is_error?: boolean }>
}

// Parse the actual fill price out of placeOrder's success content ("Order submitted (PRACTICE).
// {json}"). Best-effort: the order is already placed regardless, so a parse miss just means the
// recommendation keeps its intended entry until later reconciliation (evaluate_recommendation).
function parseFillPrice(content: string): number | undefined {
  const i = content.indexOf('{')
  if (i === -1) return undefined
  try {
    const data = JSON.parse(content.slice(i)) as { orderFillTransaction?: { price?: string } }
    const p = Number(data?.orderFillTransaction?.price)
    return Number.isFinite(p) ? p : undefined
  } catch {
    return undefined
  }
}

export async function autoExecuteBosSetups(
  candidates: AutoExecCandidate[],
  deps: AutoExecDeps,
): Promise<AutoExecResult[]> {
  const results: AutoExecResult[] = []
  if (!deps.enabled) return results
  // Safety layer 2: HARD practice-only guard. Never auto-place on live, whatever the flag says.
  if (deps.tradingEnv() === 'live') {
    for (const c of candidates) {
      results.push({ pair: c.pair, entryType: c.entryType, placed: false, reason: 'refused: OANDA_TRADING_ENV=live (auto-execute is paper-only)' })
    }
    return results
  }
  if (candidates.length === 0) return results

  const openPairs = await deps.getOpenPairs()
  for (const c of candidates) {
    const r: AutoExecResult = { pair: c.pair, entryType: c.entryType, placed: false, reason: '' }
    try {
      // Safety layer 3: one position per pair.
      if (openPairs.has(c.pair.toUpperCase())) {
        r.reason = 'skipped: an open position already exists on this pair'
        results.push(r)
        continue
      }
      const sizing = await deps.getSizingInputs(c.pair)
      if ('error' in sizing) {
        r.reason = `skipped: sizing unavailable (${sizing.error})`
        results.push(r)
        continue
      }
      const units = computeUnits(sizing.balance, deps.riskFraction, c.entry, c.stop, sizing.quoteAccountLoss, deps.maxUnits)
      if (units === 0) {
        r.reason = 'skipped: computed 0 units (risk too small or invalid geometry)'
        results.push(r)
        continue
      }
      r.units = units

      // Safety layer 4a: route through the real gate. log_recommendation runs validate-bos /
      // validate-bos-intraday and rejects on FAIL.
      const logRes = await deps.logRecommendation({
        pair: c.pair,
        direction: c.direction,
        entry: c.entry,
        stop: c.stop,
        targets: c.targets,
        entryType: c.entryType,
      })
      if (logRes.is_error) {
        // Distinguish a genuine strategy/market refusal (thin R:R, the session-discipline lock, a
        // FAILed detector re-check, ...) from a malformed-candidate bug in THIS module's own
        // construction (audit finding, 2026-08-11 — see the module doc comment above: this exact
        // ambiguity is what let the missing-zone bug hide as routine "no setups qualified today"
        // for as long as AUTO_PAPER_EXECUTE was live). recommendations.ts tags every mechanical
        // parse failure with an "INPUT_ERROR:" prefix; every real gate rejection already names
        // itself instead ("Recommendation rejected by the BOS gate", "...by the session-discipline
        // gate", etc.) and carries no such prefix.
        const isCandidateBug = logRes.content.startsWith('INPUT_ERROR:')
        r.reason = isCandidateBug
          ? `skipped: malformed candidate — this is a bug in candidate construction, not a market rejection (${logRes.content})`
          : `skipped: gate rejected — ${logRes.content}`
        results.push(r)
        continue
      }
      let rec: { id?: string; codeVerdict?: string; targets?: number[] }
      try {
        rec = JSON.parse(logRes.content)
      } catch {
        r.reason = 'skipped: could not parse the logged recommendation'
        results.push(r)
        continue
      }
      if (rec.codeVerdict !== 'PASS' || !rec.id) {
        r.reason = `skipped: recommendation codeVerdict "${rec.codeVerdict}" (need PASS)`
        results.push(r)
        continue
      }
      r.recommendationId = rec.id

      // Safety layer 4b: placeOrder enforces the recommendation-PASS + live-money-track-record
      // guards. Market order; the target is whatever the gate recorded (T2-rescue-aware).
      const target = rec.targets?.[0] ?? c.targets[0]
      const orderRes = await deps.placeOrder({
        instrument: c.pair,
        units,
        type: 'MARKET',
        stop_loss_price: c.stop,
        take_profit_price: target,
        rationale: `auto paper-execute ${c.entryType} (forward-test)`,
        recommendation_id: rec.id,
      })
      if (orderRes.is_error) {
        r.reason = `logged ${rec.id} but order placement failed: ${orderRes.content}`
        results.push(r)
        continue
      }

      // Record the ACTUAL fill so the forward-test measures intended-vs-real (the whole point).
      const fill = parseFillPrice(orderRes.content)
      if (fill !== undefined) {
        r.fillPrice = fill
        await deps
          .updateRecommendation({ id: rec.id, fillPrice: fill, note: `auto paper-execute fill @ ${fill} (${units} units)` })
          .catch(() => undefined)
      }
      r.placed = true
      r.reason = `placed ${units} units (rec ${rec.id}${fill !== undefined ? `, fill ${fill}` : ', fill unparsed'})`
    } catch (err) {
      r.reason = `error: ${err instanceof Error ? err.message : String(err)}`
    }
    results.push(r)
  }
  return results
}
