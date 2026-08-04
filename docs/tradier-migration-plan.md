# Migration Plan: Alpaca → Tradier (options-trader broker swap)

> ## ⚠️ SUPERSEDED 2026-08-03 — this plan was NOT the outcome
>
> This document describes **replacing** Alpaca with a Tradier *sandbox*. That is not what shipped.
> The decision changed to a **dual-broker** design:
>
> - **Alpaca stays** as the PAPER broker (all three accounts, workflow unchanged). `alpaca.ts` was
>   restored, not deleted. Every `ALPACA_*` env var is load-bearing again.
> - **Tradier is the LIVE real-money broker**, selected by `TRADIER_TRADING_ENV`, with sandbox kept
>   as a rehearsal mode.
> - Live orders require a **per-trade confirmation code the user types**, enforced in the tool
>   layer (`live-confirm.ts`) — because the options-trader persona actively instructs
>   no-confirmation execution and a prompt rule cannot override a persona rule.
>
> Sections below that say "delete alpaca.ts", "sandbox only / no live code path", "`TRADIER_BASE_URL`
> must be the sandbox endpoint", or that treat `ALPACA_*` as dead are **wrong as of this date**.
> `TRADIER_BASE_URL` no longer exists at all. The §4 Tradier API cheat sheet and the OTOCO field
> reference remain accurate and useful.
>
> Current instructions: [`tradier-setup-checklist.md`](tradier-setup-checklist.md).
> Architecture of record: `CLAUDE.md` → "Trade Execution — Two Brokers".

**Status:** superseded (kept for the API reference and the rationale) • **Scope:** options-trader
agent only. The forex-trader/OANDA side is untouched.

## 1. Objective

Replace Alpaca with Tradier as the options-trader's broker. The driving reason: **Alpaca
cannot attach a stop loss (or any bracket/OCO exit) to options orders** — our `alpaca.ts`
works around this by "tracking exits in conversation," which means option positions have
no broker-side protection. Tradier's **OTOCO** order class (one-triggers-OCO) natively
supports entry + take-profit + stop-loss as a single atomic ticket on **both stocks and
options**, uses a plain REST + Bearer-token API (same integration shape as our
`oanda.ts`), and has a free sandbox paper-trading environment.

## 2. Non-negotiables (port these behaviors exactly)

These exist in `agent_chat_ui/api/_lib/alpaca.ts` today. Read that file first — it is the
behavioral spec. Port, don't reinvent:

1. **Paper-only guard at module init** — throw unless the base URL is the sandbox host
   (`https://sandbox.tradier.com`). Same pattern as the current `ALPACA_BASE_URL` guard.
   No live-trading flag in this migration.
2. **Every entry requires `stop_loss_price` + `take_profit_price`** — reject otherwise.
3. **Direction-aware SL/TP geometry validation** — long: SL < entry < TP; short: TP < entry < SL.
4. **Tiered dollar-risk cap against live equity** (`RISK_TIERS`: 25% ≤$1k, 15% ≤$5k,
   8% ≤$25k, 3% ≤$100k, 2% above; `RISK_CAP_PCT_OVERRIDE` env override) — refetch equity
   at order time from Tradier balances (`total_equity`).
5. **Concurrent-position cap per tier** (3 ≤$5k, 2 ≤$100k, 1 above) — count open positions
   + pending parent orders.
6. **Three-account model** (`advanced` / `mid` / `basic` with the same labels) — resolved
   from per-account env credentials; a missing account's creds throw a clear error at call
   time (don't gate the whole toolset on all three existing).
7. **User-confirmation flow** — the system prompt HARD RULE (propose ticket → wait for
   explicit yes → only then place) stays verbatim; only tool names change.
8. **Options multiplier ×100** in risk math; same OCC symbol regex
   (`/^[A-Z]+\d{6}[CP]\d{8}$/`) — Tradier uses standard OCC symbols too.

## 3. User prerequisites (manual — ask the user before the runtime smoke test)

1. Create a Tradier developer/brokerage account and generate a **Sandbox access token**
   (dashboard → API Access). Sandbox docs: https://docs.tradier.com/docs/getting-started
2. Note the sandbox **account ID** (also visible via `GET /v1/user/profile`).
3. Add to `agent_chat_ui/.env.local`:
   ```
   TRADIER_API_KEY=<sandbox token>          # advanced account
   TRADIER_ACCOUNT_ID=<sandbox account id>
   TRADIER_MID_API_KEY=...                  # optional; omit if only one sandbox account
   TRADIER_MID_ACCOUNT_ID=...
   TRADIER_BASIC_API_KEY=...                # optional
   TRADIER_BASIC_ACCOUNT_ID=...
   TRADIER_BASE_URL=https://sandbox.tradier.com
   ```
   One sandbox account is enough to start; mid/basic can be added later. Leave the old
   `ALPACA_*` vars in place (harmless; simplifies rollback).

**Sandbox limitations to set expectations on:**
- One Tradier registration = **one** sandbox account. Replicating the three-tier setup
  needs three registrations (separate emails) — or start single-account (`advanced`) and
  add the others later. The code must not require all three.
- Sandbox paper equity is a fixed starting balance — it will NOT match the old Alpaca
  balances (~$104k/~$20k/~$2.5k). The risk tiers self-adjust (they read live equity), but
  the hardcoded `ACCOUNT_LABELS` strings describe balances — after the first balances
  fetch, update those label strings to match reality so they don't lie to the model.

## 4. Tradier API cheat sheet (verified July 2026)

- **Hosts:** sandbox `https://sandbox.tradier.com`, live `https://api.tradier.com` (never used here).
- **Auth:** `Authorization: Bearer <token>`, `Accept: application/json`.
- **⚠️ POST bodies are `application/x-www-form-urlencoded`, NOT JSON.** Responses are JSON.
  This is the #1 integration gotcha coming from Alpaca.
- **Rate limits:** ~60–120 req/min depending on endpoint class — fine for our loop; no
  special handling needed beyond surfacing 429 text in the tool error.

| Need | Endpoint |
|---|---|
| Account equity/balances | `GET /v1/accounts/{account_id}/balances` → `balances.total_equity` |
| Positions | `GET /v1/accounts/{account_id}/positions` |
| Orders (list/detail) | `GET /v1/accounts/{account_id}/orders`, `GET .../orders/{id}` — filter by `status` client-side |
| Place order | `POST /v1/accounts/{account_id}/orders` |
| Cancel order | `DELETE /v1/accounts/{account_id}/orders/{id}` |
| Quote | `GET /v1/markets/quotes?symbols=SPY` (works for OCC option symbols too) |
| Option expirations | `GET /v1/markets/options/expirations?symbol=SPY&includeAllRoots=true` |
| Option chain (per expiration!) | `GET /v1/markets/options/chains?symbol=SPY&expiration=YYYY-MM-DD&greeks=true` |
| Intraday bars | `GET /v1/markets/timesales?symbol=SPY&interval=1min|5min|15min&start=&end=` |
| Daily+ bars | `GET /v1/markets/history?symbol=SPY&interval=daily|weekly|monthly&start=&end=` |
| Market clock | `GET /v1/markets/clock` |

Date formats: `history` takes `start`/`end` as `YYYY-MM-DD`; `timesales` takes
`YYYY-MM-DD HH:MM` (US/Eastern).

**Response-shape quirks (handle these or the executor WILL mis-parse):**
- **Single-vs-array:** list endpoints return an object instead of an array when there is
  exactly one item (`positions.position`, `orders.order`, `quotes.quote`, chain
  `options.option`, `expirations.date`). Write one `asArray(x)` helper and use it on
  every list read.
- **Empty lists are the string `"null"`** (e.g. `{"positions":"null"}`) — not `[]`, not
  JSON null. Treat any non-object value as empty.
- **Order failures can be HTTP 200** with an errors envelope:
  `{"errors":{"error":"..."}}` (string or array). Check for `errors` on every POST/DELETE
  response and return it as `is_error: true`.

**OTOCO placement** (docs: https://documentation.tradier.com/brokerage-api/trading/place-otoco-order):
form fields are **indexed per leg** — leg 0 = entry, legs 1–2 = the OCO exit pair.

Equity example (long entry + TP + SL) — note **`duration[i]` is indexed per leg**, like
every other field:
```
class=otoco
&symbol[0]=SPY&side[0]=buy&quantity[0]=10&type[0]=limit&price[0]=450.00&duration[0]=gtc
&symbol[1]=SPY&side[1]=sell&quantity[1]=10&type[1]=limit&price[1]=460.00&duration[1]=gtc
&symbol[2]=SPY&side[2]=sell&quantity[2]=10&type[2]=stop&stop[2]=445.00&duration[2]=gtc
```
Option example (the whole point of this migration):
```
class=otoco
&option_symbol[0]=SPY260918C00450000&side[0]=buy_to_open&quantity[0]=2&type[0]=limit&price[0]=3.50&duration[0]=gtc
&option_symbol[1]=SPY260918C00450000&side[1]=sell_to_close&quantity[1]=2&type[1]=limit&price[1]=5.00&duration[1]=gtc
&option_symbol[2]=SPY260918C00450000&side[2]=sell_to_close&quantity[2]=2&type[2]=stop&stop[2]=2.50&duration[2]=gtc
```
Constraints (API-enforced): only leg 0 may be `market`; legs 1 and 2 must have **different
types** (limit vs stop — our TP/SL pair satisfies this); for all-options OTOCO, legs 1–2
must share the same `option_symbol`. Option sides: `buy_to_open`, `sell_to_close`,
`sell_to_open`, `buy_to_close`. Add `tag=<sanitized rationale>` (alphanumeric, `-`, `_`)
to carry the rationale the way `client_order_id` did on Alpaca.

**Bonus:** `preview=true` on the order POST validates without placing — use it as a
pre-flight inside `tradier_place_order` and surface preview errors as tool errors.

**Sandbox quirks:** quotes are 15-min delayed; fills simulate only during regular market
hours (an order placed after hours sits `pending`/`open` — that is normal, not a bug).

## 5. Implementation steps

### 5.0 Branching & commits
As of this plan's writing, branch `fix/cap-conversation-history` holds unmerged work
(local commits, possibly not yet pushed / PR'd). **Land that first** (push, PR, merge),
then create `feat/tradier-migration` off updated `main`. Commit in two logical chunks:
(1) backend — new `tradier.ts`, `claude.ts` routing/system-prompt, `alpaca.ts` deletion;
(2) persona/context/docs updates. Never commit `.env*` files.

### 5.1 Create `agent_chat_ui/api/_lib/tradier.ts`
Mirror `alpaca.ts`'s structure exactly (config guard → risk tiers → auth per account →
fetch helper → tool schemas → executor → per-agent gating). Specifics:

- `tradingBase()`: throw at call if `TRADIER_BASE_URL` (default sandbox) doesn't include
  `sandbox.tradier.com`.
- `authHeaders(account)`: resolve `{token, accountId}` per account from env
  (`TRADIER_API_KEY`/`TRADIER_ACCOUNT_ID`, `TRADIER_MID_*`, `TRADIER_BASIC_*`).
- `tradierFetch()`: GETs with query params; POSTs form-encoded via `URLSearchParams`.
- Tool list (same descriptions/philosophy as Alpaca's, updated mechanics):

| Old (delete) | New | Notes |
|---|---|---|
| `alpaca_get_account` | `tradier_get_account` | balances endpoint |
| `alpaca_get_positions` | `tradier_get_positions` | |
| `alpaca_get_orders` | `tradier_get_orders` | `status` param filtered client-side |
| `alpaca_get_quote` | `tradier_get_quote` | works for stock + OCC option symbols |
| `alpaca_get_bars` | `tradier_get_bars` | timeframe map: `1min/5min/15min` → timesales; `daily/weekly/monthly` → history. Schema enum: those six values. Default `start`: ~5 trading days back for intraday, 100 bars back for daily. |
| `alpaca_get_option_chain` | `tradier_get_option_chain` | chains require an expiration: if the input omits it, fetch expirations first and default to the **nearest** one; always pass `greeks=true`; state the chosen expiration in the result. **Token-blowup guard:** a full SPY chain is 700+ contracts — filter to ±12 strikes around the underlying's last price (add an optional `strike_window` input) and emit one compact line per contract (occ symbol, strike, type, bid/ask, last, volume, OI, delta/theta/IV) instead of raw JSON. |
| — (new) | `tradier_get_expirations` | thin wrapper; lets the model pick expiries deliberately |
| `alpaca_place_order` | `tradier_place_order` | **Always OTOCO** for entries (stocks AND options — no more options carve-out). Run risk checks (section 2) first, then `preview=true`, then place. Keep the input schema: symbol (ticker or OCC), qty, side (buy/sell mapped to option sides when OCC), type, limit_price, stop_loss_price, take_profit_price, rationale, account. |
| `alpaca_cancel_order` | `tradier_cancel_order` | |
| `alpaca_close_position` | `tradier_close_position` | No native endpoint: look up the position, then place a market order in the closing direction (`sell` / `buy_to_cover`; options `sell_to_close` / `buy_to_close`; negative qty = short). Optional partial `qty`. |

- Keep `ACCOUNT_LABELS` and result prefixing (`[Advanced (...)]`) so ledger conventions hold.
- One `asArray()` normalizer used on every list read (see Response-shape quirks, §4) plus
  the `"null"`-string empty check and the 200-with-`errors`-envelope check on every POST.
- `tag` values: strip to `[a-zA-Z0-9_-]`, cap at 255 chars.
- Concurrent-position counting is SIMPLER than Alpaca's: Tradier's orders list returns
  whole tickets with legs nested inside, so pending entries = open top-level orders — no
  `parent_order_id` filtering needed.
- Export `getTradierTools(agentId)` gated to `options-trader` + advanced creds present, and
  `executeTradierTool(name, input)`.

### 5.2 Edit `agent_chat_ui/api/_lib/claude.ts`
1. Import swap: `getAlpacaTools, executeAlpacaTool` → `getTradierTools, executeTradierTool`.
2. `executeNativeTool`: `alpaca_` prefix route → `tradier_` prefix route. (The
   `[server_time ...]` stamp wrapper already covers whatever this returns — don't touch it.)
3. `runAgentLoop`: `getAlpacaTools(...)` → `getTradierTools(...)` (variable renames included).
4. `buildSystemPrompt`: `hasAlpaca` → `hasTradier` (env check on `TRADIER_API_KEY` +
   `TRADIER_ACCOUNT_ID`); rewrite the `alpacaSection` text: new tool names, HARD RULE
   confirmation flow **unchanged**, and replace the "Alpaca can't bracket options — track
   exits in conversation" note with: every entry (stock or option) is a single OTOCO
   ticket with broker-side TP + SL attached; when either exit fills the other cancels.

### 5.3 Delete `agent_chat_ui/api/_lib/alpaca.ts`
Git history preserves it. Confirm nothing else imports it: `grep -rn "alpaca" agent_chat_ui --include="*.ts" -il`.

### 5.4 Update options-trader context files
`grep -rni "alpaca" agents/options-trader/ CLAUDE.md README.md` and fix every hit:
- **`agents/options-trader/options-trader-agent.json`** — the persona's `system_prompt`
  and `learned_context` mention Alpaca; this JSON is injected into every request, so a
  missed reference here means the model keeps trying to call `alpaca_*` tools.
- `EXECUTION_PROTOCOL.md`, `PROTOCOL.md`, `MULTI_ACCOUNT_PROTOCOL.md`: tool-name swaps
  (`alpaca_*` → `tradier_*`), remove any "options exits tracked in conversation" workaround
  language (now broker-side), keep every rule about confirmation/sizing/journaling intact.
  Do not restructure these files — surgical find/replace-level edits only.
- `CLAUDE.md`: update the "Trade Execution (Alpaca Paper)" section (rename to Tradier
  sandbox), Key Files, and Environment Variables list (add `TRADIER_*`, mark `ALPACA_*`
  as removed/legacy).
- Ledger files (`ACCOUNT_LEDGER*.md`): leave historical entries as-is (they are history);
  no edits needed.

### 5.5 Typecheck + build
```
cd agent_chat_ui
npx tsc --noEmit api/_lib/tradier.ts api/_lib/clock.ts api/time.ts --module nodenext --moduleResolution nodenext --target es2022 --strict --skipLibCheck
npx tsc --noEmit -p tsconfig.json
npm run build
```

## 6. Verification (runtime — needs user's sandbox token)

Direct API smoke (curl, before touching the agent):
```bash
B=https://sandbox.tradier.com; T=$TRADIER_API_KEY; A=$TRADIER_ACCOUNT_ID
curl -s "$B/v1/user/profile" -H "Authorization: Bearer $T" -H "Accept: application/json"
curl -s "$B/v1/accounts/$A/balances" -H "Authorization: Bearer $T" -H "Accept: application/json"
curl -s "$B/v1/markets/quotes?symbols=SPY" -H "Authorization: Bearer $T" -H "Accept: application/json"
# preview an equity OTOCO (validates without placing)
curl -s -X POST "$B/v1/accounts/$A/orders" -H "Authorization: Bearer $T" -H "Accept: application/json" \
  -d "class=otoco&preview=true&symbol[0]=SPY&side[0]=buy&quantity[0]=1&type[0]=limit&price[0]=400&duration[0]=gtc&symbol[1]=SPY&side[1]=sell&quantity[1]=1&type[1]=limit&price[1]=410&duration[1]=gtc&symbol[2]=SPY&side[2]=sell&quantity[2]=1&type[2]=stop&stop[2]=395&duration[2]=gtc"
```
If the OTOCO preview 400s on field syntax, check the indexed-parameter format against the
Place-OTOCO doc page linked in section 4 before changing code.

Agent-level (via `npx vercel dev`, options-trader selected):
1. "What's my account balance?" → `tradier_get_account` returns real sandbox equity.
2. "Quote SPY and show me the nearest-expiry call chain around the money" → chain tool
   auto-picks nearest expiration and says which one it chose, greeks present.
3. Propose + approve a 1-contract option trade with stop and target → verify in the
   Tradier sandbox dashboard that ONE OTOCO ticket exists with all three legs (this is
   the acceptance criterion for the whole migration).
4. Cancel it via "cancel that order" → verify all legs gone.
5. Confirm every tool result begins with the `[server_time ...]` stamp.

## 7. Production deployment (don't skip — local env vars do NOT deploy)

`.env.local` only feeds `vercel dev`. The deployed app on Vercel needs the same vars set
in the project's environment (dashboard → Settings → Environment Variables, or
`npx vercel env add TRADIER_API_KEY` etc. from `agent_chat_ui/`): `TRADIER_API_KEY`,
`TRADIER_ACCOUNT_ID`, optional `TRADIER_MID_*`/`TRADIER_BASIC_*`, and `TRADIER_BASE_URL`
(sandbox). Then redeploy. Without this step the deployed options-trader silently loses
all trading tools (the gating in `getTradierTools` sees no creds) while local dev works —
a confusing failure mode. Old `ALPACA_*` vars on Vercel can stay until rollback risk has
passed, then be removed.

## 8. Rollback

`git revert` the migration commit(s). `ALPACA_*` env vars were left in place (locally and
on Vercel), so the old build works immediately. No data migration exists in either
direction (paper accounts).

## 9. Out of scope (do not do)

- Live trading enablement (sandbox only; no live-URL code path at all).
- Forex-trader / OANDA — zero changes.
- Multi-leg options strategies (Tradier `class=multileg` exists — future work).
- Streaming/websocket market data (not available in sandbox anyway).
- Frontend changes (none needed; tools are backend-only).
