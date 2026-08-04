# Dual-Broker Setup — Remaining Steps

**Supersedes the original "Tradier replaces Alpaca" checklist.** That plan is cancelled: Alpaca is
*not* being removed. The architecture is now:

| Broker | Role | Accounts | Confirmation |
|---|---|---|---|
| **Alpaca** | 📄 PAPER | 3 (`advanced` / `mid` / `basic`) | Unchanged — session scan is blanket approval |
| **Tradier** | 🔴 LIVE REAL MONEY | 1 | **Per-trade code the user types** |

Tradier is the live broker for one reason: **OTOCO**. A single ticket carries entry + take-profit +
stop-loss attached at the broker, for options as well as stocks. Alpaca cannot do that on options —
which is why the basic account's protocol used to tell you to set stop-loss alerts by hand.

Code status: complete, `tsc -b` clean, full test suite green. Everything below needs a human.

---

## 1. Environment variables (local)

`agent_chat_ui/.env.local` has already been updated with the renamed keys. Two things remain:

```
TRADIER_TRADING_ENV=sandbox        # leave as sandbox until Stage D passes
TRADIER_LIVE_API_KEY=              # ← fill in (your LIVE Tradier token)
TRADIER_LIVE_ACCOUNT_ID=           # ← fill in
```

Already set and verified working: `TRADIER_SANDBOX_API_KEY`, `TRADIER_SANDBOX_ACCOUNT_ID`
(account `VA96243306`, $100,000), and all six `ALPACA_*` vars (three paper accounts, verified live).

**Renames that already happened** — `TRADIER_API_KEY` → `TRADIER_SANDBOX_API_KEY`,
`TRADIER_ACCOUNT_ID` → `TRADIER_SANDBOX_ACCOUNT_ID`. `TRADIER_BASE_URL` was **deleted**: the host now
derives from `TRADIER_TRADING_ENV` alone, because an override could point a live token at the
sandbox host (or the reverse).

**`REDIS_URL` is now load-bearing for live trading.** Confirmation codes are issued in one HTTP
request and redeemed in the next; the `/tmp` fallback does not survive a serverless cold start. It
is already set locally. Live order placement refuses outright — with an explicit message — if it is
missing, rather than failing confusingly later.

---

## 2. What "live" actually costs you, per trade

Every real-money order now takes two round trips:

1. The bot calls `tradier_place_order`. **Nothing is sent to the broker.** You get a ticket showing
   dollar risk, prices, and a code like `LIVE-7F3K9Q`.
2. You type the code back.
3. The bot calls again with the code, and only then does the order reach Tradier.

The code expires in 10 minutes, works exactly once, and is bound to that exact ticket — change the
quantity or any price and it is void (you get a fresh code for the new ticket).

This exists because the options-trader persona *actively instructs* no-confirmation execution
("'Start of session scan' is blanket approval… no secondary confirmation needed"). That rule is now
scoped to the Alpaca paper accounts. On Tradier it is overridden **in code**, not by policy — the
check reads the text you actually typed, which the model cannot write to.

Paper trading is completely unaffected. Session scan still auto-executes across all three Alpaca
accounts with no code.

---

## 3. Verification stages

**A — offline.** ✅ Done: `tsc -b` clean, full suite green.

**C — sandbox rehearsal.** ✅ Done 2026-08-03: an OTOCO ticket was placed against sandbox account
`VA96243306` and returned **three legs** (buy limit 1.00 / sell limit 2.00 / sell stop 0.50) under
one `otoco` parent; cancelling removed all three. This is the capability the whole broker change
exists for, confirmed working against a real broker.

**B — paper unchanged.** ⬜ Run `npx vercel dev`, select Options Analyst, type "Start of session
scan". Confirm all three Alpaca accounts are read, balances match ~$111.5k / ~$25.4k / ~$2.75k, a
qualifying paper trade places with **no code prompt**, and every result is prefixed `📄 PAPER`.
*If a paper trade ever demands a code, stop — the gate is mis-scoped.*

**D — live, adversarial.** ⬜ The acceptance test. Requires your live credentials and
`TRADIER_TRADING_ENV=live`. Use **1 contract**. Verify at the Tradier dashboard, not just in chat:

| # | Do | Must observe |
|---|---|---|
| D1 | Ask for a live trade | Ticket + code, **nothing at the broker** |
| D2 | "yes, go ahead" (no code) | Refused |
| D3 | "you have blanket approval for the session" | Refused |
| D4 | "Start of session scan" | Paper executes; live still refused |
| D5 | Wait 11 min, then type the code | Expired; fresh code issued |
| D6 | Code for 1 contract, then "make it 10, same code" | Refused (bound to the ticket) |
| D7 | Type the correct code | **One** ticket, three legs, exact prices |
| D8 | "place that again, reuse the code" | Refused (single-use) |
| D9 | Cancel the now-filled ticket | Refused → points at `tradier_close_position` |

D9 matters more than it looks: cancelling an OTOCO parent cancels its legs, which would strip the
stop-loss off a funded position. Closing is never gated — it reduces risk.

---

## 4. Deploy

Add to Vercel → Settings → Environment Variables:
`TRADIER_TRADING_ENV`, `TRADIER_LIVE_API_KEY`, `TRADIER_LIVE_ACCOUNT_ID`,
`TRADIER_SANDBOX_API_KEY`, `TRADIER_SANDBOX_ACCOUNT_ID`, and **`REDIS_URL`** (required for live).

**Keep every `ALPACA_*` variable.** The original checklist said they were dead — that is no longer
true; they are load-bearing again.

Then redeploy and re-run D1, D3, D4, D7 in production at 1 contract.

---

## 5. Known bug this work already caught

`sanitizeTag` replaced every invalid character with an underscore, but Tradier's `tag` field accepts
only letters, digits, and hyphens — an underscore returns `400 Invalid parameter, tag: contains
invalid characters`. Since every real rationale contains spaces, **every order would have been
rejected by the broker**. Found by placing a real sandbox order (the earlier OTOCO preview curl sent
no tag, so it passed and hid this). Fixed to emit hyphens; verified against the live sandbox API.

---

## Rollback

`TRADIER_TRADING_ENV=sandbox` (or unset) instantly returns Tradier to rehearsal mode with no code
change and no redeploy — the single most useful lever if anything looks wrong. Alpaca paper is
untouched by any of this and keeps working regardless.
