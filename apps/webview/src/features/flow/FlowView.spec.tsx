// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

function groupToggle(container: HTMLElement, id: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-flow-group-toggle="${id}"]`)
  if (button === null) throw new Error(`Missing flow group toggle ${id}`)
  return button
}

function zoomValue(container: HTMLElement): HTMLElement {
  const value = container.querySelector<HTMLElement>('.dsh-flow__zoom-value')
  if (value === null) throw new Error('Missing flow zoom value')
  return value
}

function keyboardEvent(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
}

function wheelEvent(init: WheelEventInit): WheelEvent {
  return new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
}

function buttonByName(name: string): HTMLButtonElement {
  const button = screen.getByRole('button', { name })
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing button ${name}`)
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

  it('renders nested sub-invocation groups and collapses/expands descendants with focus restoration', () => {
    const { container } = renderView()
    expect(container.querySelectorAll('.dsh-flow__group')).toHaveLength(2)
    const workflowHeader = container.querySelector<HTMLElement>(
      '.dsh-flow__group-header[data-flow-group="workflow:wf-1"]',
    )
    const memberHeader = container.querySelector<HTMLElement>(
      '.dsh-flow__group-header[data-flow-group="workflow:wf-1:member:1"]',
    )
    expect(workflowHeader?.getAttribute('data-flow-group-depth')).toBe('0')
    expect(memberHeader?.getAttribute('data-flow-group-depth')).toBe('1')
    expect(within(workflowHeader!).getByText('Workflow run · audit')).toBeDefined()
    expect(within(memberHeader!).getByText('Workflow member · check')).toBeDefined()
    const workflowToggle = groupToggle(container, 'workflow:wf-1')
    expect(workflowToggle.getAttribute('aria-expanded')).toBe('true')
    expect(workflowToggle.getAttribute('aria-label')).toBe('Collapse Workflow run · audit')
    expect(container.querySelectorAll('[data-flow-node-id]')).toHaveLength(13)

    workflowToggle.focus()
    fireEvent.click(workflowToggle)
    const collapsedToggle = groupToggle(container, 'workflow:wf-1')
    expect(collapsedToggle.getAttribute('aria-expanded')).toBe('false')
    expect(collapsedToggle.getAttribute('aria-label')).toBe('Expand Workflow run · audit')
    expect(document.activeElement).toBe(collapsedToggle)
    expect(container.querySelector('[data-flow-node-id="workflow:wf-1"]')).not.toBeNull()
    expect(container.querySelector('[data-flow-node-id="workflow:wf-1:member:1"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-id="subagent:child-1"]')).toBeNull()
    expect(container.querySelectorAll('.dsh-flow__group')).toHaveLength(1)
    expect(container.querySelector('[data-flow-group="workflow:wf-1:member:1"]')).toBeNull()
    expect(container.querySelectorAll('[data-flow-node-id]')).toHaveLength(11)
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>('[data-flow-node-id]'))
        .map((button) => Number(button.style.gridRow))
        .sort((left, right) => left - right),
    ).toEqual(Array.from({ length: 11 }, (_, index) => index + 1))
    const collapsedEdges = Array.from(container.querySelectorAll('[data-flow-edge]'))
    expect(collapsedEdges.some((entry) => entry.getAttribute('data-flow-kind') === 'workflow-member')).toBe(
      false,
    )
    expect(collapsedEdges.some((entry) => entry.getAttribute('data-flow-kind') === 'member-child')).toBe(
      false,
    )
    expect(collapsedEdges.some((entry) => entry.getAttribute('data-flow-kind') === 'agent-workflow')).toBe(
      true,
    )
    for (const edge of collapsedEdges)
      expect(['workflow:wf-1:member:1', 'subagent:child-1']).not.toContain(edge.getAttribute('data-flow-to'))

    fireEvent.click(collapsedToggle)
    expect(groupToggle(container, 'workflow:wf-1').getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('[data-flow-node-id]')).toHaveLength(13)
    expect(container.querySelectorAll('.dsh-flow__group')).toHaveLength(2)

    fireEvent.click(groupToggle(container, 'workflow:wf-1:member:1'))
    expect(groupToggle(container, 'workflow:wf-1:member:1').getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-flow-node-id="workflow:wf-1:member:1"]')).not.toBeNull()
    expect(container.querySelector('[data-flow-node-id="subagent:child-1"]')).toBeNull()
    expect(container.querySelectorAll('[data-flow-node-id]')).toHaveLength(12)
    expect(
      Array.from(container.querySelectorAll('[data-flow-edge]')).some(
        (entry) => entry.getAttribute('data-flow-kind') === 'member-child',
      ),
    ).toBe(false)
    expect(
      Array.from(container.querySelectorAll('[data-flow-edge]')).some(
        (entry) => entry.getAttribute('data-flow-kind') === 'workflow-member',
      ),
    ).toBe(true)
  })

  it('clears a selected hidden node, keeps the list full-data, and resets groups on session change', () => {
    const view = renderView()
    const { container } = view
    fireEvent.click(nodeButton(container, 'subagent:child-1'))
    expect(screen.getByRole('region', { name: 'Details for Child one' })).toBeDefined()
    fireEvent.click(groupToggle(container, 'workflow:wf-1'))
    expect(screen.queryByRole('region', { name: 'Details for Child one' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(13)
    expect(list.querySelector('[data-flow-node-id="subagent:child-1"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(groupToggle(container, 'workflow:wf-1').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(zoomValue(container).textContent).toBe('120%')

    view.rerender(
      <FlowView
        sessionId="session-2"
        timeline={{
          nodes,
          sessionId: 'session-2',
          turnTimings: { '1': { startedAt: 500, endedAt: 5_000, endReason: 'completed' } },
        }}
        subagents={subagents}
      />,
    )
    expect(groupToggle(container, 'workflow:wf-1').getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.dsh-flow__group')).toHaveLength(2)
    expect(zoomValue(container).textContent).toBe('100%')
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

  it('zooms the diagram canvas only with bounded toolbar controls and accessible percentage', () => {
    const { container } = renderView()
    const canvas = container.querySelector<HTMLElement>('.dsh-flow__canvas')
    const frame = container.querySelector<HTMLElement>('.dsh-flow__canvas-frame')
    const headers = container.querySelector<HTMLElement>('.dsh-flow__headers')
    const toolbar = container.querySelector<HTMLElement>('.dsh-flow__toolbar')
    expect(canvas).not.toBeNull()
    expect(frame).not.toBeNull()
    expect(headers).not.toBeNull()
    expect(toolbar).not.toBeNull()
    if (canvas === null || frame === null || headers === null || toolbar === null) return

    const zoomIn = buttonByName('Zoom in')
    const zoomOut = buttonByName('Zoom out')
    const reset = buttonByName('Reset zoom to 100%')
    expect(zoomValue(container).textContent).toBe('100%')
    expect(zoomValue(container).getAttribute('aria-live')).toBe('polite')
    expect(zoomValue(container).getAttribute('aria-label')).toBe('Zoom 100%')
    expect(zoomOut.disabled).toBe(false)
    expect(reset.disabled).toBe(true)
    expect(canvas.style.transform).toBe('scale(1)')
    const initialWidth = Number.parseFloat(frame.style.width)
    const initialHeight = Number.parseFloat(frame.style.height)
    const initialCanvasWidth = canvas.style.width

    fireEvent.click(zoomIn)
    expect(zoomValue(container).textContent).toBe('110%')
    expect(zoomValue(container).getAttribute('aria-label')).toBe('Zoom 110%')
    expect(canvas.style.transform).toBe('scale(1.1)')
    expect(Number.parseFloat(frame.style.width)).toBeCloseTo(initialWidth * 1.1, 1)
    expect(Number.parseFloat(frame.style.height)).toBeCloseTo(initialHeight * 1.1, 1)
    expect(headers.style.width).toBe(frame.style.width)
    expect(headers.style.gridTemplateColumns).toContain('14.3rem')
    expect(canvas.style.width).toBe(initialCanvasWidth)
    expect(toolbar.style.transform).toBe('')
    expect(headers.style.transform).toBe('')

    fireEvent.click(reset)
    expect(zoomValue(container).textContent).toBe('100%')
    for (let index = 0; index < 10; index += 1) fireEvent.click(zoomOut)
    expect(zoomValue(container).textContent).toBe('50%')
    expect(zoomOut.disabled).toBe(true)
    expect(zoomIn.disabled).toBe(false)
    expect(reset.disabled).toBe(false)
    fireEvent.click(zoomOut)
    expect(zoomValue(container).textContent).toBe('50%')

    fireEvent.click(reset)
    for (let index = 0; index < 10; index += 1) fireEvent.click(zoomIn)
    expect(zoomValue(container).textContent).toBe('200%')
    expect(zoomIn.disabled).toBe(true)
    expect(zoomOut.disabled).toBe(false)
    fireEvent.click(zoomIn)
    expect(zoomValue(container).textContent).toBe('200%')
  })

  it('handles Ctrl/Cmd keyboard shortcuts only while the diagram is active and ignores editable targets', () => {
    const view = renderView()
    const { container } = view
    let event = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('110%')

    event = keyboardEvent({ key: '=', code: 'Equal', metaKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('120%')

    event = keyboardEvent({ key: '+', code: 'NumpadAdd', ctrlKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(zoomValue(container).textContent).toBe('130%')

    event = keyboardEvent({ key: '-', code: 'Minus', ctrlKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(zoomValue(container).textContent).toBe('120%')

    event = keyboardEvent({ key: '-', code: 'NumpadSubtract', metaKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(zoomValue(container).textContent).toBe('110%')

    event = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true, altKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(zoomValue(container).textContent).toBe('110%')

    const input = document.createElement('input')
    container.appendChild(input)
    event = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true })
    act(() => {
      input.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(zoomValue(container).textContent).toBe('110%')

    event = keyboardEvent({ key: '0', code: 'Digit0', ctrlKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('100%')

    event = keyboardEvent({ key: '0', code: 'Numpad0', metaKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(zoomValue(container).textContent).toBe('100%')

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(zoomValue(container).textContent).toBe('110%')
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(zoomValue(container).textContent).toBe('110%')
    expect(buttonByName('Zoom in').disabled).toBe(true)
    expect(buttonByName('Zoom out').disabled).toBe(true)
    expect(buttonByName('Reset zoom to 100%').disabled).toBe(true)
    event = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(zoomValue(container).textContent).toBe('110%')
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(zoomValue(container).textContent).toBe('110%')
    expect(buttonByName('Zoom in').disabled).toBe(false)

    view.unmount()
    event = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true })
    act(() => {
      window.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
  })

  it('zooms with Ctrl/Cmd wheel on the diagram viewport, preserves zoom across collapse/expand, and ignores wheel in list mode', () => {
    const { container } = renderView()
    const viewport = container.querySelector<HTMLElement>('.dsh-flow__viewport')
    const canvas = container.querySelector<HTMLElement>('.dsh-flow__canvas')
    const frame = container.querySelector<HTMLElement>('.dsh-flow__canvas-frame')
    expect(viewport).not.toBeNull()
    expect(canvas).not.toBeNull()
    expect(frame).not.toBeNull()
    if (viewport === null || canvas === null || frame === null) return

    let event = wheelEvent({ deltaY: -100 })
    act(() => {
      viewport.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(zoomValue(container).textContent).toBe('100%')

    event = wheelEvent({ deltaY: -100, ctrlKey: true })
    act(() => {
      viewport.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('110%')

    event = wheelEvent({ deltaY: 100, metaKey: true })
    act(() => {
      viewport.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('100%')

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(zoomValue(container).textContent).toBe('120%')
    const expandedWidth = Number.parseFloat(frame.style.width)
    const expandedHeight = Number.parseFloat(frame.style.height)
    fireEvent.click(groupToggle(container, 'workflow:wf-1'))
    expect(zoomValue(container).textContent).toBe('120%')
    expect(canvas.style.transform).toBe('scale(1.2)')
    expect(Number.parseFloat(frame.style.width)).toBeLessThan(expandedWidth)
    expect(Number.parseFloat(frame.style.height)).toBeLessThan(expandedHeight)
    fireEvent.click(groupToggle(container, 'workflow:wf-1'))
    expect(Number.parseFloat(frame.style.width)).toBeCloseTo(expandedWidth, 3)
    expect(Number.parseFloat(frame.style.height)).toBeCloseTo(expandedHeight, 3)

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    event = wheelEvent({ deltaY: -100, ctrlKey: true })
    act(() => {
      viewport.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(zoomValue(container).textContent).toBe('120%')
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
