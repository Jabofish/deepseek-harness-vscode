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
  edges: [{ id: 's0:model-tool', from: 'model:s0', to: 'tool:s0', kind: 'model-tool' }],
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
  edges: [],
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
  edges: [],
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

function laneHead(container: HTMLElement, agentId: string): HTMLElement {
  const head = container.querySelector<HTMLElement>(`[data-flow-lane-head="${agentId}"]`)
  if (head === null) throw new Error(`Missing lane header ${agentId}`)
  return head
}

function laneToggle(container: HTMLElement, agentId: string): HTMLButtonElement {
  const toggle = container.querySelector<HTMLButtonElement>(
    `[data-flow-lane-head="${agentId}"] [data-flow-lane-toggle]`,
  )
  if (toggle === null) throw new Error(`Missing lane toggle ${agentId}`)
  return toggle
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

function laneOrder(container: HTMLElement): readonly (readonly [string, string | null])[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-flow-lane-head]')).map(
    (head) => [head.dataset.flowLaneHead ?? '', head.dataset.flowLaneColumn ?? null] as const,
  )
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

describe('FlowView swimlanes', () => {
  it('renders agent-instance lanes, owning-lane cards, PTC groups and cross-lane lineage arrows', () => {
    const { container } = renderView({
      sessionTitle: 'Investigate parser',
      sessionPreset: 'standard',
      presets: [{ id: 'standard', trust: 'system', isDefault: true, name: 'Standard' }],
    })
    expect(laneOrder(container)).toEqual([
      ['agent:session-1', '0'],
      ['agent:superadmin0', '1'],
      ['agent:superadmin1', '2'],
    ])
    expect(laneHead(container, 'agent:session-1').textContent).toContain('Investigate parser')
    expect(laneHead(container, 'agent:session-1').querySelector('.dsh-icon')).not.toBeNull()
    expect(laneHead(container, 'agent:superadmin0').textContent).toContain('superadmin0 · Prepare parser')
    expect(laneHead(container, 'agent:superadmin0').getAttribute('data-flow-lane-depth')).toBe('1')
    expect(laneHead(container, 'agent:superadmin1').textContent).toContain('superadmin1 · Verify output')
    expect(
      container.querySelector('[data-flow-lane-head="agent:session-1"] [data-flow-lane-toggle]'),
    ).toBeNull()
    expect(laneToggle(container, 'agent:superadmin0').getAttribute('aria-expanded')).toBe('true')

    const rootUser = nodeButton(container, 'user:u1')
    expect(rootUser.getAttribute('data-flow-agent-id')).toBe('agent:session-1')
    expect(rootUser.style.gridColumn).toBe('1')
    expect(nodeButton(container, 'tool:t1').textContent).toContain('shell · t1')
    const member = nodeButton(container, 'workflow:wf-1:member:1')
    expect(member.getAttribute('data-flow-agent-id')).toBe('agent:superadmin0')
    expect(member.style.gridColumn).toBe('2')
    expect(member.textContent).toContain('check')
    expect(container.querySelector('[data-flow-node-id="agent:session-1"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-id="subagent:superadmin0"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-id="subagent:superadmin1"]')).toBeNull()
    expect(screen.getByText('14 nodes')).toBeDefined()

    const lineage = Array.from(container.querySelectorAll<SVGGElement>('[data-flow-lineage]'))
    expect(
      lineage.map((entry) => [
        entry.getAttribute('data-flow-from-agent'),
        entry.getAttribute('data-flow-to-agent'),
        entry.getAttribute('data-flow-kind'),
      ]),
    ).toEqual([
      ['agent:session-1', 'agent:superadmin0', 'workflow-member'],
      ['agent:session-1', 'agent:superadmin1', 'agent-subagent'],
    ])
    for (const edge of lineage) {
      expect(edge.querySelector('path')?.getAttribute('d')).toMatch(
        /^M -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?(?: [HV] -?\d+(?:\.\d+)?)+$/u,
      )
      expect(edge.querySelector('title')?.textContent).toMatch(
        /Investigate parser → superadmin(?:0 · Prepare parser|1 · Verify output)/u,
      )
    }
    const edges = Array.from(container.querySelectorAll('[data-flow-edge]'))
    expect(new Set(edges.map((edge) => edge.getAttribute('data-flow-kind')))).toEqual(
      new Set(['model-tool', 'tool-subcall', 'task-owner', 'message-target']),
    )
    for (const edge of edges) expect(edge.querySelector('path')?.getAttribute('d')).toMatch(/^M /u)

    const groups = container.querySelectorAll('.dsh-flow__group')
    expect(groups).toHaveLength(1)
    expect(container.querySelector('[data-flow-group="workflow:wf-1"]')).toBeNull()
    expect(container.querySelector('[data-flow-group="tool:t1"]')).not.toBeNull()
    expect(
      within(
        container.querySelector<HTMLElement>('.dsh-flow__group-header[data-flow-group="tool:t1"]')!,
      ).getByText('Tool call · shell · t1'),
    ).toBeDefined()
    expectNoDeepContent(container)
  })

  it('shows actual labels and derivable facts in details and the complete list', () => {
    const { container } = renderView({
      sessionTitle: 'Investigate parser',
      sessionPreset: 'standard',
      presets: [{ id: 'standard', trust: 'system', isDefault: true, name: 'Standard' }],
    })
    expect(nodeButton(container, 'user:u1').textContent).toContain('User message')
    expect(nodeButton(container, 'turn:1').textContent).toContain('Turn 1')
    expect(nodeButton(container, 'model:a1').textContent).toContain('deepseek-chat')

    fireEvent.click(nodeButton(container, 'model:a1'))
    const modelDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(factValue(modelDetails, 'Agent lane')).toBe('Investigate parser')
    expect(modelDetails.querySelector('.dsh-flow__details-title')?.textContent).toContain('deepseek-chat')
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
    expect(factValue(toolDetails, 'Agent lane')).toBe('Investigate parser')
    expect(factValue(toolDetails, 'Step model')).toBe('deepseek-chat')
    expect(factValue(toolDetails, 'Duration')).toBe('0s')
    expect(within(toolDetails).queryByText('Usage', { selector: 'dt' })).toBeNull()
    expect(within(toolDetails).getByText(/Tool subcall/u)).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(14)
    const modelRow = list.querySelector('[data-flow-node-id="model:a1"]')?.closest('li')
    expect(modelRow?.textContent).toContain('Agent lane: Investigate parser')
    expect(modelRow?.textContent).toContain('Model: deepseek-chat')
    expect(modelRow?.textContent).toContain('Duration: 1s')
    expect(modelRow?.textContent).not.toContain('Unknown')
    expect(modelRow?.textContent).toContain('Relations')
    expect(modelRow?.textContent).not.toContain('Kind:')
    expect(modelRow?.textContent).not.toContain('Role:')
    expect(modelRow?.textContent).not.toContain('Label:')
  })

  it('discovers nested children recursively and merges child projections into ordered lanes', async () => {
    const { view, loadAgentFlow, loadAgentChildren } = await renderLoadedView()
    const { container } = view
    expect(laneOrder(container)).toEqual([
      ['agent:session-1', '0'],
      ['agent:superadmin0', '1'],
      ['agent:admin', '2'],
      ['agent:superadmin1', '3'],
    ])
    expect(laneHead(container, 'agent:superadmin0').getAttribute('data-flow-lane-depth')).toBe('1')
    expect(laneHead(container, 'agent:admin').getAttribute('data-flow-lane-depth')).toBe('2')
    expect(laneHead(container, 'agent:admin').textContent).toContain('admin · Check patch')
    expect(laneHead(container, 'agent:superadmin1').getAttribute('data-flow-lane-depth')).toBe('1')
    expect(nodeButton(container, 'model:s0').style.gridColumn).toBe('2')
    expect(nodeButton(container, 'model:admin').style.gridColumn).toBe('3')
    expect(nodeButton(container, 'model:s1').style.gridColumn).toBe('4')
    expect(nodeButton(container, 'model:a1').style.gridColumn).toBe('1')
    expect(nodeButton(container, 'model:admin').getAttribute('data-flow-agent-id')).toBe('agent:admin')
    expect(container.textContent).toContain('Only the latest bounded page of this child agent')
    expect(screen.getByText('24 nodes')).toBeDefined()

    for (const rawId of ['superadmin0', 'superadmin1', 'admin']) {
      expect(loadAgentFlow).toHaveBeenCalledWith(rawId, expect.any(AbortSignal))
      expect(loadAgentChildren).toHaveBeenCalledWith(rawId, expect.any(AbortSignal))
    }
    const lineage = Array.from(container.querySelectorAll<SVGGElement>('[data-flow-lineage]'))
    expect(
      lineage.map((entry) => [
        entry.getAttribute('data-flow-from-agent'),
        entry.getAttribute('data-flow-to-agent'),
        entry.getAttribute('data-flow-kind'),
      ]),
    ).toEqual([
      ['agent:session-1', 'agent:superadmin0', 'workflow-member'],
      ['agent:superadmin0', 'agent:admin', 'agent-subagent'],
      ['agent:session-1', 'agent:superadmin1', 'agent-subagent'],
    ])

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

  it('renders the root immediately while child lanes load, then shows the child projection', async () => {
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
    const s0Head = laneHead(container, 'agent:superadmin0')
    expect(s0Head.textContent).toContain('Loading lane')
    expect(container.querySelector('[data-flow-node-id="model:s0"]')).toBeNull()
    await act(async () => {
      s0.resolve(superadmin0Projection)
      await s0.promise
    })
    await waitFor(() => {
      expect(nodeButton(container, 'model:s0')).toBeDefined()
      expect(container.querySelector('[data-flow-node-id="model:admin"]')).not.toBeNull()
    })
    expect(laneHead(container, 'agent:superadmin0').textContent).not.toContain('Loading lane')
    expect(container.textContent).toContain('Only the latest bounded page of this child agent')
  })

  it('shows a safe per-lane error and retries only that failed child read', async () => {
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
      expect(
        within(laneHead(container, 'agent:superadmin0')).getByText(/not in the loaded subagent catalogue/u),
      ).toBeDefined()
    })
    expect(nodeButton(container, 'user:u1')).toBeDefined()
    expect(container.textContent).not.toContain('raw host diagnostic')
    expect(container.textContent).not.toContain('PROMPT_BODY_SECRET')
    fail = false
    fireEvent.click(
      within(laneHead(container, 'agent:superadmin0')).getByRole('button', {
        name: 'Retry superadmin0 · Prepare parser',
      }),
    )
    await waitFor(() => {
      expect(nodeButton(container, 'model:s0')).toBeDefined()
      expect(container.querySelector('[data-flow-node-id="model:admin"]')).not.toBeNull()
    })
    expect(
      within(laneHead(container, 'agent:superadmin0')).queryByText(/not in the loaded subagent catalogue/u),
    ).toBeNull()
    expect(
      loadAgentFlow.mock.calls.filter(([sessionId]) => sessionId === 'superadmin0').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('refreshes child discovery on demand and clears a selected node before reloading', async () => {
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
    expect(container.querySelector('[data-flow-lane-head="agent:superadmin0"]')?.textContent).not.toContain(
      'Loading lane',
    )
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
    expect(switched.container.querySelector('[data-flow-lane-head="agent:superadmin0"]')).toBeNull()
    expect(switched.container.querySelector('[data-flow-node-id="model:s0"]')).toBeNull()
    switched.unmount()
  })

  it('collapses a child lane, hides its own and descendant nodes, compacts columns/rows and keeps the list complete', async () => {
    const { view } = await renderLoadedView()
    const { container } = view
    fireEvent.click(nodeButton(container, 'model:s0'))
    expect(screen.getByRole('region', { name: 'Details for deepseek-chat' })).toBeDefined()
    const toggle = laneToggle(container, 'agent:superadmin0')
    toggle.focus()
    fireEvent.click(toggle)
    const collapsed = laneToggle(container, 'agent:superadmin0')
    expect(collapsed.getAttribute('aria-expanded')).toBe('false')
    expect(collapsed.getAttribute('aria-label')).toContain('Expand superadmin0 · Prepare parser')
    expect(document.activeElement).toBe(collapsed)
    expect(screen.queryByRole('region')).toBeNull()

    expect(laneOrder(container)).toEqual([
      ['agent:session-1', '0'],
      ['agent:superadmin0', '1'],
      ['agent:superadmin1', '2'],
    ])
    for (const hidden of [
      'model:s0',
      'turn:s0',
      'tool:s0',
      'model:admin',
      'turn:admin',
      'workflow:wf-1:member:1',
    ])
      expect(container.querySelector(`[data-flow-node-id="${hidden}"]`), hidden).toBeNull()
    expect(nodeButton(container, 'model:s1')).toBeDefined()
    expect(nodeButton(container, 'user:u1')).toBeDefined()
    const lineage = Array.from(container.querySelectorAll<SVGGElement>('[data-flow-lineage]'))
    expect(lineage.map((entry) => entry.getAttribute('data-flow-to-agent'))).toEqual([
      'agent:superadmin0',
      'agent:superadmin1',
    ])
    const rows = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-flow-node-id]'))
      .map((button) => Number.parseInt(button.style.gridRow, 10))
      .sort((left, right) => left - right)
    expect(rows).toEqual(Array.from({ length: rows.length }, (_value, index) => index + 1))

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(24)
    expect(list.querySelector('[data-flow-node-id="model:s0"]')).not.toBeNull()
    expect(list.querySelector('[data-flow-node-id="model:admin"]')).not.toBeNull()
    expect(list.querySelector('[data-flow-lane-toggle]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(laneToggle(container, 'agent:superadmin0').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(laneToggle(container, 'agent:superadmin0'))
    expect(laneToggle(container, 'agent:superadmin0').getAttribute('aria-expanded')).toBe('true')
    expect(nodeButton(container, 'model:admin')).toBeDefined()
    expect(laneHead(container, 'agent:admin')).toBeDefined()
  })

  it('keeps reveal on current-session nodes, explains disabled child-session nodes, and exposes lane-header details', async () => {
    const onShowInConversation = vi.fn()
    const { view } = await renderLoadedView({ onShowInConversation })
    const { container } = view
    fireEvent.click(nodeButton(container, 'model:s0'))
    const childDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(factValue(childDetails, 'Agent lane')).toBe('superadmin0 · Prepare parser')
    const disabled = within(childDetails).getByRole('button', { name: 'Show in conversation' })
    expect(disabled.hasAttribute('disabled')).toBe(true)
    expect(
      within(childDetails).getByText(
        'This node belongs to a child agent session and cannot be shown in the current conversation.',
      ),
    ).toBeDefined()

    fireEvent.click(nodeButton(container, 'tool:t1'))
    const rootDetails = screen.getByRole('region', { name: 'Details for shell · t1' })
    const enabled = within(rootDetails).getByRole('button', { name: 'Show in conversation' })
    expect(enabled.hasAttribute('disabled')).toBe(false)
    fireEvent.click(enabled)
    expect(onShowInConversation).toHaveBeenCalledWith('t1')

    fireEvent.click(
      within(laneHead(container, 'agent:superadmin0')).getByRole('button', {
        name: 'Show details for superadmin0 · Prepare parser',
      }),
    )
    const laneDetails = screen.getByRole('region', { name: 'Details for Zero session title' })
    expect(factValue(laneDetails, 'Agent lane')).toBe('superadmin0 · Prepare parser')
    expect(
      within(laneDetails).getByRole('button', { name: 'Show in conversation' }).hasAttribute('disabled'),
    ).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(24)
    const adminRow = list.querySelector('[data-flow-node-id="model:admin"]')?.closest('li')
    expect(adminRow?.textContent).toContain('Agent lane: admin · Check patch')
    expect(adminRow?.textContent).toContain('Relations')
    expect(list.querySelector('[data-flow-lane-toggle]')).toBeNull()
  })

  it('selects with click and keyboard, closes on Escape, and returns focus to the opener', () => {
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

    const laneDetails = within(laneHead(container, 'agent:superadmin0')).getByRole('button', {
      name: 'Show details for superadmin0 · Prepare parser',
    })
    laneDetails.focus()
    fireEvent.click(laneDetails)
    expect(screen.getByRole('region')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(screen.queryByRole('region')).toBeNull()
    expect(document.activeElement).toBe(laneDetails)
  })

  it('groups PTC subcalls inside the root lane and collapses the child tool with focus restoration', () => {
    const { container } = renderView()
    const toggle = groupToggle(container, 'tool:t1')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('aria-label')).toBe('Collapse Tool call · shell · t1')
    toggle.focus()
    fireEvent.click(toggle)
    const collapsed = groupToggle(container, 'tool:t1')
    expect(collapsed.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(collapsed)
    expect(nodeButton(container, 'tool:t1')).toBeDefined()
    expect(container.querySelector('[data-flow-node-id="tool:t2"]')).toBeNull()
    fireEvent.click(collapsed)
    expect(groupToggle(container, 'tool:t1').getAttribute('aria-expanded')).toBe('true')
    expect(nodeButton(container, 'tool:t2')).toBeDefined()
  })

  it('zooms the lane canvas only with bounded controls and accessible percentage', () => {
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
    expect(canvas.style.transform).toBe('scale(1)')
    const initialWidth = Number.parseFloat(frame.style.width)
    const initialHeight = Number.parseFloat(frame.style.height)
    fireEvent.click(zoomIn)
    expect(zoomValue(container).textContent).toBe('110%')
    expect(canvas.style.transform).toBe('scale(1.1)')
    expect(Number.parseFloat(frame.style.width)).toBeCloseTo(initialWidth * 1.1, 1)
    expect(Number.parseFloat(frame.style.height)).toBeCloseTo(initialHeight * 1.1, 1)
    expect(headers.style.width).toBe(frame.style.width)
    expect(headers.style.gridTemplateColumns).toContain('19.8rem')
    expect(toolbar.style.transform).toBe('')
    fireEvent.click(reset)
    for (let index = 0; index < 10; index += 1) fireEvent.click(zoomOut)
    expect(zoomValue(container).textContent).toBe('50%')
    expect(zoomOut.disabled).toBe(true)
    fireEvent.click(reset)
    for (let index = 0; index < 10; index += 1) fireEvent.click(zoomIn)
    expect(zoomValue(container).textContent).toBe('200%')
    expect(zoomIn.disabled).toBe(true)
  })

  it('loads the list without lane collapse and resets lane/group/zoom state on session change', async () => {
    const { view } = await renderLoadedView()
    const { container } = view
    fireEvent.click(laneToggle(container, 'agent:superadmin0'))
    fireEvent.click(groupToggle(container, 'tool:t1'))
    fireEvent.click(buttonByName('Zoom in'))
    expect(zoomValue(container).textContent).toBe('110%')
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(
      screen.getByRole('group', { name: 'Agent flow list' }).querySelectorAll('[data-flow-node-id]'),
    ).toHaveLength(24)
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(laneToggle(container, 'agent:superadmin0').getAttribute('aria-expanded')).toBe('false')
    expect(groupToggle(container, 'tool:t1').getAttribute('aria-expanded')).toBe('false')

    view.rerender(
      <FlowView sessionId="session-2" timeline={{ sessionId: 'session-2', nodes }} subagents={subagents} />,
    )
    expect(laneToggle(container, 'agent:superadmin0').getAttribute('aria-expanded')).toBe('true')
    expect(groupToggle(container, 'tool:t1').getAttribute('aria-expanded')).toBe('true')
    expect(zoomValue(container).textContent).toBe('100%')
  })

  it('handles Ctrl/Cmd shortcuts and wheel only while the diagram is active', () => {
    const { container } = renderView()
    const viewport = container.querySelector<HTMLElement>('.dsh-flow__viewport')
    expect(viewport).not.toBeNull()
    if (viewport === null) return
    let keyEvent = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true })
    act(() => {
      document.body.dispatchEvent(keyEvent)
    })
    expect(keyEvent.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('110%')
    keyEvent = keyboardEvent({ key: '0', code: 'Digit0', ctrlKey: true })
    act(() => {
      document.body.dispatchEvent(keyEvent)
    })
    expect(keyEvent.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('100%')

    let wheel = wheelEvent({ deltaY: -100, ctrlKey: true })
    act(() => {
      viewport.dispatchEvent(wheel)
    })
    expect(wheel.defaultPrevented).toBe(true)
    expect(zoomValue(container).textContent).toBe('110%')
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(buttonByName('Zoom in').disabled).toBe(true)
    wheel = wheelEvent({ deltaY: -100, ctrlKey: true })
    act(() => {
      viewport.dispatchEvent(wheel)
    })
    expect(wheel.defaultPrevented).toBe(false)
    expect(zoomValue(container).textContent).toBe('110%')
  })

  it('renders empty and truncated states', () => {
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
    expect(screen.getByText('512 nodes')).toBeDefined()
    truncated.unmount()
  })
})
