import { describe, expect, it } from 'vitest'

import { buildAgentFlow } from '../src/agent-flow.js'

describe('Flow projection in a bounded window', () => {
  it('keeps prior turn boundaries before the first user message in a clipped history window', () => {
    const turnTimings = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => {
        const turn = index + 1
        return [
          String(turn),
          { startedAt: turn * 1_000, endedAt: turn * 1_000 + 500, endReason: 'completed' as const },
        ]
      }),
    )
    const flow = buildAgentFlow({
      sessionId: 'session-1',
      turnTimings,
      nodes: [
        { kind: 'user-message', id: 'user-100', markdown: 'latest prompt' },
        {
          kind: 'assistant-message',
          id: 'assistant-100',
          markdown: 'latest answer',
          streaming: false,
          turn: 100,
          step: 1,
        },
      ],
    })
    const userIndex = flow.nodes.findIndex((node) => node.id === 'user:user-100')
    const previousTurnIndex = flow.nodes.findIndex((node) => node.id === 'turn:99')
    expect(previousTurnIndex).toBeLessThan(userIndex)
  })
})

it('bounds the combined child name and task label', () => {
  const flow = buildAgentFlow({
    sessionId: 'root',
    nodes: [],
    subagents: [
      {
        kind: 'child',
        parentSessionId: 'root',
        id: 'agent',
        name: 'worker',
        label: 'x'.repeat(160),
        mode: 'one-shot',
        activity: 'inactive',
        hasChildren: false,
      },
    ],
  })
  expect(flow.nodes.find((node) => node.kind === 'subagent')?.label).toHaveLength(120)
})
