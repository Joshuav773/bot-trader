# Forex Trader Agent — Build Requirements
**Priority:** CRITICAL
**Maintained by:** The Global Macro Sentinel

---

## 🚨 Why This Exists

The agent currently cannot fetch live market prices.
This caused a critical direction error on 2025-07-14 —
a SHORT was called on a BULLISH market from stale
training data. Price moved 58 pips in the wrong direction.

**This build requirement fixes that permanently.**

---

## 🎯 The Vision

User asks: "Give me a USD/JPY play"

Agent automatically:
1. Fetches live USD/JPY price from OANDA free API
2. Pulls OHLC candle data (H4, H1, M15)
3. Reads market structure — HH/HL or LH/LL
4. Identifies confluence zones (wicks, fibs, S/D zones)
5. Confirms rejection candle presence
6. Outputs full protocol-compliant trade plan
7. User executes

No manual price input needed. Ever.

---

## 🔧 What Needs To Be Built

### Tool: fetch_market_data
**Type:** HTTP GET request tool added to agent toolset

---

### Endpoint 1 — Live Candle Data (Primary)

```
GET https://api-fxtrade.oanda.com/v3/instruments/{pair}/candles
?count=100
&granularity={H4|H1|M15}
&price=MBA

Headers:
Authorization: Bearer {OANDA_API_TOKEN}
Content-Type: application/json

Pairs format:
USD/JPY = USD_JPY
EUR/USD = EUR_USD
GBP/USD = GBP_USD
AUD/USD = AUD_USD
USD/CAD = USD_CAD
XAU/USD = XAU_USD
```

### Endpoint 2 — Live Bid/Ask Price

```
GET https://api-fxtrade.oanda.com/v3/accounts/{account_id}/pricing
?instruments=USD_JPY

Headers:
Authorization: Bearer {OANDA_API_TOKEN}
```

---

## 📦 What The API Returns

| **Field** | **Used For** |
|---|---|
| Current bid/ask | Live price anchor |
| H4 candle OHLC x100 | Structure analysis — HH/HL or LH/LL |
| H1 candle OHLC x100 | Rejection candle confirmation |
| M15 candle OHLC x100 | Entry timing precision |
| Candle highs/lows | Wick S/R level identification |

---

## 🔑 OANDA API Setup

```
Cost:         FREE — no subscription needed
Account:      Free OANDA practice or live account
Token:        Generated in OANDA account settings
Docs:         https://developer.oanda.com/rest-live-v20/introduction/
Rate limit:   120 requests/second — no practical limit for this use
```

---

## ✅ How Agent Uses The Data — Confluence Flow

Once fetch_market_data tool is available:

```
Step 1: fetch_market_data(pair="USD_JPY", granularity="H4", count=100)
        → Identify swing highs and lows
        → Determine HH/HL (bullish) or LH/LL (bearish)
        → State structure explicitly

Step 2: fetch_market_data(pair="USD_JPY", granularity="H1", count=50)
        → Find supply/demand zones
        → Identify wick S/R clusters
        → Draw fibonacci from last major swing

Step 3: Stack confluence factors at same price zone
        → Wick S/R ✅/🚫
        → Supply/Demand zone ✅/🚫
        → Fibonacci PRZ ✅/🚫
        → Trend line ✅/🚫
        → Harmonic pattern ✅/🚫
        → Score: X/5

Step 4: fetch_market_data(pair="USD_JPY", granularity="M15", count=20)
        → Check for rejection candle at confluence zone
        → Confirm entry trigger

Step 5: Apply macro confirmation
        → Rate differential, CB bias, session timing

Step 6: Output full protocol-compliant trade plan
        → Direction, Entry, Stop, T1, T2, T3, R:R
        → Confluence score
        → Execute via Liquid Brokers
```

---

## 🚫 Hard Rules Once Live Feed Connected

| **Rule** | **Detail** |
|---|---|
| Always fetch before analysis | No exceptions |
| Never use training data as price anchor | Causes wrong direction calls |
| Minimum H4 + H1 data required | Cannot analyze from single timeframe |
| Rejection candle must be confirmed | No entry without closed candle |

---

## 📅 Priority

**This is the single highest priority build item.**
Until connected — agent must request live price from user.
Once connected — agent is fully autonomous on price analysis.
