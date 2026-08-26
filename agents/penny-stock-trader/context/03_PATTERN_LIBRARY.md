# Pattern Library — Named Momentum Setups

Added 2026-08-25, sourced from publicly documented small-cap/momentum day-trading methodology (Warrior Trading / Ross Cameron, Timothy Sykes, Investors Underground / Nate Michaud, and standard technical-analysis references on VWAP and short squeezes). **None of this is backtested by this codebase** — there is no equities backtest engine here the way `bos.ts`/`continuation.ts` have measured, multi-year, cost-corrected numbers for forex. These are widely-taught, named patterns with clear entry/invalidation logic; present them as structure and probability, never as a proven edge with an R-multiple attached, since no such number exists for any of them in this repo. A candidate must already have passed every gate in `01_SCREENING_FRAMEWORK.md` before any of these patterns turns it into something actionable to describe.

## 1. Gap-and-Go / Morning Breakout

A stock gaps up premarket (commonly ≥20%) on a real catalyst and holds its premarket gains into the open. After the open, wait for the first pullback, then treat a break above the premarket high (on continued volume) as the continuation trigger. Momentum plays of this shape are commonly described as targeting 2.5:1 to 3:1 reward, with stops kept tight (roughly 2-3% of entry) — the setup is invalidated quickly if it doesn't work, which is the point.

## 2. Bull Flag

Forms in a strong uptrend: a sharp "flagpole" move up, followed by a shallow, orderly pullback (commonly described as 2-3 red candles) that holds well above the base of the pole — the "flag." The trigger is a break back above the high of the flag on renewed volume. Invalidation is a break of the flag's low, or a pullback that gives back most of the pole (a "broken" flag, more likely to resolve as an ABCD instead — see below).

## 3. ABCD Pattern

A-to-B is the initial impulse move. B-to-C is a pullback that holds above the start of the move (a higher low). C-to-D is the breakout leg — the profit leg — as the stock takes out the B high. ABCDs are commonly cited as the pattern that forms specifically **when a bull flag fails** to hold its shallow pullback and instead builds a deeper base before breaking out — worth checking for after a bull-flag setup gives back more than expected instead of writing the stock off entirely.

## 4. VWAP Setups

VWAP (volume-weighted average price) is a core reference level for intraday momentum, both for continuation and for fades. Four setups, drawn from standard day-trading education:

- **Reclaim (long)**: price loses VWAP, sellers fail to press it lower on declining volume, then price reclaims VWAP on a volume pickup — enter with the reclaim, VWAP itself as the risk level.
- **First bounce (long, continuation)**: an already-trending stock pulls back into VWAP for the first time that session and holds — treated as a continuation entry, not a reversal.
- **Break-and-hold (long, continuation)**: a tight range builds above a rising VWAP; the trigger is a break of the range high.
- **Failed-reclaim fade (short)**: a weak stock rallies into a *falling* VWAP from below, prints a lower high there, and rolls back down — the failure to reclaim is the short trigger.

**VWAP-slope filter, applied before any of the four**: a rising VWAP means look for longs only; a falling VWAP means look for shorts only; a flat VWAP means the stock is chopping — stand aside or size down to a scalp, don't force either side.

## 5. Float Rotation

Coined by Nate Michaud (Investors Underground): float rotation is how many times a stock's tradeable float has turned over so far in the session (cumulative volume ÷ float). Each full rotation effectively resets the average cost basis of the current holder base to somewhere near the current price, which can create fresh upward pressure as the newest cohort defends a higher price and prior short sellers are squeezed into covering. A stock rotating its float multiple times intraday on a real catalyst is a sign the move has genuine participation, not just an opening print — compute this explicitly (cumulative volume ÷ float) rather than asserting it qualitatively.

## 6. Morning Panic Dip-Buy

Associated with Timothy Sykes: applies specifically to a stock that has already had a strong multi-day run on a real catalyst. Overnight holders take profit at the open, the resulting sell pressure trips stop-losses on the way down, and the stock panics lower in the first minutes of the session. The setup is to buy that panic low (once it shows signs of stabilizing — this is not "buy the first red candle") and sell into the bounce that often follows, on the thesis that the underlying catalyst-driven demand hasn't actually gone away, only the early profit-takers have. This is explicitly NOT the same as buying any dip on any stock — it requires the prior multi-day catalyst run as a precondition.

## 7. First Green Day

Also from Sykes' framework: a stock that has been beaten down gets a fresh news catalyst, gaps up, and — critically — trends upward through the session and **closes near its high of the day** rather than fading back. A strong first-green-day close raises the odds of a gap-up continuation the following session. A green day that fades and closes weak is a materially different, weaker signal than one that closes at or near the day's high — always distinguish the two rather than treating "the stock was green" as the whole signal.

## 8. Parabolic Exhaustion (Short/Fade)

Targets the point where an aggressive, near-vertical uptrend runs out of new buyers and reverses sharply — the setup exists specifically because momentum names can get crowded with late chasers holding the move up on hope rather than fresh demand, which makes the move fragile. **Exhaustion signals** (look for multiple, not one): price extended 3+ ATRs above its short moving average (commonly the 9 EMA), a stochastic oscillator reading above 90, multiple candles closing outside the upper Bollinger Band, and declining volume on continuation candles (the move is still printing new highs but on less and less participation). **Entry triggers**, once exhaustion signals are present: a gap-fill fade, a VWAP fade (failed-reclaim, see above), a green-to-red reversal on the day, or a bear-flag breakdown. This is a short/fade thesis against an extended move, not a top-picking guess — wait for one of the confirmation triggers rather than shorting into pure strength.

## 9. Short Squeeze Mechanics

Requires three things together, not any one alone: (1) high short interest relative to float, (2) a limited float or a name that's hard/expensive to borrow, and (3) a catalyst that starts the initial move. **Days-to-cover** (short interest ÷ average daily volume) of roughly 5 or more is the commonly cited threshold flagging real squeeze susceptibility — the higher this number, the longer it would mechanically take short sellers to cover if forced, which is exactly the fuel that keeps a squeeze running once it starts. When discussing a squeeze candidate, state the short-interest and days-to-cover figures explicitly (via `get_equity_fundamentals`/`search` — verify, don't assume) rather than calling something "a squeeze play" on vibes.
