// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubagentCatalog, SubagentView } from '@dsh-vscode/domain'
import type { AgentFlowProjection, TimelineNode, TimelineState } from '@dsh-vscode/timeline'
import { FlowView, type FlowViewProps } from './FlowView.js'

type LoadAgentFlow = NonNullable<FlowViewProps['loadAgentFlow']>
type LoadAgentChildren = NonNullable<FlowViewProps['loadAgentChildren']>

const subagents: readonly SubagentView[] = [
  {
    kind: 'child',
    id: 'superadmin0',
    name: 'superadmin0',
    label: 'Prepare parser',
    activity: 'inactive',
    parentSessionId: 'session-1',
    mode: 'one-shot',
    hasChildren: true,
  },
  {
    kind: 'child',
    id: 'superadmin1',
    name: 'superadmin1',
    label: 'Verify output',
    activity: 'running',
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
    timing: { stepStartTime: 1_000, firstTokenTime: 1_200, completedTime: 2_000 },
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
      name: 'shell',
      category: 'execution',
      title: 'shell',
      status: 'completed',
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
          members: [{ seq: 1, label: 'check', childId: 'superadmin0', status: 'completed' }],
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

const superadmin0Projection: AgentFlowProjection = {
  agents: [
    {
      id: 'agent:superadmin0',
      parentId: 'agent:session-1',
      name: 'zero-preset',
      label: 'Zero session title',
      status: 'inactive',
      depth: 1,
      sourceId: 'superadmin0',
    },
  ],
  nodes: [
    {
      id: 'agent:superadmin0',
      agentId: 'agent:superadmin0',
      kind: 'agent',
      role: 'agent',
      status: 'inactive',
      label: 'Zero session title',
      sourceId: 's0-agent-row',
    },
    {
      id: 'turn:s0',
      agentId: 'agent:superadmin0',
      kind: 'turn',
      role: 'agent',
      status: 'completed',
      turn: 1,
      startedAt: 700,
      endedAt: 900,
      sourceId: 's0-turn-row',
    },
    {
      id: 'model:s0',
      agentId: 'agent:superadmin0',
      kind: 'model',
      role: 'model',
      status: 'completed',
      label: 'deepseek-chat',
      turn: 1,
      step: 1,
      startedAt: 800,
      endedAt: 900,
      sourceId: 's0-model-row',
    },
    {
      id: 'tool:s0',
      agentId: 'agent:superadmin0',
      kind: 'tool',
      role: 'tool',
      status: 'completed',
      label: 'read_file',
      shortId: 's0',
      turn: 1,
      step: 1,
      sourceId: 's0-tool-row',
    },
  ],
  edges: [
    { id: 's0:turn-model', from: 'turn:s0', to: 'model:s0', kind: 'turn-model' },
    { id: 's0:model-tool', from: 'model:s0', to: 'tool:s0', kind: 'model-tool' },
  ],
  truncated: true,
}

const adminProjection: AgentFlowProjection = {
  agents: [
    {
      id: 'agent:admin',
      parentId: 'agent:superadmin0',
      name: 'admin',
      label: 'Check patch',
      status: 'running',
      depth: 2,
      sourceId: 'admin',
    },
  ],
  nodes: [
    {
      id: 'agent:admin',
      agentId: 'agent:admin',
      kind: 'agent',
      role: 'agent',
      status: 'running',
      label: 'Admin session',
      sourceId: 'admin-agent-row',
    },
    {
      id: 'turn:admin',
      agentId: 'agent:admin',
      kind: 'turn',
      role: 'agent',
      status: 'running',
      turn: 1,
      startedAt: 950,
    },
    {
      id: 'model:admin',
      agentId: 'agent:admin',
      kind: 'model',
      role: 'model',
      status: 'running',
      label: 'deepseek-chat',
      turn: 1,
      step: 1,
      startedAt: 960,
      sourceId: 'admin-model-row',
    },
  ],
  edges: [{ id: 'admin:turn-model', from: 'turn:admin', to: 'model:admin', kind: 'turn-model' }],
  truncated: false,
}

const superadmin1Projection: AgentFlowProjection = {
  agents: [
    {
      id: 'agent:superadmin1',
      parentId: 'agent:session-1',
      name: 'superadmin1',
      label: 'Verify output',
      status: 'running',
      depth: 1,
      sourceId: 'superadmin1',
    },
  ],
  nodes: [
    {
      id: 'agent:superadmin1',
      agentId: 'agent:superadmin1',
      kind: 'agent',
      role: 'agent',
      status: 'running',
      label: 'One session',
      sourceId: 's1-agent-row',
    },
    {
      id: 'turn:s1',
      agentId: 'agent:superadmin1',
      kind: 'turn',
      role: 'agent',
      status: 'running',
      turn: 1,
      startedAt: 1_200,
    },
    {
      id: 'model:s1',
      agentId: 'agent:superadmin1',
      kind: 'model',
      role: 'model',
      status: 'running',
      label: 'deepseek-chat',
      turn: 1,
      step: 1,
      startedAt: 1_300,
      sourceId: 's1-model-row',
    },
  ],
  edges: [{ id: 's1:turn-model', from: 'turn:s1', to: 'model:s1', kind: 'turn-model' }],
  truncated: false,
}

const projections: Readonly<Record<string, AgentFlowProjection>> = {
  superadmin0: superadmin0Projection,
  admin: adminProjection,
  superadmin1: superadmin1Projection,
}

const catalogs: Readonly<Record<string, SubagentCatalog>> = {
  superadmin0: {
    entries: [
      {
        kind: 'child',
        id: 'admin',
        name: 'admin',
        label: 'Check patch',
        activity: 'running',
        parentSessionId: 'superadmin0',
        mode: 'one-shot',
        hasChildren: false,
      },
    ],
    parentAvailable: true,
  },
  superadmin1: { entries: [], parentAvailable: true },
  admin: { entries: [], parentAvailable: true },
}

function deferred<T>(): {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function mockLoaders(): {
  readonly loadAgentFlow: ReturnType<typeof vi.fn<LoadAgentFlow>>
  readonly loadAgentChildren: ReturnType<typeof vi.fn<LoadAgentChildren>>
} {
  const loadAgentFlow = vi.fn<LoadAgentFlow>((sessionId, signal) => {
    void signal
    return Promise.resolve(projections[sessionId])
  })
  const loadAgentChildren = vi.fn<LoadAgentChildren>((sessionId, signal) => {
    void signal
    return Promise.resolve(catalogs[sessionId] ?? { entries: [], parentAvailable: true })
  })
  return { loadAgentFlow, loadAgentChildren }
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

async function renderLoadedView(overrides: Partial<FlowViewProps> = {}): Promise<{
  readonly view: ReturnType<typeof render>
  readonly loadAgentFlow: ReturnType<typeof vi.fn<LoadAgentFlow>>
  readonly loadAgentChildren: ReturnType<typeof vi.fn<LoadAgentChildren>>
}> {
  const loaders = mockLoaders()
  const view = renderView({
    loadAgentFlow: loaders.loadAgentFlow,
    loadAgentChildren: loaders.loadAgentChildren,
    ...overrides,
  })
  await waitFor(() => {
    expect(view.container.querySelector('[data-flow-node-id="model:s0"]')).not.toBeNull()
    expect(view.container.querySelector('[data-flow-node-id="model:admin"]')).not.toBeNull()
    expect(view.container.querySelector('[data-flow-node-id="model:s1"]')).not.toBeNull()
  })
  return { view, ...loaders }
}

function nodeButton(container: HTMLElement, id: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-flow-node-id="${id}"]`)
  if (button === null) throw new Error(`Missing flow node button ${id}`)
  return button
}

function nodeRow(container: HTMLElement, id: string): HTMLElement {
  const row = container.querySelector<HTMLElement>(`.dsh-flow__row[data-flow-node-row="${id}"]`)
  if (row === null) throw new Error(`Missing flow row ${id}`)
  return row
}

function toggle(container: HTMLElement, id: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-flow-node-toggle="${id}"]`)
  if (button === null) throw new Error(`Missing flow toggle ${id}`)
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

function expectNoLaneMarkup(container: HTMLElement): void {
  expect(container.querySelector('.dsh-flow__headers')).toBeNull()
  expect(
    container.querySelector(
      '[data-flow-lane], [data-flow-lane-head], [data-flow-lane-toggle], [data-flow-lane-column], [data-flow-edge], [data-flow-lineage]',
    ),
  ).toBeNull()
  expect(container.querySelector('.dsh-flow__edges')).toBeNull()
}

function expectNoDeepContent(container: HTMLElement): void {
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
}

afterEach(() => cleanup())

describe('FlowView nested vertical flow', () => {
  it('renders one vertical nested tree with model tools, PTC subcalls and no lanes or arrows', () => {
    const { container } = renderView({
      sessionTitle: 'Investigate parser',
      sessionPreset: 'standard',
      presets: [{ id: 'standard', trust: 'system', isDefault: true, name: 'Standard' }],
    })
    expectNoLaneMarkup(container)
    expect(screen.getByRole('group', { name: 'Agent flow diagram' })).toBeDefined()
    const context = container.querySelector<HTMLElement>('[data-flow-context="agent:session-1"]')
    expect(context?.textContent).toContain('Investigate parser')
    expect(screen.getByText('13 nodes')).toBeDefined()

    expect(nodeRow(container, 'turn:1').dataset.flowDepth).toBe('0')
    expect(nodeRow(container, 'turn:1').dataset.flowParentId).toBeUndefined()
    expect(nodeRow(container, 'model:a1').dataset.flowDepth).toBe('1')
    expect(nodeRow(container, 'model:a1').dataset.flowParentId).toBe('turn:1')
    expect(nodeRow(container, 'tool:t1').dataset.flowDepth).toBe('2')
    expect(nodeRow(container, 'tool:t1').dataset.flowParentId).toBe('model:a1')
    expect(nodeRow(container, 'tool:t2').dataset.flowDepth).toBe('3')
    expect(nodeRow(container, 'tool:t2').dataset.flowParentId).toBe('tool:t1')
    expect(nodeRow(container, 'user:u1').dataset.flowDepth).toBe('0')
    expect(nodeRow(container, 'workflow:wf-1').dataset.flowDepth).toBe('0')
    expect(nodeRow(container, 'workflow:wf-1:member:1').dataset.flowDepth).toBe('1')
    expect(nodeRow(container, 'workflow:wf-1:member:1').dataset.flowParentId).toBe('workflow:wf-1')
    expect(nodeRow(container, 'subagent:superadmin0').dataset.flowDepth).toBe('2')
    expect(nodeRow(container, 'subagent:superadmin0').dataset.flowParentId).toBe('workflow:wf-1:member:1')
    expect(nodeRow(container, 'subagent:superadmin1').dataset.flowDepth).toBe('0')
    expect(nodeRow(container, 'team:team-1').dataset.flowDepth).toBe('0')
    expect(nodeRow(container, 'team-member:team-1:member-1').dataset.flowDepth).toBe('1')
    expect(nodeRow(container, 'team-task:team-1:task-1').dataset.flowDepth).toBe('1')
    expect(nodeRow(container, 'team-message:team-1:message-1').dataset.flowDepth).toBe('1')

    const model = nodeButton(container, 'model:a1')
    expect(model.textContent).toContain('Model')
    expect(model.textContent).toContain('deepseek-chat')
    expect(model.textContent).toContain('Completed')
    expect(model.textContent).toContain('1s')
    expect(model.textContent).toContain('Input 10')
    expect(model.querySelector('.dsh-icon')).not.toBeNull()
    expect(nodeButton(container, 'tool:t1').textContent).toContain('shell · t1')
    expect(nodeButton(container, 'tool:t1').textContent).toContain('0s')
    expect(nodeButton(container, 'user:u1').textContent).toContain('User message')
    expect(nodeButton(container, 'turn:1').textContent).toContain('Turn 1')

    const branches = container.querySelectorAll('.dsh-flow__connector--branch')
    expect(branches.length).toBeGreaterThan(0)
    for (const branch of branches) {
      expect(branch.getAttribute('aria-hidden')).toBe('true')
    }
    expect(container.querySelector('[data-flow-connector="tool:t1"]')).not.toBeNull()
    expect(nodeRow(container, 'tool:t1').querySelectorAll('.dsh-flow__connector')).toHaveLength(2)
    expect(nodeRow(container, 'tool:t1').querySelector('[data-flow-connector="tool:t1"]')).not.toBeNull()
    expectNoDeepContent(container)
  })

  it('collapses and expands nested groups with focus restoration and row compaction', () => {
    const { container } = renderView()
    const modelToggle = toggle(container, 'model:a1')
    expect(modelToggle.getAttribute('aria-expanded')).toBe('true')
    expect(modelToggle.getAttribute('aria-label')).toBe('Collapse deepseek-chat')
    modelToggle.focus()
    fireEvent.click(modelToggle)
    const collapsed = toggle(container, 'model:a1')
    expect(collapsed.getAttribute('aria-expanded')).toBe('false')
    expect(collapsed.getAttribute('aria-label')).toBe('Expand deepseek-chat')
    expect(document.activeElement).toBe(collapsed)
    expect(nodeButton(container, 'model:a1')).toBeDefined()
    expect(container.querySelector('[data-flow-node-row="tool:t1"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-row="tool:t2"]')).toBeNull()
    const visibleRows = Array.from(container.querySelectorAll<HTMLElement>('.dsh-flow__row'))
    expect(visibleRows.every((row) => row.dataset.flowNodeRow !== 'tool:t1')).toBe(true)
    fireEvent.click(collapsed)
    expect(toggle(container, 'model:a1').getAttribute('aria-expanded')).toBe('true')
    expect(nodeButton(container, 'tool:t1')).toBeDefined()
    expect(nodeButton(container, 'tool:t2')).toBeDefined()

    const workflowToggle = toggle(container, 'workflow:wf-1')
    fireEvent.click(workflowToggle)
    expect(container.querySelector('[data-flow-node-row="workflow:wf-1:member:1"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-row="subagent:superadmin0"]')).toBeNull()
    expect(nodeButton(container, 'workflow:wf-1')).toBeDefined()
    expect(nodeButton(container, 'subagent:superadmin1')).toBeDefined()
    fireEvent.click(toggle(container, 'workflow:wf-1'))
    expect(nodeButton(container, 'workflow:wf-1:member:1')).toBeDefined()

    const teamToggle = toggle(container, 'team:team-1')
    fireEvent.click(teamToggle)
    expect(container.querySelector('[data-flow-node-row="team-member:team-1:member-1"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-row="team-task:team-1:task-1"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-row="team-message:team-1:message-1"]')).toBeNull()
    fireEvent.click(toggle(container, 'team:team-1'))
    expect(nodeButton(container, 'team-member:team-1:member-1')).toBeDefined()
    expectNoLaneMarkup(container)
  })

  it('clears a selected hidden descendant, keeps the list nested and full, and resets collapse state on session change', () => {
    const { container, rerender } = renderView()
    fireEvent.click(nodeButton(container, 'tool:t1'))
    expect(screen.getByRole('region', { name: 'Details for shell · t1' })).toBeDefined()
    fireEvent.click(toggle(container, 'model:a1'))
    expect(screen.queryByRole('region')).toBeNull()
    expect(container.querySelector('[data-flow-node-row="tool:t1"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(13)
    expect(list.querySelector('[data-flow-node-id="tool:t1"]')).not.toBeNull()
    expect(list.querySelector('[data-flow-node-id="tool:t2"]')).not.toBeNull()
    expect(list.querySelectorAll('[data-flow-node-toggle]')).toHaveLength(0)
    expect(list.querySelector('[data-flow-node-row="tool:t1"]')?.getAttribute('data-flow-depth')).toBe('2')
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(toggle(container, 'model:a1').getAttribute('aria-expanded')).toBe('false')

    rerender(
      <FlowView sessionId="session-2" timeline={{ sessionId: 'session-2', nodes }} subagents={subagents} />,
    )
    expect(toggle(container, 'model:a1').getAttribute('aria-expanded')).toBe('true')
    expectNoLaneMarkup(container)
  })

  it('shows actual labels, derivable facts, durations and omit unavailable rows in details and list', () => {
    const { container } = renderView({
      sessionTitle: 'Investigate parser',
      sessionPreset: 'standard',
      presets: [{ id: 'standard', trust: 'system', isDefault: true, name: 'Standard' }],
    })
    fireEvent.click(nodeButton(container, 'model:a1'))
    const modelDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(modelDetails.querySelector('.dsh-flow__details-title')?.textContent).toContain('deepseek-chat')
    expect(factValue(modelDetails, 'Agent')).toBe('Investigate parser')
    expect(factValue(modelDetails, 'ID')).toBe('model:a1')
    expect(factValue(modelDetails, 'Status')).toBe('Completed')
    expect(factValue(modelDetails, 'Model')).toBe('deepseek-chat')
    expect(factValue(modelDetails, 'Turn')).toBe('1')
    expect(factValue(modelDetails, 'Step')).toBe('1')
    expect(factValue(modelDetails, 'First token')).not.toBe('Unknown')
    expect(factValue(modelDetails, 'Duration')).toBe('1s')
    expect(factValue(modelDetails, 'Usage')).toContain('Input 10')
    for (const removed of ['Kind', 'Role', 'Label', 'Prompt', 'Response', 'Session', 'Job'])
      expect(within(modelDetails).queryByText(removed, { selector: 'dt' })).toBeNull()
    expect(modelDetails.textContent).not.toContain('Unknown')

    fireEvent.click(nodeButton(container, 'tool:t1'))
    const toolDetails = screen.getByRole('region', { name: 'Details for shell · t1' })
    expect(factValue(toolDetails, 'Step model')).toBe('deepseek-chat')
    expect(factValue(toolDetails, 'Duration')).toBe('0s')
    expect(within(toolDetails).queryByText('Usage', { selector: 'dt' })).toBeNull()
    expect(within(toolDetails).getByText(/Tool subcall/u)).toBeDefined()

    fireEvent.click(nodeButton(container, 'tool:t2'))
    const tool2Details = screen.getByRole('region', { name: 'Details for shell · t2' })
    expect(factValue(tool2Details, 'Step model')).toBe('deepseek-chat')
    expect(within(tool2Details).queryByText('Turn', { selector: 'dt' })).toBeNull()
    expect(within(tool2Details).queryByText('Step', { selector: 'dt' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    const modelRow = list.querySelector('[data-flow-node-id="model:a1"]')?.closest('li')
    expect(modelRow?.textContent).toContain('Agent: Investigate parser')
    expect(modelRow?.textContent).toContain('Model: deepseek-chat')
    expect(modelRow?.textContent).toContain('Duration: 1s')
    expect(modelRow?.textContent).toContain('Relations')
    expect(modelRow?.getAttribute('data-flow-depth')).toBe('1')
    expect(modelRow?.textContent).not.toContain('Unknown')
    expect(modelRow?.textContent).not.toContain('Kind:')
    expect(modelRow?.textContent).not.toContain('Role:')
    expect(modelRow?.textContent).not.toContain('Label:')
  })

  it('discovers nested child agents recursively and nests child timelines under spawn roots and synthetic spawns', async () => {
    const { view, loadAgentFlow, loadAgentChildren } = await renderLoadedView()
    const { container } = view
    expectNoLaneMarkup(container)
    expect(screen.getByText('21 nodes')).toBeDefined()

    expect(nodeRow(container, 'workflow:wf-1').dataset.flowDepth).toBe('0')
    expect(nodeRow(container, 'workflow:wf-1:member:1')).toMatchObject({
      dataset: { flowDepth: '1', flowParentId: 'workflow:wf-1' },
    })
    expect(nodeRow(container, 'subagent:superadmin0')).toMatchObject({
      dataset: { flowDepth: '2', flowParentId: 'workflow:wf-1:member:1' },
    })
    expect(nodeRow(container, 'turn:s0')).toMatchObject({
      dataset: { flowDepth: '3', flowParentId: 'subagent:superadmin0' },
    })
    expect(nodeRow(container, 'model:s0')).toMatchObject({
      dataset: { flowDepth: '4', flowParentId: 'turn:s0' },
    })
    expect(nodeRow(container, 'tool:s0')).toMatchObject({
      dataset: { flowDepth: '5', flowParentId: 'model:s0' },
    })
    expect(nodeRow(container, 'spawn:agent:admin')).toMatchObject({
      dataset: { flowDepth: '3', flowParentId: 'subagent:superadmin0' },
    })
    expect(nodeButton(container, 'spawn:agent:admin').textContent).toContain('admin · Check patch')
    expect(nodeRow(container, 'turn:admin')).toMatchObject({
      dataset: { flowDepth: '4', flowParentId: 'spawn:agent:admin' },
    })
    expect(nodeRow(container, 'model:admin')).toMatchObject({
      dataset: { flowDepth: '5', flowParentId: 'turn:admin' },
    })
    expect(nodeRow(container, 'subagent:superadmin1').dataset.flowDepth).toBe('0')
    expect(nodeRow(container, 'turn:s1')).toMatchObject({
      dataset: { flowDepth: '1', flowParentId: 'subagent:superadmin1' },
    })
    expect(nodeRow(container, 'model:s1')).toMatchObject({
      dataset: { flowDepth: '2', flowParentId: 'turn:s1' },
    })
    const childStatus = container.querySelector<HTMLElement>('[data-flow-child-status="agent:superadmin0"]')
    expect(childStatus?.textContent).toContain('Only the latest bounded page of this child agent')
    for (const rawId of ['superadmin0', 'superadmin1', 'admin']) {
      expect(loadAgentFlow).toHaveBeenCalledWith(rawId, expect.any(AbortSignal))
      expect(loadAgentChildren).toHaveBeenCalledWith(rawId, expect.any(AbortSignal))
    }
    expectNoLaneMarkup(container)

    const callsBefore = loadAgentFlow.mock.calls.length
    const extraNode: TimelineNode = {
      kind: 'user-message',
      id: 'u2',
      markdown: 'live root message',
      source: 'user',
    }
    view.rerender(
      <FlowView
        sessionId="session-1"
        timeline={{ ...timeline, nodes: [...nodes, extraNode] }}
        subagents={subagents}
        loadAgentFlow={loadAgentFlow}
        loadAgentChildren={loadAgentChildren}
      />,
    )
    await waitFor(() => expect(container.querySelector('[data-flow-node-id="user:u2"]')).not.toBeNull())
    expect(container.querySelector('[data-flow-node-id="model:admin"]')).not.toBeNull()
    expect(loadAgentFlow.mock.calls.length).toBe(callsBefore)
    expectNoDeepContent(container)
  })

  it('renders the root immediately while a child loads, and shows inline loading and child projection', async () => {
    const s0 = deferred<AgentFlowProjection>()
    const loaders = mockLoaders()
    const loadAgentFlow = vi.fn<LoadAgentFlow>((sessionId, signal) => {
      if (sessionId === 'superadmin0') return s0.promise
      return loaders.loadAgentFlow(sessionId, signal)
    })
    const { container } = renderView({
      loadAgentFlow,
      loadAgentChildren: loaders.loadAgentChildren,
    })
    expect(nodeButton(container, 'user:u1')).toBeDefined()
    const spawnRow = nodeRow(container, 'subagent:superadmin0')
    expect(spawnRow.querySelector('[data-flow-child-status="agent:superadmin0"]')?.textContent).toContain(
      'Loading child agent',
    )
    expect(container.querySelector('[data-flow-node-id="model:s0"]')).toBeNull()
    await act(async () => {
      s0.resolve(superadmin0Projection)
      await s0.promise
    })
    await waitFor(() => {
      expect(nodeButton(container, 'model:s0')).toBeDefined()
      expect(container.querySelector('[data-flow-node-id="model:admin"]')).not.toBeNull()
    })
    expect(
      nodeRow(container, 'subagent:superadmin0').querySelector('[data-flow-child-status]')?.textContent,
    ).toContain('Only the latest bounded page of this child agent')
  })

  it('shows a safe inline child error and retries that failed read', async () => {
    let fail = true
    const loaders = mockLoaders()
    const loadAgentFlow = vi.fn<LoadAgentFlow>((sessionId, signal) => {
      if (sessionId === 'superadmin0' && fail) {
        return Promise.reject(
          Object.assign(new Error('raw host diagnostic PROMPT_BODY_SECRET'), {
            code: 'PERMISSION_DENIED',
          }),
        )
      }
      return loaders.loadAgentFlow(sessionId, signal)
    })
    const { container } = renderView({
      loadAgentFlow,
      loadAgentChildren: loaders.loadAgentChildren,
    })
    await waitFor(() => {
      const status = nodeRow(container, 'subagent:superadmin0').querySelector<HTMLElement>(
        '[data-flow-child-status="agent:superadmin0"]',
      )
      expect(status?.textContent).toContain('not in the loaded subagent catalogue')
    })
    expect(nodeButton(container, 'user:u1')).toBeDefined()
    expect(container.textContent).not.toContain('raw host diagnostic')
    expect(container.textContent).not.toContain('PROMPT_BODY_SECRET')
    fail = false
    const retry = nodeRow(container, 'subagent:superadmin0').querySelector<HTMLButtonElement>(
      '[data-flow-child-retry="agent:superadmin0"]',
    )
    expect(retry?.getAttribute('aria-label')).toBe('Retry superadmin0 · Prepare parser')
    fireEvent.click(retry!)
    await waitFor(() => {
      expect(nodeButton(container, 'model:s0')).toBeDefined()
      expect(container.querySelector('[data-flow-node-id="model:admin"]')).not.toBeNull()
    })
    expect(nodeRow(container, 'subagent:superadmin0').querySelector('[data-flow-child-retry]')).toBeNull()
    expect(
      nodeRow(container, 'subagent:superadmin0').querySelector('[data-flow-child-status="agent:superadmin0"]')
        ?.textContent,
    ).toContain('Only the latest bounded page of this child agent')
    expect(
      loadAgentFlow.mock.calls.filter(([sessionId]) => sessionId === 'superadmin0').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('refreshes child discovery and root catalogue on demand and clears selection', async () => {
    const { view, loadAgentFlow, loadAgentChildren } = await renderLoadedView()
    const { container } = view
    fireEvent.click(nodeButton(container, 'model:a1'))
    expect(screen.getByRole('region', { name: 'Details for deepseek-chat' })).toBeDefined()
    const before = loadAgentFlow.mock.calls.length
    fireEvent.click(buttonByName('Refresh'))
    expect(screen.queryByRole('region')).toBeNull()
    await waitFor(() => expect(loadAgentFlow.mock.calls.length).toBeGreaterThan(before))
    expect(loadAgentChildren).toHaveBeenCalledWith('session-1', expect.any(AbortSignal))
    await waitFor(() => expect(nodeButton(container, 'model:s0')).toBeDefined())
    expect(nodeButton(container, 'model:admin')).toBeDefined()
  })

  it('aborts child reads on unmount and ignores stale results after a session switch', async () => {
    const pending = deferred<AgentFlowProjection>()
    let capturedSignal: AbortSignal | undefined
    const loaders = mockLoaders()
    const loadAgentFlow = vi.fn<LoadAgentFlow>((sessionId, signal) => {
      if (sessionId === 'superadmin0') {
        capturedSignal = signal
        return pending.promise
      }
      return loaders.loadAgentFlow(sessionId, signal)
    })
    const view = renderView({
      loadAgentFlow,
      loadAgentChildren: loaders.loadAgentChildren,
    })
    await waitFor(() => expect(capturedSignal).toBeDefined())
    view.unmount()
    expect(capturedSignal?.aborted).toBe(true)

    const switchPending = deferred<AgentFlowProjection>()
    let switchSignal: AbortSignal | undefined
    const switchLoaders = mockLoaders()
    const switchLoadAgentFlow = vi.fn<LoadAgentFlow>((sessionId, signal) => {
      if (sessionId === 'superadmin0') {
        switchSignal = signal
        return switchPending.promise
      }
      return switchLoaders.loadAgentFlow(sessionId, signal)
    })
    const switched = render(
      <FlowView
        sessionId="session-1"
        timeline={timeline}
        subagents={subagents}
        loadAgentFlow={switchLoadAgentFlow}
        loadAgentChildren={switchLoaders.loadAgentChildren}
      />,
    )
    await waitFor(() => expect(switchSignal).toBeDefined())
    switched.rerender(
      <FlowView
        sessionId="session-2"
        timeline={{ sessionId: 'session-2', nodes: [] }}
        subagents={[]}
        loadAgentFlow={switchLoadAgentFlow}
        loadAgentChildren={switchLoaders.loadAgentChildren}
      />,
    )
    expect(switchSignal?.aborted).toBe(true)
    await act(async () => {
      switchPending.resolve(superadmin0Projection)
      await switchPending.promise
    })
    expect(switched.container.querySelector('[data-flow-node-row="subagent:superadmin0"]')).toBeNull()
    expect(switched.container.querySelector('[data-flow-node-id="model:s0"]')).toBeNull()
    switched.unmount()
  })

  it('keeps selection and details in the nested list and disables reveal for child-session nodes', async () => {
    const onShowInConversation = vi.fn()
    const { view } = await renderLoadedView({ onShowInConversation })
    const { container } = view
    fireEvent.click(nodeButton(container, 'model:s0'))
    const childDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(factValue(childDetails, 'Agent')).toBe('superadmin0 · Prepare parser')
    const childLink = within(childDetails).getByRole('button', { name: 'Show in conversation' })
    expect(childLink.hasAttribute('disabled')).toBe(true)
    expect(
      within(childDetails).getByText(
        'This node belongs to a child agent session and cannot be shown in the current conversation.',
      ),
    ).toBeDefined()

    fireEvent.click(nodeButton(container, 'tool:t1'))
    const rootDetails = screen.getByRole('region', { name: 'Details for shell · t1' })
    const rootLink = within(rootDetails).getByRole('button', { name: 'Show in conversation' })
    expect(rootLink.hasAttribute('disabled')).toBe(false)
    fireEvent.click(rootLink)
    expect(onShowInConversation).toHaveBeenCalledWith('t1')

    fireEvent.click(nodeButton(container, 'spawn:agent:admin'))
    const spawnDetails = screen.getByRole('region', { name: 'Details for admin · Check patch' })
    expect(factValue(spawnDetails, 'Agent')).toBe('admin · Check patch')
    expect(
      within(spawnDetails).getByRole('button', { name: 'Show in conversation' }).hasAttribute('disabled'),
    ).toBe(true)

    fireEvent.click(nodeButton(container, 'subagent:superadmin0'))
    const memberDetails = screen.getByRole('region', {
      name: 'Details for superadmin0 · Prepare parser',
    })
    expect(
      within(memberDetails).getByText(
        'This node belongs to a child agent session and cannot be shown in the current conversation.',
      ),
    ).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(21)
    const modelRow = list.querySelector('[data-flow-node-id="model:s0"]')?.closest('li')
    expect(modelRow?.textContent).toContain('Agent: superadmin0 · Prepare parser')
    expect(modelRow?.getAttribute('data-flow-depth')).toBe('4')
    const adminRow = list.querySelector('[data-flow-node-id="model:admin"]')?.closest('li')
    expect(adminRow?.textContent).toContain('Agent: admin · Check patch')
    expect(adminRow?.getAttribute('data-flow-depth')).toBe('5')
    expect(list.querySelector('[data-flow-node-toggle]')).toBeNull()
    fireEvent.click(list.querySelector<HTMLButtonElement>('[data-flow-node-id="model:s0"]')!)
    const listDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(
      within(listDetails).getByRole('button', { name: 'Show in conversation' }).hasAttribute('disabled'),
    ).toBe(true)
  })

  it('selects with click and keyboard, closes on Escape, moves with arrows and restores focus', () => {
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

  it('zooms the vertical flow with bounded controls, shortcuts and wheel while preserving state', () => {
    const { container } = renderView()
    const chart = container.querySelector<HTMLElement>('.dsh-flow__chart')
    const viewport = container.querySelector<HTMLElement>('.dsh-flow__viewport')
    expect(chart).not.toBeNull()
    expect(viewport).not.toBeNull()
    if (chart === null || viewport === null) return
    const zoomIn = buttonByName('Zoom in')
    const zoomOut = buttonByName('Zoom out')
    const reset = buttonByName('Reset zoom to 100%')
    expect(zoomValue(container).textContent).toBe('100%')
    expect(chart.getAttribute('data-flow-zoom')).toBe('100')
    expect(chart.style.zoom).toBe('1')
    fireEvent.click(zoomIn)
    expect(zoomValue(container).textContent).toBe('110%')
    expect(chart.getAttribute('data-flow-zoom')).toBe('110')
    expect(chart.style.zoom).toBe('1.1')
    fireEvent.click(toggle(container, 'model:a1'))
    expect(zoomValue(container).textContent).toBe('110%')
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(buttonByName('Zoom in').disabled).toBe(true)
    expect(buttonByName('Zoom out').disabled).toBe(true)
    expect(buttonByName('Reset zoom to 100%').disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(zoomValue(container).textContent).toBe('110%')

    let keyEvent = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true })
    act(() => {
      document.body.dispatchEvent(keyEvent)
    })
    expect(keyEvent.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('120%')
    const wheel = wheelEvent({ deltaY: -100, metaKey: true })
    act(() => {
      viewport.dispatchEvent(wheel)
    })
    expect(wheel.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('130%')
    keyEvent = keyboardEvent({ key: '0', code: 'Digit0', ctrlKey: true })
    act(() => {
      document.body.dispatchEvent(keyEvent)
    })
    expect(keyEvent.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('100%')
    for (let index = 0; index < 10; index += 1) fireEvent.click(zoomOut)
    expect(zoomValue(container).textContent).toBe('50%')
    expect(zoomOut.disabled).toBe(true)
    fireEvent.click(reset)
    for (let index = 0; index < 10; index += 1) fireEvent.click(zoomIn)
    expect(zoomValue(container).textContent).toBe('200%')
    expect(zoomIn.disabled).toBe(true)
  })

  it('renders empty and truncated states with caps', () => {
    const empty = render(
      <FlowView sessionId="session-1" timeline={{ sessionId: 'session-1', nodes: [] }} subagents={[]} />,
    )
    expect(screen.getByText('No agent activity in this conversation yet.')).toBeDefined()
    empty.unmount()

    const manyNodes: TimelineNode[] = Array.from({ length: 513 }, (_value, index) => ({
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
    expect(screen.getByText(/nodes$/u).textContent).toMatch(/\d+ nodes/u)
    truncated.unmount()
  })
})
