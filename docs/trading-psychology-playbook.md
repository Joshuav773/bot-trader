# Trading Psychology Playbook

For the human running this forex system — not the agent. Read it once, then re-read it after a bad day.

## Provenance

- **Source:** "10,000+ Hours Of Trading Psychology In Under 45 Minutes (From An Expert)," channel **PropFirmTrader**, uploaded 2026-09-07, reviewed 2026-09-08.
- **Captions were auto-generated (ASR), not human-authored.** Exact wording below is paraphrased, not quoted verbatim, except where marked with quotation marks.
- The guest ("Nav") is presented as a trading-psychology coach with "10,000+ hours" of study/coaching. That figure describes coaching hours, not a trading track record — **no account size, win rate, funded-account pass, or equity curve is shown anywhere in the video.** Treat everything below as one coach's clinical experience and opinion, not verified fact.
- A substantial part of the source — an unfalsifiable causal-energy framing, several uncited borrowed-authority quotes and organizational claims, a run of unsourced pop-neuroscience statistics, and a paid sponsor segment — was reviewed and deliberately excluded as unfalsifiable, uncited, or advertising. None of it is summarized here. If you want the full accounting, see the "Discard pile" section of the source digest (not included in this repo's tracked docs), not this file.

## Why this file exists, and where it doesn't go

This is a human-reading document. It is **not** injected into any agent's system prompt, and it should never be added to `agents/forex-trader/context/`. The system's entries, stops, and targets are computed mechanically by code (`bos.ts`, `continuation.ts`, `validate-bos.ts`, etc.) and gated by measured backtests, not by how you feel about a trade. This document is about managing yourself around that system — not a set of trading rules, and not something the bot should ever read.

## The core diagnosis (the coach's framing, not a proven mechanism)

Her claim: most of what traders call "discipline problems" — revenge trading, oversizing after a loss, breaking your own rules — aren't failures of willpower. Discipline is a conscious-mind function, but she asserts most trading decisions run on subconscious pattern-matching. Under that framing, the brain isn't malfunctioning when you revenge-trade; it's doing exactly what your underlying identity and beliefs about money and risk trained it to do. The fix, in her model, is identity-level work, not gritting your teeth harder next time.

Take this as a hypothesis worth testing on yourself, not an established fact. It's presented with no citation and no data — only clinical anecdote from her coaching practice.

## The pain cycle she describes

Uncertainty shows up (a volatile candle, an unexpected news print, a trade moving against you) → your brain asks "is this a threat?" → if the answer is yes, you flip into a fight-or-flight state and stop deciding rationally. Her intervention is to interrupt that flip before it completes, using the two tools below.

## Decoupling: label it before you act on it

"Decoupling" is her term for a simple move: name the thought out loud or in writing ("I'm feeling like I need to get this loss back right now") instead of just acting on it. Labeling a thought separates it from your identity — it becomes a thing you're observing, not a command you're obeying. The value isn't the label itself; it's the pause the labeling forces between impulse and action. If you can insert even five seconds of "what am I about to do, and why" before touching an order ticket, you've done the exercise.

Practical trigger: any time you notice you're about to act *because* of a feeling (fear of missing the move, anger at a stop-out, urgency to make a loss back) rather than because of a signal the system gave you, stop and name the feeling before your next click.

## The breathing protocol

The one fully mechanical, repeatable technique in the source. Purpose: interrupt a fight-or-flight spiral and keep you making decisions with your prefrontal cortex rather than your amygdala.

- **Exhale longer than you inhale.** That asymmetry is the whole mechanism — a long exhale is her claimed signal to the brain that you're safe.
- Cadences given: **4 seconds in / 6 seconds out**, or **6 seconds in / 8 seconds out**. Either is fine; pick the one you can sustain for a few cycles.
- Use it in the moment: after a stop-out, before re-entering, after an unexpected news candle, or any time you catch your chest tightening or your heart racing while looking at a chart.
- This is presented as her professional claim about physiological mechanism, not something independently verified in this review. Use it as a practical calming tool regardless of whether the underlying neuroscience holds up exactly as stated.

## The Four Cornerstones — self-diagnostic checklist

Her framework for noticing a spiral before it costs you money. Run this as an honest check-in, especially before a session and after a loss. Note: **"Energy" here means emotional state only** — nothing about any claimed effect on outside events or the market. That framing existed in the source and was deliberately cut from this document.

- [ ] **Mindset** — Am I thinking in probabilities right now, or treating this one trade as if it must go my way? After my last loss, did I talk to myself like a scientist reviewing data, or like I was calling myself an idiot?
- [ ] **Body** — What is my physical state? Tight chest, shallow breath, racing heart, clenched jaw, poor sleep the night before? Your body often signals stress before your conscious mind names it — a body-check can catch a spiral earlier than a thought-check can.
- [ ] **Energy (emotional state only)** — Am I trading from fear/scarcity or from calm? Am I chasing this trade because I "need" the money back, or because the setup earned it on its own terms?
- [ ] **Action** — What am I actually about to do? Am I sizing up after a loss, skipping a step in the system's own gates, trading a setup the tools didn't flag, or about to close a winner early out of impatience?

If two or more of these are flashing red, that's the signal to stop trading for the session, not to push through.

## Who am I now / who do I want to be

A short written exercise against each cornerstone above, done when calm — not mid-trade.

1. For each of the four cornerstones, write one or two honest sentences describing **who you are now** under stress (e.g., Action: "I size up after two losses to get even faster.").
2. Then write **who you want to be** on the same axis (e.g., Action: "I take the next signal at normal size regardless of the last outcome.").
3. Mentally rehearse acting from the "who I want to be" version in specific scenarios you know will come up: a trade running to target and reversing, a trade hitting its stop, a large open winner. The claimed reason this works is that vivid imagined rehearsal and real experience aren't sharply distinguished by the brain, so rehearsing the response you want trains it before you need it live. Treat that mechanism claim the same way as the breathing protocol's — plausible, asserted by the coach, not independently verified here — but the practice itself costs nothing and is worth doing regardless.

## Hold-winners visualization

The coach's stated observation, from her coaching practice, is that the single most common failure she sees isn't FOMO or overtrading — it's **closing winning trades too early**. Her example: a trader with a $1,000 profit target bails at $200–300 because of impatience or a scarcity belief ("I need this money now"). This is anecdotal — no data behind it beyond her own client sample — but it's specific and testable against your own behavior.

Her exercise: visualize a winning trade running to a large target and pulling back along the way — imagine the escalating dollar swings (e.g., a trade built to reach +$10,000 that runs to +$6,000, then +$12,000, then gives some back) — and notice exactly where your own urge to close and "lock it in" kicks in. That point is your personal resistance threshold. Knowing where it sits, before you're actually in that trade, is the point of rehearsing it now rather than discovering it live.

Practical version: before your next trade that starts working, decide your exit level in advance (or note the system's coded target) and mentally walk through watching it go up, come back some, and continue — asking yourself at each stage "am I about to close this because the system's exit condition triggered, or because I'm uncomfortable holding an unrealized gain?"

## Where this shows up in this system's own numbers

The coach's claim above is anecdotal — client observations, no measurement behind it. This project has an independent, code-measured version of the same failure mode, arrived at completely separately through backtesting rather than coaching.

From this repo's own multi-round BOS backtest work (see `CLAUDE.md`, "Round 7"): the population of BOS setups that fail the system's R:R floor — thin-target trades the live gate would normally discard outright — **wins 83.5% of the time if you exit at T1, but that population only pays +0.122R** on average. Exiting the *identical* trades at T2 instead — going further, not less far, for the same trades — pays **+0.598R over 198 trades (65.7% win rate)**, once the same session/Friday gate that would ship live is applied. That analysis is what led to the T2-exit rescue now built into `validate-bos.ts`: a setup that fails at T1 gets a second look at T2 before being discarded.

The point isn't that the coach is right about neuroscience or identity. It's that a psychological tendency she diagnoses from anecdote — bailing on winners early, taking the smaller/closer number instead of sitting through more of the trade — independently shows up as a measurable cost in this system's own trade data, arrived at with zero reference to her framework. That convergence, not the excluded framing or the unsourced statistics, is the one thing from this video actually worth carrying forward: it's a second, independent line of evidence for the same failure mode, from a completely different method. When you feel the urge to close a winner early because the gain in front of you already feels like enough, that urge has both an anecdotal psychological name and a quantified cost in this project's own numbers — treat it as a known, named, and separately-measured bias, not a one-off feeling.

## Two smaller habits from the same source

- **Outcome-independence self-talk.** Before or after a trade, a short stock phrase like "I'm good either way" is meant to detach your sense of self from any single trade's result or any single pass/fail evaluation. Cheap to try, easy to drop if it doesn't stick — this is a personal habit, not a technique with any claimed mechanism behind it.
- **Check your inherited beliefs about money and effort.** Her observation: people raised to believe money has to come from hard struggle will sometimes unconsciously sabotage an easy or fast win rather than just accept it. Worth a moment of honest reflection if you notice yourself getting uncomfortable specifically when a trade is going *unusually* well, not just when it's going badly.

## What this playbook is not

It is not a trading rule, not a signal filter, and not something that changes an entry, a stop, or a target. Those stay exactly where the code computes them. This is purely about noticing your own state before it turns into an override of the system, a skipped gate, or an early exit on a trade that was working.
