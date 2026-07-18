# Bot Trader - Claude Code Workspace

## Project Overview
Trading agent chat platform with two specialized AI personas (Options Analyst & Forex Trader), deployed on Vercel with React frontend and Claude API backend using GitHub MCP for repo access.

## Architecture
- **Frontend**: React 19 + TypeScript + Vite + Tailwind CSS (`agent_chat_ui/src/`)
- **Backend**: Vercel serverless functions with Anthropic SDK (`agent_chat_ui/api/`)
- **Agents**: Each persona lives in its own folder under `agents/` with a JSON definition and optional context markdown files. These are living documents that Claude updates via GitHub MCP.
- **Streaming**: SSE from `POST /api/chat` — no polling
- **State**: Sessions persist to Redis (via `REDIS_URL`) when configured, otherwise to a `/tmp` JSON file with atomic writes (see Session Storage below)

## Agent Directory Structure

Each agent has its own folder. The system prompt combines the JSON persona with every markdown file in `context/`:

```
agents/
├── options-trader/
│   ├── options-trader-agent.json    # Persona definition (structured)
│   └── context/                     # Living context — loaded on every request
│       ├── ACCOUNT_LEDGER.md        # Trade history
│       ├── PROTOCOL.md              # Enhanced operational protocol
│       ├── MARKET_CONTEXT_FRAMEWORK.md
│       └── ...                      # Any *.md file here gets injected
└── forex-trader/
    ├── forex-trader-agent.json
    └── context/                     # May be empty — JSON is used alone
```

### Rules
- **Every `.md` file in `agents/<agent-id>/context/` is loaded** and injected into the system prompt on every request (sorted alphabetically by filename)
- **Subdirectories are NOT loaded** — `context/archive/` is the convention for retiring content from the prompt without deleting it (completed build specs, resolved post-mortems, old journal rows). The agent can still read archived files via GitHub tools.
- **If `context/` is empty or missing**, only the JSON persona is used
- **Claude is expected to update its own files** via GitHub MCP after meaningful conversations — both the persona JSON (`learned_context` field) and the context markdown (protocols, ledgers, learnings)
- **Filenames should be descriptive** — e.g. `ACCOUNT_LEDGER.md`, `PROTOCOL.md`, `WINNING_PATTERNS.md` — so the model can maintain them over time

## Multi-Agent Orchestration Protocol
- Agent personas are defined in their respective folders under `./agents/`
- When the user selects an agent from the UI, adopt that persona's full "Thought Architecture"
- Global Constraint: All agents must prioritize the S&P 500 index and track institutional orders >$500k

### Agent Switch Logic
- **Analyst**: Focus on OHLC data, RSI, and volume gaps
- **Strategist**: Focus on macro trends, sentiment, and long-term positioning
- **Quant**: Focus on mean-reversion code execution and backtesting logic

## Key Files
- `agents/options-trader/` — Quant Oracle (BSM, Greeks, volatility) + full trading context
- `agents/forex-trader/` — Global Macro Sentinel (carry trades, FVG, liquidity)
- `agent_chat_ui/api/_lib/claude.ts` — Core backend: auth, persona + context loading, system prompt builder, streaming loop
- `agent_chat_ui/api/_lib/sessions.ts` — In-memory conversation store
- `agent_chat_ui/api/_lib/trade-math.ts` — Deterministic pip/R:R math (forex-trader); single source of truth, not narrated by the model
- `agent_chat_ui/api/_lib/recommendations.ts` — Persistent forex trade-recommendation store, survives history trimming
- `agent_chat_ui/api/_lib/kv-store.ts` — Generic Redis-or-file JSON store backing `recommendations.ts`
- `agent_chat_ui/api/_lib/validate-setup.ts` — Code-enforced gate: R:R, zone-factor score, rejection-candle shape, session/news/distribution checks
- `agent_chat_ui/api/_lib/trading-sessions.ts` — Session windows + pair→session fitness matrix (from `SESSION_PLAYBOOK.md`)
- `agent_chat_ui/api/_lib/swings.ts` — Fractal swing-high/low detection, backs the distribution guard and the confluence scanner
- `agent_chat_ui/api/_lib/confluence.ts` — Mechanical confluence scanner (`run_confluence_scan`), zone always anchored at a real swing origin
- `agent_chat_ui/api/_lib/evaluation.ts` — Outcome tracking (`evaluate_recommendation`, `performance_report`) and the live-trading expectancy gate
- `agent_chat_ui/api/chat.ts` — Unified SSE chat endpoint (replaces Cursor's launch/followup/status/stop)
- `agent_chat_ui/api/conversations.ts` — List/get conversations
- `agent_chat_ui/api/auth.ts` — API key authentication
- `agent_chat_ui/src/App.tsx` — Main React app with SSE streaming (no more polling)
- `agent_chat_ui/src/api.ts` — Frontend API client with `streamChat`, `listConversations`, `getConversation`

## Trade Execution (Alpaca Paper)

The Options Analyst can place paper-trading orders against an Alpaca account using native Claude tools defined in `agent_chat_ui/api/_lib/alpaca.ts`. **The flow requires explicit user confirmation** — Claude proposes a trade ticket (entry/stop/target/qty/conviction), and only places it when the user approves.

### Hard guardrails
- **Paper-only**: `alpaca.ts` throws at module init if `ALPACA_BASE_URL` isn't the paper endpoint.
- **Stocks must have stop + target**: bracket orders are submitted automatically; the tool rejects stock buys without both.
- **Confirmation required**: the system prompt forbids `alpaca_place_order` without explicit user "yes / place it / approved" approval.

Position sizing is governed by [`agents/options-trader/context/EXECUTION_PROTOCOL.md`](agents/options-trader/context/EXECUTION_PROTOCOL.md), not by a hardcoded cap. The Alpaca account's buying power is the real ceiling.

### Tool surface
- Read-only (called freely): `alpaca_get_account`, `alpaca_get_positions`, `alpaca_get_orders`, `alpaca_get_quote`, `alpaca_get_bars`, `alpaca_get_option_chain`
- Mutating (require confirmation): `alpaca_place_order`, `alpaca_cancel_order`, `alpaca_close_position`

### Per-agent gating
Only `options-trader` gets Alpaca tools. The Forex Analyst stays analysis-only (Alpaca doesn't trade FX).

### Trade journal
Claude updates `agents/options-trader/context/ACCOUNT_LEDGER.md` via the GitHub MCP after every fill — see `EXECUTION_PROTOCOL.md` in the same folder for the full ruleset.

## Live Market Data (Forex Trader)

The Forex Analyst has free real-time data tools wired up so it isn't relying on training-data prices, plus order-execution tools against an OANDA account (Alpaca doesn't support FX, so OANDA is the broker for both data and execution):

- **Live price/chart feed** — `oanda_get_price` / `oanda_get_candles` / `fetch_live_price` in `agent_chat_ui/api/_lib/oanda.ts`. `fetch_live_price` bundles bid/ask + last 100 H4/H1/M15 candles in one call and is the one the system prompt tells the agent to call automatically before every single-pair analysis (NOT per pair during a `run_confluence_scan` — the scan fetches server-side); the other two are for ad-hoc granularity/instrument needs. Candle results are rendered as compact mid-price lines (`timeLocal o h l c volume`, `*` = still forming — timestamps in the requesting user's timezone with an explicit zone suffix, e.g. `2026-07-14 09:00EDT`; see User Timezone below), not raw OANDA JSON — measured at ~85% fewer tokens per call (~27K → ~4K for a full `fetch_live_price`), which was the single biggest per-request cost in the app. All three always hit the **live** OANDA account (`OANDA_API_KEY` / `OANDA_ACCOUNT_ID`, hardcoded to the live host) regardless of which account is trading — real market data should always come from the real account. Gated on those two vars being set; if unset, the tools are omitted and the system prompt tells the agent to flag missing live data instead of guessing.
- **Economic calendar / news** — `forexfactory_get_calendar` in `agent_chat_ui/api/_lib/forexfactory.ts`. Pulls the free, unauthenticated Forex Factory calendar JSON feed — no key required.
- **Live chart alerts** — `tradingview_get_alerts` in `agent_chat_ui/api/_lib/tradingview.ts`, backed by `agent_chat_ui/api/webhooks/tradingview.ts`. Point a TradingView alert's webhook action at `<deployment>/api/webhooks/tradingview` and it pushes JSON `{secret, symbol, message, timeframe, price, signal}` into a rolling buffer (Redis if `REDIS_URL` is set, else `/tmp` file) that the agent reads via the tool. `secret` must match `TRADINGVIEW_WEBHOOK_SECRET` if that env var is set — TradingView alerts can't send custom headers, so the secret travels in the JSON body.

### Per-agent gating
Only `forex-trader` gets these tools — same pattern as Alpaca gating to `options-trader`. Tool-name routing lives in `executeNativeTool` in `claude.ts`.

### Trade Execution & Tracking (OANDA — practice/live via flag)

There are now **two** OANDA accounts: the existing **live** account (`OANDA_API_KEY` / `OANDA_ACCOUNT_ID`) and a **paper/practice** account (`OANDA_PAPER_API_KEY` / `OANDA_PAPER_ACCOUNT_ID`). `OANDA_TRADING_ENV` (`practice` default, or `live`) selects which account the trading + tracking tools in `oanda.ts` target — `tradingCreds()` resolves the active credentials/host, mirroring the Alpaca paper-only guard's safe default:

- `oanda_get_account_summary` / `oanda_get_open_trades` / `oanda_get_trade_history` — balance/NAV/margin, current exposure, and closed-trade history for the **active** trading account (practice or live, per the flag).
- `oanda_place_order` / `oanda_cancel_order` / `oanda_close_trade` — open, cancel, and close FX positions. Every entry requires `stop_loss_price` + `take_profit_price` (attached via OANDA's `stopLossOnFill`/`takeProfitOnFill`, validated direction-aware by the tool), and the system prompt forbids calling `oanda_place_order`/`oanda_close_trade` without explicit user confirmation — same confirm-then-execute flow as `alpaca_place_order`.
- Reconciliation against `agents/forex-trader/context/TRADE_JOURNAL.md` works the same regardless of which account is active — closed-trade P&L should match what's logged.

Price/candle data tools always stay pinned to the live account (see above) even when `OANDA_TRADING_ENV=practice` — only execution and position-tracking switch with the flag.

### Trade Recommendation Tracking (forex-trader only)

`agent_chat_ui/api/_lib/recommendations.ts` persists every recommendation the forex agent makes — pair, direction, zone, entry, stop, targets, confluence, and a server-computed R:R to T1 — in a store keyed `bot-trader:recommendations` (Redis when `REDIS_URL` is set, `/tmp` file otherwise, via the shared `kv-store.ts` helper). This exists because on 2026-07-10 a recommendation lived only in chat history, got trimmed out by `MAX_HISTORY_TURNS` two hours later, and the agent then re-judged its own trade from memory — misreading the entry time, mislogging the entry price, and fabricating a confluence score to blame the user for a loss it had actually recommended. See `docs/forex-reliability-plan.md` for the full forensics.

- `log_recommendation` / `update_recommendation` / `close_recommendation` / `list_recommendations` — create, transition, close, and list recommendations. The system prompt requires `log_recommendation` before any "enterable" green-light — and (since 2026-07-15) defines a conditional trigger ("if the candle closes above X, enter") as a green-light too. Setting `entry` (an actionable trigger, not a watch-only zone) runs the full `validate_setup` gate internally and REJECTS the whole call on FAIL — nothing gets persisted, so a rejected setup can never become "the ticket" for a green-light.
- **`fillPrice` mode (added 2026-07-15)**: when the user is ALREADY IN a trade, `log_recommendation` with `fillPrice` records the position no matter what the gate says — the gate runs as advisory (verdict stored on the record, never rejects). This exists because on 2026-07-15 a live EUR/USD fill could never be persisted (the gate kept rejecting it), so the open position had no anchored record: the agent flip-flopped hold/close/hold within minutes and a later turn re-judged the trade from trimmed history with an invented entry price. Reality outranks the gate; a FAILed entry gate on an open position means "manage by structure", never "dump it" — `oanda_place_order` still requires a genuine `codeVerdict: 'PASS'`, so advisory records can't be used to place orders.
- **Watch-only zones are reachability-gated (added 2026-07-15)**: logging a watch whose zone the last 12 H4 candles never traded into (for the direction) is rejected — price could only get there by breaking the structure the trade depends on (`checkZoneReachability` in `swings.ts`).
- Realized pips on close are computed server-side by `trade-math.ts`'s `pips()` from the recorded fill price and close price — the model never hand-types a pip number.
- The system prompt injects an `## OPEN RECOMMENDATIONS` block on every request (via `formatOpenRecommendationsBlock()` in `buildSystemPrompt`), so open trades stay visible to the agent regardless of history trimming.
- `agent_chat_ui/api/_lib/trade-math.ts` is the single source of truth for pip sizing (`pipSize`), signed pip distance (`pips`), and risk:reward (`rr`, which throws on a wrong-side stop/target rather than returning a misleading ratio) — used by both `recommendations.ts` and `validate-setup.ts`.

#### The `validate_setup` gate (`agent_chat_ui/api/_lib/validate-setup.ts`)

Also callable directly as a tool (to preview/iterate on a setup before committing to `log_recommendation`), and always run internally by `log_recommendation` when `entry` is set. Recomputes R:R to every target (FAIL if T1 < 1:1 or the last target < 1:2 — the exact gate that should have blocked the 2026-07-10 trade's 1:1.1), drops any confluence factor whose level falls outside the zone and FAILs on score, fetches the claimed H1 rejection candle from OANDA and checks its wick/body shape in code, checks the stop sits beyond the zone's tested wick extreme, checks the claimed zone hasn't been touched by more than 50% of the last 30 H1 candles (`checkZoneChopDecay` in `swings.ts`, added 2026-07-16 after the scanner labeled USD/JPY a 3/5 SETUP_WATCH while its zone had a 79% recent touch rate — a zone anchored inside an active range gets hit by nearly every candle since there's no genuine "outside" to pull back from; also wired into the scanner itself, both independently re-checking so a model can't bypass one gate by going through the other), checks the claimed zone against the mechanical swing-origin zones derived from the same H4 data — both the fully-confirmed fractal zone and the *provisional* one (`deriveProvisionalSwingOriginZone`: freshest swing with full left-side confirmation but only one right-side candle; added 2026-07-15 because 5-bar fractal confirmation lags ~8h on H4 and was failing the day's genuine intraday base while pointing at a stale zone 170 pips away) — zero overlap with either FAILs; a mostly-outside zone WARNs as redrawn (added 2026-07-14 after the model silently widened a broken zone mid-session to keep a thesis alive), checks session fitness and the Friday-18:00-UTC cutoff (`trading-sessions.ts` — session windows plus the pair→session fitness matrix derived from `SESSION_PLAYBOOK.md`), checks news proximity via the ForexFactory feed (FAIL inside 30min, WARN inside the ~13h hold window), and runs the distribution/accumulation guard (`swings.ts`'s fractal swing-high/low detector — FAILs a long when the last 3 H4 swing highs step down while price sits in the top quarter of its last-60-candle range, mirrored for shorts; this is a direct port of the reference implementation verified in a live dry-run on 2026-07-13, not an independent design). Returns `{verdict, effectiveScore, failures[], warnings[], computed: {rrT1, rrT2, rrT3, spreadPips, stopPips}, sessionFitness, nextBestSession}`. I/O (candles, calendar, price) is injected via a `deps` parameter so the check logic is unit-testable without live network calls — see `validate-setup.test.ts`.

`oanda_place_order` additionally requires a `recommendation_id` from a `log_recommendation` call whose gate PASSed (`codeVerdict: 'PASS'`) and whose status is still `triggered` or `watching` — enforced via a dynamic import of `recommendations.ts` inside `oanda.ts`'s `placeOrder` (dynamic to avoid a static circular import, since `recommendations.ts` → `validate-setup.ts` → `oanda.ts`).

#### The `run_confluence_scan` tool (`agent_chat_ui/api/_lib/confluence.ts`)

A mechanical second opinion the model can't out-talk — ports the fractal swing → structure → zone → confluence-factor → rejection-candle pipeline prototyped and verified live against OANDA on 2026-07-13 (`confluence_scan.py`, `scan_v2.py`). System prompt requires calling this FIRST on any scan and presenting its results as the baseline; the model may not present a pair scored below 2 as enterable. **Zone-origin rule (non-negotiable):** a zone is always anchored at the origin candle of the most recent swing low (longs) / swing high (shorts) — a real H4 demand/supply base — never at an intermediate fib level of the latest micro-leg. This is the direct fix for 2026-07-10: the mistaken zone (1.34000–1.34180) was a fib pullback level near a topping sequence, not a genuine base (which sat down near 1.338). Since 2026-07-15 the scanner prefers the *provisional* (freshest) swing origin when one exists — full left leg, only one right-side candle so far — and reports which via `zoneBasis: 'confirmed' | 'provisional'`, because strict fractal confirmation lags ~8h on H4 and kept the day's real base invisible. It also hard-blocks (verdict `NO_TRADE`, reason prefix `REACHABILITY`) any zone the last 12 H4 candles never traded into for the direction — a zone price can only reach by breaking the structure the trade depends on is not a setup (the 2026-07-15 GBP/JPY "trade of the day" 84 pips below price). Output shape mirrors `validate_setup`'s input shape so a scan result flows straight into the gate. A scan returning mostly `NO_TRADE`/`MARKUP_ONLY` is the expected, healthy result on a quiet day — see the "NO TRADE Is Success" section added to `02_CONFLUENCE_STRATEGY.md`.

#### Entry types & measured expectancy (2026-07-16)

`agent_chat_ui/api/_lib/backtest.ts` is a pure walk-forward backtest engine (no lookahead: at each simulated H4 step the signal sees only candles closed by that moment) with an injectable signal function; `scripts/backtest.mts` and `scripts/backtest-compare.mts` are the OANDA-fetching CLIs. The 2026-07-16 shootout over ~1 year of candles (8 pairs, session filter pinned out) measured: **reversal (the original zone strategy) −0.496R over 31 trades; PRZ ladder −0.487R over 61; break-retest continuation +0.151R over 212 (positive on 6 of 8 pairs, negative on GBP_USD)**. Consequences, wired in code:

- **Scan universe expanded 2026-07-16**: `DEFAULT_PAIRS` (`confluence.ts`) grew from 8 to 11 — added `AUD_USD`, `AUD_JPY`, `NZD_USD`, the Sydney/Tokyo-favored pairs `trading-sessions.ts`'s fitness matrix already rated BEST for those sessions but that were never actually scanned. A 3-agent swarm backtest (one pair each, same `walkForward` methodology) preceded the addition: **AUD_JPY break-retest +0.570R/23 trades** (beats the 8-pair baseline, strongest single-pair result measured to date); **AUD_USD −0.030R/31** and **NZD_USD −0.168R/25** both negative on break-retest — disclosed in the prompt the same way as the GBP_USD caveat below, not disabled (same policy as the reversal path staying wired despite its own negative aggregate). Reversal-type samples on all three (4-12 closed trades) were too thin to conclude anything.
- **`break_retest` is the second sanctioned entry type.** `continuation.ts` (pure detection: confirmed-swing level break by full H1 close → retest within tolerance → confirmation candle, 3-candle freshness window) is surfaced by `run_confluence_scan` as a `breakRetest` field (H1 fetch raised 10→60 candles for this), and gated by `validate-continuation.ts` — `log_recommendation` with `entryType: "break_retest"` re-detects the setup server-side from live candles and rejects on mismatch (direction, >10-pip entry drift, R:R floors, session/Friday/news — same policy as the reversal gate). `oanda_place_order`'s PASS-recommendation requirement is unchanged and covers both types.
- **The PRZ ladder (`prz.ts`) and indicator/pattern library (`indicators.ts`) are built and tested but NOT enabled as entry types** — PRZ measured negative; the system prompt forbids presenting shallow-PRZ levels as enterable. They stay in the repo as measured-and-rejected (re-runnable via the compare script), not deleted, so the decision is reproducible.
- The reversal path remains wired (its negative measurement is disclosed in the system prompt); demoting it is a product decision, not yet taken.
- **Round 2 (2026-07-16 PM, `scripts/backtest-full.mts`, 11 pairs)** measured the second swarm's modules: **BOS first-entry +0.308R over 159 trades / 66% win rate (the strongest aggregate measured — enabled as the third entry type: `bos.ts` detection, surfaced as the scan's `bosSetup` field, gated by `validate-bos.ts`, logged via `entryType: "bos"`)**; harmonic D-completion +0.103R over 51 (positive but thin — surfaced as the scan's `harmonicD` field as PROVISIONAL context, deliberately not enterable until the sample grows); engulfing-relaxed reversal −0.149R over 90 (the doc-faithful "engulfing or long lower wick" rule measured and REJECTED — the live gate stays wick-only). Also wired, measurement-independent policy: the **session-discipline gate** (`discipline.ts` — 2 realized losses or 3 trades per UTC day locks `log_recommendation` for new entries; fill-recording and watch zones stay open) and the **news-phase guard** (`news-phases.ts` — all three entry gates FAIL during the impulse/correction phases after a high-impact release, per SESSION_PLAYBOOK's three-phase framework). `levels.ts` (Ichimoku/pivots/channels) and the candlestick library remain built-but-unwired pending measurement of factor-scoring changes.

- **Round 3 (2026-07-17, cost correction — the current authoritative numbers)**: the engine had modeled trading as free; `walkForward` now deducts per-pair typical round-trip spread (`typicalSpreadPips` in `trade-math.ts`, shared with the live gates) from every simulated trade, and `checkRR` enforces the same floors on spread-adjusted NET reward in all three gates. Cost-corrected across 11 pairs: **BOS +0.219R/160 (66% win rate — primary, the only post-cost edge); break-retest −0.022R/177 (demoted, ≈breakeven, disclosed); reversal −0.458R/52 (entry path disabled in `log_recommendation` — third consecutive negative measurement; watch-staging and fillPrice recording unaffected)**. The SMA 66/85 hard-veto filter on BOS was also measured the same day and REJECTED (win rate up, expectancy +0.220R → +0.080R, 66% of signals lost — BOS fires before slow MAs flip, so the filter eats the winners). Same day: `continuation.ts`'s structural break moved from a single H1 close to two consecutive H4 closes (the source material's same-timeframe rule, `market-structure-20.md` — the root-cause candidate for the 2026-07-17 live EUR/USD stop-out), matching `bos.ts`.

- **Round 4 (2026-07-18, multi-year validation — `scripts/backtest-multiyear.mts` + `scripts/backtest-audit.mts` + `scripts/backtest-multiyear-all.mts`)**: `fetchCandles` gained count+single-bound pagination (it silently dropped `count` whenever `from`/`to` was set, capping deep fetches at OANDA's ~500 default — fixed), and the engine gained `h1Lookback` (`WalkForwardOptions`, default 10 = published baselines, 60 = live-scanner parity). Over ~3.2 years of exit-resolvable history (H4 from 2022-09, H1 coverage from 2023-05 — entries before H1 coverage are guard-excluded after the first run's 11 contaminated trades summing a fake +10.95R), 11 pairs, cost-corrected: **BOS +0.583R/589 raw (72.3% win, positive on all 11 pairs; independently reproduced to the digit by two implementations) and +1.109R/187 at the full gate stack (net-R:R floors + session/Friday — the gates roughly double per-trade expectancy by rejecting thin targets); break-retest −0.058R/573 (≈breakeven multi-year confirmed, negative 8 of 11 pairs); PRZ −0.564R/76 gated (dead, worse gated than raw); harmonic D +0.400R/95 gated — the promotion candidate, now past the sample size BOS was enabled at, decision not yet taken; reversal family +0.1-0.2R gated on 22-41-trade samples (thin)**. Frequency verdict: all types combined, gated, ≈10 trades/month portfolio-wide with entries on ~21% of weekdays — **this is an H4 swing system and cannot support daily-frequency trading**; that product question is a reframe-or-build-intraday decision, not a tuning target. Data-integrity checks (gap audit): zero suspicious holes in any paginated series; all gaps are weekends/holidays.

#### Scheduled session-aware scan + signal journal + notifications (2026-07-16)

Built after a gate-PASSing XAU/USD break-retest formed during NY (XAU_USD rates BEST there), expired unobserved between manual scans, and was found 2.5h later past its tradeable window — detection worked, delivery didn't exist.

- `api/cron/scan.ts` + `vercel.json` cron (`*/30 * * * *`) — runs `runScheduledScan()` (`scheduled-scan.ts`): picks the scan universe via `sessionFavoredPairs()` (`trading-sessions.ts` — fitness matrix applied at scan time, AVOID pairs dropped, BEST first), scans, extracts notify-worthy signals (any fresh `breakRetest`; `AT_ZONE` only with a CLOSED passing rejection candle and score ≥ 2), dedupes against the journal (same pair+kind within 15 pips inside 6h — a 30-min cron would otherwise send ~6 copies of one setup), journals, and emails a digest. Auth: `CRON_SECRET` (Vercel cron convention) or `AGENT_CHAT_API_KEY` bearer; open only when neither env var exists.
- `api/_lib/signals.ts` — the persistent signal journal (`bot-trader:signals`, rolling 500): every detected signal recorded whether or not anyone was watching, with the full setup verbatim — the backtest feed and notification audit trail. `get_recent_signals` tool (forex-trader only) lets the chat agent reconcile an email with its setup.
- `api/_lib/notify.ts` — email via Resend's plain HTTP API, gated on `RESEND_API_KEY` + `ALERT_EMAIL_TO` (optional `ALERT_EMAIL_FROM`, defaults to Resend's onboarding sender). Unconfigured = explicit `{sent: false, reason}` recorded on the signal, never silent.
- **Weekend guard (2026-07-18)**: `isFxMarketClosed()` (`trading-sessions.ts` — Fri 21:00 UTC → Sun 21:00 UTC) skips the whole scheduled scan (`email.reason: 'market closed (weekend)'`) and FAILs all three entry gates. Root cause it fixes: session windows are hour-based and day-agnostic, so Saturday scans ran normally, and detector freshness windows are counted in candles — which don't print on a closed market — so a Friday-close setup stays "fresh" all weekend and re-alerts every time the 6h dedupe expires (the 2026-07-18 triple XAU/USD long alert: one real Friday-close signal at 21:26Z, then identical echoes at Sat 08:20Z and 15:00Z; `isFridayCutoff` never caught it because Saturday isn't Friday). Combined with the existing Friday cutoff, entries are blocked Fri 18:00 → Sun 21:00 continuously.
- **Deployment reality**: the Vercel cron only fires on a real production deployment with env vars set — as of 2026-07-16 the Vercel project has NO env vars (the app runs via `vercel dev` locally), so until that changes the endpoint must be triggered manually/by an external scheduler (`curl -H "Authorization: Bearer $AGENT_CHAT_API_KEY" <host>/api/cron/scan`). Also verify the Vercel plan supports 30-min crons (Hobby historically limits cron frequency).

#### Outcome tracking (`agent_chat_ui/api/_lib/evaluation.ts`)

`evaluate_recommendation(id)` pulls real OANDA H1 candles between fill and now/close and computes MFE/MAE in pips and which of stop/T1 was touched first (a candle-order walk — a single candle whose range spans both is a real OHLC ambiguity, resolved conservatively toward "stop"), writing the result onto the recommendation record. `performance_report()` aggregates every closed recommendation into count, win rate, avg R, expectancy (in R — mathematically identical to avg R by construction, reported separately per convention), max drawdown (in R, peak-to-trough on the cumulative-R equity curve), and a breakdown by pair/session/confluence score. This replaces narrative weekly reviews.

**Live-trading gate, enforced in code, not just policy:** `oanda_place_order` refuses every call when `OANDA_TRADING_ENV=live` unless `performance_report()` shows at least `MIN_TRACK_RECORD` (20, in `evaluation.ts`) closed recommendations with positive expectancy — checked via `hasPositiveTrackRecord()`, dynamically imported into `oanda.ts` the same way the recommendation-id gate is (avoids a static circular dependency). Practice-account orders are never gated by this. The honest record as of 2026-07-13 is 0 wins in 6 — see `live_trading_gate` in `forex-trader-agent.json` and the hard-blocks table in `02_CONFLUENCE_STRATEGY.md`.

`AUTO_PAPER_EXECUTE` (auto-placing every PASS recommendation on the practice account with no per-trade confirmation, sized at fixed 0.5% risk, per the plan's Phase 4 task 3) is intentionally **not yet built** — deferred to a dedicated session since it's a real departure from this codebase's confirm-then-execute pattern everywhere else and deserved its own discussion rather than being the last item bolted onto a long one. Nothing else in Phase 4 depends on it.

## User Timezone (dynamic, per request)

Every displayed timestamp leads with the **user's own timezone**, not UTC and not a hardcoded zone. The browser reports its IANA zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`) in every `POST /api/chat` body (`timezone` field, added in `src/api.ts`); `api/chat.ts` scopes it for the whole agent loop via `withUserTimeZone()` (AsyncLocalStorage in `api/_lib/clock.ts`). `America/New_York` is only the fallback (no zone sent — webhooks, tests, raw API calls) and the fixed reference for US-market facts (equity hours, the ET trading-day/weekend label), which genuinely live in ET.

- `clock.ts` is the single source of truth: `dualTimeLabel()` → `11:10 AM EDT (15:10 UTC)` (user zone first, UTC anchor second), `localTimestampLabel()` → `2026-07-14 09:00EDT` (compact machine-facing form used for candle lines and calendar rows), `toolTimeStamp()` (the per-tool-result stamp, user zone first), `userClockLine()` (the system-prompt clock block).
- `parseLabeledTime()` round-trips what the model quotes back (zone-suffixed wall times in the request zone, `UTC`/`Z`/offset ISO as labeled, and **bare zoneless timestamps as UTC** — never server-local). `validate_setup` uses it for `rejectionCandleTime`, so the model can copy candle-line timestamps verbatim.
- The system prompt's CURRENT STATE block names the active zone and requires the agent to lead with it in prose; the hard FX gates (session windows, Friday 18:00 UTC cutoff) still evaluate in UTC internally — only display changed.
- The UI header clock (`MarketClock.tsx`) shows the device-local zone as the headline (same zone the backend receives) with UTC secondary.

## Conversation History Window

Claude's API is stateless — there is no server-side thread/conversation concept on Anthropic's side. Every call resends the entire message history, so `session.messages` is the *only* thing giving the model continuity across turns. Without a cap this grows forever: tool results (live candles, option chains, account snapshots, calendar dumps) stay in the array at full size after they're no longer useful, since every tool exists specifically so the agent can re-fetch fresh data on demand. This previously caused a 43-message forex conversation to reach ~942K tokens and start failing every request with a 400 (`prompt is too long`) — and every turn along the way was getting more expensive even with prompt caching, since caching discounts the per-token rate but not the token count.

`runAgentLoop` in `claude.ts` now caps this with `trimToRecentTurns`: right after a new user message is appended, it drops everything older than the last `MAX_HISTORY_TURNS` (4, raised from 2 on 2026-07-13) real user turns — both from what's sent to Claude and from what gets persisted back to storage, so the trim sticks across requests instead of growing back. A "turn" is one typed user message (`role: 'user'` with string content) plus everything the agent did in response, including any tool-loop iterations. The persona JSON + context `.md` files are reloaded fresh into the system prompt on every request regardless of this window, so durable knowledge (protocols, ledgers, learned lessons) lives there, not in chat history — `displayMessages` (full UI history) is untouched, only the API-facing array is trimmed. For the forex agent specifically, open trade recommendations also survive trimming entirely via `recommendations.ts` (see above) rather than relying on this window alone — the 2026-07-10 incident was this cap (then at 2) trimming out an active recommendation before its outcome was known.

On top of the turn cap, `elideOldToolResults` (same file) stubs out tool-result *bodies* in turns older than the current one — candles, scans, and calendars are the heaviest content in history and every tool exists to be re-run for fresh data, so a completed turn's tool results are dead weight. Conversation text and tool_use/tool_result pairing are preserved; the stub is deterministic so already-elided turns stay byte-identical across requests (cache-stable).

### Prompt caching layout (do not break this)

The request is: `tools` → system block 1 (persona + context files, **cache breakpoint, 1h TTL**) → system block 2 (CURRENT STATE: server clock + open recommendations, **uncached**) → messages (moving breakpoint on the last stable message). Everything volatile must go in the CURRENT STATE block or messages — injecting anything per-request-variable into `buildSystemPrompt`'s output re-writes the whole ~20K-token prefix at the cache-write premium on every change. The 1h TTL (2× write vs 1.25× for the default 5m, same 0.1× reads) fits this app's usage: gaps between user messages routinely exceed 5 minutes during a trading session.

If a conversation is already over the token cap when this lands, it self-heals on the next message sent into it — trimming happens before the API call, not after, so the oversized history never needs to be sent.

## Session Storage

`api/_lib/sessions.ts` picks a backend at runtime based on env vars:

- **Redis** (preferred for production): set when `REDIS_URL` is present. Uses the `redis` npm package over TCP, with the connection cached across warm Lambda invocations so cold starts pay the connect cost once. Stores sessions as JSON-encoded values in the hash `bot-trader:sessions`.
- **Local JSON file** (fallback): `/tmp/bot-trader-sessions.json`, written atomically (write to `*.tmp`, rename). Survives in-process across requests for `vercel dev`. Lost on Vercel cold starts and not shared between Lambda instances — fine for local dev only.

### Setting up Redis on Vercel
1. In your Vercel dashboard → **Storage** → Create new database → pick **Redis** (Vercel marketplace)
2. Connect it to the `agent_chat_ui` project — Vercel auto-injects `REDIS_URL` on deploys
3. To use locally: `npx vercel env pull .env.local` to pull the new var
4. Restart `vercel dev` — `sessions.ts` detects `REDIS_URL` on init and switches over
5. If your Redis URL uses `rediss://` (TLS), it's auto-detected and TLS is enabled

### Failure handling
- **Atomic file writes** prevent partial-write corruption (the cause of the old "conversation not found" bug)
- If a parse failure is ever detected, the corrupt file is renamed to `*.corrupt.<timestamp>` so we can inspect it instead of silently overwriting
- Redis errors are logged but don't crash the function — a single failed save means the next message starts fresh, but doesn't take the rest of the app down

## Environment Variables
- `ANTHROPIC_API_KEY` — Claude API key
- `GITHUB_MCP_URL` — GitHub MCP server endpoint (`https://api.githubcopilot.com/mcp`). If unset, chat runs without GitHub tools.
- `GITHUB_TOKEN` — GitHub PAT for MCP auth (requires `repo`, `read:user`, `read:org` scopes)
- `CLAUDE_MODEL` — Model ID (default: `claude-sonnet-4-6`)
- `AGENT_CHAT_API_KEY` — Frontend auth key
- `GITHUB_REPO_URL` — Target repo URL (where Claude writes persona/context updates)
- `GITHUB_REPO_REF` — Target branch (default: `main`)
- `ALPACA_API_KEY`, `ALPACA_SECRET_KEY` — Alpaca paper account credentials (omit to disable trading tools)
- `ALPACA_BASE_URL` — Must be `https://paper-api.alpaca.markets` (anything else is rejected)
- `REDIS_URL` — Redis connection string for durable session storage (auto-injected when a Redis store is connected to the Vercel project; supports both `redis://` and `rediss://` for TLS; if absent, sessions fall back to `/tmp` file)
- `OANDA_API_KEY`, `OANDA_ACCOUNT_ID` — the **live** OANDA account. Always used for market data (price/candles, hardcoded to the live host); used for trading/tracking tools only when `OANDA_TRADING_ENV=live`. Omit to disable all OANDA tools; forex-trader only.
- `OANDA_PAPER_API_KEY`, `OANDA_PAPER_ACCOUNT_ID` — the **paper/practice** OANDA account, used for order placement and position tracking by default (`OANDA_TRADING_ENV=practice`).
- `OANDA_TRADING_ENV` — `practice` (default) or `live`; selects which OANDA account `oanda_place_order`/`oanda_cancel_order`/`oanda_close_trade` and the account-state tools (`oanda_get_account_summary`/`open_trades`/`trade_history`) target. Defaults to practice so the forex agent never touches the real account unless this is explicitly set to `live` — mirrors the Alpaca paper-only guard.
- `TRADINGVIEW_WEBHOOK_SECRET` — Shared secret expected in the JSON body of TradingView alert webhooks (`/api/webhooks/tradingview`). If unset, the endpoint accepts any payload — set it once you have a webhook configured.
- `RESEND_API_KEY`, `ALERT_EMAIL_TO` — enable signal-notification emails from the scheduled scan (`notify.ts`); both required, otherwise sends are recorded as `{sent: false}` on the signal. `ALERT_EMAIL_FROM` optional (defaults to Resend's onboarding sender; set a verified domain sender for production).
- `CRON_SECRET` — bearer token Vercel sends on cron invocations of `/api/cron/scan`; the endpoint also accepts `AGENT_CHAT_API_KEY` for manual triggers.

## Commands
- `cd agent_chat_ui && npm run dev` — Vite dev server (frontend only, API routes won't work)
- `cd agent_chat_ui && npx vercel dev` — Full dev server (frontend + API routes) ⭐ use this for testing
- `cd agent_chat_ui && npm run build` — Production build (`tsc -b && vite build`). As of 2026-07-16, `tsc -b` typechecks `api/` too (`tsconfig.api.json`, referenced from the root `tsconfig.json` alongside `tsconfig.app.json`/`tsconfig.node.json`) — previously only `src/` and `vite.config.ts` were covered, so real type errors in serverless functions (found via Vercel's own build-time check, never ours) shipped silently. `tsc -b && vite build` short-circuits on a `tsc` failure, so a broken `api/` file now fails the build before Vite even runs.
- `cd agent_chat_ui && npm run lint` — ESLint
- `cd agent_chat_ui && npm test` — Vitest, covering `api/_lib/**/*.test.ts` (backend logic only — trade math, recommendation store, etc.)

## Conventions
- **Persona + context are the source of truth** for agent behavior — both are injected into the system prompt on every request
- **Zero-trust verification — forex-trader only** (`zeroTrustSection` in `buildSystemPrompt`, added 2026-07-16): every number/claim the agent states must trace to a tool result fetched in the same turn or to server state; past trades are recalled only from the stores ("no record" is the honest answer otherwise); completed actions ("alert set", "logged") may only be affirmed when the tool result confirms success; missing data downgrades conclusions to unverified instead of being bridged from memory. Written after the 2026-07-15 session, where every costly failure was an unverified assertion in a confident voice.
- **The options-trader prompt is frozen** (user directive 2026-07-16: the options bot performs well — do not touch its logic or prompt). Prompt-level improvements land on forex-trader only; `buildSystemPrompt` must keep the options-trader output byte-identical unless the user explicitly asks otherwise.
- **Claude self-evolves its own files** via GitHub MCP (updates `learned_context` in JSON, creates/updates `.md` files in `context/`)
- **No database** — the repo is the persistence layer for agent knowledge, conversations are ephemeral (in-memory)
- **SSE streaming for all chat responses**, no polling
- **Bearer token auth** on all API endpoints (using `AGENT_CHAT_API_KEY`)
- **Stop = client aborts the SSE stream** — there is no `/api/stop` endpoint anymore
