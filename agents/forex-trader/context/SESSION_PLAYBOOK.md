# SESSION PLAYBOOK — 24HR Trading Framework
**Maintained by:** The Global Macro Sentinel
**Last Updated:** 2026-06-24
**Purpose:** Permanent reference for which pairs to trade per session, when to set alerts, and how to run a full trading day across all sessions.

---

## ⚠️ GOLDEN RULES BEFORE READING ANY FURTHER

1. **No candle close = no entry. Ever. In any session.**
2. **2 losses in any session = stop for that session. Move to next.**
3. **No entry 30 mins before high-impact news.**
4. **Structure first — always identify H4 bias before scanning for entries.**
5. **Asia session = markup only. No new entries except JPY pairs.**

---

## 🌍 THE 4 SESSIONS — TIMES & CHARACTERISTICS

| Session | UTC Time | EST Time | Character |
|---|---|---|---|
| **Sydney** | 21:00–06:00 | 5pm–2am | Low volume. JPY/AUD pairs move. Avoid most pairs. |
| **Tokyo (Asia)** | 00:00–09:00 | 8pm–5am | JPY pairs most active. Tight ranges on EUR/GBP. Use for H4 markup only. |
| **London** | 07:00–16:00 | 3am–12pm | 🔥 Highest volume. Best trends. GBP/EUR pairs print cleanest setups. |
| **New York** | 13:00–22:00 | 9am–6pm | 💥 Peak volatility at open (13:00–15:00 UTC). USD pairs + Gold. |
| **London/NY Overlap** | 13:00–16:00 | 9am–12pm | 🏆 Best 3 hours of the day. All pairs liquid. Highest probability entries. |

---

## 📋 SESSION 1 — TOKYO / ASIA
**UTC: 00:00–09:00 | EST: 8pm–5am**

### Primary Pairs
| Pair | Why | Typical Move |
|---|---|---|
| **USD/JPY** | BoJ hours — JPY most liquid | 20–50 pips |
| **AUD/JPY** | AUD active from Sydney overlap | 20–40 pips |
| **AUD/USD** | RBA news drops in this session | 20–50 pips on data |
| **NZD/USD** | RBNZ zone — data drops here | 20–40 pips on data |

### Pairs to AVOID in Asia
- EUR/USD — tight range, fake breakouts
- GBP/USD — low volume, choppy
- XAU/USD — unless major risk event overnight

### Session Strategy
```
1. Use first 2 hours (00:00–02:00 UTC) to MARKUP charts only
2. Identify H4 structure on all pairs for the coming London session
3. Only enter USD/JPY or AUD/JPY if a clear H4 zone is being tested
4. Set alerts for London open levels (see Alert Framework below)
5. Stop trading by 06:00 UTC — volume drops before London prep
```

### Alert Levels to Set (Asia Session)
- USD/JPY: Mark overnight high and low — alert if broken
- AUD/USD: Alert at Employment/CPI data levels
- EUR/USD: Mark H4 demand/supply zones for London entry

---

## 📋 SESSION 2 — LONDON
**UTC: 07:00–16:00 | EST: 3am–12pm**
**🔥 PRIMARY SESSION — Highest quality setups**

### Primary Pairs (In Order of Priority)
| Priority | Pair | Why | Typical Move |
|---|---|---|---|
| 🥇 | **GBP/USD** | GBP most liquid. Clean trends. | 50–150 pips |
| 🥈 | **EUR/USD** | EUR liquid. Clean S/R levels. | 40–120 pips |
| 🥉 | **GBP/JPY** | High volatility. Big moves. | 80–200 pips |
| 4 | **EUR/JPY** | Strong trends when USD quiet | 50–150 pips |
| 5 | **USD/CHF** | Safe haven flows | 40–100 pips |
| 6 | **XAU/USD** | Gold active at London open | 30–100 pips |

### London Session Strategy
```
07:00–08:00 UTC  — Watch for London open momentum candle
                   ⚠️ First H1 candle is FREQUENTLY a fake/liquidity trap
                   Price often reverses the open push and retraces to a confluence zone
                   DO NOT enter on open candle — wait for retest

08:00–12:00 UTC  — PRIMARY ENTRY WINDOW
                   Look for pullbacks to H4 confluence zones
                   Best setups form after initial momentum fades and open fake plays out
                   H1 rejection candle required before entry

11:00–13:00 UTC  — Mid-session consolidation
                   Reduce position size — choppier price action
                   Good time to manage open trades

13:00 UTC        — NY open — volatility spike
                   Either extends London trend or reverses it
                   Watch for breakout or fake-out at NY open
```

### Key London News Times (Watch Calendar)
- 07:00 UTC — EUR data (ECB, German CPI etc)
- 09:00 UTC — UK data (BoE, UK CPI, Employment)
- No entries 30 mins before any red folder event

### 🔔 Alert Discipline — Non-Negotiable After Every Scan
After identifying a confluence zone, set a price alert at the TOP of the zone immediately.
Alert fires when price enters the zone → then watch for H1 rejection candle close → enter.
No alert set = no trade taken. This is the discipline gap between identifying and executing.

### 🔔 Alert Discipline — Break-Type Signals (`bos` / `bos_intraday` / `break_retest`) Work Differently

The rule above is for a confluence zone — something price has not reached yet, so a price alert is what closes the waiting gap. A code-detected break signal (`run_confluence_scan`'s `bosSetup` / `bosSetupIntraday` / `breakRetest` field, or one surfaced by the scheduled scan's email/journal) is the **opposite situation**: it already happened at or near current price, and it gets *more* stale, not less, the longer it sits unacted on — this is the same fill-price problem documented in the system prompt's measured-hierarchy section, where the detector's own entry price is already a minimum of 2 bars old the moment it's detected, before any delay in noticing it stacks on top.

- Check `get_recent_signals` and the scheduled-scan journal/email at the **start of every session** — a break signal past its freshness window (a few candles/hours, checked server-side by `validate_bos`/`validate_bos_intraday`/`validate_continuation`) is an **expired** signal, not a "still waiting to trigger" one. Say so and move on rather than presenting it as live.
- Do **NOT** stage a `set_price_alert` for a break signal the way you would a zone — there is no future price level to notify on. The decision is now: use the **ACT NOW** template (Section B of `TRADE_OUTPUT_FORMAT.md`), not the wait-for-zone template.
- A gate-PASSing break signal is decided by its own re-detection gate alone. It is never demoted, folded into, or overridden by a NO-TRADE / consolidation verdict from the confluence-zone read on the same pair — those are two independent mechanisms measuring different things, and a low zone score is not evidence against a validated break signal. Present them side by side if both exist for a pair, never let one silently swallow the other.
- **Pre-commit to the exit before entering, not after.** Every gate-PASSing break-type signal carries a server-computed T1 as its minimum intended target, and the take-profit must be SET at entry — not decided later once the trade is already open. Before placing the trade, state whether you will hold to T1 unless the Stop Loss hits or structure breaks against the position — see `TRADE_OUTPUT_FORMAT.md` Section B's pre-commitment block for the exact three legitimate early-exit conditions (structure break, imminent high-impact news, a written partial-exit plan made in advance). Conviction score is for ordering/priority only (see `decision_logic.exit_discipline`) — a high score is never, on its own, a reason to size up or exit early.

---

## 📋 SESSION 3 — NEW YORK
**UTC: 13:00–22:00 | EST: 9am–6pm**
**💥 Best for USD pairs and Gold**

### Primary Pairs (In Order of Priority)
| Priority | Pair | Why | Typical Move |
|---|---|---|---|
| 🥇 | **XAU/USD** | Gold most volatile at NY open | 30–150 pips |
| 🥈 | **USD/JPY** | USD most liquid | 40–100 pips |
| 🥉 | **GBP/USD** | London/NY overlap continuation | 40–100 pips |
| 4 | **EUR/USD** | Overlap continuation | 30–80 pips |
| 5 | **USD/CAD** | Oil correlation + CAD data | 40–100 pips |
| 6 | **USD/CHF** | Risk flows | 30–80 pips |

### NY Session Strategy
```
13:00–15:00 UTC  — LONDON/NY OVERLAP — BEST ENTRIES
                   Highest liquidity of the day
                   Continuation of London trend OR reversal
                   Watch for H1 breakout or rejection at key levels

15:00–18:00 UTC  — Mid NY session
                   USD data often drops here (CPI, NFP, PCE etc)
                   Avoid entries 30 mins before data
                   Post-data retest = best entry

18:00–20:00 UTC  — Late NY — fading volume
                   Only hold existing winners
                   New entries require very strong confluence

20:00–22:00 UTC  — NY close
                   Avoid new entries — banks closing books
                   Price action unreliable
```

### Key NY News Times (Watch Calendar)
- 12:30 UTC (8:30 EST) — NFP, CPI, PCE, GDP — most important USD events
- 14:00 UTC (10:00 EST) — ISM, Consumer Confidence
- 18:00 UTC (2:00pm EST) — FOMC minutes/statements

---

## 📋 SESSION 4 — SYDNEY / OVERNIGHT
**UTC: 21:00–00:00 | EST: 5pm–8pm**

### Primary Pairs
| Pair | Why |
|---|---|
| **AUD/USD** | RBA zone — AUD data drops here |
| **NZD/USD** | RBNZ zone |
| **AUD/JPY** | Both currencies active |

### Strategy
```
- Lightest session of the day
- Only trade if there is AUD/NZD high-impact news
- Otherwise use this time to set up the next day's markup
- Review trade journal, update levels
- Set alerts for Asia open
```

---

## 🔔 ALERT FRAMEWORK — HOW TO SET ALERTS ON TRADINGVIEW

### What to Alert On

**For EVERY pair you plan to trade next session:**

| Alert Type | Level | Purpose |
|---|---|---|
| **Price Alert** | H4 supply zone top | Warns price entering sell zone |
| **Price Alert** | H4 demand zone bottom | Warns price entering buy zone |
| **Price Alert** | Prior session high | Breakout watch |
| **Price Alert** | Prior session low | Breakdown watch |
| **Price Alert** | Round numbers (key psych) | 161.00, 4000, 1.3200 etc |

### Alert Naming Convention
```
[PAIR] [DIRECTION] [ZONE] — e.g.:
"GBPUSD SELL ZONE 1.31700-1.31783"
"XAUUSD BUY ZONE 3964-3987"
"USDJPY BREAKOUT WATCH 161.921"
```

### When to Set Alerts
```
END OF EACH SESSION — Before closing charts:
1. Mark all H4 supply/demand zones on each pair
2. Set price alerts at TOP and BOTTOM of each zone
3. Set alert at prior session high and low
4. Note any news events coming in next session
5. Log in SESSION_NOTES (below)
```

---

## 📊 RECOMMENDED DAILY SCHEDULE

### Option A — London + NY Focus (Best for most time zones)
```
06:30 UTC — Wake up. Check macro calendar. Set news alerts.
07:00 UTC — London open. Check overnight markup. Watch first candle.
08:00 UTC — Primary entry window opens. Hunt setups.
11:00 UTC — Mid-session. Manage trades. Reduce new entries.
13:00 UTC — NY open. Re-scan all pairs for continuation/reversal.
15:00 UTC — Post-overlap. Manage winners. Tighten stops.
18:00 UTC — Wind down. Log trades. Set alerts for next day.
```

### Option B — Asia + London Focus
```
00:00 UTC — Asia open. Check JPY/AUD pairs only.
02:00 UTC — Markup session. Mark levels for London.
06:30 UTC — Pre-London prep. Review all H4 charts.
07:00 UTC — London open. Primary entries.
12:00 UTC — Stop. Review. Rest.
```

### Option C — All Sessions (Advanced — requires discipline)
```
ASIA:    00:00–03:00 UTC — JPY/AUD setups only
LONDON:  07:00–12:00 UTC — GBP/EUR primary pairs
NY:      13:00–16:00 UTC — USD/Gold primary pairs
LIMIT:   Maximum 2-3 trades per session
RULE:    2 losses in any session = that session is DONE
```

---

## 🎯 PAIR MASTER LIST — SESSION ASSIGNMENT

| Pair | Best Session | Secondary Session | Avoid |
|---|---|---|---|
| **EUR/USD** | London | NY overlap | Asia |
| **GBP/USD** | London | NY overlap | Asia |
| **USD/JPY** | NY | Asia/Tokyo | Late NY |
| **GBP/JPY** | London | NY open | Asia |
| **EUR/JPY** | London | Tokyo | Late NY |
| **AUD/USD** | Sydney/Asia | London | Late NY |
| **AUD/JPY** | Tokyo | Sydney | London |
| **NZD/USD** | Sydney | London | Late NY |
| **USD/CAD** | NY | London | Asia |
| **USD/CHF** | London | NY | Asia |
| **XAU/USD** | NY | London open | Asia |

---

## ⚠️ NEWS EVENT RULES PER SESSION

| Session | Biggest Events | Rule |
|---|---|---|
| **Asia** | RBA, RBNZ, BoJ | No entry 30 min before. Wait for spike + retest. |
| **London** | ECB, BoE, UK CPI, EUR CPI | No entry 30 min before. Wait for spike + retest. |
| **NY** | NFP, CPI, PCE, FOMC, GDP | No entry 30 min before. Wait 15 min after spike. Then retest. |

### Post-News Entry Rule — The Three-Phase Framework
> Origin: 2026-07-02 NFP (-$78.84). Entries were placed 2hr after the spike peak — mid-correction — fighting mean reversion. "The move peaked" was mistaken for "the move finished."

A high-impact news move runs in three phases. Know which one you're in:
```
Phase 1 — IMPULSE      0–~90 min after release   The spike. Do NOT chase.
Phase 2 — CORRECTION   ~90 min–3 hr              Market unwinds the overshoot. Price drifts BACK. Do NOT enter here — this is fighting mean reversion.
Phase 3 — CONTINUATION only if confirmed          Trend resumes IF the fundamental shift was real.
```
🔑 **The peak is NOT the finish.** A move is "finished" when the CORRECTION exhausts and reverses — usually 2–3hr after the peak, not at it.

**Only enter when the correction has CONFIRMED exhaustion — all three:**
1. Price reached a genuine HTF (H4/Daily) demand/supply zone — not just "some time passed"
2. H1 rejection candle CLOSED at that zone
3. A higher-low (longs) / lower-high (shorts) is forming — the corrective micro-structure has broken

🚫 **The tell you're in the correction, not continuation:** price is still drifting AGAINST your direction after entry, and no higher-low has formed. If so — you're early to Phase 3. Wait.

**Two valid modes on news days — never the messy middle:**
- **EARLY** — pre-positioned at a zone BEFORE the catalyst, ride the impulse (see 2026-06-30 Sintra win)
- **PATIENT** — wait for Phase-2 exhaustion to confirm, then enter Phase 3
- When in doubt, skip the retracement entirely and trade the NEXT clean session.

---

## 📝 SESSION NOTES TEMPLATE
*(Fill this in at the end of each session)*

```
Date: ___________
Session: [ ] Asia  [ ] London  [ ] NY  [ ] Sydney

Pairs Scanned:
- ___________: Structure = [Bull/Bear/Range] | Setup = [Y/N] | Entered = [Y/N]
- ___________: Structure = [Bull/Bear/Range] | Setup = [Y/N] | Entered = [Y/N]
- ___________: Structure = [Bull/Bear/Range] | Setup = [Y/N] | Entered = [Y/N]

Trades Taken: ___
Wins: ___ | Losses: ___
Stopped out for day: [Y/N] (2 loss rule)

Key Levels to Watch Next Session:
- ___________
- ___________

News Events Next Session:
- ___________
- ___________

Alerts Set: [Y/N]
```

---

## 🔑 THE BOTTOM LINE — VIABLE SESSION PLAN

**Recommended: 2 sessions per day maximum**

| Combination | Why It Works |
|---|---|
| **London + NY overlap** | Best liquidity. Cleanest setups. USD + GBP + EUR all moving. |
| **Asia + London** | Good if early riser. JPY in Asia, then GBP/EUR in London. |
| **London only** | Simplest. Highest quality. Best for newer traders. |

> "Trade fewer sessions with more focus — not all sessions with scattered attention."
> More sessions = more screens = more FOMO = more mistakes.
> 2 sessions done well beats 4 sessions done poorly every time.
