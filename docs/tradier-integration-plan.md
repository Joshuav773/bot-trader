# Tradier Integration Plan

**Status:** proposed — not yet implemented
**Owner:** Joshua
**Scope:** Add Tradier as a second stock+options broker for the `options-trader` agent, mirroring the existing Alpaca integration pattern.

---

## 1. Why Tradier / what it buys us

Tradier is a US brokerage with a clean REST API covering **both equities and options** (like our Alpaca wiring), plus two capabilities Alpaca lacks in our current setup:

- **Native option brackets** — Tradier's `otoco` order class supports one-triggers-OCO on *options*, so a stop-loss + take-profit can be attached at the broker instead of "managed in software" (the compromise called out in `alpaca.ts` and `EXECUTION_PROTOCOL.md`).
- **Native multileg orders** on a single order class (`multileg`) with explicit `buy_to_open` / `sell_to_close` position intents.

It has a proper **sandbox** (paper) environment, which lets us keep the same paper-only safety posture we have with Alpaca.

This plan treats Tradier as a **drop-in sibling** of `alpaca.ts`, reusing the same per-agent gating, confirm-then-execute flow, tiered risk caps, and journal reconciliation. It does **not** replace Alpaca; both can be enabled and the agent picks per trade (or we gate one off via env).

---

## 2. Key API facts (differences from Alpaca to watch)

| Concern | Alpaca (current) | Tradier (new) |
|---|---|---|
| Base URL (paper) | `https://paper-api.alpaca.markets` | `https://sandbox.tradier.com` |
| Base URL (live) | n/a (blocked) | `https://api.tradier.com` |
| Auth | `APCA-API-KEY-ID` + `APCA-API-SECRET-KEY` headers | `Authorization: Bearer <token>` + `Accept: application/json` |
| Account addressing | key implies account | `account_id` in the **path**: `/v1/accounts/{id}/...` |
| Order body encoding | JSON | **`application/x-www-form-urlencoded`** (not JSON) |
| Option bracket/stop | not supported (software-managed) | supported via `otoco` order class |
| Multileg | `mleg` order class, JSON `legs` array | `multileg` class, **indexed form fields** `option_symbol[0]`, `side[0]`, `quantity[0]`… |
| Option side vocab | `buy`/`sell` (intent inferred) | explicit `buy_to_open` / `sell_to_open` / `buy_to_close` / `sell_to_close` |
| Market data auth | separate `data.alpaca.markets` host | same host, `/v1/markets/...` endpoints |

**Endpoints we need**

- Account state: `GET /v1/accounts/{id}/balances`, `.../positions`, `.../orders`, `.../history`, `.../gainloss`
- Market data: `GET /v1/markets/quotes?symbols=`, `.../history` (OHLC bars), `.../options/chains?symbol=&expiration=`, `.../options/expirations`, `.../options/strikes`
- Trading: `POST /v1/accounts/{id}/orders` (form-encoded), `DELETE /v1/accounts/{id}/orders/{orderId}` (cancel)

**Sandbox caveats to document for the agent:** sandbox market data is delayed and the option chain coverage is thinner than production. Keep the same "flag missing data, don't guess" instruction we use elsewhere.

---

## 3. Files to add / change

### 3.1 New: `agent_chat_ui/api/_lib/tradier.ts`

Model it directly on `alpaca.ts`. Structure:

1. **Config + safety guard** (copy the shape of `tradingBase()` in `alpaca.ts:54-65`):
   ```ts
   const SANDBOX_BASE = 'https://sandbox.tradier.com'
   const LIVE_BASE = 'https://api.tradier.com'
   function tradingBase(): string {
     const url = process.env.TRADIER_BASE_URL || SANDBOX_BASE
     if (!url.includes('sandbox.tradier.com')) {
       throw new Error(`Refusing non-sandbox Tradier endpoint: ${url}. Set TRADIER_BASE_URL=${SANDBOX_BASE} until live is explicitly enabled.`)
     }
     return url
   }
   ```
   This preserves the exact paper-only default posture as Alpaca (safe unless a live flag is deliberately added later).

2. **Auth + fetch helper** — Bearer token, `Accept: application/json`. Two body encoders:
   - GET/DELETE: query string.
   - POST orders: `new URLSearchParams(...)` with `Content-Type: application/x-www-form-urlencoded`. **This is the biggest deviation from `alpacaFetch` — do not `JSON.stringify` order bodies.**

3. **Reuse the risk engine.** The tiered `RISK_TIERS` / `tierForEquity()` logic and the `structuralMaxLoss()` / `parseOcc()` / OCC regex in `alpaca.ts:19-47,438-494` are broker-agnostic. **Extract them into a shared `agent_chat_ui/api/_lib/risk.ts`** and import from both `alpaca.ts` and `tradier.ts`, rather than copy-pasting. (Small refactor of Alpaca, but keeps one source of truth for risk math — otherwise the two brokers will drift.)

4. **Tool schemas** (`TRADIER_TOOLS: Anthropic.Tool[]`), named `tradier_*`, mirroring the Alpaca surface:
   - Read-only: `tradier_get_account`, `tradier_get_positions`, `tradier_get_orders`, `tradier_get_quote`, `tradier_get_bars`, `tradier_get_option_chain`
   - Mutating: `tradier_place_order`, `tradier_place_option_strategy`, `tradier_cancel_order`, `tradier_close_position`
   - Keep the same required fields and the SL/TP-on-every-entry contract. For equities and single options, use `otoco` so the stop + target are attached at the broker (an improvement over the Alpaca option path — call this out in the tool description).

5. **`executeTradierTool(name, input)`** — same switch/prefix shape as `executeAlpacaTool` (`alpaca.ts:364-434`), returning `ToolResult`.

6. **Per-agent gating** — copy `getAlpacaTools` (`alpaca.ts:835-841`):
   ```ts
   const TRADIER_AGENTS = new Set(['options-trader'])
   export function getTradierTools(agentId: string): Anthropic.Tool[] | undefined {
     if (!TRADIER_AGENTS.has(agentId)) return undefined
     if (!process.env.TRADIER_ACCESS_TOKEN || !process.env.TRADIER_ACCOUNT_ID) return undefined
     return TRADIER_TOOLS
   }
   ```

### 3.2 Change: `agent_chat_ui/api/_lib/claude.ts`

Four small edits, mirroring the Alpaca hooks:

1. Import (`claude.ts:8`):
   ```ts
   import { getTradierTools, executeTradierTool } from './tradier.js'
   ```
2. Route in `executeNativeTool` (`claude.ts:423`):
   ```ts
   if (name.startsWith('tradier_')) return executeTradierTool(name, input)
   ```
3. Register in `runAgentLoop` (`claude.ts:553-572`): add `const tradierTools = getTradierTools(session.agentId)` and spread `...(tradierTools ?? [])` into `nativeTools`.
4. System prompt: add a `tradierSection` next to `alpacaSection` (`claude.ts:189-209`), gated on a `hasTradier` boolean, documenting the tool names, the confirm-then-execute HARD RULE, and that options **do** get broker brackets here (unlike Alpaca).

### 3.3 Change: `agents/options-trader/context/EXECUTION_PROTOCOL.md`

- Add a short "Broker selection" note: when to use Tradier vs Alpaca. Recommended default: **one broker enabled at a time** to avoid double-counting risk across accounts (the tiered cap and concurrency cap in the tool layer are per-broker; they don't see each other's positions). If both are on, document that concurrency limits are enforced independently and the agent must reason about combined exposure itself.
- Note that on Tradier, option stops/targets are real resting orders, so the "re-place the TP each session" ritual from the Alpaca option path is unnecessary.

### 3.4 New tests: `agent_chat_ui/api/_lib/__tests__/tradier.test.ts`

Follow the existing `oanda.test.ts` / test suite conventions (vitest, `agent_chat_ui/vitest.config.ts`). Cover:
- `tradingBase()` throws on a non-sandbox URL (the paper guard).
- Form-encoding: order body serializes to `x-www-form-urlencoded`, not JSON.
- SL/TP direction validation (long: SL < entry < TP; short inverted) — reuse the Alpaca cases.
- `structuralMaxLoss` rejects undefined-risk (naked short call) — should live in the shared `risk.ts` test if extracted.
- Multileg indexed-field construction (`option_symbol[0]`, `side[0]`, …).
- Gating: `getTradierTools` returns `undefined` for non-`options-trader` agents and when env vars are missing.

### 3.5 Change: `CLAUDE.md` + `.env` docs

Document the new env vars (below) in the "Environment Variables" and "Trade Execution" sections, matching how Alpaca/OANDA are described.

---

## 4. Environment variables

| Var | Meaning |
|---|---|
| `TRADIER_ACCESS_TOKEN` | Tradier API bearer token (sandbox token for paper). Omit to disable all Tradier tools. |
| `TRADIER_ACCOUNT_ID` | The account number used in `/v1/accounts/{id}/...` paths. |
| `TRADIER_BASE_URL` | Must be `https://sandbox.tradier.com` (anything else is rejected by the guard, mirroring `ALPACA_BASE_URL`). |
| `RISK_CAP_PCT_OVERRIDE` | *(already exists)* — shared risk override, applies to Tradier too once risk math is shared. |

For multiple tiers (basic/mid/advanced) like the Alpaca `ALPACA_BASIC_*` pattern (`alpaca.ts:75-101`), add `TRADIER_BASIC_*` / `TRADIER_MID_*` token+account pairs later — **defer to a v2**; v1 ships a single account to keep the surface small.

---

## 5. Suggested build order (PR-sized steps)

1. **Refactor first:** extract risk/OCC math into `risk.ts`, repoint `alpaca.ts`, keep Alpaca tests green. (No behavior change — safe, reviewable in isolation.)
2. **Add `tradier.ts`** with read-only tools only + gating. Wire into `claude.ts`. Verify against sandbox with real token (balances/quotes/chain). No order placement yet.
3. **Add order placement** (`tradier_place_order` with `otoco`, `tradier_place_option_strategy` with `multileg`, cancel, close) + the form-encoding helper + risk caps.
4. **System prompt + EXECUTION_PROTOCOL + CLAUDE.md** docs.
5. **Tests** (`tradier.test.ts`) and run `npm test` / `npm run build`.

Each step is independently mergeable; step 1 is the only one that touches existing code.

---

## 6. Risks / open questions for Joshua

- **Form-encoding + `otoco` legs** are the fiddly parts of Tradier's API — budget test time there. Validate the exact `otoco`/`multileg` field names against Tradier's current docs before coding (their param names for bracket legs have changed historically).
- **Sandbox data quality**: thin/delayed. Confirm the option-chain endpoint returns enough greeks/IV for the agent's analysis, or keep Alpaca's data tools as the analysis source while Tradier handles execution (the data/execution split we already do for OANDA — live data, practice execution).
- **Combined risk when both brokers are enabled**: the tiered cap is per-broker and can't see the other broker's positions. Decide the policy (recommend: one broker enabled at a time in v1) and document it.
- **Live trading**: intentionally out of scope. The `sandbox`-only guard must ship in the first PR so there's no accidental live path.
