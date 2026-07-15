# Forex Agent Reliability Plan — Fix the Trust & Money-Loss Loop

**Created:** 2026-07-13
**Executor:** Claude (Sonnet) via Claude Code — work through phases in order; each phase has acceptance criteria that must pass before moving on.
**Branch suggestion:** `fix/forex-reliability` off `main` (do NOT mix into `feat/tradier-migration`).

---

## Why this plan exists (verified forensics — do not re-litigate, build on it)

On 2026-07-10 the forex agent recommended a GBP/USD long ("⭐ PRIMARY SETUP, 3/5 confluence… ✅ YES — ENTER NOW" at 1.34137, 15:11 UTC). The user entered at 1.3412. Two hours later — after `MAX_HISTORY_TURNS = 2` trimming had erased the agent's own recommendation from its context — the same agent called that entry "technically unsound… no confluence zone, no rejection candle," then misread the user's "I entered at 11am" (11 AM **ET** = 15:00 UTC) as 11:00 **UTC**, and committed a journal entry with the wrong entry price (1.34337), wrong loss (−37.2 pips vs ~−15.5), and a fabricated 0/5 confluence score blaming user discipline. Rules ("Friday PM ban", "0/5 hard block") were then derived from this corrupted record.

Additional verified defects across the stored conversations (Redis `bot-trader:sessions`):

- **10× pip-math errors**: "T1 1.34320 (+225 pips)" (actually 22.5), "110-pip range (1.33942–1.34052)" (actually 11), journal "+502 pips missed" on trade #2 (actual max favorable excursion +162 pips; T1 was +41 — verified against OANDA H4 candles 2026-06-30→07-02).
- **R:R hard block bypassed in prose**: strategy mandates ≥1:2 or NO TRADE; the 07-10 setup shipped with "R:R to T1: 1:1.1 (acceptable given zone quality)" and "R:R to T2 | 1:1.4 ✅" while scaling 50% at T1.
- **Score inflation**: fib levels outside the stated zone counted as "aligned" (07-10 EUR/USD: fib 1.14080 vs zone 1.14160–1.14300); non-factor items counted ("FOMC already fired" toward a 4/5 on 07-08).
- **No no-trade outcome**: every stored "scan this morning" produced an actionable setup. The scoring as applied has near-zero discriminative power.
- **Amnesia by design**: durable knowledge lives in context `.md` files, but nothing captures "trades I recommended today" — that state lived only in chat history, which `trimToRecentTurns` (claude.ts, `MAX_HISTORY_TURNS = 2`) now evaporates after 2 user turns.

**Core principle for every phase:** anything that affects money must be computed or verified by code, persisted outside chat history, and the model must be structurally unable to output a trade that violates the rules — not merely instructed not to.

---

## Phase 0 — Restore data integrity (journal corrections)

The learned rulebook is derived from corrupted data. Fix the record first so later phases train/measure against truth.

### Tasks
1. Edit `agents/forex-trader/context/TRADE_JOURNAL.md`:
   - **Trade #6**: entry `1.3412` @ 2026-07-10 ~15:10 UTC (11:10 ET), exit ~1.33965 @ ~19:36 UTC, result −15.5 pips, confluence **3/5 (agent-scored, agent-recommended)**. Replace the lesson text with: setup was the agent's own green-lit recommendation; R:R to T1 was 1:1.1 (below the 1:2 hard block, waved through); entry was at the 61.8% of the last micro-leg near a swing high showing successive lower highs (distribution); loss was then misattributed to user indiscipline because history trimming erased the recommendation from context.
   - **Trade #2**: change `+502` to `+41 to T1 / +162 max over 3 sessions (verified vs OANDA H4)`. Update the lesson accordingly — the "+502 pips" figure was a 10× arithmetic inflation and must not be cited again.
   - **Both post-mortems (2026-07-02 and 2026-07-10 sections)**: append a dated correction note stating the "checklist followed = survived, 100% correlation" claim is invalidated — corrected trade #6 was a rules-followed loss.
   - **Active Rules table**: keep the Friday-PM ban and min-2/5 rules if desired, but correct their origin notes (trade #6 was entered 11:10 **ET**, not 7am; it scored 3/5, not 0/5). Add new rule rows: "R:R gate is computed by code, not prose (Phase 2)" and "Recommendations are logged to persistent state at green-light time (Phase 1)".
2. Update `agents/forex-trader/context/MARKET_REGIME.md` only if it references the corrupted #6 narrative (it currently doesn't — verify before editing).
3. Commit with message: `journal: correct trades #2 and #6 to broker-verified facts; annotate invalidated post-mortems`.

### Acceptance criteria
- `grep -n "502" agents/forex-trader/context/TRADE_JOURNAL.md` returns only the corrected/annotated line(s).
- Journal #6 row contains `1.3412`, `-15.5`, `3/5`.
- No remaining claim that the strategy "has never lost when followed."

---

## Phase 1 — Kill the amnesia: persistent recommendation state

**Goal:** the agent can never again forget what it recommended, judge its own trade cold, or mislog an entry.

### Design
New Redis-backed store (same pattern as `PriceAlert` in `oanda.ts` — Redis when `REDIS_URL` set, `/tmp` JSON fallback), key `bot-trader:recommendations`:

```ts
interface TradeRecommendation {
  id: string                    // rec_<timestamp>_<rand>
  pair: string                  // OANDA code, e.g. GBP_USD
  direction: 'LONG' | 'SHORT'
  status: 'watching' | 'triggered' | 'user_filled' | 'closed' | 'invalidated' | 'expired'
  zone: { lo: number; hi: number }
  entry: number | null          // recommended entry (null while watching)
  stop: number
  targets: number[]             // [T1, T2, T3]
  confluenceScore: number       // model-claimed
  confluenceFactors: { name: string; level: number }[]
  codeVerdict: string           // verdict string from Phase 2 validator ('' until validated)
  rrToT1: number                // computed by code, not the model
  createdAt: string             // ISO — server clock, never model-supplied
  events: { at: string; note: string }[]   // append-only: triggered, user said filled @ X, closed @ Y…
  userFill?: { price: number; at: string } // set when user confirms entry
  outcome?: { closePrice: number; pips: number; at: string }  // set on close, pips computed by code
}
```

### Tasks
1. Create `agent_chat_ui/api/_lib/recommendations.ts` with the store + CRUD helpers (mirror the alert-store code structure in `oanda.ts` lines 92–183; extract a shared generic Redis/file store helper if clean, otherwise duplicate the small pattern).
2. New native tools (register in the forex agent's tool list, route in `executeNativeTool` in `claude.ts`):
   - `log_recommendation` — REQUIRED before any entry green-light. Input: everything above except id/status/events/codeVerdict/rrToT1/createdAt (those are server-set). Server computes `rrToT1` via Phase 2 math lib. Returns the full record incl. `id`.
   - `update_recommendation` — status transitions + `userFill` + append event. When the user says any variant of "I entered / I'm in", the agent must call this with the user's stated price and the **server** timestamp.
   - `close_recommendation` — sets outcome; **pips are computed server-side** from `userFill.price` (or `entry`) and `closePrice` using the Phase 2 pip math. The model never writes a pip number into the journal by hand again.
   - `list_recommendations` — returns open + last N closed.
3. **System-prompt injection** (in the system prompt builder in `claude.ts`): on every request, load open recommendations and inject a compact block, e.g.:
   ```
   ## OPEN RECOMMENDATIONS (server state — authoritative, survives history trimming)
   [rec_...] GBP_USD LONG — recommended 2026-07-10T15:11Z @ 1.34137, stop 1.33880, T1 1.34380. Status: user_filled @ 1.3412 (15:12Z).
   ```
   This makes the agent accountable to its own calls regardless of `MAX_HISTORY_TURNS`.
4. Persona/prompt edits (`forex-trader-agent.json` + the forex section of the system prompt in `claude.ts`):
   - "You must call `log_recommendation` BEFORE telling the user a setup is enterable. A green-light without a logged recommendation is a protocol violation — the UI-visible ticket is the record."
   - "When the user reports an entry or exit, call `update_recommendation`/`close_recommendation` immediately, echo back the recorded values (price + time **with timezone**), and ask for correction if unsure. Never infer times: if the user gives a bare time ('11am'), ask '11am ET or UTC?' unless it's unambiguous from their message."
   - Journal entries in `TRADE_JOURNAL.md` must be generated FROM the closed recommendation record (single source of truth), copying its computed pips/score verbatim.
5. Raise `MAX_HISTORY_TURNS` from 2 → 4 for a safety margin (token cost is bounded; the 942K blowup was from unbounded growth, not 4 turns). Keep the trim mechanism.

### Acceptance criteria
- Unit test (`vitest` or a simple node script under `agent_chat_ui/api/_lib/__tests__/`): create → trigger → fill → close a recommendation; assert pips computed correctly for a JPY pair and a 4-decimal pair; assert file-fallback works without `REDIS_URL`.
- Manual test via `npx vercel dev`: ask the forex agent for a scan, confirm a `log_recommendation` call fires before any "enter" language; start a NEW conversation and confirm the open recommendation appears in the agent's awareness (ask it "what trades are we in?").

---

## Phase 2 — Deterministic math + code-enforced gates

**Goal:** pip arithmetic, R:R, and the strategy's hard blocks become code. The model proposes; the validator disposes.

### Tasks
1. Create `agent_chat_ui/api/_lib/trade-math.ts`:
   ```ts
   pipSize(instrument): number    // JPY quote → 0.01; XAU_USD → 0.1 (document the gold-pip convention chosen); default 0.0001
   pips(instrument, from, to): number            // signed, rounded 0.1
   rr(entry, stop, target, direction): number    // guards against wrong-side stop/target
   spreadPips(instrument, bid, ask): number
   ```
2. New tool `validate_setup` (forex agent only). Input: the full structured setup (instrument, direction, H4 structure claim, zone {lo,hi}, factors[{name, level}], entry, stop, targets[], claimed rejection-candle time). The validator:
   - **Recomputes** R:R to each target; FAIL if `rr(T1) < 1.0` or `rr(last target) < 2.0` (constants at top of file, tune later).
   - FAIL any factor whose `level` lies outside `[zone.lo, zone.hi]` — it doesn't count; recompute effective score; FAIL if score < 2 (< 3 when `OANDA_TRADING_ENV=live`).
   - **Fetches the claimed rejection candle itself** from OANDA (H1, by timestamp) and checks it in code: bullish rejection = lower wick ≥ 1.5× body AND close > open AND close > prior candle open (mirror for bearish). FAIL if the candle doesn't qualify or isn't complete. The model's chart-reading is no longer trusted for the trigger.
   - Checks stop is beyond the zone's wick extreme (query the candles overlapping the zone; stop must be beyond min/max low/high of the zone touches).
   - **Session engine** — new module `agent_chat_ui/api/_lib/trading-sessions.ts`: session windows (Sydney 21–06, Tokyo 00–09, London 07–16, NY 13–22, Overlap 13–16 UTC), `activeSessions(now)`, and the pair→session fitness matrix from `SESSION_PLAYBOOK.md` (BEST/OK/AVOID per pair per session). Validator FAILs new entries on a pair whose current-session fitness is AVOID (e.g. GBP/EUR pairs during Sydney/Tokyo, XAU during Asia), and FAILs new entries Fri ≥ 18:00 UTC (2 PM ET).
   - News checks from the server clock via the ForexFactory feed (`forexfactory.ts`): FAIL entries within 30 min of a high-impact event on either of the pair's currencies; WARN (carry-risk) when a high-impact event lands within the likely hold window (~12–14h) — "do not hold through news" surfaced at entry time, not after.
   - Dual-session awareness for **maximizing** entries, not just blocking: validator response includes `sessionFitness` and `nextBestSession` so the agent can say "valid setup, but this pair prints cleanest in London — alert staged for 07:00 UTC" instead of entering into dead liquidity.
   - **Distribution guard** (the 07-10 killer): for longs, FAIL if the last 3 H4 swing highs are successively lower while price is within 25% of the recent swing high (mirror for shorts). Reuse fractal logic — port the scan script (see Phase 3) rather than writing new swing detection.
   - Returns `{ verdict: 'PASS' | 'FAIL', effectiveScore, failures[], warnings[], computed: { rrT1, rrT2, rrT3, spreadPips, stopPips } }`.
3. Wire the gate: `log_recommendation` REQUIRES a passing `validate_setup` result (validator writes a short-lived validation token/hash into Redis; `log_recommendation` verifies it — or simpler: `log_recommendation` just re-runs the validator internally and rejects on FAIL). `oanda_place_order` additionally requires a `recommendation_id` whose record has `codeVerdict: 'PASS'` and `status: 'triggered'|'watching'`.
4. Prompt edits: every trade table must quote the validator's computed numbers verbatim ("R:R figures are computed — if your own arithmetic disagrees, the validator wins"). All pip distances shown to the user must come from `validate_setup`/`calc` output, never mental math. All times dual-labeled: `15:00 UTC (11:00 AM ET)`.

### Acceptance criteria
- Unit tests: the exact 2026-07-10 setup (entry 1.34137, stop 1.33880, T1 1.34380, zone 1.34000–1.34180, factors incl. fib 1.34105) must return **FAIL** with failures containing `rrT1 < 1.0` — the gate provably blocks the trade that lost money. The 07-10 EUR/USD fib-outside-zone case must drop the factor and FAIL on score.
- A replayed valid setup (construct one from historical candles where all checks pass) returns PASS.
- Attempting `oanda_place_order` without a PASS recommendation id errors.

---

## Phase 3 — Mechanical confluence scan (second opinion the model can't out-talk)

**Goal:** scans stop hallucinating setups; "no trade today" becomes a normal, expected output.

### Tasks
1. Port the session scratchpad scanner (fractal swings → structure, zone, fib alignment, trendline, wick S/R re-test; already prototyped in Python during the 2026-07-13 investigation) into `agent_chat_ui/api/_lib/confluence.ts` as tool `run_confluence_scan(pairs[])`. Output per pair: structure, zone, mechanically-confirmed factors with levels, distance-to-zone, at-zone-now flag, last-H1-rejection check — same shape as the validator inputs so results flow straight into `validate_setup`.
2. Prompt change: morning scans MUST call `run_confluence_scan` first and present its results as the baseline. The model may argue a pair UP from the mechanical score only by naming a factor with a specific level that the validator will later check; it may never present a pair the scan scored below 2 as enterable.
3. Add "NO TRADE is success" language to `02_CONFLUENCE_STRATEGY.md` and the persona: a scan that ends with zero setups must say so plainly and set alerts at the nearest valid zones instead (existing `set_price_alert` flow).
   - Scanner output is **session-aware**: pairs ordered by current-session fitness (from `trading-sessions.ts`), AVOID pairs scanned for markup/alert-staging only, and each result annotated with when the pair next becomes tradeable ("GBP_USD: zone valid, session AVOID — stage alert for London open 07:00 UTC"). End-of-session behavior per the playbook's Alert Framework: stage alerts for the NEXT session's primary pairs automatically.
   - **Reference behavior (verified dry-run, 2026-07-13 23:59 UTC, live OANDA data):** a prototype of this exact gate stack scanned 11 pairs during Sydney and returned ZERO enterable setups — 4 pairs with plausible-looking "3/5 confluence" were killed by computed rr(T1) of 0.42–0.65, London pairs were session-blocked, and every USD pair carried a CPI-in-12.5h hold-through-news warning. USD_JPY (AT ZONE, awaiting H1 rejection) and NZD_USD (2/5, watch) were correctly left as watch-only. That is the expected output shape: mostly NO-TRADE, each with explicit reasons.
4. Zone-origin rule (encode in scan + docs): long zones must be H4 demand bases (origin of a prior impulse), not intermediate fib levels of the latest micro-leg near swing highs. The scanner already anchors zones at fractal swing origins — keep that as the only zone source.

### Acceptance criteria
- Run the scanner for 2026-07-10 14:00 UTC data (historical fetch): GBP/USD must NOT emit an at-zone long with the 1.34000–1.34180 zone (it should either place the demand zone at the 1.338 base or flag distribution).
- Live smoke test: a scan of 8 pairs returns at least some NO-TRADE results on a quiet day.

---

## Phase 4 — Honest outcome tracking (measure before you can improve)

**Goal:** every recommendation gets a broker-truth outcome, automatically — expectancy becomes a number, not a story.

### Tasks
1. Tool `evaluate_recommendation(id)`: pulls OANDA candles between recommendation/fill time and now (or close time), computes in code: MFE/MAE in pips, whether stop or each target was touched first (candle-order walk), final pips. Writes into the record.
2. Tool `performance_report()`: aggregates closed recommendations — count, win rate, avg R, expectancy (in R), max drawdown, breakdown by pair/session/score. This replaces narrative weekly reviews; the journal's weekly template gets filled from it.
3. **Forward-test harness on the practice account** (it's sitting at an untouched $100k): optional flag `AUTO_PAPER_EXECUTE=true` → every PASS recommendation is auto-placed on the OANDA practice account (`OANDA_PAPER_*`, existing `tradingCreds()` machinery) with its stop/targets, sized at fixed 0.5% risk. This builds a ground-truth ledger of the strategy's real expectancy with zero manual effort and zero real money.
4. **Real-money gate (policy, write into PROTOCOL/persona and enforce in `oanda_place_order` when `OANDA_TRADING_ENV=live`):** live orders refuse to place until `performance_report()` over the last ≥ 20 closed recommendations shows positive expectancy. Constant `MIN_TRACK_RECORD = 20` in code. The honest current record is 0 wins in 6 — the fastest route to "real money" is 3–4 weeks of clean forward-test data, not more live entries.

### Acceptance criteria
- Backfill test: create a synthetic recommendation matching corrected trade #6 (fill 1.3412 @ 15:10 UTC, closed 19:36) and run `evaluate_recommendation` → returns ≈ −15.5 pips, MFE ≈ +8–9 pips (15:00 candle high 1.34211).
- With `AUTO_PAPER_EXECUTE=true` in local dev, a PASS recommendation shows up as a practice-account order (verify via `oanda_get_open_trades`).
- Live order attempt with < 20 tracked closes is refused with a clear message.

---

## Phase 5 — Timezone & communication hygiene (small, do last)

1. Server timestamps on every displayed price/candle: always `HH:MM UTC (h:MM AM/PM ET)` — add a helper in `trade-math.ts` or a tiny `time.ts`; prompt requires using it.
2. When the user states a time without zone, the agent must confirm the zone before writing anything to persistent state (prompt rule; the recommendation store makes the damage bounded anyway).
3. Trade tables must show the recommendation `id` so the user can reference it later ("close rec_123") — unambiguous across trimmed history.

---

## Phase 6 — Multi-user (LATER — do not build now, note only)

Before offering this to other people for money: per-user auth beyond the single shared `AGENT_CHAT_API_KEY`, per-user recommendation stores, and a hard look at regulatory exposure — automated trade recommendations to third parties is regulated investment advice in most jurisdictions (US: SEC/CFTC; signal-selling rules). Ship nothing multi-user until the single-user expectancy is proven positive (Phase 4 gate) and legal posture is understood. This phase is intentionally out of scope for Sonnet.

---

## Execution order & rollout

| Order | Phase | Size | Risk |
|---|---|---|---|
| 1 | Phase 0 journal corrections | S | none — doc edits |
| 2 | Phase 2 `trade-math.ts` + tests | S | none — pure functions, unit-testable first |
| 3 | Phase 1 recommendation store + tools + prompt injection | M | low — additive |
| 4 | Phase 2 `validate_setup` gate wiring | M | medium — blocks flows; test with replayed 07-10 case |
| 5 | Phase 3 mechanical scan | M | low — additive tool |
| 6 | Phase 4 evaluation + paper auto-execute + live gate | M | low — practice account only |
| 7 | Phase 5 hygiene | S | none |

Each phase = one PR. Run `npm run lint` + tests per PR; manual smoke via `npx vercel dev` for tool-flow phases. Update `CLAUDE.md` (tool surface + new env flags `AUTO_PAPER_EXECUTE`, `MIN_TRACK_RECORD`) in the same PR that introduces them.

## The honest framing (keep at top of mind while building)

No amount of code makes the confluence strategy profitable by itself — the current verified record is 0 wins in 6 recommendations. What this plan does: makes rule-violating trades **impossible to emit**, makes every number **computed instead of narrated**, makes the agent **accountable to its own calls across sessions**, and produces **forward-test expectancy data on the practice account** so the "does this edge exist?" question gets answered with evidence before real money scales into it. That is the actual path to "a bot that makes real money" — and the same infrastructure is what would make it defensible to ever let other people trade on it.
