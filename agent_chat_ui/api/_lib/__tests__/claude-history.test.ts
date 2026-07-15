import { describe, expect, it } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'
import { elideOldToolResults } from '../claude.js'

const bigResult = 'H4 candles (100...)'.repeat(50)

function turn(userText: string, withToolLoop: boolean): Anthropic.MessageParam[] {
  const msgs: Anthropic.MessageParam[] = [{ role: 'user', content: userText }]
  if (withToolLoop) {
    msgs.push(
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Fetching data.' },
          { type: 'tool_use', id: 'tu_1', name: 'fetch_live_price', input: { pair: 'GBP_USD' } },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: bigResult }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Here is my analysis: structure is bullish.' }] },
    )
  } else {
    msgs.push({ role: 'assistant', content: [{ type: 'text', text: 'Plain answer.' }] })
  }
  return msgs
}

describe('elideOldToolResults', () => {
  it('stubs tool-result bodies in turns before the current one, leaves the current turn alone', () => {
    const messages = [...turn('scan the majors', true), ...turn('what about GBP specifically?', true)]
    const out = elideOldToolResults(messages)

    // old turn's tool_result stubbed
    const oldToolResult = (out[2].content as Anthropic.ToolResultBlockParam[])[0]
    expect(oldToolResult.content).toMatch(/elided/)
    expect(oldToolResult.tool_use_id).toBe('tu_1') // pairing preserved

    // current turn (from the last string-content user message onward) untouched
    const currentToolResult = (out[6].content as Anthropic.ToolResultBlockParam[])[0]
    expect(currentToolResult.content).toBe(bigResult)

    // conversation text everywhere preserved
    expect(out[3].content).toEqual([{ type: 'text', text: 'Here is my analysis: structure is bullish.' }])
  })

  it('is idempotent — a second pass produces byte-identical output (cache stability)', () => {
    const messages = [...turn('scan', true), ...turn('follow-up', true)]
    const once = elideOldToolResults(messages)
    const twice = elideOldToolResults(once)
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once))
  })

  it('does nothing when there is only one turn', () => {
    const messages = turn('first question', true)
    expect(elideOldToolResults(messages)).toEqual(messages)
  })

  it('leaves turns without tool results untouched', () => {
    const messages = [...turn('hi', false), ...turn('follow-up', false)]
    expect(elideOldToolResults(messages)).toEqual(messages)
  })
})
