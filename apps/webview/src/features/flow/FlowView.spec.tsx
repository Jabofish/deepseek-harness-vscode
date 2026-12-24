// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubagentCatalog, SubagentView } from '@dsh-vscode/domain'
import type { AgentFlowPayload, AgentFlowProjection, TimelineNode, TimelineState } from '@dsh-vscode/timeline'
import { buildAgentFlow } from '@dsh-vscode/timeline'
import { FlowView, type FlowViewProps } from './FlowView.js'

type LoadAgentFlow = NonNullable<FlowViewProps['loadAgentFlow']>
type LoadAgentChildren = NonNullable<FlowViewProps['loadAgentChildren']>
type LoadAgentPayload = NonNullable<FlowViewProps['loadAgentPayload']>
type LoadFullNode = NonNullable<FlowViewProps['loadFullNode']>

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
      preset: 'orchestrator',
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
      preset: 'custom-flow',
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
    expect(view.container.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).not.toBeNull()
    expect(view.container.querySelector('[data-flow-node-id="model:admin~agent:admin"]')).not.toBeNull()
    expect(view.container.querySelector('[data-flow-node-id="model:s1~agent:superadmin1"]')).not.toBeNull()
  })
  return { view, ...loaders }
}

function nodeButton(container: HTMLElement, id: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-flow-node-id="${id}"]`)
  if (button === null) throw new Error(`Missing flow node button ${id}`)
  return button
}

function card(container: HTMLElement, id: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`.dsh-flow__card[data-flow-node-id="${id}"]`)
  if (button === null) throw new Error(`Missing flow card ${id}`)
  return button
}

function containerShell(container: HTMLElement, id: string): HTMLElement {
  const shell = container.querySelector<HTMLElement>(`.dsh-flow__container[data-flow-container="${id}"]`)
  if (shell === null) throw new Error(`Missing flow container ${id}`)
  return shell
}

function containerHeader(container: HTMLElement, id: string): HTMLElement {
  const header = container.querySelector<HTMLElement>(
    `.dsh-flow__container-header[data-flow-container-header="${id}"]`,
  )
  if (header === null) throw new Error(`Missing flow container header ${id}`)
  return header
}

function toggle(container: HTMLElement, id: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-flow-group-toggle="${id}"]`)
  if (button === null) throw new Error(`Missing flow group toggle ${id}`)
  return button
}

function edgeElements(container: HTMLElement, selector = '.dsh-flow__edge'): readonly HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(selector))
}

function edgesOfKind(container: HTMLElement, kind: string): readonly HTMLElement[] {
  return edgeElements(container, `.dsh-flow__edge[data-flow-edge-kind="${kind}"]`)
}

function edgesInto(container: HTMLElement, toId: string): readonly HTMLElement[] {
  return edgeElements(container, `.dsh-flow__edge[data-flow-edge-to="${toId}"]`)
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
      '[data-flow-lane], [data-flow-lane-head], [data-flow-lane-toggle], [data-flow-lane-column], [data-flow-lineage], [data-flow-axis]',
    ),
  ).toBeNull()
  expect(container.querySelectorAll('.dsh-flow__lane-head, .dsh-flow__axis-label')).toHaveLength(0)
  // The previous indented vertical tree markup must be gone as well.
  expect(container.querySelector('.dsh-flow__row, .dsh-flow__connectors, .dsh-flow__connector')).toBeNull()
}

function expectGraphArrows(container: HTMLElement): void {
  const svg = container.querySelector('svg.dsh-flow__edges')
  expect(svg).not.toBeNull()
  const edges = edgeElements(container)
  expect(edges.length).toBeGreaterThan(0)
  for (const group of edges) {
    const path = group.querySelector<SVGPathElement>('path.dsh-flow__edge-path')
    expect(path?.getAttribute('d')).toMatch(/^M /u)
    expect(path?.getAttribute('d')).toMatch(/[HV]/u)
    expect(path?.getAttribute('marker-end')).toMatch(/^url\(#/u)
  }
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

describe('FlowView causal agent graph', () => {
  it('renders causal arrows between model/tool cards and nested agent context containers', () => {
    const { container } = renderView({
      sessionTitle: 'Investigate parser',
      sessionPreset: 'standard',
      presets: [{ id: 'standard', trust: 'system', isDefault: true, name: 'Standard' }],
    })
    expectNoLaneMarkup(container)
    expectGraphArrows(container)
    expect(screen.getByRole('group', { name: 'Agent flow diagram' })).toBeDefined()
    expect(screen.getByText('13 nodes')).toBeDefined()

    // Root agent context is a containing rectangle with its own collapse toggle.
    const rootShell = containerShell(container, 'agent:session-1')
    expect(rootShell.getAttribute('data-flow-parent-container')).toBeNull()
    expect(rootShell.dataset.flowDepth).toBe('0')
    const rootHeader = containerHeader(container, 'agent:session-1')
    expect(
      rootHeader.querySelector('[data-flow-context="agent:session-1"] .dsh-flow__context-label')?.textContent,
    ).toBe('Standard · Investigate parser')
    expect(toggle(container, 'agent:session-1').getAttribute('aria-expanded')).toBe('true')

    // Model requests and tool calls are the primitive cards.
    const model = card(container, 'model:a1')
    expect(model.dataset.flowPrimitive).toBe('model')
    expect(model.dataset.flowKind).toBe('model')
    expect(model.dataset.flowRole).toBe('model')
    expect(model.textContent).toContain('Model')
    expect(model.textContent).toContain('deepseek-chat')
    expect(model.textContent).toContain('Completed')
    expect(model.textContent).toContain('1s')
    expect(model.textContent).toContain('Input 10')
    expect(model.querySelector('.dsh-icon')).not.toBeNull()

    const tool1 = card(container, 'tool:t1')
    expect(tool1.dataset.flowPrimitive).toBe('tool')
    expect(tool1.dataset.flowKind).toBe('tool')
    expect(tool1.dataset.flowRole).toBe('tool')
    expect(tool1.textContent).toContain('Tool')
    expect(tool1.textContent).toContain('shell · t1')
    expect(tool1.textContent).toContain('500ms')
    expect(tool1.querySelector('.dsh-icon')).not.toBeNull()
    const userCard = card(container, 'user:u1')
    expect(userCard.dataset.flowRole).toBe('user')
    expect(userCard.textContent).toContain('User request')
    expect(userCard.textContent).toContain('User message')
    expect(userCard.textContent).not.toContain('Agent')
    const turnCard = card(container, 'turn:1')
    expect(turnCard.dataset.flowRole).toBe('turn')
    expect(turnCard.dataset.flowSection).toBe('true')
    expect(turnCard.textContent).toContain('Turn boundary')
    expect(turnCard.textContent).toContain('Turn 1')
    expect(turnCard.textContent).not.toContain('Agent')
    expect(
      container.querySelector('[data-flow-card="true"][data-flow-kind="turn"][data-flow-role="agent"]'),
    ).toBeNull()
    expect(
      container.querySelector('[data-flow-card="true"][data-flow-kind="user"][data-flow-role="agent"]'),
    ).toBeNull()
    // Agent context rectangles remain the only visual agent identity.
    expect(rootHeader.dataset.flowRole).toBe('agent')

    // Generic agent markers are not ordinary cards and agent invocations are containers.
    expect(container.querySelector('[data-flow-card="true"][data-flow-kind="agent"]')).toBeNull()
    expect(container.querySelector('[data-flow-node-id="agent:session-1"]')).toBeNull()
    for (const id of [
      'workflow:wf-1:member:1',
      'subagent:superadmin0',
      'subagent:superadmin1',
      'team-member:team-1:member-1',
    ]) {
      expect(container.querySelector(`[data-flow-card="true"][data-flow-node-id="${id}"]`)).toBeNull()
      expect(containerShell(container, id).dataset.flowCollapsed).toBe('false')
      expect(nodeButton(container, id)).toBeDefined()
      expect(toggle(container, id).getAttribute('aria-expanded')).toBe('true')
    }

    // Sub-agent and member contexts nest inside their causal parent context.
    expect(containerShell(container, 'workflow:wf-1:member:1').dataset.flowParentContainer).toBe(
      'agent:session-1',
    )
    expect(containerShell(container, 'subagent:superadmin1').dataset.flowParentContainer).toBe(
      'agent:session-1',
    )
    expect(containerShell(container, 'subagent:superadmin0').dataset.flowParentContainer).toBe(
      'workflow:wf-1:member:1',
    )
    expect(containerShell(container, 'subagent:superadmin0').dataset.flowDepth).toBe('2')
    expect(containerShell(container, 'team-member:team-1:member-1').dataset.flowParentContainer).toBe(
      'agent:session-1',
    )
    expect(card(container, 'tool:t1').dataset.flowContainerId).toBe('agent:session-1')

    // Causal arrows: agent→workflow/turn, model→tool, tool→PTC and multi-parent joins.
    expect(edgesOfKind(container, 'agent-user')).toHaveLength(1)
    expect(edgesOfKind(container, 'agent-turn')).toHaveLength(1)
    expect(edgesOfKind(container, 'turn-model')).toHaveLength(1)
    expect(edgesOfKind(container, 'model-tool')).toHaveLength(1)
    expect(edgesOfKind(container, 'tool-subcall')).toHaveLength(1)
    expect(edgesOfKind(container, 'agent-workflow')).toHaveLength(1)
    expect(edgesOfKind(container, 'workflow-member')).toHaveLength(1)
    expect(edgesOfKind(container, 'member-child')).toHaveLength(1)
    expect(edgesOfKind(container, 'agent-team')).toHaveLength(1)
    expect(edgesOfKind(container, 'team-member')).toHaveLength(1)
    expect(edgesOfKind(container, 'team-message')).toHaveLength(1)
    expect(edgesOfKind(container, 'message-target')).toHaveLength(1)
    expect(
      edgesInto(container, 'team-task:team-1:task-1')
        .map((entry) => entry.dataset.flowEdgeKind)
        .sort(),
    ).toEqual(['task-owner', 'team-task'])
    expect(
      edgesInto(container, 'subagent:superadmin0')
        .map((entry) => entry.dataset.flowEdgeKind)
        .sort(),
    ).toEqual(['agent-subagent', 'member-child'])
    // Parents sit above their causal children; the PTC sub-call sits below its tool parent.
    expect(parseFloat(model.style.top)).toBeLessThan(parseFloat(tool1.style.top))
    expect(parseFloat(tool1.style.top)).toBeLessThan(parseFloat(card(container, 'tool:t2').style.top))
    expectNoDeepContent(container)
  })

  it('renders parallel tool calls and concurrent team members as sibling branches with separate edges', () => {
    const parallelNodes: readonly TimelineNode[] = [
      {
        kind: 'assistant-message',
        id: 'a-par',
        markdown: 'RESPONSE_BODY_SECRET',
        streaming: false,
        turn: 1,
        step: 1,
        modelLabel: 'deepseek-chat',
        timing: { stepStartTime: 1_000, firstTokenTime: null, completedTime: 1_200 },
      },
      {
        kind: 'tool',
        id: 'p1',
        tool: {
          id: 'p1',
          name: 'grep',
          category: 'search',
          title: 'grep',
          status: 'completed',
          turn: 1,
          step: 1,
          startedAt: '1970-01-01T00:00:01.500Z',
          completedAt: '1970-01-01T00:00:01.600Z',
          metadata: {},
        },
      },
      {
        kind: 'tool',
        id: 'p2',
        tool: {
          id: 'p2',
          name: 'read_file',
          category: 'search',
          title: 'read_file',
          status: 'completed',
          turn: 1,
          step: 1,
          startedAt: '1970-01-01T00:00:01.700Z',
          completedAt: '1970-01-01T00:00:01.800Z',
          metadata: {},
        },
      },
      {
        kind: 'team',
        id: 'team:member:team-2:m1',
        startedAt: 2_000,
        updatedAt: 2_100,
        activity: {
          kind: 'member',
          id: 'team:member:team-2:m1',
          teamId: 'team-2',
          memberId: 'm1',
          name: 'One',
          phase: 'active',
        },
      },
      {
        kind: 'team',
        id: 'team:member:team-2:m2',
        startedAt: 2_200,
        updatedAt: 2_300,
        activity: {
          kind: 'member',
          id: 'team:member:team-2:m2',
          teamId: 'team-2',
          memberId: 'm2',
          name: 'Two',
          phase: 'active',
        },
      },
    ]
    const { container } = renderView({
      sessionId: 'session-par',
      timeline: { sessionId: 'session-par', nodes: parallelNodes },
      subagents: [],
    })
    expectNoLaneMarkup(container)
    expectGraphArrows(container)
    const p1 = card(container, 'tool:p1')
    const p2 = card(container, 'tool:p2')
    expect(p1.dataset.flowRow).toBe(p2.dataset.flowRow)
    expect(p1.dataset.flowColumn).not.toBe(p2.dataset.flowColumn)
    expect(p1.dataset.flowContainerId).toBe('agent:session-par')
    expect(parseFloat(p1.style.top)).toBe(parseFloat(p2.style.top))
    expect(parseFloat(p1.style.left)).not.toBe(parseFloat(p2.style.left))
    expect(parseFloat(card(container, 'model:a-par').style.top)).toBeLessThan(parseFloat(p1.style.top))
    expect(edgesOfKind(container, 'model-tool')).toHaveLength(2)
    expect(edgesInto(container, 'tool:p1')).toHaveLength(1)
    expect(edgesInto(container, 'tool:p2')).toHaveLength(1)

    const member1 = containerHeader(container, 'team-member:team-2:m1')
    const member2 = containerHeader(container, 'team-member:team-2:m2')
    expect(member1.dataset.flowRow).toBe(member2.dataset.flowRow)
    expect(member1.dataset.flowColumn).not.toBe(member2.dataset.flowColumn)
    expect(parseFloat(containerShell(container, 'team-member:team-2:m1').style.left)).not.toBe(
      parseFloat(containerShell(container, 'team-member:team-2:m2').style.left),
    )
    expect(edgesOfKind(container, 'team-member')).toHaveLength(2)
    expect(edgesInto(container, 'team-member:team-2:m1')).toHaveLength(1)
    expect(edgesInto(container, 'team-member:team-2:m2')).toHaveLength(1)
    expectNoDeepContent(container)
  })

  it('orders sequential turns vertically and keeps parallel tool calls on one sibling row', () => {
    const sequentialNodes: readonly TimelineNode[] = [
      {
        kind: 'assistant-message',
        id: 'a3',
        markdown: 'RESPONSE_BODY_SECRET',
        streaming: false,
        turn: 3,
        step: 1,
        modelLabel: 'deepseek-chat',
        timing: { stepStartTime: 1_000, firstTokenTime: null, completedTime: 1_200 },
      },
      {
        kind: 'tool',
        id: 'c31',
        tool: {
          id: 'c31',
          name: 'grep',
          category: 'search',
          title: 'grep',
          status: 'completed',
          turn: 3,
          step: 1,
          startedAt: '1970-01-01T00:00:01.500Z',
          completedAt: '1970-01-01T00:00:01.600Z',
          metadata: {},
        },
      },
      {
        kind: 'tool',
        id: 'c32',
        tool: {
          id: 'c32',
          name: 'read_file',
          category: 'search',
          title: 'read_file',
          status: 'completed',
          turn: 3,
          step: 1,
          startedAt: '1970-01-01T00:00:01.700Z',
          completedAt: '1970-01-01T00:00:01.800Z',
          metadata: {},
        },
      },
      {
        kind: 'assistant-message',
        id: 'a4',
        markdown: 'RESPONSE_BODY_SECRET',
        streaming: false,
        turn: 4,
        step: 1,
        modelLabel: 'deepseek-chat',
        timing: { stepStartTime: 3_000, firstTokenTime: null, completedTime: 3_200 },
      },
      {
        kind: 'tool',
        id: 'c41',
        tool: {
          id: 'c41',
          name: 'shell',
          category: 'execution',
          title: 'shell',
          status: 'completed',
          turn: 4,
          step: 1,
          startedAt: '1970-01-01T00:00:03.500Z',
          completedAt: '1970-01-01T00:00:03.600Z',
          metadata: {},
        },
      },
    ]
    const { container } = renderView({
      sessionId: 'session-seq',
      timeline: { sessionId: 'session-seq', nodes: sequentialNodes },
      subagents: [],
    })
    expectNoLaneMarkup(container)
    expectGraphArrows(container)
    const turn3 = card(container, 'turn:3')
    const model3 = card(container, 'model:a3')
    const tool31 = card(container, 'tool:c31')
    const tool32 = card(container, 'tool:c32')
    const turn4 = card(container, 'turn:4')
    const model4 = card(container, 'model:a4')
    const tool4 = card(container, 'tool:c41')

    expect(turn3.dataset.flowRole).toBe('turn')
    expect(turn4.dataset.flowRole).toBe('turn')
    expect(parseFloat(turn3.style.top)).toBeLessThan(parseFloat(model3.style.top))
    expect(parseFloat(model3.style.top)).toBeLessThan(parseFloat(tool31.style.top))
    // Parallel tool calls from the same model request share a row with separate arrows.
    expect(tool31.dataset.flowRow).toBe(tool32.dataset.flowRow)
    expect(parseFloat(tool31.style.top)).toBe(parseFloat(tool32.style.top))
    expect(parseFloat(tool31.style.left)).toBeLessThan(parseFloat(tool32.style.left))
    expect(edgesInto(container, 'tool:c31')).toHaveLength(1)
    expect(edgesInto(container, 'tool:c32')).toHaveLength(1)
    expect(edgeElements(container, '[data-flow-edge-from="model:a3"]')).toHaveLength(2)
    // Turn 4 and its sub-graph start below the entire Turn 3 branch, never beside it.
    expect(turn4.dataset.flowRow).not.toBe(turn3.dataset.flowRow)
    expect(parseFloat(turn4.style.top)).toBeGreaterThan(parseFloat(tool32.style.top))
    expect(parseFloat(turn4.style.top)).toBeGreaterThan(parseFloat(model3.style.top))
    expect(parseFloat(model4.style.top)).toBeGreaterThan(parseFloat(turn4.style.top))
    expect(parseFloat(tool4.style.top)).toBeGreaterThan(parseFloat(model4.style.top))
    expectNoDeepContent(container)
  })

  it('presents turn sections and user entries as non-agent markers in diagram, list and details', () => {
    const { container } = renderView({
      sessionTitle: 'Investigate parser',
      sessionPreset: 'standard',
      presets: [{ id: 'standard', trust: 'system', isDefault: true, name: 'Standard' }],
    })
    const turnCard = card(container, 'turn:1')
    const userCard = card(container, 'user:u1')
    expect(turnCard.dataset.flowSection).toBe('true')
    expect(turnCard.querySelector('.dsh-flow__node-role')?.textContent).toContain('Turn boundary')
    expect(userCard.querySelector('.dsh-flow__node-role')?.textContent).toContain('User request')
    expect(turnCard.querySelector('.dsh-icon')).not.toBeNull()
    expect(userCard.querySelector('.dsh-icon')).not.toBeNull()
    // Turn and user cards exist outside the agent-role selector, and unrelated
    // root branches do not share a row.
    expect(userCard.dataset.flowRow).not.toBe(turnCard.dataset.flowRow)
    expect(parseFloat(userCard.style.top)).toBeLessThan(parseFloat(turnCard.style.top))

    // Selectable via keyboard like every other node.
    turnCard.focus()
    fireEvent.keyDown(turnCard, { key: 'Enter' })
    const turnDetails = screen.getByRole('region', { name: 'Details for Turn 1' })
    expect(turnDetails.querySelector('.dsh-flow__details-title')?.getAttribute('data-flow-role')).toBe('turn')
    expect(turnDetails.querySelector('.dsh-flow__details-title .dsh-icon')).not.toBeNull()
    fireEvent.keyDown(turnDetails, { key: 'Escape' })
    expect(screen.queryByRole('region')).toBeNull()
    expect(document.activeElement).toBe(turnCard)

    fireEvent.click(userCard)
    const userDetails = screen.getByRole('region', { name: 'Details for User message' })
    expect(userDetails.querySelector('.dsh-flow__details-title')?.getAttribute('data-flow-role')).toBe('user')

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    const turnRow = list.querySelector('[data-flow-node-id="turn:1"]')?.closest('li')
    const userRow = list.querySelector('[data-flow-node-id="user:u1"]')?.closest('li')
    expect(turnRow?.getAttribute('data-flow-role')).toBe('turn')
    expect(turnRow?.querySelector('.dsh-flow__list-role')?.textContent).toContain('Turn boundary')
    expect(turnRow?.querySelector('.dsh-flow__list-role')?.textContent).not.toContain('Agent')
    expect(userRow?.getAttribute('data-flow-role')).toBe('user')
    expect(userRow?.querySelector('.dsh-flow__list-role')?.textContent).toContain('User request')
    expect(userRow?.querySelector('.dsh-flow__list-role')?.textContent).not.toContain('Agent')
    fireEvent.click(list.querySelector<HTMLButtonElement>('[data-flow-node-id="turn:1"]')!)
    expect(screen.getByRole('region', { name: 'Details for Turn 1' })).toBeDefined()
  })

  it('collapses and expands context containers with aria-expanded, focus restoration and compaction', () => {
    const { container } = renderView()
    const workflowToggle = toggle(container, 'workflow:wf-1:member:1')
    expect(workflowToggle.getAttribute('aria-expanded')).toBe('true')
    expect(workflowToggle.getAttribute('aria-label')).toBe('Collapse superadmin0 · Prepare parser')
    workflowToggle.focus()
    fireEvent.click(workflowToggle)
    const collapsed = toggle(container, 'workflow:wf-1:member:1')
    expect(collapsed.getAttribute('aria-expanded')).toBe('false')
    expect(collapsed.getAttribute('aria-label')).toBe('Expand superadmin0 · Prepare parser')
    expect(document.activeElement).toBe(collapsed)
    expect(containerShell(container, 'workflow:wf-1:member:1').dataset.flowCollapsed).toBe('true')
    expect(container.querySelector('[data-flow-container="subagent:superadmin0"]')).toBeNull()
    expect(nodeButton(container, 'workflow:wf-1:member:1')).toBeDefined()
    expect(containerShell(container, 'subagent:superadmin1')).toBeDefined()
    expect(card(container, 'user:u1')).toBeDefined()
    fireEvent.click(collapsed)
    expect(toggle(container, 'workflow:wf-1:member:1').getAttribute('aria-expanded')).toBe('true')
    expect(containerShell(container, 'subagent:superadmin0')).toBeDefined()

    const rootToggle = toggle(container, 'agent:session-1')
    fireEvent.click(rootToggle)
    expect(containerShell(container, 'agent:session-1').dataset.flowCollapsed).toBe('true')
    expect(container.querySelector('.dsh-flow__card')).toBeNull()
    expect(container.querySelectorAll('.dsh-flow__container')).toHaveLength(1)
    expect(toggle(container, 'agent:session-1').getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-flow-node-id="subagent:superadmin0"]')).toBeNull()
    fireEvent.click(toggle(container, 'agent:session-1'))
    expect(card(container, 'user:u1')).toBeDefined()

    const teamToggle = toggle(container, 'team-member:team-1:member-1')
    expect(teamToggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(teamToggle)
    expect(teamToggle.getAttribute('aria-expanded')).toBe('false')
    expect(containerShell(container, 'team-member:team-1:member-1').dataset.flowCollapsed).toBe('true')
    expectNoLaneMarkup(container)
  })

  it('clears a selected hidden descendant, keeps the nested list full, and resets collapse state on session change', async () => {
    const { view } = await renderLoadedView()
    const { container } = view
    fireEvent.click(card(container, 'model:s0~agent:superadmin0'))
    expect(screen.getByRole('region', { name: 'Details for deepseek-chat' })).toBeDefined()
    fireEvent.click(toggle(container, 'subagent:superadmin0'))
    expect(screen.queryByRole('region')).toBeNull()
    expect(
      container.querySelector('[data-flow-card="true"][data-flow-node-id="model:s0~agent:superadmin0"]'),
    ).toBeNull()
    expect(containerShell(container, 'subagent:superadmin0')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(21)
    expect(list.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).not.toBeNull()
    expect(list.querySelector('[data-flow-node-id="model:admin~agent:admin"]')).not.toBeNull()
    expect(list.querySelectorAll('[data-flow-node-toggle]')).toHaveLength(0)
    expect(
      list
        .querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')
        ?.closest('li')
        ?.getAttribute('data-flow-depth'),
    ).toBe('2')
    expect(
      list
        .querySelector('[data-flow-node-id="model:admin~agent:admin"]')
        ?.closest('li')
        ?.getAttribute('data-flow-depth'),
    ).toBe('3')
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(toggle(container, 'subagent:superadmin0').getAttribute('aria-expanded')).toBe('false')

    view.rerender(
      <FlowView sessionId="session-2" timeline={{ sessionId: 'session-2', nodes }} subagents={subagents} />,
    )
    expect(toggle(container, 'subagent:superadmin0').getAttribute('aria-expanded')).toBe('true')
    expectNoLaneMarkup(container)
  })

  it('shows actual labels, derivable facts, durations and omits unavailable rows in details and list', () => {
    const { container } = renderView({
      sessionTitle: 'Investigate parser',
      sessionPreset: 'standard',
      presets: [{ id: 'standard', trust: 'system', isDefault: true, name: 'Standard' }],
    })
    expectNoLaneMarkup(container)
    fireEvent.click(card(container, 'model:a1'))
    const modelDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(modelDetails.querySelector('.dsh-flow__details-title')?.textContent).toContain('deepseek-chat')
    expect(factValue(modelDetails, 'Agent')).toBe('Standard · Investigate parser')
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

    fireEvent.click(card(container, 'tool:t1'))
    const toolDetails = screen.getByRole('region', { name: 'Details for shell · t1' })
    expect(factValue(toolDetails, 'Step model')).toBe('deepseek-chat')
    expect(factValue(toolDetails, 'Duration')).toBe('500ms')
    expect(within(toolDetails).queryByText('Usage', { selector: 'dt' })).toBeNull()
    expect(within(toolDetails).getByText(/Tool subcall/u)).toBeDefined()

    fireEvent.click(card(container, 'tool:t2'))
    const tool2Details = screen.getByRole('region', { name: 'Details for shell · t2' })
    expect(factValue(tool2Details, 'Step model')).toBe('deepseek-chat')
    expect(within(tool2Details).queryByText('Turn', { selector: 'dt' })).toBeNull()
    expect(within(tool2Details).queryByText('Step', { selector: 'dt' })).toBeNull()

    // Invocation container headers open the details pane for the agent invocation.
    fireEvent.click(nodeButton(container, 'workflow:wf-1:member:1'))
    const memberDetails = screen.getByRole('region', {
      name: 'Details for superadmin0 · Prepare parser',
    })
    expect(factValue(memberDetails, 'ID')).toBe('workflow:wf-1:member:1')
    expect(factValue(memberDetails, 'Agent')).toBe('superadmin0 · Prepare parser')
    fireEvent.click(nodeButton(container, 'team-member:team-1:member-1'))
    const teamDetails = screen.getByRole('region', { name: 'Details for Planner' })
    expect(factValue(teamDetails, 'ID')).toBe('team-member:team-1:member-1')

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(13)
    const modelRow = list.querySelector('[data-flow-node-id="model:a1"]')?.closest('li')
    expect(modelRow?.textContent).toContain('Agent: Standard · Investigate parser')
    expect(modelRow?.textContent).toContain('Model: deepseek-chat')
    expect(modelRow?.textContent).toContain('Duration: 1s')
    expect(modelRow?.textContent).toContain('Relations')
    expect(modelRow?.getAttribute('data-flow-depth')).toBe('0')
    expect(modelRow?.textContent).not.toContain('Unknown')
    expect(modelRow?.textContent).not.toContain('Kind:')
    expect(modelRow?.textContent).not.toContain('Role:')
    expect(modelRow?.textContent).not.toContain('Label:')
    const memberRow = list.querySelector('[data-flow-node-id="workflow:wf-1:member:1"]')?.closest('li')
    expect(memberRow?.textContent).toContain('Agent: superadmin0 · Prepare parser')
    expect(memberRow?.getAttribute('data-flow-depth')).toBe('0')
  })

  it('discovers nested child agents recursively and nests child sub-graphs in context containers', async () => {
    const { view, loadAgentFlow, loadAgentChildren } = await renderLoadedView()
    const { container } = view
    expectNoLaneMarkup(container)
    expectGraphArrows(container)
    expect(screen.getByText('21 nodes')).toBeDefined()

    expect(containerShell(container, 'workflow:wf-1:member:1').dataset.flowDepth).toBe('1')
    expect(containerShell(container, 'workflow:wf-1:member:1').dataset.flowParentContainer).toBe(
      'agent:session-1',
    )
    const s0Shell = containerShell(container, 'subagent:superadmin0')
    expect(s0Shell.dataset.flowDepth).toBe('2')
    expect(s0Shell.dataset.flowParentContainer).toBe('workflow:wf-1:member:1')
    expect(card(container, 'turn:s0~agent:superadmin0').dataset.flowContainerId).toBe('subagent:superadmin0')
    expect(card(container, 'turn:s0~agent:superadmin0').dataset.flowDepth).toBe('3')
    expect(card(container, 'model:s0~agent:superadmin0').dataset.flowContainerId).toBe('subagent:superadmin0')
    expect(card(container, 'tool:s0~agent:superadmin0').dataset.flowContainerId).toBe('subagent:superadmin0')
    expect(parseFloat(card(container, 'model:s0~agent:superadmin0').style.top)).toBeGreaterThan(
      parseFloat(card(container, 'turn:s0~agent:superadmin0').style.top),
    )

    const adminShell = containerShell(container, 'spawn:agent:admin')
    expect(adminShell.dataset.flowDepth).toBe('3')
    expect(adminShell.dataset.flowParentContainer).toBe('subagent:superadmin0')
    expect(adminShell.getAttribute('data-synthetic')).toBe('true')
    expect(nodeButton(container, 'spawn:agent:admin').textContent).toContain('admin · Check patch')
    expect(card(container, 'turn:admin~agent:admin').dataset.flowContainerId).toBe('spawn:agent:admin')
    expect(card(container, 'model:admin~agent:admin').dataset.flowContainerId).toBe('spawn:agent:admin')

    expect(containerShell(container, 'subagent:superadmin1').dataset.flowParentContainer).toBe(
      'agent:session-1',
    )
    expect(card(container, 'turn:s1~agent:superadmin1').dataset.flowContainerId).toBe('subagent:superadmin1')
    expect(card(container, 'model:s1~agent:superadmin1').dataset.flowContainerId).toBe('subagent:superadmin1')
    for (const id of ['subagent:superadmin0', 'subagent:superadmin1', 'spawn:agent:admin']) {
      expect(container.querySelector(`[data-flow-card="true"][data-flow-node-id="${id}"]`)).toBeNull()
    }

    const childStatus = containerHeader(container, 'subagent:superadmin0').querySelector<HTMLElement>(
      '[data-flow-child-status="agent:superadmin0"]',
    )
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
    expect(container.querySelector('[data-flow-node-id="model:admin~agent:admin"]')).not.toBeNull()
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
    expect(card(container, 'user:u1')).toBeDefined()
    expect(
      containerHeader(container, 'subagent:superadmin0').querySelector(
        '[data-flow-child-status="agent:superadmin0"]',
      )?.textContent,
    ).toContain('Loading child agent')
    expect(container.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).toBeNull()
    await act(async () => {
      s0.resolve(superadmin0Projection)
      await s0.promise
    })
    await waitFor(() => {
      expect(card(container, 'model:s0~agent:superadmin0')).toBeDefined()
      expect(container.querySelector('[data-flow-node-id="model:admin~agent:admin"]')).not.toBeNull()
    })
    expect(
      containerHeader(container, 'subagent:superadmin0').querySelector('[data-flow-child-status]')
        ?.textContent,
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
      const status = containerHeader(container, 'subagent:superadmin0').querySelector<HTMLElement>(
        '[data-flow-child-status="agent:superadmin0"]',
      )
      expect(status?.textContent).toContain('not in the loaded subagent catalogue')
    })
    expect(card(container, 'user:u1')).toBeDefined()
    expect(container.textContent).not.toContain('raw host diagnostic')
    expect(container.textContent).not.toContain('PROMPT_BODY_SECRET')
    fail = false
    const retry = containerHeader(container, 'subagent:superadmin0').querySelector<HTMLButtonElement>(
      '[data-flow-child-retry="agent:superadmin0"]',
    )
    expect(retry?.getAttribute('aria-label')).toBe('Retry superadmin0 · Prepare parser')
    fireEvent.click(retry!)
    await waitFor(() => {
      expect(card(container, 'model:s0~agent:superadmin0')).toBeDefined()
      expect(container.querySelector('[data-flow-node-id="model:admin~agent:admin"]')).not.toBeNull()
    })
    expect(
      containerHeader(container, 'subagent:superadmin0').querySelector('[data-flow-child-retry]'),
    ).toBeNull()
    expect(
      containerHeader(container, 'subagent:superadmin0').querySelector(
        '[data-flow-child-status="agent:superadmin0"]',
      )?.textContent,
    ).toContain('Only the latest bounded page of this child agent')
    expect(
      loadAgentFlow.mock.calls.filter(([sessionId]) => sessionId === 'superadmin0').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('refreshes child discovery and root catalogue on demand and clears selection', async () => {
    const { view, loadAgentFlow, loadAgentChildren } = await renderLoadedView()
    const { container } = view
    fireEvent.click(card(container, 'model:a1'))
    expect(screen.getByRole('region', { name: 'Details for deepseek-chat' })).toBeDefined()
    const before = loadAgentFlow.mock.calls.length
    fireEvent.click(buttonByName('Refresh'))
    expect(screen.queryByRole('region')).toBeNull()
    await waitFor(() => expect(loadAgentFlow.mock.calls.length).toBeGreaterThan(before))
    expect(loadAgentChildren).toHaveBeenCalledWith('session-1', expect.any(AbortSignal))
    await waitFor(() => expect(card(container, 'model:s0~agent:superadmin0')).toBeDefined())
    expect(card(container, 'model:admin~agent:admin')).toBeDefined()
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
    expect(switched.container.querySelector('[data-flow-container-header="subagent:superadmin0"]')).toBeNull()
    expect(switched.container.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).toBeNull()
    switched.unmount()
  })

  it('keeps selection and details in the nested list and disables reveal for child-session nodes', async () => {
    const onShowInConversation = vi.fn()
    const { view } = await renderLoadedView({ onShowInConversation })
    const { container } = view
    fireEvent.click(card(container, 'model:s0~agent:superadmin0'))
    const childDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(factValue(childDetails, 'Agent')).toBe('orchestrator · superadmin0 · Prepare parser')
    const childLink = within(childDetails).getByRole('button', { name: 'Show in conversation' })
    expect(childLink.hasAttribute('disabled')).toBe(true)
    expect(
      within(childDetails).getByText(
        'This node belongs to a child agent session and cannot be shown in the current conversation.',
      ),
    ).toBeDefined()

    fireEvent.click(card(container, 'tool:t1'))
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
      name: 'Details for orchestrator · superadmin0 · Prepare parser',
    })
    expect(
      within(memberDetails).getByText(
        'This node belongs to a child agent session and cannot be shown in the current conversation.',
      ),
    ).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(21)
    const modelRow = list.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')?.closest('li')
    expect(modelRow?.textContent).toContain('Agent: orchestrator · superadmin0 · Prepare parser')
    expect(modelRow?.getAttribute('data-flow-depth')).toBe('2')
    const adminRow = list.querySelector('[data-flow-node-id="model:admin~agent:admin"]')?.closest('li')
    expect(adminRow?.textContent).toContain('Agent: admin · Check patch')
    expect(adminRow?.getAttribute('data-flow-depth')).toBe('3')
    expect(list.querySelector('[data-flow-node-toggle]')).toBeNull()
    fireEvent.click(
      list.querySelector<HTMLButtonElement>('[data-flow-node-id="model:s0~agent:superadmin0"]')!,
    )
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

  it('zooms the graph with bounded controls, shortcuts and wheel while preserving state', () => {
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
    fireEvent.click(toggle(container, 'workflow:wf-1:member:1'))
    expect(zoomValue(container).textContent).toBe('110%')
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(buttonByName('Zoom in').disabled).toBe(true)
    expect(buttonByName('Zoom out').disabled).toBe(true)
    expect(buttonByName('Reset zoom to 100%').disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(zoomValue(container).textContent).toBe('110%')

    let keyEvent = keyboardEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true })
    act(() => {
      buttonByName('Zoom in').dispatchEvent(keyEvent)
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
      buttonByName('Zoom in').dispatchEvent(keyEvent)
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

  it('filters node titles from the toolbar on Enter in diagram and list', async () => {
    const presets = [{ id: 'orchestrator', trust: 'system' as const, isDefault: false, name: 'Orchestrator' }]
    const { view } = await renderLoadedView({ presets })
    const { container } = view
    const input = screen.getByRole('searchbox', { name: 'Search node titles' })
    expect(input.getAttribute('type')).toBe('search')
    expect(input.getAttribute('placeholder')).toBe('Search titles')
    expect(screen.getByRole('button', { name: 'Clear title search' })).toBeDefined()
    const searchForm = input.closest('.dsh-flow__search')
    const zoom = container.querySelector('.dsh-flow__zoom')
    expect(searchForm).not.toBeNull()
    expect(zoom).not.toBeNull()
    if (searchForm === null || zoom === null) return
    expect(zoom.compareDocumentPosition(searchForm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('21 nodes')).toBeDefined()

    // Typing only updates the draft; the filter applies on Enter.
    fireEvent.change(input, { target: { value: '  DEEPSEEK  ' } })
    expect((input as HTMLInputElement).value).toBe('  DEEPSEEK  ')
    expect(screen.getByText('21 nodes')).toBeDefined()
    expect(card(container, 'user:u1')).toBeDefined()
    expect(card(container, 'tool:t1')).toBeDefined()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('8 nodes')).toBeDefined()
    for (const id of [
      'model:a1',
      'model:s0~agent:superadmin0',
      'model:admin~agent:admin',
      'model:s1~agent:superadmin1',
    ])
      expect(card(container, id)).toBeDefined()
    for (const id of [
      'user:u1',
      'tool:t1',
      'workflow:wf-1',
      'team-member:team-1:member-1',
      'team-task:team-1:task-1',
    ])
      expect(container.querySelector(`[data-flow-node-id="${id}"]`)).toBeNull()
    for (const id of [
      'workflow:wf-1:member:1',
      'subagent:superadmin0',
      'subagent:superadmin1',
      'spawn:agent:admin',
    ])
      expect(containerShell(container, id)).toBeDefined()
    expect(edgesInto(container, 'model:s0~agent:superadmin0')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(screen.getByRole('searchbox', { name: 'Search node titles' })).toBe(input)
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    expect(list.querySelectorAll('[data-flow-node-id]')).toHaveLength(8)
    expect(list.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).not.toBeNull()
    expect(list.querySelector('[data-flow-node-id="model:admin~agent:admin"]')).not.toBeNull()
    expect(list.querySelector('[data-flow-node-id="user:u1"]')).toBeNull()
    expect(
      list
        .querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')
        ?.closest('li')
        ?.getAttribute('data-flow-depth'),
    ).toBe('2')

    // Resolved preset/runtime/task container titles match; non-matching leaves hide.
    fireEvent.change(input, { target: { value: 'ORCHESTRATOR' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('2 nodes')).toBeDefined()
    const presetList = screen.getByRole('group', { name: 'Agent flow list' })
    expect(presetList.querySelector('[data-flow-node-id="workflow:wf-1:member:1"]')).not.toBeNull()
    expect(presetList.querySelector('[data-flow-node-id="subagent:superadmin0"]')).not.toBeNull()
    expect(presetList.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).toBeNull()

    // Clearing the text and pressing Enter restores every node.
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('21 nodes')).toBeDefined()
    expect(
      screen.getByRole('group', { name: 'Agent flow list' }).querySelectorAll('[data-flow-node-id]'),
    ).toHaveLength(21)
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(card(container, 'user:u1')).toBeDefined()
    expect(card(container, 'model:s1~agent:superadmin1')).toBeDefined()
  })

  it('keeps matches inside collapsed contexts, clears hidden selection and restores state', async () => {
    const { view } = await renderLoadedView()
    const { container } = view
    const input = screen.getByRole('searchbox', { name: 'Search node titles' })
    fireEvent.click(toggle(container, 'workflow:wf-1:member:1'))
    expect(container.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).toBeNull()
    fireEvent.click(card(container, 'tool:t1'))
    expect(screen.getByRole('region', { name: 'Details for shell · t1' })).toBeDefined()

    fireEvent.change(input, { target: { value: 'deepseek' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(toggle(container, 'workflow:wf-1:member:1').getAttribute('aria-expanded')).toBe('true')
    expect(containerShell(container, 'workflow:wf-1:member:1').dataset.flowCollapsed).toBe('false')
    expect(card(container, 'model:s0~agent:superadmin0')).toBeDefined()
    // The selected node is hidden by the filter, so selection and details clear.
    expect(screen.queryByRole('region')).toBeNull()
    expect(container.querySelector('[data-flow-node-id="tool:t1"]')).toBeNull()

    // Collapsing a matching context still works while searching.
    fireEvent.click(toggle(container, 'workflow:wf-1:member:1'))
    expect(toggle(container, 'workflow:wf-1:member:1').getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-flow-container="subagent:superadmin0"]')).toBeNull()
    fireEvent.click(toggle(container, 'workflow:wf-1:member:1'))
    expect(card(container, 'model:s0~agent:superadmin0')).toBeDefined()

    // A still-visible selection survives applying another search.
    fireEvent.click(card(container, 'model:s0~agent:superadmin0'))
    expect(screen.getByRole('region', { name: 'Details for deepseek-chat' })).toBeDefined()
    fireEvent.change(input, { target: { value: 'deepseek-chat' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('region', { name: 'Details for deepseek-chat' })).toBeDefined()
    fireEvent.change(input, { target: { value: 'shell' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.queryByRole('region')).toBeNull()

    // Clearing the search restores the collapse state from before the search.
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(toggle(container, 'workflow:wf-1:member:1').getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')).toBeNull()
    expect(screen.getByText('21 nodes')).toBeDefined()

    // A session switch resets the draft and applied query while keeping collapse defaults.
    fireEvent.change(input, { target: { value: 'deepseek' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('8 nodes')).toBeDefined()
    view.rerender(
      <FlowView sessionId="session-2" timeline={{ sessionId: 'session-2', nodes }} subagents={subagents} />,
    )
    const switchedInput = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search node titles' })
    expect(switchedInput.value).toBe('')
    expect(toggle(container, 'workflow:wf-1:member:1').getAttribute('aria-expanded')).toBe('true')
    expect(card(container, 'user:u1')).toBeDefined()
  })

  it('shows a localized no matching nodes state and resets the search', () => {
    const { container } = renderView()
    const input = screen.getByRole('searchbox', { name: 'Search node titles' })
    fireEvent.change(input, { target: { value: 'no-such-title' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('No nodes match “no-such-title”.')).toBeDefined()
    expect(screen.getByText('0 nodes')).toBeDefined()
    expect(container.querySelector('.dsh-flow__diagram')).toBeNull()
    expect(container.querySelector('[data-flow-node-id="user:u1"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(screen.getByText('No nodes match “no-such-title”.')).toBeDefined()
    expect(screen.queryByRole('group', { name: 'Agent flow list' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Clear title search' }))
    expect((input as HTMLInputElement).value).toBe('')
    expect(screen.queryByText('No nodes match “no-such-title”.')).toBeNull()
    expect(screen.getByText('13 nodes')).toBeDefined()
    expect(screen.getByRole('group', { name: 'Agent flow list' })).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(card(container, 'user:u1')).toBeDefined()
    fireEvent.change(input, { target: { value: 'shell' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('2 nodes')).toBeDefined()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('13 nodes')).toBeDefined()
    expect(card(container, 'user:u1')).toBeDefined()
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

  it('shows the resolved root agent preset with session title in root header, details and list', () => {
    const view = renderView({
      sessionTitle: 'Implement issue #109 on branch',
      sessionPreset: 'superadmin',
      presets: [{ id: 'superadmin', trust: 'system', isDefault: false, name: 'Superadmin' }],
    })
    const rootHeader = containerHeader(view.container, 'agent:session-1')
    expect(rootHeader.querySelector('.dsh-flow__context-role')?.textContent).toBe('Agent')
    expect(rootHeader.querySelector('.dsh-flow__context-label')?.textContent).toBe(
      'Superadmin · Implement issue #109 on branch',
    )

    fireEvent.click(card(view.container, 'model:a1'))
    const modelDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(factValue(modelDetails, 'Agent')).toBe('Superadmin · Implement issue #109 on branch')
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    const modelRow = list.querySelector('[data-flow-node-id="model:a1"]')?.closest('li')
    expect(modelRow?.textContent).toContain('Agent: Superadmin · Implement issue #109 on branch')

    // Without a matching roster entry the safe raw preset label is used.
    view.rerender(
      <FlowView
        sessionId="session-1"
        timeline={timeline}
        subagents={subagents}
        sessionTitle="Implement issue #109 on branch"
        sessionPreset="custom-agent"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }))
    expect(
      containerHeader(view.container, 'agent:session-1').querySelector('.dsh-flow__context-label')
        ?.textContent,
    ).toBe('custom-agent · Implement issue #109 on branch')
  })

  it('deduplicates a root title matching its preset and falls back to title or localized root label', () => {
    const view = renderView({
      sessionTitle: 'Superadmin',
      sessionPreset: 'superadmin',
      presets: [{ id: 'superadmin', trust: 'system', isDefault: false, name: 'Superadmin' }],
    })
    expect(
      containerHeader(view.container, 'agent:session-1').querySelector('.dsh-flow__context-label')
        ?.textContent,
    ).toBe('Superadmin')

    view.rerender(
      <FlowView
        sessionId="session-1"
        timeline={timeline}
        subagents={subagents}
        sessionTitle="Investigate parser"
      />,
    )
    expect(
      containerHeader(view.container, 'agent:session-1').querySelector('.dsh-flow__context-label')
        ?.textContent,
    ).toBe('Investigate parser')

    view.rerender(<FlowView sessionId="session-1" timeline={timeline} subagents={subagents} />)
    expect(
      containerHeader(view.container, 'agent:session-1').querySelector('.dsh-flow__context-label')
        ?.textContent,
    ).toBe('Root agent')
  })

  it('shows structured preset identity in agent context titles, list rows and details as child projections load', async () => {
    const s0 = deferred<AgentFlowProjection>()
    const loaders = mockLoaders()
    const loadAgentFlow = vi.fn<LoadAgentFlow>((sessionId, signal) => {
      if (sessionId === 'superadmin0') return s0.promise
      return loaders.loadAgentFlow(sessionId, signal)
    })
    const presets = [{ id: 'orchestrator', trust: 'system' as const, isDefault: false, name: 'Orchestrator' }]
    const { container } = renderView({
      presets,
      loadAgentFlow,
      loadAgentChildren: loaders.loadAgentChildren,
    })
    expect(containerHeader(container, 'workflow:wf-1:member:1').textContent).toContain(
      'superadmin0 · Prepare parser',
    )
    expect(containerHeader(container, 'workflow:wf-1:member:1').textContent).not.toContain('Orchestrator')
    await act(async () => {
      s0.resolve(superadmin0Projection)
      await s0.promise
    })
    await waitFor(() => {
      expect(
        containerHeader(container, 'workflow:wf-1:member:1').querySelector('.dsh-flow__context-label')
          ?.textContent,
      ).toBe('Orchestrator · superadmin0 · Prepare parser')
      expect(
        containerHeader(container, 'subagent:superadmin0').querySelector('.dsh-flow__context-label')
          ?.textContent,
      ).toBe('Orchestrator · superadmin0 · Prepare parser')
      expect(
        containerHeader(container, 'subagent:superadmin1').querySelector('.dsh-flow__context-label')
          ?.textContent,
      ).toBe('custom-flow · superadmin1 · Verify output')
    })

    fireEvent.click(nodeButton(container, 'workflow:wf-1:member:1'))
    const memberDetails = screen.getByRole('region', {
      name: 'Details for Orchestrator · superadmin0 · Prepare parser',
    })
    expect(factValue(memberDetails, 'Agent')).toBe('Orchestrator · superadmin0 · Prepare parser')
    expect(memberDetails.textContent).not.toContain('Orchestrator · Orchestrator')

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    const memberRow = list.querySelector('[data-flow-node-id="workflow:wf-1:member:1"]')?.closest('li')
    expect(memberRow?.querySelector('.dsh-flow__list-label')?.textContent).toBe(
      'Orchestrator · superadmin0 · Prepare parser',
    )
    expect(memberRow?.textContent).toContain('Agent: Orchestrator · superadmin0 · Prepare parser')
    const modelRow = list.querySelector('[data-flow-node-id="model:s0~agent:superadmin0"]')?.closest('li')
    expect(modelRow?.textContent).toContain('Agent: Orchestrator · superadmin0 · Prepare parser')
  })

  it('deduplicates identical preset, runtime name and task label values', async () => {
    const loaders = mockLoaders()
    const dedupedProjection: AgentFlowProjection = {
      ...superadmin0Projection,
      agents: [
        {
          id: 'agent:superadmin0',
          parentId: 'agent:session-1',
          name: 'superadmin0',
          label: 'Prepare parser',
          preset: 'superadmin0',
          status: 'inactive',
          depth: 1,
          sourceId: 'superadmin0',
        },
      ],
    }
    const loadAgentFlow = vi.fn<LoadAgentFlow>((sessionId, signal) => {
      if (sessionId === 'superadmin0') return Promise.resolve(dedupedProjection)
      return loaders.loadAgentFlow(sessionId, signal)
    })
    const { container } = renderView({
      loadAgentFlow,
      loadAgentChildren: loaders.loadAgentChildren,
    })
    await waitFor(() =>
      expect(
        containerHeader(container, 'workflow:wf-1:member:1').querySelector('.dsh-flow__context-label')
          ?.textContent,
      ).toBe('superadmin0 · Prepare parser'),
    )
  })

  it('renders selected current-session payloads locally without network reads and keeps them out of cards and list rows', () => {
    const loadFullNode = vi.fn<LoadFullNode>()
    const loadAgentPayload = vi.fn<LoadAgentPayload>()
    const { container } = renderView({ loadFullNode, loadAgentPayload })
    expect(loadFullNode).not.toHaveBeenCalled()
    expect(loadAgentPayload).not.toHaveBeenCalled()
    expectNoDeepContent(container)

    fireEvent.click(card(container, 'turn:1'))
    expect(screen.getByRole('region', { name: 'Details for Turn 1' })).toBeDefined()
    expect(container.querySelector('[data-flow-payload]')).toBeNull()
    fireEvent.click(nodeButton(container, 'workflow:wf-1'))
    expect(screen.getByRole('region', { name: 'Details for audit' }).textContent).toContain(
      'No content is available for this item.',
    )
    expect(container.querySelector('[data-flow-payload]')?.getAttribute('data-flow-payload')).toBe(
      'unavailable',
    )
    expect(loadFullNode).not.toHaveBeenCalled()
    expect(loadAgentPayload).not.toHaveBeenCalled()

    fireEvent.click(card(container, 'user:u1'))
    const userDetails = screen.getByRole('region', { name: 'Details for User message' })
    expect(within(userDetails).getByText('Prompt', { selector: 'h5' })).toBeDefined()
    expect(userDetails.querySelector('pre.dsh-flow__payload-text')?.textContent).toBe('PROMPT_BODY_SECRET')
    expect(userDetails.querySelector('[data-flow-payload]')?.getAttribute('data-flow-payload')).toBe('ready')
    expect(card(container, 'user:u1').textContent).not.toContain('PROMPT_BODY_SECRET')

    fireEvent.click(card(container, 'model:a1'))
    const modelDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(within(modelDetails).getByText('Response', { selector: 'h5' })).toBeDefined()
    expect(modelDetails.querySelector('pre.dsh-flow__payload-text')?.textContent).toBe('RESPONSE_BODY_SECRET')
    expect(within(modelDetails).queryByText('Reasoning', { selector: 'h5' })).toBeNull()
    expect(modelDetails.textContent).not.toContain('Unknown')

    fireEvent.click(card(container, 'tool:t1'))
    const toolDetails = screen.getByRole('region', { name: 'Details for shell · t1' })
    expect(within(toolDetails).getByText('Arguments', { selector: 'h5' })).toBeDefined()
    expect(within(toolDetails).getByText('Result', { selector: 'h5' })).toBeDefined()
    expect(within(toolDetails).queryByText('Error', { selector: 'h5' })).toBeNull()
    const toolText = toolDetails.querySelectorAll('pre.dsh-flow__payload-text')
    expect(toolText[0]?.textContent).toBe('TOOL_INPUT_SECRET')
    expect(toolText[1]?.textContent).toBe('TOOL_OUTPUT_SECRET')

    fireEvent.click(card(container, 'tool:t2'))
    const tool2Details = screen.getByRole('region', { name: 'Details for shell · t2' })
    expect(within(tool2Details).queryByText('Arguments', { selector: 'h5' })).toBeNull()
    expect(within(tool2Details).queryByText('Result', { selector: 'h5' })).toBeNull()
    expect(within(tool2Details).queryByText('Error', { selector: 'h5' })).toBeNull()
    expect(tool2Details.textContent).toContain('No content is available for this item.')
    expect(tool2Details.textContent).not.toContain('Unknown')
    expect(card(container, 'tool:t2').textContent).not.toContain('No content is available')

    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    const list = screen.getByRole('group', { name: 'Agent flow list' })
    for (const secret of ['PROMPT_BODY_SECRET', 'RESPONSE_BODY_SECRET', 'TOOL_INPUT_SECRET'])
      expect(list.textContent).not.toContain(secret)
    expect(loadFullNode).not.toHaveBeenCalled()
    expect(loadAgentPayload).not.toHaveBeenCalled()
  })

  it('renders multi-line assistant reasoning and tool errors from local payloads', () => {
    const richNodes: readonly TimelineNode[] = [
      {
        kind: 'assistant-message',
        id: 'a-rich',
        markdown: 'line one\nline two',
        streaming: false,
        turn: 1,
        step: 1,
        modelLabel: 'deepseek-chat',
        reasoning: { markdown: 'THINKING_LINE_1\nTHINKING_LINE_2', streaming: false },
        timing: { stepStartTime: 1_000, firstTokenTime: 1_100, completedTime: 1_200 },
      },
      {
        kind: 'tool',
        id: 't-rich',
        tool: {
          id: 't-rich',
          name: 'shell',
          category: 'execution',
          title: 'shell',
          status: 'failed',
          inputSummary: 'INPUT_LINE_1\nINPUT_LINE_2',
          error: 'BOOM_FAILED',
          metadata: {},
        },
      },
    ]
    const { container } = renderView({
      sessionId: 'session-rich',
      timeline: { sessionId: 'session-rich', nodes: richNodes },
      subagents: [],
    })
    fireEvent.click(card(container, 'model:a-rich'))
    const modelDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    const modelText = modelDetails.querySelectorAll('pre.dsh-flow__payload-text')
    expect(modelText[0]?.textContent).toBe('line one\nline two')
    expect(within(modelDetails).getByText('Reasoning', { selector: 'h5' })).toBeDefined()
    expect(modelText[1]?.textContent).toBe('THINKING_LINE_1\nTHINKING_LINE_2')

    fireEvent.click(card(container, 'tool:t-rich'))
    const toolDetails = screen.getByRole('region', { name: 'Details for shell · t-rich' })
    expect(within(toolDetails).getByText('Arguments', { selector: 'h5' })).toBeDefined()
    expect(within(toolDetails).getByText('Error', { selector: 'h5' })).toBeDefined()
    expect(within(toolDetails).queryByText('Result', { selector: 'h5' })).toBeNull()
    const toolText = toolDetails.querySelectorAll('pre.dsh-flow__payload-text')
    expect(toolText[0]?.textContent).toBe('INPUT_LINE_1\nINPUT_LINE_2')
    expect(toolText[1]?.textContent).toBe('BOOM_FAILED')
  })

  it('lazily loads an omitted current-session node only when selected, with loading and cache', async () => {
    const pending = deferred<TimelineNode>()
    const loadFullNode = vi.fn<LoadFullNode>((nodeId, signal) => {
      void nodeId
      void signal
      return pending.promise
    })
    const { container } = renderView({ omittedNodeIds: ['u1'], loadFullNode })
    expect(loadFullNode).not.toHaveBeenCalled()
    fireEvent.click(card(container, 'turn:1'))
    expect(loadFullNode).not.toHaveBeenCalled()
    fireEvent.click(card(container, 'user:u1'))
    expect(loadFullNode).toHaveBeenCalledWith('u1', expect.any(AbortSignal))
    const loadingDetails = screen.getByRole('region', { name: 'Details for User message' })
    expect(within(loadingDetails).getByRole('status').textContent).toContain('Loading content')
    expect(loadingDetails.querySelector('[data-flow-payload]')?.getAttribute('data-flow-payload')).toBe(
      'loading',
    )
    await act(async () => {
      pending.resolve({
        kind: 'user-message',
        id: 'u1',
        markdown: 'FULL_LINE_1\nFULL_LINE_2',
        source: 'user',
      })
      await pending.promise
    })
    await waitFor(() =>
      expect(
        screen
          .getByRole('region', { name: 'Details for User message' })
          .querySelector('pre.dsh-flow__payload-text')?.textContent,
      ).toBe('FULL_LINE_1\nFULL_LINE_2'),
    )
    expect(
      screen
        .getByRole('region', { name: 'Details for User message' })
        .querySelector('[data-flow-payload]')
        ?.getAttribute('data-flow-payload'),
    ).toBe('ready')

    fireEvent.click(card(container, 'tool:t1'))
    expect(loadFullNode).toHaveBeenCalledTimes(1)
    fireEvent.click(card(container, 'user:u1'))
    expect(loadFullNode).toHaveBeenCalledTimes(1)
    expect(
      screen
        .getByRole('region', { name: 'Details for User message' })
        .querySelector('pre.dsh-flow__payload-text')?.textContent,
    ).toBe('FULL_LINE_1\nFULL_LINE_2')
  })

  it('shows a safe retryable alert for a failed current-session payload read', async () => {
    let fail = true
    const loadFullNode = vi.fn<LoadFullNode>((nodeId, signal) => {
      void nodeId
      void signal
      if (fail)
        return Promise.reject(
          Object.assign(new Error('raw host diagnostic PROMPT_BODY_SECRET'), {
            code: 'GENERATION_MISMATCH',
          }),
        )
      return Promise.resolve({ kind: 'user-message', id: 'u1', markdown: 'RECOVERED', source: 'user' })
    })
    const { container } = renderView({ omittedNodeIds: ['u1'], loadFullNode })
    fireEvent.click(card(container, 'user:u1'))
    const details = screen.getByRole('region', { name: 'Details for User message' })
    await waitFor(() => expect(within(details).getByRole('alert')).toBeDefined())
    expect(details.querySelector('[data-flow-payload]')?.getAttribute('data-flow-payload')).toBe('error')
    expect(details.textContent).not.toContain('raw host diagnostic')
    expect(details.textContent).not.toContain('PROMPT_BODY_SECRET')
    const retry = within(details).getByRole('button', { name: 'Retry' })
    fail = false
    fireEvent.click(retry)
    await waitFor(() =>
      expect(details.querySelector('pre.dsh-flow__payload-text')?.textContent).toBe('RECOVERED'),
    )
    expect(loadFullNode).toHaveBeenCalledTimes(2)
  })

  it('aborts omitted payload reads on selection change, unmount and session switch and ignores stale results', async () => {
    const pending = deferred<TimelineNode>()
    let signal: AbortSignal | undefined
    const loadFullNode = vi.fn<LoadFullNode>((nodeId, abortSignal) => {
      void nodeId
      signal = abortSignal
      return pending.promise
    })
    const { container } = renderView({ omittedNodeIds: ['u1'], loadFullNode })
    fireEvent.click(card(container, 'user:u1'))
    expect(signal?.aborted).toBe(false)
    fireEvent.click(card(container, 'tool:t1'))
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      pending.resolve({ kind: 'user-message', id: 'u1', markdown: 'STALE_SECRET', source: 'user' })
      await pending.promise
    })
    expect(container.textContent).not.toContain('STALE_SECRET')
    expect(screen.getByRole('region', { name: 'Details for shell · t1' })).toBeDefined()

    const unmountPending = deferred<TimelineNode>()
    let unmountSignal: AbortSignal | undefined
    const unmountLoad = vi.fn<LoadFullNode>((nodeId, abortSignal) => {
      void nodeId
      unmountSignal = abortSignal
      return unmountPending.promise
    })
    const unmounted = renderView({ omittedNodeIds: ['u1'], loadFullNode: unmountLoad })
    fireEvent.click(card(unmounted.container, 'user:u1'))
    expect(unmountSignal?.aborted).toBe(false)
    unmounted.unmount()
    expect(unmountSignal?.aborted).toBe(true)

    const switchPending = deferred<TimelineNode>()
    let switchSignal: AbortSignal | undefined
    const switchLoad = vi.fn<LoadFullNode>((nodeId, abortSignal) => {
      void nodeId
      switchSignal = abortSignal
      return switchPending.promise
    })
    const switched = renderView({ omittedNodeIds: ['u1'], loadFullNode: switchLoad })
    fireEvent.click(card(switched.container, 'user:u1'))
    expect(switchSignal?.aborted).toBe(false)
    switched.rerender(
      <FlowView
        sessionId="session-2"
        timeline={{ sessionId: 'session-2', nodes: [] }}
        subagents={[]}
        loadFullNode={switchLoad}
      />,
    )
    expect(switchSignal?.aborted).toBe(true)
    await act(async () => {
      switchPending.resolve({
        kind: 'user-message',
        id: 'u1',
        markdown: 'STALE_AFTER_SWITCH',
        source: 'user',
      })
      await switchPending.promise
    })
    expect(switched.container.textContent).not.toContain('STALE_AFTER_SWITCH')
  })

  it('lazily reads child-session payloads with loading, caching, undefined handling and truncation notes', async () => {
    const modelPayload = deferred<AgentFlowPayload | undefined>()
    const loadAgentPayload = vi.fn<LoadAgentPayload>((sessionId, sourceId, signal) => {
      void sessionId
      void signal
      if (sourceId === 's0-model-row') return modelPayload.promise
      return Promise.resolve(undefined)
    })
    const { view } = await renderLoadedView({ loadAgentPayload })
    const { container } = view
    expect(loadAgentPayload).not.toHaveBeenCalled()
    fireEvent.click(card(container, 'model:s0~agent:superadmin0'))
    expect(loadAgentPayload).toHaveBeenCalledWith('superadmin0', 's0-model-row', expect.any(AbortSignal))
    const loadingDetails = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    expect(within(loadingDetails).getByRole('status').textContent).toContain('Loading content')
    await act(async () => {
      modelPayload.resolve({
        kind: 'message',
        role: 'assistant',
        markdown: 'CHILD_LINE_1\nCHILD_LINE_2',
        reasoning: 'CHILD_REASON',
        truncated: true,
      })
      await modelPayload.promise
    })
    const details = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    await waitFor(() =>
      expect(details.querySelector('pre.dsh-flow__payload-text')?.textContent).toBe(
        'CHILD_LINE_1\nCHILD_LINE_2',
      ),
    )
    expect(within(details).getByText('Response', { selector: 'h5' })).toBeDefined()
    expect(within(details).getByText('Reasoning', { selector: 'h5' })).toBeDefined()
    expect(details.querySelectorAll('pre.dsh-flow__payload-text')[1]?.textContent).toBe('CHILD_REASON')
    expect(within(details).getByText('Content is truncated to a bounded length.')).toBeDefined()
    expect(details.querySelector('[data-flow-payload]')?.getAttribute('data-flow-payload')).toBe('truncated')

    fireEvent.click(card(container, 'model:a1'))
    fireEvent.click(card(container, 'model:s0~agent:superadmin0'))
    expect(loadAgentPayload.mock.calls.filter(([sessionId]) => sessionId === 'superadmin0')).toHaveLength(1)

    fireEvent.click(card(container, 'tool:s0~agent:superadmin0'))
    await waitFor(() =>
      expect(
        screen
          .getByRole('region', { name: 'Details for read_file · s0' })
          .querySelector('[data-flow-payload]')
          ?.getAttribute('data-flow-payload'),
      ).toBe('unavailable'),
    )
    expect(loadAgentPayload).toHaveBeenCalledWith('superadmin0', 's0-tool-row', expect.any(AbortSignal))
    const undefinedDetails = screen.getByRole('region', { name: 'Details for read_file · s0' })
    expect(undefinedDetails.textContent).toContain('No content is available for this item.')
    expect(within(undefinedDetails).queryByRole('alert')).toBeNull()
    expect(within(undefinedDetails).queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('shows a safe retryable alert for a failed child payload read', async () => {
    let fail = true
    const loadAgentPayload = vi.fn<LoadAgentPayload>((sessionId, sourceId, signal) => {
      void sessionId
      void sourceId
      void signal
      if (fail)
        return Promise.reject(
          Object.assign(new Error('raw child diagnostic'), { code: 'GENERATION_MISMATCH' }),
        )
      return Promise.resolve({
        kind: 'message',
        role: 'assistant',
        markdown: 'CHILD_RECOVERED',
        truncated: false,
      })
    })
    const { view } = await renderLoadedView({ loadAgentPayload })
    const { container } = view
    fireEvent.click(card(container, 'model:s0~agent:superadmin0'))
    const details = screen.getByRole('region', { name: 'Details for deepseek-chat' })
    await waitFor(() => expect(within(details).getByRole('alert')).toBeDefined())
    expect(details.querySelector('[data-flow-payload]')?.getAttribute('data-flow-payload')).toBe('error')
    expect(details.textContent).not.toContain('raw child diagnostic')
    fail = false
    fireEvent.click(within(details).getByRole('button', { name: 'Retry' }))
    await waitFor(() =>
      expect(details.querySelector('pre.dsh-flow__payload-text')?.textContent).toBe('CHILD_RECOVERED'),
    )
    expect(loadAgentPayload.mock.calls.filter(([sessionId]) => sessionId === 'superadmin0')).toHaveLength(2)
  })

  it('aborts child payload reads on selection change, unmount and session switch and ignores stale results', async () => {
    const pending = deferred<AgentFlowPayload | undefined>()
    let signal: AbortSignal | undefined
    const loadAgentPayload = vi.fn<LoadAgentPayload>((sessionId, sourceId, abortSignal) => {
      void sessionId
      void sourceId
      signal = abortSignal
      return pending.promise
    })
    const { view } = await renderLoadedView({ loadAgentPayload })
    const { container } = view
    fireEvent.click(card(container, 'model:s0~agent:superadmin0'))
    expect(signal?.aborted).toBe(false)
    fireEvent.click(card(container, 'model:a1'))
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      pending.resolve({
        kind: 'message',
        role: 'assistant',
        markdown: 'STALE_CHILD_PAYLOAD',
        truncated: false,
      })
      await pending.promise
    })
    expect(container.textContent).not.toContain('STALE_CHILD_PAYLOAD')
    expect(screen.getByRole('region', { name: 'Details for deepseek-chat' })).toBeDefined()
    view.unmount()

    const unmountPending = deferred<AgentFlowPayload | undefined>()
    let unmountSignal: AbortSignal | undefined
    const unmountLoad = vi.fn<LoadAgentPayload>((sessionId, sourceId, abortSignal) => {
      void sessionId
      void sourceId
      unmountSignal = abortSignal
      return unmountPending.promise
    })
    const unmounted = await renderLoadedView({ loadAgentPayload: unmountLoad })
    fireEvent.click(card(unmounted.view.container, 'model:s0~agent:superadmin0'))
    expect(unmountSignal?.aborted).toBe(false)
    unmounted.view.unmount()
    expect(unmountSignal?.aborted).toBe(true)

    const switchPending = deferred<AgentFlowPayload | undefined>()
    let switchSignal: AbortSignal | undefined
    const switchLoad = vi.fn<LoadAgentPayload>((sessionId, sourceId, abortSignal) => {
      void sessionId
      void sourceId
      switchSignal = abortSignal
      return switchPending.promise
    })
    const switched = await renderLoadedView({ loadAgentPayload: switchLoad })
    fireEvent.click(card(switched.view.container, 'model:s0~agent:superadmin0'))
    expect(switchSignal?.aborted).toBe(false)
    switched.view.rerender(
      <FlowView
        sessionId="session-2"
        timeline={{ sessionId: 'session-2', nodes: [] }}
        subagents={[]}
        loadAgentPayload={switchLoad}
        loadAgentFlow={switched.loadAgentFlow}
        loadAgentChildren={switched.loadAgentChildren}
      />,
    )
    expect(switchSignal?.aborted).toBe(true)
    await act(async () => {
      switchPending.resolve({
        kind: 'message',
        role: 'assistant',
        markdown: 'STALE_AFTER_SWITCH',
        truncated: false,
      })
      await switchPending.promise
    })
    expect(switched.view.container.textContent).not.toContain('STALE_AFTER_SWITCH')
    switched.view.unmount()
  })
})

describe('Flow across session boundaries', () => {
  const child = subagents[0]!
  const response = nodes[1]!
  const projectChild = (
    sessionId: string,
    messages: readonly TimelineNode[] = [],
  ): Promise<AgentFlowProjection> =>
    Promise.resolve(
      buildAgentFlow({ sessionId, ownerAgentId: sessionId, parentSessionId: 'session-1', nodes: messages }),
    )

  it('keeps identical turns, edges and payload sources separate', async () => {
    const load = vi
      .fn<LoadAgentPayload>()
      .mockResolvedValue({ kind: 'message', role: 'assistant', markdown: 'child reply', truncated: false })
    const { container } = renderView({
      subagents: [child],
      loadAgentFlow: (id) => projectChild(id, [response]),
      loadAgentPayload: load,
    })
    const copy = await waitFor(() => card(container, 'model:a1~agent:superadmin0'))
    expect(card(container, 'turn:1~agent:superadmin0').dataset.flowContainerId).toBe('subagent:superadmin0')
    expect(
      container.querySelector(
        '[data-flow-edge-from="turn:1~agent:superadmin0"][data-flow-edge-to="model:a1~agent:superadmin0"]',
      ),
    ).not.toBeNull()
    fireEvent.click(card(container, 'model:a1'))
    expect(container.querySelector('pre')?.textContent).toBe('RESPONSE_BODY_SECRET')
    fireEvent.click(copy)
    await screen.findByText('child reply')
    expect(load).toHaveBeenCalledWith(child.id, 'a1', expect.any(AbortSignal))
    load.mockResolvedValue({
      kind: 'message',
      role: 'assistant',
      markdown: 'updated reply',
      truncated: false,
    })
    fireEvent.click(buttonByName('Refresh'))
    fireEvent.click(await waitFor(() => card(container, 'model:a1~agent:superadmin0')))
    await screen.findByText('updated reply')
  })
  it('invalidates a full read when a clipped message changes', async () => {
    const answer = (markdown: string): TimelineNode => ({
      kind: 'assistant-message',
      id: 'a1',
      markdown,
      streaming: false,
    })
    const load = vi.fn<LoadFullNode>().mockResolvedValue(answer('old'))
    const props = {
      sessionId: 'session-1',
      timeline,
      subagents: [],
      loadFullNode: load,
      omittedNodeIds: ['a1'],
    }
    const view = renderView(props)
    fireEvent.click(card(view.container, 'model:a1'))
    await screen.findByText('old')
    load.mockResolvedValue(answer('new'))
    view.rerender(<FlowView {...props} timeline={{ ...timeline, nodes: [answer('changed')] }} />)
    await screen.findByText('new')
  })
  it('redacts nested titles and reports known descendants beyond the depth limit', async () => {
    const item = (i: number): SubagentView => ({
      ...child,
      id: 'd' + i,
      parentSessionId: i === 1 ? 'session-1' : 'd' + (i - 1),
      label: 'scan /private/fixture.txt password=FAKE_TEST',
      hasChildren: true,
    })
    const { container } = renderView({
      subagents: [item(1)],
      loadAgentFlow: (id) => projectChild(id),
      loadAgentChildren: (id) =>
        Promise.resolve({ entries: [item(Number(id.slice(1)) + 1)], parentAvailable: true }),
    })
    await screen.findByText(/omitted at depth/)
    expect(container.textContent).not.toMatch(/FAKE_TEST|fixture.txt/)
    expect(container.querySelector('[data-flow-agent-id="agent:d4"]')).not.toBeNull()
  })
  it('keeps list retry available and excludes external sessions from the read budget', async () => {
    const load = vi.fn<LoadAgentFlow>().mockRejectedValue(new Error('unavailable'))
    const { container } = renderView({
      subagents: [
        ...Array.from({ length: 23 }, (_, i) => ({ ...child, id: 'x' + i, mode: 'external' as const })),
        child,
      ],
      loadAgentFlow: load,
    })
    await screen.findByRole('alert')
    expect(load.mock.calls.map(([id]) => id)).toEqual([child.id])
    fireEvent.click(buttonByName('List'))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button'))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(container.querySelector('[data-flow-child-retry]')).not.toBeNull()
  })
  it('allocates the final child slot in catalogue order even when the first catalogue is slow', async () => {
    const gate = deferred<void>()
    const load = vi.fn<LoadAgentFlow>((id) => projectChild(id))
    const read = vi.fn<LoadAgentChildren>(async (id) => {
      if (id === 'A') await gate.promise
      return {
        parentAvailable: true,
        entries:
          id.length === 1
            ? Array.from({ length: 11 }, (_, i) => ({
                ...child,
                id: id + i,
                parentSessionId: id,
                hasChildren: false,
              }))
            : [],
      }
    })
    renderView({
      timeline: { ...timeline, nodes: [] },
      subagents: ['A', 'B'].map((id) => ({ ...child, id })),
      loadAgentFlow: load,
      loadAgentChildren: read,
    })
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    await act(async () => {
      gate.resolve()
      await gate.promise
    })
    await waitFor(() => expect(load).toHaveBeenCalledTimes(23))
    expect(load.mock.calls.map(([id]) => id)).toContain('A10')
    expect(load.mock.calls.map(([id]) => id)).not.toContain('B10')
  })
  it('bounds the merged graph and announces clipping', async () => {
    const children = Array.from({ length: 3 }, (_, i) => ({ ...child, id: 'child' + i }))
    const { container } = renderView({
      subagents: children,
      loadAgentFlow: (id) =>
        projectChild(
          id,
          Array.from({ length: 175 }, (_, i) => ({ ...response, id: 'm' + i })),
        ),
    })
    await waitFor(() => expect(container.querySelector('.dsh-flow__truncated')).not.toBeNull(), {
      timeout: 4000,
    })
    expect(container.querySelectorAll('[data-flow-node-id]').length).toBeLessThanOrEqual(512)
  })
  it('leaves shortcuts outside Flow alone and distinguishes same-name calls despite invalid timestamps', () => {
    const { container } = renderView({
      subagents: [],
      timeline: {
        ...timeline,
        turnTimings: { '1': { startedAt: Number.MAX_SAFE_INTEGER } },
        nodes: [response, { ...response, id: 'a2' }],
      },
    })
    const event = keyboardEvent({ key: '=', ctrlKey: true })
    document.body.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    fireEvent.click(card(container, 'turn:1'))
    const lines = Array.from(container.querySelectorAll('.dsh-flow__relations li'), (el) => el.textContent)
    expect(lines.some((line) => line?.includes('model:a1'))).toBe(true)
    expect(lines.some((line) => line?.includes('model:a2'))).toBe(true)
  })
})
