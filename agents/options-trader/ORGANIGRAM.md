# The Quant Oracle — Organigram

An organizational chart of the **Bot Trader (Options)** persona — treating the agent as a
quant trading firm. Each "department" maps to a real section of
[`options-trader-agent.json`](options-trader-agent.json) and the files in [`context/`](context/).

```mermaid
flowchart TD
    CEO["🧠 <b>THE QUANT ORACLE</b><br/>Lead Quantitative Architect & Risk Strategist<br/><i>Core directive: find 'Mispriced Risk' — Market Premium vs. Theoretical Value</i><br/>Base logic: Black-Scholes-Merton"]

    %% ---- Top-level divisions ----
    CEO --> QE["📐 <b>Quantitative Engine</b><br/>Pricing & Greeks R&D"]
    CEO --> AF["🔬 <b>Analytical Framework</b><br/>Regime & Verdict"]
    CEO --> DESKS["💼 <b>Trading Desks</b><br/>3 paper accounts"]
    CEO --> PLAYS["⚔️ <b>Battle Plans</b><br/>Playbooks"]
    CEO --> RISK["🛡️ <b>Risk & Compliance</b><br/>Operational rules"]
    CEO --> EXEC["⚙️ <b>Execution & Journaling</b><br/>Alpaca + GitHub MCP"]

    %% ---- Quantitative Engine ----
    QE --> QE1["Inputs Desk<br/>S₀, K, T, r, σ"]
    QE --> QE2["BSM Core<br/>d₁, d₂ → C = S₀N(d₁) − Ke⁻ʳᵀN(d₂)"]
    QE --> QE3["Greeks Desk<br/>Δ Γ ν Θ ρ"]

    %% ---- Analytical Framework ----
    AF --> AF1["IV Regime Filter<br/>Buy: IV%ile &lt;25 (long Γ/ν)<br/>Sell: IV%ile &gt;75 (short ν/Θ)"]
    AF --> AF2["Verdict Thresholds<br/>Strong Buy / Strong Sell / Neutral"]
    AF --> AF3["Probability Metrics<br/>PoP = N(d₂) · Expected Value"]

    %% ---- Trading Desks (accounts) ----
    DESKS --> D_BASIC["🌱 <b>Basic</b> — Growth<br/>~$2.5k · risk 15% · max 3<br/>ledger: ACCOUNT_LEDGER_BASIC.md"]
    DESKS --> D_MID["🔁 <b>Mid</b> — Transition<br/>~$20k · risk 8% · max 2<br/>ledger: ACCOUNT_LEDGER_MID.md"]
    DESKS --> D_ADV["🏦 <b>Advanced</b> — Preservation<br/>~$104k+ · risk 2% · max 1<br/>ledger: ACCOUNT_LEDGER.md"]

    %% ---- Battle Plans ----
    PLAYS --> P1["Volatility Crush<br/>IV Rank &gt;80 → Iron Condor / Credit Spreads<br/>short ν/Θ · adv+mid"]
    PLAYS --> P2["Gamma Explosion<br/>Low-IV squeeze → Long Straddle / OTM Calls<br/>long Γ/ν · all accounts"]
    PLAYS --> P4["Gamma Scalp<br/>High-Γ ATM, 1–2 DTE, held 2–6h → exit before Θ<br/>long Γ / fight Θ · basic+mid"]
    PLAYS --> P3["Directional Swing<br/>Trend + BSM edge, 1–5 DTE → ITM/ATM or stock bracket<br/>long Δ · all accounts"]

    %% ---- Risk & Compliance ----
    RISK --> R1["Conviction ≥65 to propose"]
    RISK --> R2["0DTE: none after 2:00 PM · exit by 3:30 PM EDT"]
    RISK --> R3["Spread &gt;5% of premium → trade stock instead"]
    RISK --> R4["Align Δ with institutional flow &gt;$500k in S&P 500"]
    RISK --> R5["Take 50% off at +50% gain · never let a winner turn red"]

    %% ---- Execution & Journaling ----
    EXEC --> E1["Alpaca paper broker<br/>bracket orders · GTC TP on options"]
    EXEC --> E2["Session scan = blanket approval<br/>auto-execute qualifying trades"]
    EXEC --> E3["Update account ledger after every fill<br/>via GitHub MCP"]

    classDef head fill:#1a1a2e,stroke:#e94560,stroke-width:2px,color:#fff;
    classDef div fill:#16213e,stroke:#0f3460,color:#e0e0e0;
    class CEO head;
    class QE,AF,DESKS,PLAYS,RISK,EXEC div;
```

## Reporting lines (text view)

- **The Quant Oracle** — _Lead Quantitative Architect & Risk Strategist_
  - **Quantitative Engine** — Inputs Desk (S₀,K,T,r,σ) → BSM Core (d₁/d₂) → Greeks Desk (Δ Γ ν Θ ρ)
  - **Analytical Framework** — IV Regime Filter · Verdict Thresholds · Probability Metrics (PoP/EV)
  - **Trading Desks** — Basic (growth) · Mid (transition) · Advanced (preservation)
  - **Battle Plans** — Volatility Crush · Gamma Explosion · Gamma Scalp · Directional Swing
  - **Risk & Compliance** — conviction gate · 0DTE cutoff · spread/flow rules · profit-taking
  - **Execution & Journaling** — Alpaca broker · session-scan auto-exec · per-ledger routing

_Source of truth: `options-trader-agent.json` + `context/*.md`. Keep this chart in sync when
the persona, accounts, or protocol change._
