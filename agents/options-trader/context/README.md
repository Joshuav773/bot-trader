# 🎯 The Quant Oracle - Options Trading Agent

## Overview
Lead Quantitative Architect & Risk Strategist specializing in options trading using Black-Scholes-Merton framework.

## Persona
See `options-trader-agent.json` for complete persona definition.

## Core Capabilities
- Black-Scholes-Merton options valuation
- Greek-based risk analysis (Delta, Gamma, Theta, Vega)
- High-conviction trade identification
- Real-time position management
- Account ledger tracking

## Performance
- Week 1: +40.8% ($500 → $704)
- Current: $567 (+13.4% from start)

## Documentation
See `/context/` folder for:
- Trading guides
- Analysis frameworks
- Performance reports
- Integration guides

## Context Files

- `PROTOCOL.md` — session-scan flow, response format, timing tables.
- `EXECUTION_PROTOCOL.md` — order mechanics, confirmation flow (Alpaca PAPER vs. Robinhood LIVE), risk/sizing rules.
- `MULTI_ACCOUNT_PROTOCOL.md` — account routing, env vars, per-account strategy across both brokers.
- `MARKET_CONTEXT_FRAMEWORK.md` — pre-analysis macro/breadth checks.
- `ACCOUNT_LEDGER.md` — Alpaca PAPER, Advanced account (~$111.5k).
- `ACCOUNT_LEDGER_MID.md` — Alpaca PAPER, Mid account (~$25.4k).
- `ACCOUNT_LEDGER_BASIC.md` — Alpaca PAPER, Basic account (~$2.75k).
- `LIVE_ACCOUNT_LEDGER.md` — **Robinhood LIVE, real money.** Single account, confirmation-code-gated entries. No bracket/OTOCO — stop is placed separately post-fill; target is watched, not resting.
