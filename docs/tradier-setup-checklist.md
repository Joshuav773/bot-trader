# Tradier Migration — Remaining Setup Steps

**Status:** code is done and committed on branch `feat/tradier-migration` (2 commits, typecheck + build
passing). What's left below requires a real Tradier account and Vercel dashboard access — things a
coding agent can't do on its own. No coding knowledge is needed to follow this; it's account setup,
copy/pasting env vars, and clicking through a couple of test trades in the chat UI.

Full technical background lives in [`tradier-migration-plan.md`](tradier-migration-plan.md) if anyone
wants the "why" behind a given step. This doc is just the remaining checklist.

---

## 1. Create a Tradier sandbox account

1. Go to Tradier's developer signup and create an account: https://tradier.com (Brokerage API / developer
   sandbox — no funding or real brokerage account required, this is a free paper-trading sandbox).
2. In the dashboard, go to **API Access** and generate a **Sandbox access token**.
3. Note the **sandbox account ID** — also visible via a `GET /v1/user/profile` call (see the curl test in
   step 3 below), or in the dashboard.

Getting-started docs: https://docs.tradier.com/docs/getting-started

> One Tradier registration = one sandbox account. To replicate all three trading tiers (advanced/mid/basic)
> you'd need three separate registrations (separate emails). **Start with just one** (`advanced`) — the app
> works fine with only that configured, and mid/basic can be added later the same way.

---

## 2. Add credentials locally

In `agent_chat_ui/.env.local`, add:

```
TRADIER_API_KEY=<sandbox token>
TRADIER_ACCOUNT_ID=<sandbox account id>
TRADIER_BASE_URL=https://sandbox.tradier.com
```

Leave the old `ALPACA_*` vars in place if they're already there — they're no longer read by the app, so
they're harmless and make rollback easier if needed.

*(Optional, later: `TRADIER_MID_API_KEY` / `TRADIER_MID_ACCOUNT_ID` and `TRADIER_BASIC_API_KEY` /
`TRADIER_BASIC_ACCOUNT_ID` for the other two tiers, once those registrations exist.)*

---

## 3. Sanity-check the credentials directly (before touching the app)

Run these from a terminal to confirm the token/account ID actually work:

```bash
B=https://sandbox.tradier.com
T=<sandbox token>
A=<sandbox account id>

curl -s "$B/v1/user/profile" -H "Authorization: Bearer $T" -H "Accept: application/json"
curl -s "$B/v1/accounts/$A/balances" -H "Authorization: Bearer $T" -H "Accept: application/json"
curl -s "$B/v1/markets/quotes?symbols=SPY" -H "Authorization: Bearer $T" -H "Accept: application/json"

# Preview an equity OTOCO order — validates the order shape without actually placing it
curl -s -X POST "$B/v1/accounts/$A/orders" -H "Authorization: Bearer $T" -H "Accept: application/json" \
  -d "class=otoco&preview=true&symbol[0]=SPY&side[0]=buy&quantity[0]=1&type[0]=limit&price[0]=400&duration[0]=gtc&symbol[1]=SPY&side[1]=sell&quantity[1]=1&type[1]=limit&price[1]=410&duration[1]=gtc&symbol[2]=SPY&side[2]=sell&quantity[2]=1&type[2]=stop&stop[2]=395&duration[2]=gtc"
```

All four should return JSON without an `errors` field. If the last one 400s on field syntax, flag it —
it means Tradier's OTOCO format changed since this was written and the code needs a look.

---

## 4. Test it in the app locally

```bash
git checkout feat/tradier-migration
cd agent_chat_ui
npm install        # if dependencies haven't been installed on this machine before
npx vercel dev
```

Open the chat UI, select the **Options Analyst** agent, and run through:

1. **"What's my account balance?"** → should return real sandbox equity (a Tradier tool call happens
   behind the scenes).
2. **"Quote SPY and show me the nearest-expiry call chain around the money"** → should auto-pick the
   nearest expiration, say which one it picked, and show strikes with Greeks.
3. Propose and approve a **1-contract option trade** with a stop and target → then check the Tradier
   sandbox dashboard and confirm **one OTOCO ticket exists with all three legs** (entry, take-profit,
   stop-loss). This is the actual acceptance test for the whole migration — it's the thing Alpaca
   couldn't do.
4. Say **"cancel that order"** → confirm all three legs disappear together.
5. Confirm every tool response in the chat starts with a `[server_time ...]` timestamp (unrelated to
   Tradier, just a general sanity check that nothing else broke).

If anything behaves unexpectedly, note exactly what was asked, what tool was called, and what came back —
that's what's needed to debug it.

---

## 5. Deploy to production

Local `.env.local` changes do **not** carry over to the deployed app — this step is easy to forget and the
failure mode is confusing (the deployed options-trader silently loses all trading tools while local dev
keeps working fine).

In the Vercel dashboard for the `agent_chat_ui` project → **Settings → Environment Variables**, add:
- `TRADIER_API_KEY`
- `TRADIER_ACCOUNT_ID`
- `TRADIER_BASE_URL` (`https://sandbox.tradier.com`)
- `TRADIER_MID_API_KEY` / `TRADIER_MID_ACCOUNT_ID`, `TRADIER_BASIC_API_KEY` / `TRADIER_BASIC_ACCOUNT_ID` —
  only if those tiers were set up in step 1

(Or via CLI from `agent_chat_ui/`: `npx vercel env add TRADIER_API_KEY`, etc.)

Then **redeploy**. Old `ALPACA_*` vars on Vercel can stay for now — remove them later once you're confident
you won't need to roll back.

---

## 6. Merge

Once steps 3–4 pass, the branch is ready to open as a PR into `main` and merge — ask Claude to do this, or
run `gh pr create` from the `feat/tradier-migration` branch.

---

## If something goes wrong (rollback)

`git revert` the two migration commits on `main` after merge (or just don't merge the branch). The old
`ALPACA_*` env vars are still in place both locally and on Vercel (per the notes above), so the previous
Alpaca-based build works immediately with no data migration needed — these are both paper/sandbox accounts,
nothing real is at stake.
