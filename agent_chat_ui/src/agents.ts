import type { Agent } from './types'

export const agents: Agent[] = [
  {
    id: 'options-trader',
    label: 'Options Analyst',
    description: 'Quantitative options analysis powered by The Quant Oracle',
    avatar: '◈',
  },
  {
    id: 'forex-trader',
    label: 'Forex Trader',
    description: 'Currency strategy & liquidity analysis by The Global Macro Sentinel',
    avatar: '◎',
  },
  {
    id: 'penny-stock-trader',
    label: 'Penny Stock Trader',
    description: 'Micro-cap screening & liquidity risk analysis by The Float Hunter — Alpaca paper + Robinhood live execution',
    avatar: '▲',
  },
]

export const defaultAgent = agents[0]
