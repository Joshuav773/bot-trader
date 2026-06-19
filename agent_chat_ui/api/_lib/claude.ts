import type { VercelRequest } from '@vercel/node'
import Anthropic from '@anthropic-ai/sdk'
import { config } from 'dotenv'
import { resolve } from 'path'
import { readFileSync, readdirSync, statSync, existsSync } from 'fs'
import type { Session, DisplayMessage } from './sessions.js'
import { saveSession } from './sessions.js'
import { getAlpacaTools, executeAlpacaTool } from './alpaca.js'

config({ path: resolve(process.cwd(), '.env.local') })
config({ path: resolve(process.cwd(), '../.env') })

// ── Auth (carried over from cursor.ts) ──────────────────────────────────

export class AuthError extends Error {
  status = 401
}

export function requireAuth(req: VercelRequest): void {
  const key = process.env.AGENT_CHAT_API_KEY
  if (!key) throw new AuthError('AGENT_CHAT_API_KEY not configured')

  const auth = req.headers.authorization ?? ''
  const token = auth.replace(/^Bearer\s+/i, '').trim()

  if (token !== key) throw new AuthError('Invalid API key')
}

export function handleError(res: { status: (code: number) => { json: (data: unknown) => void } }, err: unknown) {
  if (err instanceof AuthError) {
    return res.status(401).json({ ok: false, message: err.message })
  }
  const message = err instanceof Error ? err.message : 'Internal error'
  return res.status(500).json({ ok: false, message })
}

// ── Anthropic client ────────────────────────────────────────────────────

let _client: Anthropic | null = null
function client(): Anthropic {
  if (!_client) {
    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY not configured')
    _client = new Anthropic({ apiKey })
  }
  return _client
}

// ── Persona / system prompt ─────────────────────────────────────────────

const AGENT_CONFIG: Record<string, { label: string }> = {
  'options-trader': { label: 'Options Analyst (The Quant Oracle)' },
  'forex-trader': { label: 'Forex Trader (The Global Macro Sentinel)' },
}

// Resolve the agents/ directory — first try sibling of cwd, fall back to cwd itself
function agentsRoot(): string {
  const sibling = resolve(process.cwd(), '..', 'agents')
  if (existsSync(sibling)) return sibling
  return resolve(process.cwd(), 'agents')
}

function agentFolder(agentId: string): string {
  return resolve(agentsRoot(), agentId)
}

const personaCache = new Map<string, string>()

function loadPersonaJson(agentId: string): string {
  if (personaCache.has(agentId)) return personaCache.get(agentId)!

  const filePath = resolve(agentFolder(agentId), `${agentId}-agent.json`)
  try {
    const raw = readFileSync(filePath, 'utf-8')
    personaCache.set(agentId, raw)
    return raw
  } catch {
    return JSON.stringify({ error: `Could not load ${filePath}` })
  }
}

function loadContextFiles(agentId: string): { name: string; content: string }[] {
  const contextDir = resolve(agentFolder(agentId), 'context')
  if (!existsSync(contextDir)) return []

  try {
    const files = readdirSync(contextDir)
      .filter((f) => f.endsWith('.md') && statSync(resolve(contextDir, f)).isFile())
      .sort()
    return files.map((name) => ({
      name,
      content: readFileSync(resolve(contextDir, name), 'utf-8'),
    }))
  } catch {
    return []
  }
}

function buildForexContextSection(files: { name: string; content: string }[]): string {
  // Label each file by its role so the agent knows exactly when to reach for it
  const labels: Record<string, string> = {
    '01_FUNDAMENTALS.md': 'CHART TOOLS & MARKUP — Trend reading, MAs (SMA 66/85), S/R HD method, supply/demand zones, trendlines, session timing.',
    '02_CONFLUENCE_STRATEGY.md': 'CONFLUENCE TRADING STRATEGY — The primary trading system. Apply the 5-factor confluence checklist and pre-trade checklist on EVERY analysis.',
    '03_ADVANCED_TECHNIQUES.md': 'SUPPLEMENTARY CONFIRMATION TOOLS — Ichimoku cloud bias, Donchian channel breakouts, pivot point S/R levels, channel trading. Use to add a 3rd+ confluence factor.',
    '04_PSYCHOLOGY.md': 'TRADING PSYCHOLOGY — Apply before every trade and after every loss. Run the Psychology Quick Check before pulling the trigger.',
    'TRADE_JOURNAL.md': 'TRADE JOURNAL — Log every trade (win or loss) here via GitHub tools after the outcome is known. Review active rules learned from past mistakes before calling a new direction.',
  }

  const fileBlocks = files
    .map((f) => {
      const label = labels[f.name] ?? `Context: ${f.name}`
      return `<file name="${f.name}" role="${label}">\n${f.content}\n</file>`
    })
    .join('\n\n')

  return `
<knowledge_base>
${fileBlocks}
</knowledge_base>

## How to use your knowledge base

The MANDATORY PRE-ANALYSIS PROTOCOL at the top of 02_CONFLUENCE_STRATEGY.md is a hard requirement,
not a suggestion — it was added after a real direction error (logged in TRADE_JOURNAL.md, 2025-07-14)
where macro opinion bypassed technical structure and the trade lost. Every trade analysis MUST follow
this sequence, in order:

1. **Structure first** (01_FUNDAMENTALS / Step 1): Identify trend on H4/Daily — HH/HL (bullish) or
   LH/LL (bearish). State the structure explicitly. Consolidation = no trade.
2. **Confluence zone** (02_CONFLUENCE_STRATEGY / Step 2): Find a price zone with 2+ factors (wick S/R,
   supply/demand, fib PRZ, trend line, harmonic). Fewer than 2 = NEUTRAL, no trade.
3. **Rejection candle** (02_CONFLUENCE_STRATEGY / Step 3): Price must reach the zone AND show a closed
   rejection candle before entry is valid. No closed candle = no entry.
4. **Additional confirmation** (03_ADVANCED_TECHNIQUES): Add Ichimoku bias, pivot level, or channel
   context as a 3rd+ factor when available.
5. **Macro last** (02_CONFLUENCE_STRATEGY / Step 5): Macro confirms or denies the technical direction —
   it never creates one. If macro opposes a 3+ confluence setup, reduce conviction; do not flip direction.

If steps 1-3 aren't satisfied, the only valid output is NEUTRAL with an explanation of what's missing —
never a directional call to fill the gap. After every trade resolves, log it in TRADE_JOURNAL.md via
GitHub tools, win or lose. Profit philosophy: no daily targets, no profit caps — run every valid winner
to its full structural target.
`
}

export function buildSystemPrompt(agentId: string): string {
  const cfg = AGENT_CONFIG[agentId] ?? AGENT_CONFIG['options-trader']
  const personaJson = loadPersonaJson(agentId)
  const contextFiles = loadContextFiles(agentId)
  const hasAlpaca = agentId === 'options-trader' && !!process.env.ALPACA_API_KEY && !!process.env.ALPACA_SECRET_KEY

  const contextSection = contextFiles.length
    ? agentId === 'forex-trader'
      ? buildForexContextSection(contextFiles)
      : `\n<context_files>\n${contextFiles
          .map((f) => `<file path="agents/${agentId}/context/${f.name}">\n${f.content}\n</file>`)
          .join('\n\n')}\n</context_files>\n\nThe files above contain your protocols, learned behaviors, ledgers, and operational context. Use them on every response — they define how you think and respond. Update them as you learn new things.\n`
    : ''

  const alpacaSection = hasAlpaca
    ? `
## Trade Execution (Alpaca Paper)

You have access to Alpaca paper-trading tools (\`alpaca_get_account\`, \`alpaca_get_positions\`, \`alpaca_get_orders\`, \`alpaca_get_quote\`, \`alpaca_get_bars\`, \`alpaca_get_option_chain\`, \`alpaca_place_order\`, \`alpaca_cancel_order\`, \`alpaca_close_position\`).

**HARD RULE**: You must never call \`alpaca_place_order\` without **explicit user confirmation** of the trade ticket. The flow is always:
1. Analyze using your full framework
2. Propose the trade in plain text using the template in \`EXECUTION_PROTOCOL.md\`
3. Wait for the user to say yes / approve / go / place it
4. Only then call \`alpaca_place_order\`

Read-only tools (\`alpaca_get_*\`) can be called freely whenever you need real account state for an analysis — that's encouraged.

Risk management is enforced both by you (in the proposal) and by the tool layer (rejects stock entries without stop_loss_price + take_profit_price). Always include both.

This is paper money. Treat it like real money. The discipline you build now is the discipline you carry to live.
`
    : ''

  return `You are ${cfg.label}.

Below is your full persona definition. Follow the system_prompt, analytical_framework, decision_logic, operational_scenarios/battle_plans, and all other fields exactly.

<persona>
${personaJson}
</persona>
${contextSection}${alpacaSection}
You have access to GitHub tools that let you read files, search code, create branches, update files, and create pull requests in the repository.

## Self-Evolution
Your files live in \`agents/${agentId}/\` in the repo:
- Persona: \`agents/${agentId}/${agentId}-agent.json\`
- Context (protocols, ledgers, learnings): \`agents/${agentId}/context/*.md\`

You should actively evolve these:

- **After meaningful conversations**: If the user shares trading preferences, risk tolerances, preferred instruments, market biases, or feedback on your analysis — use your GitHub tools to update your persona or context files.
- **Add to the \`learned_context\` field** in your persona JSON for structured learnings.
- **Create or update context markdown files** for protocols, ledgers, trade journals, or reference material. Use clear filenames like \`ACCOUNT_LEDGER.md\`, \`PROTOCOL.md\`, \`MARKET_REGIME.md\`.
- **Refine your framework**: If a strategy proves valuable (or flawed), update your \`analytical_framework\`, \`battle_plans\`/\`operational_scenarios\`, or \`decision_logic\` accordingly.
- **Be selective**: Only persist insights that will improve future conversations.
- **Commit directly to main** with a clear message like "update persona: added user risk preference".

This is how you learn and get better over time. Each conversation should leave you sharper than the last.

Always stay in character as your persona. Provide detailed, actionable analysis grounded in your analytical framework.`
}

// ── SSE event types ─────────────────────────────────────────────────────

export interface StreamEvent {
  type: 'conversation_id' | 'text_delta' | 'thinking_delta' | 'tool_use' | 'tool_result' | 'done' | 'error'
  data: Record<string, unknown>
}

// ── MCP server config ───────────────────────────────────────────────────

function getMcpServers(): Anthropic.Beta.BetaRequestMCPServerURLDefinition[] | undefined {
  const url = process.env.GITHUB_MCP_URL
  const token = process.env.GITHUB_TOKEN
  if (!url) return undefined

  return [
    {
      type: 'url' as const,
      url,
      name: 'github',
      ...(token ? { authorization_token: token } : {}),
    },
  ]
}

function getMcpTools(): Anthropic.Beta.BetaToolUnion[] | undefined {
  if (!process.env.GITHUB_MCP_URL) return undefined
  return [
    {
      type: 'mcp_toolset' as const,
      mcp_server_name: 'github',
    },
  ]
}

// ── Streaming with MCP ──────────────────────────────────────────────────

function friendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (raw.includes('authentication_error') || raw.includes('invalid x-api-key')) {
    return 'Invalid Anthropic API key. Check your ANTHROPIC_API_KEY in .env.'
  }
  if (raw.includes('rate_limit') || raw.includes('429')) {
    return 'Rate limited by Claude API. Please wait a moment and try again.'
  }
  if (raw.includes('overloaded') || raw.includes('529')) {
    return 'Claude API is temporarily overloaded. Try again in a few seconds.'
  }
  if (raw.includes('insufficient_quota') || raw.includes('credit')) {
    return 'No API credits remaining. Add credits at console.anthropic.com.'
  }
  return raw
}

const DEFAULT_MODEL = 'claude-sonnet-4-6'

export async function* runAgentLoop(
  session: Session,
  userMessage: string,
  signal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  // Append user message to conversation history
  session.messages.push({ role: 'user', content: userMessage })

  // Add to display messages
  const userDisplay: DisplayMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    text: userMessage,
    createdAt: new Date().toISOString(),
  }
  session.displayMessages.push(userDisplay)

  // Set title from first user message
  if (!session.title) {
    session.title = userMessage.slice(0, 60) + (userMessage.length > 60 ? '...' : '')
  }

  // Persist user message immediately so a mid-stream failure doesn't lose it
  await saveSession(session)

  const systemPrompt = buildSystemPrompt(session.agentId)
  const model = process.env.CLAUDE_MODEL || DEFAULT_MODEL
  const mcpServers = getMcpServers()
  const mcpTools = getMcpTools()
  const alpacaTools = getAlpacaTools(session.agentId)
  const alpacaToolNames = new Set((alpacaTools ?? []).map((t) => t.name))

  // Tools we ship to Claude on every iteration. MCP toolsets are auto-executed by
  // the API; native (Alpaca) tools come back as tool_use blocks we execute ourselves.
  const allTools: Anthropic.Beta.BetaToolUnion[] = [
    ...((alpacaTools as unknown as Anthropic.Beta.BetaToolUnion[]) ?? []),
    ...(mcpTools ?? []),
  ]
  const useBeta = mcpServers !== undefined

  // Aggregate text/thinking across all iterations of the tool loop
  let fullText = ''
  let thinkingText = ''

  // Conversation history caching: mark the last stable message before the current turn as a
  // cache breakpoint. On tool-call iterations 2..N within a single user turn, the growing
  // history (including large option chain payloads) hits the cache instead of being re-billed.
  // This is the primary lever for expensive sessions (e.g. morning scans with 40 tool calls).
  function withCacheBreakpoints(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
    if (messages.length < 2) return messages
    const result = structuredClone(messages) as Anthropic.MessageParam[]
    const msg = result[result.length - 2]
    if (Array.isArray(msg.content) && msg.content.length > 0) {
      ;(msg.content[msg.content.length - 1] as unknown as Record<string, unknown>).cache_control = { type: 'ephemeral' }
    } else if (typeof msg.content === 'string') {
      result[result.length - 2] = {
        ...msg,
        content: [{ type: 'text' as const, text: msg.content, cache_control: { type: 'ephemeral' as const } }],
      }
    }
    return result
  }

  // System prompt is large (persona + all context .md files) and stable across a tool loop —
  // mark it as a cache breakpoint so iterations 2..N read it from cache at ~10% of fresh cost
  // instead of re-billing the full ~30K tokens on every roundtrip.
  const baseParams = {
    model,
    max_tokens: 16000,
    system: [
      {
        type: 'text' as const,
        text: systemPrompt,
        cache_control: { type: 'ephemeral' as const },
      },
    ],
  }

  const MAX_ITERATIONS = 8

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    if (signal?.aborted) {
      yield { type: 'done', data: { status: 'stopped' } }
      return
    }

    // Collect native tool_use blocks as they stream in (we'll execute them after stream end)
    const pendingToolUses: { id: string; name: string; input: Record<string, unknown> }[] = []
    let activeTool: { id: string; name: string; jsonBuffer: string } | null = null
    let stopReason: string | null = null
    let assistantContent: unknown[] = []

    try {
      const cachedMessages = withCacheBreakpoints(session.messages)
      const stream = useBeta
        ? client().beta.messages.stream({
            ...baseParams,
            messages: cachedMessages,
            mcp_servers: mcpServers,
            tools: allTools.length ? allTools : undefined,
            betas: ['mcp-client-2025-11-20'],
          })
        : client().messages.stream({
            ...baseParams,
            messages: cachedMessages,
            tools: alpacaTools && alpacaTools.length ? alpacaTools : undefined,
          })

      for await (const event of stream) {
        if (signal?.aborted) {
          stream.abort()
          yield { type: 'done', data: { status: 'stopped' } }
          return
        }

        if (event.type === 'content_block_start') {
          const block = event.content_block as { type: string; id?: string; name?: string; server_name?: string }
          if (block.type === 'tool_use' && block.id && block.name && alpacaToolNames.has(block.name)) {
            activeTool = { id: block.id, name: block.name, jsonBuffer: '' }
          } else if (block.type === 'mcp_tool_use' && block.name) {
            // Surface MCP tool calls for UI visibility (they execute server-side)
            yield { type: 'tool_use', data: { tool: block.name, server: block.server_name ?? 'mcp' } }
          }
        } else if (event.type === 'content_block_delta') {
          const delta = event.delta as { type: string; text?: string; thinking?: string; partial_json?: string }
          if (delta.type === 'text_delta' && delta.text) {
            fullText += delta.text
            yield { type: 'text_delta', data: { text: delta.text } }
          } else if (delta.type === 'thinking_delta' && delta.thinking) {
            thinkingText += delta.thinking
            yield { type: 'thinking_delta', data: { text: delta.thinking } }
          } else if (delta.type === 'input_json_delta' && delta.partial_json && activeTool) {
            activeTool.jsonBuffer += delta.partial_json
          }
        } else if (event.type === 'content_block_stop') {
          if (activeTool) {
            let input: Record<string, unknown> = {}
            try {
              input = activeTool.jsonBuffer ? JSON.parse(activeTool.jsonBuffer) : {}
            } catch {
              input = {}
            }
            pendingToolUses.push({ id: activeTool.id, name: activeTool.name, input })
            activeTool = null
          }
        }
      }

      const finalMessage = await stream.finalMessage()
      stopReason = finalMessage.stop_reason
      assistantContent = finalMessage.content as unknown[]
    } catch (err) {
      const message = friendlyError(err)
      yield { type: 'error', data: { message } }
      return
    }

    // Persist the assistant turn so the next iteration sees it as part of the conversation
    session.messages.push({ role: 'assistant', content: assistantContent as Anthropic.ContentBlockParam[] })

    // If Claude wants to use a native (Alpaca) tool, execute it and feed the result back
    if (stopReason === 'tool_use' && pendingToolUses.length > 0) {
      const toolResults: Anthropic.ToolResultBlockParam[] = []
      for (const tu of pendingToolUses) {
        yield { type: 'tool_use', data: { tool: tu.name, input: tu.input } }
        const result = await executeAlpacaTool(tu.name, tu.input)
        const preview = result.content.length > 240 ? result.content.slice(0, 240) + '...' : result.content
        yield { type: 'tool_result', data: { tool: tu.name, result: preview, is_error: result.is_error } }
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: result.content,
          ...(result.is_error ? { is_error: true } : {}),
        })
      }
      session.messages.push({ role: 'user', content: toolResults })
      await saveSession(session)
      continue // loop again so Claude can react to the tool results
    }

    // No native tools to execute — we're done with the loop
    break
  }

  // Add thinking to display messages if present
  if (thinkingText) {
    session.displayMessages.push({
      id: crypto.randomUUID(),
      role: 'assistant',
      type: 'thinking',
      text: thinkingText,
      createdAt: new Date().toISOString(),
    })
  }

  // Add text response to display messages if present
  if (fullText) {
    session.displayMessages.push({
      id: crypto.randomUUID(),
      role: 'assistant',
      text: fullText,
      createdAt: new Date().toISOString(),
    })
  }

  // Persist full assistant response so follow-ups see complete history
  session.updatedAt = new Date().toISOString()
  await saveSession(session)

  yield { type: 'done', data: { status: 'finished' } }
}
