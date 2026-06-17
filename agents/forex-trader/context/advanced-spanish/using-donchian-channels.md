# Using Donchian Channels

Source: https://app.wsatraining.com/courses/phase-four/lessons/using-donchian-channels/

## Overview

The Donchian Channel is a moving-average-based breakout indicator developed by Richard Donchian. It plots the highest high and lowest low over a defined number of periods, creating an upper channel, lower channel, and middle line. It is a simple trend-following breakout system.

---

## Setup

- Indicator: **Donchian Channels**
- **Change period from 20 → 55** (captures a wider, more accurate range using 55 previous candle closes instead of 20)

---

## Core Trading Rules

| Condition | Action |
|---|---|
| Price closes **above** the upper Donchian channel | **Buy** / cover short positions |
| Price closes **below** the lower Donchian channel | **Sell short** / liquidate long positions |

---

## The Middle Line as Support / Resistance

The middle line of the Donchian channel acts as dynamic support and resistance. Watch for price to flip its relationship to the line:

- **Resistance behavior:** Price approaches the middle line from below, fails to close above it, and falls back
- **Resistance → Support flip:** Price approaches, breaks above, and closes above the line — the line now acts as support
- **Support behavior:** Price pulls back to the middle line and bounces off it

This flip is an important signal that momentum is shifting.

---

## Setting Alerts for Breakouts

Rather than watching charts constantly, set price alerts:

1. **Upper Donchian alert:** Note the exact upper channel value, then set alert **1 pip above** that value
2. **Lower Donchian alert:** Note the exact lower channel value, then set alert **1 pip below** that value

**Example:**
- Upper Donchian = 1088.65 → set alert at **1088.75**
- Lower Donchian = 1046.16 → set alert at **1046.06**

When either alert fires, evaluate the trade:
- Upper alert hit → look to go long / cover shorts
- Lower alert hit → look to go short / liquidate longs

---

## Combining with Other Indicators

Donchian Channels are powerful but work best as part of a multi-confirmation setup:

- **Donchian + Ichimoku Cloud:** Use the cloud to confirm trend direction before acting on a Donchian breakout
- **Donchian + Naked Charts:** Confirm the breakout candle is a bullish or bearish engulfing, morning/evening star, or tweezer — a pattern breakout from the channel is high conviction
- **Donchian + Pivot Points:** Use pivot levels as profit targets after the breakout

This combination approach has produced 100, 200, and 300+ pip breakout trades.

---

## Key Rules Summary

| Rule | Detail |
|---|---|
| Period setting | 55 (not default 20) |
| Buy signal | Price closes above upper channel |
| Sell signal | Price closes below lower channel |
| Middle line | Dynamic S/R; watch for resistance-to-support flips |
| Alert placement | 1 pip outside upper/lower channel |
| Best used with | Ichimoku Cloud, naked chart patterns, pivot points |
