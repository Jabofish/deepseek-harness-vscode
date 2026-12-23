// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubagentView } from '@dsh-vscode/domain'
import type { TimelineNode, TimelineState } from '@dsh-vscode/timeline'
import { FlowView, type FlowViewProps } from './FlowView.js'

const subagents: readonly SubagentView[] = [
  {
    kind: 'child',
    id: 'child-1',
    label: 'Child one',
    activity: 'inactive',
    parentSessionId: 'session-1',
    mode: 'one-shot',
    hasChildren: false,
  },
]

const nodes: readonly TimelineNode[] = [
  { kind: 'user-message', id: 'u1', markdown: 'PROMPT_BODY_SECRET', source: 'user' },
  {
    kind: 'assistant-message',
    id: 'a1',
    markdown: 'RESPONSE_BODY_SECRET',
    streaming: false,
    turn: 1,
    step: 1,
    modelLabel: 'deepseek-chat',
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    timing: { stepStartTime: 1_000, firstTokenTime: null, completedTime: 2_000 },
  },
  {
    kind: 'tool',
    id: 't1',
    tool: {
      id: 't1',
      name: 'shell',
      category: 'execution',
      title: 'shell /home/george/private.txt',
      status: 'completed',
      turn: 1,
      step: 1,
      startedAt: '1970-01-01T00:00:02.500Z',
      completedAt: '1970-01-01T00:00:03.000Z',
      inputSummary: 'TOOL_INPUT_SECRET',
      outputSummary: 'TOOL_OUTPUT_SECRET',
      locations: [{ path: '/home/george/private.txt', line: 1 }],
      metadata: { jobId: 'job-1' },
    },
  },
  {
    kind: 'tool',
    id: 't2',
    tool: {
      id: 't2',
      parentCallId: 't1',
      name: 'grep',
      category: 'search',
      title: 'grep',
      status: 'completed',
      turn: 1,
      step: 1,
      startedAt: '1970-01-01T00:00:03.100Z',
      completedAt: '1970-01-01T00:00:03.200Z',
      metadata: {},
    },
  },
  {
    kind: 'workflow',
    id: 'workflow:wf-1',
    startedAt: 3_000,
    endedAt: 4_000,
    memberTimings: [{ seq: 1, startedAt: 3_100, endedAt: 3_500 }],
    workflow: {
      id: 'wf-1',
      sessionId: 'session-1',
      name: 'audit',
      status: 'completed',
      stages: [
        {
          id: 'value:4:scan',
          phase: 'scan',
          members: [{ seq: 1, label: 'check', childId: 'child-1', status: 'completed' }],
        },
      ],
    },
  },
  {
    kind: 'team',
    id: 'team:member:team-1:member-1',
    startedAt: 4_000,
    updatedAt: 4_100,
    activity: {
      kind: 'member',
      id: 'team:member:team-1:member-1',
      teamId: 'team-1',
      memberId: 'member-1',
      name: 'Planner',
      phase: 'active',
    },
  },
  {
    kind: 'team',
    id: 'team:task:team-1:task-1',
    startedAt: 4_200,
    updatedAt: 4_300,
    activity: {
      kind: 'task',
      id: 'team:task:team-1:task-1',
      teamId: 'team-1',
      taskId: 'task-1',
      subject: 'Verify mapping',
      status: 'in_progress',
      ownerId: 'member-1',
      blockedByCount: 0,
      writeScopeCount: 0,
    },
  },
  {
    kind: 'team',
    id: 'team:message:team-1:message-1',
    startedAt: 4_400,
    updatedAt: 4_400,
    activity: {
      kind: 'message.queued',
      id: 'team:message:queued:team-1:message-1',
      teamId: 'team-1',
      messageId: 'message-1',
      senderName: 'Planner',
      targetId: 'member-1',
      delivery: 'wakeup',
      content: 'TEAM_MESSAGE_SECRET',
    },
  },
]

const timeline: Pick<TimelineState, 'nodes' | 'sessionId' | 'activeTurn' | 'closedTurns' | 'turnTimings'> = {
  sessionId: 'session-1',
  nodes,
  turnTimings: { '1': { startedAt: 500, endedAt: 5_000, endReason: 'completed' } },
}

function renderView(overrides: Partial<FlowViewProps> = {}): ReturnType<typeof render> {
  return render(
    <FlowView
      sessionId="session-1"
      timeline={timeline}
      subagents={subagents}
      onShowInConversation={vi.fn()}
      {...overrides}
    />,
  )
}

function nodeButton(container: HTMLElement, id: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-flow-node-id="${id}"]`)
  if (button === null) throw new Error(`Missing flow node button ${id}`)
  return button
}

function factValue(region: HTMLElement, label: string): string | null {
  const term = within(region).getByText(label, { selector: 'dt' })
  return term.nextElementSibling?.textContent ?? null
}

afterEach(() => cleanup())

describe('FlowView', () => {
  it('renders every role in a lane with an icon and visible role label', () => {
    const { container } = renderView()
    for (const [role, label] of [
      ['agent', 'Agent'],
      ['model', 'Model'],
      ['tool', 'Tool'],
      ['subagent', 'Subagent'],
      ['workflow', 'Workflow'],
      ['team', 'Team'],
    ] as const) {
      const heading = container.querySelector<HTMLElement>(`.dsh-flow__lane-head[data-flow-role="${role}"]`)
      expect(heading, role).not.toBeNull()
      if (heading === null) continue
      expect(heading.tagName).toBe('H3')
      expect(heading.querySelector('.dsh-icon')).not.toBeNull()
      expect(heading.textContent).toContain(label)
      const firstNode = container.querySelector<HTMLElement>(`.dsh-flow__node[data-flow-role="${role}"]`)
      expect(firstNode, role).not.toBeNull()
      expect(firstNode?.getAttribute('data-flow-role')).toBe(role)
      expect(firstNode?.querySelector('.dsh-icon')).not.toBeNull()
    }
    expect(screen.getByText('13 nodes')).toBeDefined()

    const serialized = container.textContent ?? ''
    for (const secret of [
      'PROMPT_BODY_SECRET',
      'RESPONSE_BODY_SECRET',
      'TOOL_INPUT_SECRET',
      'TOOL_OUTPUT_SECRET',
      'TEAM_MESSAGE_SECRET',
      '/home/george/private.txt',
      'job-1',
    ])
      expect(serialized).not.toContain(secret)
  })

  it('renders localized Unknown for gaps the structured model does not carry', () => {
    const { container } = renderView()
    fireEvent.click(nodeButton(container, 'model:a1'))
    const modelDetails = screen.getByRole('region', { name: 'Details for Model step' })
    expect(factValue(modelDetails, 'First token')).toBe('Unknown')
    expect(factValue(modelDetails, 'Provider request ID')).toBe('Unknown')
    expect(factValue(modelDetails, 'Prompt body')).toBe('Unknown')
    expect(factValue(modelDetails, 'Response body')).toBe('Unknown')
    expect(factValue(modelDetails, 'Label')).toBe('Unknown')
    expect(factValue(modelDetails, 'Status')).toBe('Completed')
    expect(factValue(modelDetails, 'Model')).toBe('deepseek-chat')

    fireEvent.click(nodeButton(container, 'team-member:team-1:member-1'))
    const memberDetails = screen.getByRole('region', { name: 'Details for Planner' })
    expect(factValue(memberDetails, 'Session')).toBe('Unknown')

    fireEvent.click(nodeButton(container, 'tool:t1'))
    const toolDetails = screen.getByRole('region', { name: 'Details for shell' })
    expect(factValue(toolDetails, 'Job')).toBe('Unknown')
  })

  it('selects with click and keyboard, closes on Escape, and returns focus to the node', () => {
    const { container } = renderView()
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-flow-node-id]'))
    expect(buttons.length).toBeGreaterThan(1)
    const first = buttons[0]!
    const second = buttons[1]!
    second.focus()
    fireEvent.keyDown(second, { key: 'Enter' })
    const details = screen.getByRole('region')
    expect(document.activeElement).toBe(details)
    fireEvent.keyDown(details, { key: 'Escape' })
    expect(screen.queryByRole('region')).toBeNull()
    expect(document.activeElement).toBe(second)

    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'Home' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: ' ' })
    expect(screen.getByRole('region')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(screen.queryByRole('region')).toBeNull()
    expect(document.activeElement).toBe(first)
  })

  it('links back when the source row is present and states when it is unavailable', () => {
    const onShowInConversation = vi.fn()
    const { container } = renderView({
      onShowInConversation,
      omittedNodeIds: ['t1'],
    })
    fireEvent.click(nodeButton(container, 'tool:t1'))
    const toolDetails = screen.getByRole('region', { name: 'Details for shell' })
    const link = within(toolDetails).getByRole('button', { name: 'Show in conversation' })
    expect(link.hasAttribute('disabled')).toBe(false)
    expect(
      within(toolDetails).getByText(
        'Its full content is omitted from the loaded transcript; the conversation row can still be shown.',
      ),
    ).toBeDefined()
    fireEvent.click(link)
    expect(onShowInConversation).toHaveBeenCalledWith('t1')

    fireEvent.click(nodeButton(container, 'team-member:team-1:member-1'))
    const memberDetails = screen.getByRole('region', { name: 'Details for Planner' })
    const disabled = within(memberDetails).getByRole('button', { name: 'Show in conversation' })
    expect(disabled.hasAttribute('disabled')).toBe(true)
    expect(within(memberDetails).getByText('This item has no conversation row to show.')).toBeDefined()
  })

  it('renders parent-to-child diagram connectors and marks selected related nodes and edges', () => {
    const { container } = renderView()
    const diagram = screen.getByRole('group', { name: 'Agent flow diagram' })
    const edgeElements = (): readonly Element[] => Array.from(diagram.querySelectorAll('[data-flow-edge]'))
    expect(edgeElements().map((edge) => edge.getAttribute('data-flow-kind'))).toEqual(
      expect.arrayContaining(['tool-subcall', 'workflow-member', 'member-child', 'agent-subagent']),
    )
    for (const edge of edgeElements())
      expect(edge.querySelector('path')?.getAttribute('d')).toMatch(
        /^M -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?(?: [HV] -?\d+(?:\.\d+)?)+$/u,
      )
    const subcall = edgeElements().find((edge) => edge.getAttribute('data-flow-kind') === 'tool-subcall')
    expect(subcall?.getAttribute('data-flow-from')).toBe('tool:t1')
    expect(subcall?.getAttribute('data-flow-to')).toBe('tool:t2')
    expect(subcall?.querySelector('path')?.getAttribute('d')).toMatch(/^M /u)
    expect(subcall?.querySelector('title')?.textContent).toContain('Tool subcall')
    expect(subcall?.querySelector('title')?.textContent).toContain('shell')
    expect(subcall?.querySelector('title')?.textContent).toContain('grep')

    fireEvent.click(nodeButton(container, 'tool:t1'))
    expect(nodeButton(container, 'tool:t2').getAttribute('data-related')).toBe('true')
    expect(nodeButton(container, 'model:a1').getAttribute('data-related')).toBe('true')
    expect(nodeButton(container, 'user:u1').getAttribute('data-related')).toBeNull()
    const relatedEdge = edgeElements().find(
      (edge) =>
        edge.getAttribute('data-flow-from') === 'tool:t1' && edge.getAttribute('data-flow-to') === 'tool:t2',
    )
    expect(relatedEdge?.getAttribute('data-related')).toBe('true')
    expect(relatedEdge?.getAttribute('class')).toContain('dsh-flow__edge--related')
    const details = screen.getByRole('region', { name: 'Details for shell' })
    expect(within(details).getByText(/Tool subcall/u)).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    const relatedRow = within(list).getByText('grep').closest('button')?.closest('li')
    expect(relatedRow?.getAttribute('data-related')).toBe('true')
    expect(list.textContent).toContain('Tool subcall')
  })

  it('keeps the same nodes, selection and details in the list alternative', () => {
    const { container } = renderView()
    const diagramIds = Array.from(container.querySelectorAll<HTMLElement>('[data-flow-node-id]')).map(
      (element) => element.dataset.flowNodeId,
    )
    const modelButton = nodeButton(container, 'model:a1')
    fireEvent.click(modelButton)
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    const listIds = Array.from(list.querySelectorAll<HTMLElement>('[data-flow-node-id]')).map(
      (element) => element.dataset.flowNodeId,
    )
    expect([...listIds].sort()).toEqual([...diagramIds].sort())
    const modelRow = within(list).getByText('Model step').closest('li')
    expect(modelRow?.textContent).toContain('Model')
    expect(modelRow?.textContent).toContain('Unknown')
    expect(modelRow?.textContent).toContain('First token: Unknown')
    expect(modelRow?.textContent).toContain('Relations')
    expect(screen.getByRole('region', { name: 'Details for Model step' })).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(nodeButton(container, 'model:a1').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('region', { name: 'Details for Model step' })).toBeDefined()
  })

  it('recomputes when turn timing, catalogue and lineage change while nodes stay stable', () => {
    const stableNodes: readonly TimelineNode[] = [
      {
        kind: 'assistant-message',
        id: 'a1',
        markdown: 'answer',
        streaming: false,
        turn: 1,
        step: 1,
        timing: { stepStartTime: 500, firstTokenTime: null, completedTime: 1_000 },
      },
    ]
    const base: FlowViewProps = {
      sessionId: 'session-1',
      timeline: {
        sessionId: 'session-1',
        nodes: stableNodes,
        turnTimings: { '1': { startedAt: 500, endedAt: 1_000, endReason: 'completed' } },
      },
      subagents: [],
    }
    const view = render(<FlowView {...base} />)
    fireEvent.click(nodeButton(view.container, 'turn:1'))
    expect(factValue(screen.getByRole('region', { name: 'Details for Turn' }), 'Status')).toBe('Completed')

    view.rerender(<FlowView {...base} timeline={{ sessionId: 'session-1', nodes: stableNodes }} />)
    expect(factValue(screen.getByRole('region', { name: 'Details for Turn' }), 'Status')).toBe('Unknown')

    view.rerender(
      <FlowView
        {...base}
        timeline={{
          sessionId: 'session-1',
          nodes: stableNodes,
          ...(base.timeline.turnTimings === undefined ? {} : { turnTimings: base.timeline.turnTimings }),
        }}
        subagents={subagents}
      />,
    )
    expect(view.container.querySelector('[data-flow-node-id="subagent:child-1"]')).not.toBeNull()

    view.rerender(
      <FlowView
        {...base}
        timeline={{
          sessionId: 'session-1',
          nodes: stableNodes,
          ...(base.timeline.turnTimings === undefined ? {} : { turnTimings: base.timeline.turnTimings }),
        }}
        subagents={subagents}
        parentSessionId="parent-session"
      />,
    )
    expect(view.container.querySelector('[data-flow-node-id="agent:parent-session"]')).not.toBeNull()
  })

  it('renders empty and truncated states', () => {
    const empty = render(
      <FlowView sessionId="session-1" timeline={{ sessionId: 'session-1', nodes: [] }} subagents={[]} />,
    )
    expect(screen.getByText('No agent activity in this conversation yet.')).toBeDefined()
    empty.unmount()

    const manyNodes: TimelineNode[] = Array.from({ length: 513 }, (_, index) => ({
      kind: 'user-message',
      id: `u${index}`,
      markdown: 'message',
      source: 'user',
    }))
    const truncated = render(
      <FlowView sessionId={undefined} timeline={{ sessionId: undefined, nodes: manyNodes }} subagents={[]} />,
    )
    expect(
      screen.getByText('Earlier activity is omitted; this view keeps up to 512 nodes and 512 relations.'),
    ).toBeDefined()
    expect(screen.getByText('512 nodes')).toBeDefined()
    truncated.unmount()
  })
})
