import type { BackendEvent, SubagentView } from '@dsh-vscode/domain'
import { describe, expect, it } from 'vitest'

import {
  AGENT_FLOW_MAX_EDGES,
  AGENT_FLOW_MAX_LABEL_LENGTH,
  AGENT_FLOW_MAX_NODES,
  AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_REASONING_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_TOOL_ERROR_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_TOOL_OUTPUT_LENGTH,
  buildAgentFlow,
  buildAgentFlowPayload,
  createAgentFlowProjector,
  type AgentFlowEdge,
  type AgentFlowNode,
  type AgentFlowSource,
} from '../src/agent-flow.js'
import type { TimelineNode } from '../src/nodes.js'
import { reduceTimelineBatch } from '../src/reducer.js'

const TOOL_STARTED = '2026-01-01T00:00:01.500Z'
const TOOL_COMPLETED = '2026-01-01T00:00:01.800Z'
const TOOL_STARTED_MS = Date.parse(TOOL_STARTED)
const TOOL_COMPLETED_MS = Date.parse(TOOL_COMPLETED)

const childSubagent: SubagentView = {
  kind: 'child',
  id: 'child-1',
  label: 'Child one',
  activity: 'inactive',
  parentSessionId: 'session-root',
  mode: 'one-shot',
  hasChildren: false,
}

const fullNodes: readonly TimelineNode[] = [
  { kind: 'user-message', id: 'u1', markdown: 'PROMPT_BODY_SECRET /home/george/private.txt' },
  {
    kind: 'assistant-message',
    id: 'assistant:1:1',
    markdown: 'RESPONSE_BODY_SECRET',
    streaming: false,
    turn: 1,
    step: 1,
    turnCompleted: true,
    modelLabel: 'deepseek-chat',
    usage: { inputTokens: 10, outputTokens: 5 },
    turnUsage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 },
    timing: { stepStartTime: 1_100, firstTokenTime: 1_200, completedTime: 1_400 },
  },
  {
    kind: 'tool',
    id: 'call-parent',
    tool: {
      id: 'call-parent',
      name: 'read',
      category: 'filesystem',
      title: 'read /home/george/private.txt',
      status: 'completed',
      turn: 1,
      step: 1,
      startedAt: TOOL_STARTED,
      completedAt: TOOL_COMPLETED,
      inputSummary: 'TOOL_INPUT_SECRET /home/george/private.txt',
      outputSummary: 'TOOL_OUTPUT_SECRET',
      locations: [{ path: '/home/george/private.txt', line: 3 }],
      metadata: { jobId: 'job-1', requestId: 'req-1' },
    },
  },
  {
    kind: 'tool',
    id: 'call-child',
    tool: {
      id: 'call-child',
      parentCallId: 'call-parent',
      name: 'grep',
      category: 'search',
      title: 'grep',
      status: 'completed',
      turn: 1,
      step: 1,
      startedAt: TOOL_STARTED,
      completedAt: TOOL_COMPLETED,
      metadata: {},
    },
  },
  {
    kind: 'workflow',
    id: 'workflow:run-1',
    startedAt: 3_000,
    endedAt: 3_600,
    memberTimings: [{ seq: 1, startedAt: 3_100, endedAt: 3_500 }],
    workflow: {
      id: 'run-1',
      sessionId: 'session-root',
      name: 'audit /home/george/private.txt',
      status: 'completed',
      stages: [
        {
          id: 'value:4:scan',
          phase: 'scan',
          members: [
            { seq: 1, label: 'check /home/george/private.txt', childId: 'child-1', status: 'completed' },
          ],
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

const fullSource: AgentFlowSource = {
  sessionId: 'session-root',
  parentSessionId: 'parent-session',
  turnTimings: { '1': { startedAt: 1_000, endedAt: 5_000, endReason: 'completed' } },
  subagents: [
    childSubagent,
    {
      kind: 'diagnostic',
      id: 'child-bad',
      parentSessionId: 'session-root',
      reason: 'corrupt',
    },
  ],
  nodes: fullNodes,
}

function nodeById(nodes: readonly AgentFlowNode[], id: string): AgentFlowNode {
  const node = nodes.find((entry) => entry.id === id)
  if (node === undefined) throw new Error(`Missing flow node ${id}`)
  return node
}

function edge(
  edges: readonly AgentFlowEdge[],
  from: string,
  to: string,
  kind: AgentFlowEdge['kind'],
): AgentFlowEdge | undefined {
  return edges.find((entry) => entry.from === from && entry.to === to && entry.kind === kind)
}

function acyclic(edges: readonly AgentFlowEdge[]): boolean {
  const outgoing = new Map<string, string[]>()
  for (const entry of edges) {
    const list = outgoing.get(entry.from) ?? []
    list.push(entry.to)
    outgoing.set(entry.from, list)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false
    if (visited.has(id)) return true
    visiting.add(id)
    for (const next of outgoing.get(id) ?? []) if (!visit(next)) return false
    visiting.delete(id)
    visited.add(id)
    return true
  }
  for (const id of outgoing.keys()) if (!visit(id)) return false
  return true
}

describe('buildAgentFlow', () => {
  it('projects every role and derives relations from structured state only', () => {
    const flow = buildAgentFlow(fullSource)
    expect(flow.truncated).toBe(false)
    expect(flow.nodes.map((node) => node.kind)).toEqual(
      expect.arrayContaining([
        'agent',
        'turn',
        'user',
        'model',
        'tool',
        'workflow',
        'workflow-member',
        'subagent',
        'team',
        'team-member',
        'team-task',
        'team-message',
      ]),
    )
    expect(new Set(flow.nodes.map((node) => node.role))).toEqual(
      new Set(['agent', 'model', 'tool', 'subagent', 'workflow', 'team']),
    )

    const turn = nodeById(flow.nodes, 'turn:1')
    expect(turn).toMatchObject({
      kind: 'turn',
      role: 'agent',
      status: 'completed',
      turn: 1,
      startedAt: 1_000,
      endedAt: 5_000,
      usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 },
    })
    const model = nodeById(flow.nodes, 'model:assistant:1:1')
    expect(model).toMatchObject({
      kind: 'model',
      role: 'model',
      status: 'completed',
      label: 'deepseek-chat',
      turn: 1,
      step: 1,
      modelLabel: 'deepseek-chat',
      usage: { inputTokens: 10, outputTokens: 5 },
      startedAt: 1_100,
      firstTokenAt: 1_200,
      endedAt: 1_400,
      sourceId: 'assistant:1:1',
    })
    const parentTool = nodeById(flow.nodes, 'tool:call-parent')
    expect(parentTool).toMatchObject({
      kind: 'tool',
      role: 'tool',
      status: 'completed',
      label: 'read',
      shortId: 'call-parent',
      stepModel: 'deepseek-chat',
      turn: 1,
      step: 1,
      startedAt: TOOL_STARTED_MS,
      endedAt: TOOL_COMPLETED_MS,
    })
    expect(nodeById(flow.nodes, 'tool:call-child')).toMatchObject({
      kind: 'tool',
      role: 'tool',
      label: 'grep',
      shortId: 'call-child',
      stepModel: 'deepseek-chat',
    })
    expect(nodeById(flow.nodes, 'subagent:child-1')).toMatchObject({
      kind: 'subagent',
      role: 'subagent',
      status: 'inactive',
      label: 'Child one',
    })
    expect(nodeById(flow.nodes, 'subagent:child-bad')).toMatchObject({
      kind: 'subagent',
      role: 'subagent',
      status: 'unavailable',
    })
    expect(nodeById(flow.nodes, 'workflow:run-1')).toMatchObject({
      kind: 'workflow',
      role: 'workflow',
      status: 'completed',
      label: 'audit [path]',
      startedAt: 3_000,
      endedAt: 3_600,
    })
    expect(nodeById(flow.nodes, 'workflow:run-1:member:1')).toMatchObject({
      kind: 'workflow-member',
      role: 'workflow',
      status: 'completed',
      label: 'check [path]',
      startedAt: 3_100,
      endedAt: 3_500,
    })
    expect(nodeById(flow.nodes, 'team-member:team-1:member-1')).toMatchObject({
      kind: 'team-member',
      role: 'team',
      status: 'active',
      label: 'Planner',
      startedAt: 4_000,
      updatedAt: 4_100,
    })
    expect(nodeById(flow.nodes, 'team-member:team-1:member-1').endedAt).toBeUndefined()
    expect(nodeById(flow.nodes, 'team-task:team-1:task-1')).toMatchObject({
      kind: 'team-task',
      role: 'team',
      status: 'in_progress',
      label: 'Verify mapping',
      startedAt: 4_200,
      updatedAt: 4_300,
    })
    expect(nodeById(flow.nodes, 'team:team-1')).toMatchObject({ kind: 'team', label: 'team-1' })
    expect(nodeById(flow.nodes, 'team-message:team-1:message-1')).toMatchObject({
      kind: 'team-message',
      role: 'team',
      status: 'queued',
      label: 'Planner',
      startedAt: 4_400,
      updatedAt: 4_400,
    })

    const edges = flow.edges
    expect(edge(edges, 'agent:parent-session', 'agent:session-root', 'parent-session')).toBeDefined()
    expect(edge(edges, 'agent:session-root', 'user:u1', 'agent-user')).toBeDefined()
    expect(edge(edges, 'agent:session-root', 'turn:1', 'agent-turn')).toBeDefined()
    expect(edge(edges, 'turn:1', 'model:assistant:1:1', 'turn-model')).toBeDefined()
    expect(edge(edges, 'model:assistant:1:1', 'tool:call-parent', 'model-tool')).toBeDefined()
    expect(edge(edges, 'tool:call-parent', 'tool:call-child', 'tool-subcall')).toBeDefined()
    expect(edge(edges, 'model:assistant:1:1', 'tool:call-child', 'model-tool')).toBeUndefined()
    expect(edge(edges, 'turn:1', 'tool:call-child', 'turn-tool')).toBeUndefined()
    expect(edge(edges, 'agent:session-root', 'workflow:run-1', 'agent-workflow')).toBeDefined()
    expect(edge(edges, 'workflow:run-1', 'workflow:run-1:member:1', 'workflow-member')).toBeDefined()
    expect(edge(edges, 'workflow:run-1:member:1', 'subagent:child-1', 'member-child')).toBeDefined()
    expect(edge(edges, 'agent:session-root', 'subagent:child-1', 'agent-subagent')).toBeDefined()
    expect(edge(edges, 'agent:session-root', 'subagent:child-bad', 'agent-subagent')).toBeDefined()
    expect(edge(edges, 'agent:session-root', 'team:team-1', 'agent-team')).toBeDefined()
    expect(edge(edges, 'team:team-1', 'team-member:team-1:member-1', 'team-member')).toBeDefined()
    expect(edge(edges, 'team:team-1', 'team-task:team-1:task-1', 'team-task')).toBeDefined()
    expect(edge(edges, 'team:team-1', 'team-message:team-1:message-1', 'team-message')).toBeDefined()
    expect(edge(edges, 'team-member:team-1:member-1', 'team-task:team-1:task-1', 'task-owner')).toBeDefined()
    expect(
      edge(edges, 'team-message:team-1:message-1', 'team-member:team-1:member-1', 'message-target'),
    ).toBeDefined()
    expect(acyclic(edges)).toBe(true)

    const serialized = JSON.stringify(flow)
    for (const secret of [
      'PROMPT_BODY_SECRET',
      'RESPONSE_BODY_SECRET',
      'TOOL_INPUT_SECRET',
      'TOOL_OUTPUT_SECRET',
      'TEAM_MESSAGE_SECRET',
      '/home/george/private.txt',
      'private.txt',
      'job-1',
      'req-1',
      'inputSummary',
      'markdown',
    ])
      expect(serialized, secret).not.toContain(secret)
  })

  it('leaves every unknown fact absent instead of guessing it', () => {
    const flow = buildAgentFlow({
      sessionId: 'session-root',
      turnTimings: { '1': { startedAt: 1_000, endedAt: 2_000, endReason: 'completed' } },
      subagents: [
        {
          kind: 'child',
          id: 'member-1',
          label: 'Same id as team member',
          activity: 'inactive',
          parentSessionId: 'session-root',
          mode: 'one-shot',
          hasChildren: false,
        },
      ],
      nodes: [
        {
          kind: 'assistant-message',
          id: 'assistant:1:1',
          markdown: 'answer',
          streaming: false,
          turn: 1,
          step: 1,
          timing: { stepStartTime: 1_000, firstTokenTime: null, completedTime: 2_000 },
        },
        {
          kind: 'tool',
          id: 'call-1',
          tool: {
            id: 'call-1',
            name: 'bash',
            category: 'execution',
            title: 'bash job-1',
            status: 'completed',
            turn: 1,
            step: 1,
            startedAt: '2026-01-01T00:00:01.000Z',
            completedAt: '2026-01-01T00:00:01.500Z',
            metadata: { jobId: 'job-1', providerRequestId: 'req-1' },
          },
        },
        {
          kind: 'team',
          id: 'team:member:team-1:member-1',
          activity: {
            kind: 'member',
            id: 'team:member:team-1:member-1',
            teamId: 'team-1',
            memberId: 'member-1',
            name: 'Planner',
            phase: 'active',
          },
        },
      ],
    })
    const model = nodeById(flow.nodes, 'model:assistant:1:1')
    expect(Object.hasOwn(model, 'label')).toBe(false)
    expect(model.firstTokenAt).toBeUndefined()
    expect(Object.hasOwn(model, 'firstTokenAt')).toBe(false)
    expect(model.startedAt).toBe(1_000)
    expect(model.endedAt).toBe(2_000)

    const teamMember = nodeById(flow.nodes, 'team-member:team-1:member-1')
    expect(edge(flow.edges, teamMember.id, 'subagent:member-1', 'agent-subagent')).toBeUndefined()
    expect(edge(flow.edges, 'agent:session-root', teamMember.id, 'agent-subagent')).toBeUndefined()
    expect(flow.edges.some((entry) => entry.from === teamMember.id && entry.to === 'subagent:member-1')).toBe(
      false,
    )
    expect(
      flow.edges.some((entry) => entry.from === 'agent:session-root' && entry.to === teamMember.id),
    ).toBe(false)

    const serialized = JSON.stringify(flow)
    expect(serialized).not.toContain('job-1')
    expect(serialized).not.toContain('req-1')
  })

  it('never fabricates end times or durations for running and unknown nodes', () => {
    const flow = buildAgentFlow({
      sessionId: 'session-root',
      activeTurn: 1,
      turnTimings: { '1': { startedAt: 100 } },
      nodes: [
        {
          kind: 'assistant-message',
          id: 'assistant:1:1',
          markdown: '',
          streaming: true,
          turn: 1,
          step: 1,
          timing: { stepStartTime: 100, firstTokenTime: 120, completedTime: null },
        },
        {
          kind: 'tool',
          id: 'call-running',
          tool: {
            id: 'call-running',
            name: 'bash',
            category: 'execution',
            title: 'bash',
            status: 'running',
            turn: 1,
            step: 1,
            startedAt: '2026-01-01T00:00:00.200Z',
            metadata: {},
          },
        },
        {
          kind: 'workflow',
          id: 'workflow:run-live',
          startedAt: 300,
          workflow: {
            id: 'run-live',
            sessionId: 'session-root',
            name: 'live',
            status: 'running',
            stages: [
              {
                id: 'value:0:',
                phase: '',
                members: [{ seq: 1, label: 'member', childId: 'child-live', status: 'running' }],
              },
            ],
          },
          memberTimings: [{ seq: 1, startedAt: 310 }],
        },
        {
          kind: 'team',
          id: 'team:member:team-1:member-prov',
          startedAt: 400,
          updatedAt: 410,
          activity: {
            kind: 'member',
            id: 'team:member:team-1:member-prov',
            teamId: 'team-1',
            memberId: 'member-prov',
            name: 'Scout',
            phase: 'provisioning',
          },
        },
        {
          kind: 'team',
          id: 'team:task:team-1:task-pending',
          startedAt: 420,
          updatedAt: 430,
          activity: {
            kind: 'task',
            id: 'team:task:team-1:task-pending',
            teamId: 'team-1',
            taskId: 'task-pending',
            subject: 'Wait',
            status: 'pending',
            blockedByCount: 0,
            writeScopeCount: 0,
          },
        },
        {
          kind: 'team',
          id: 'team:message:team-1:message-queued',
          startedAt: 440,
          updatedAt: 440,
          activity: {
            kind: 'message.queued',
            id: 'team:message:queued:team-1:message-queued',
            teamId: 'team-1',
            messageId: 'message-queued',
            senderName: 'Scout',
            targetId: 'member-prov',
          },
        },
      ],
    })
    const turn = nodeById(flow.nodes, 'turn:1')
    expect(turn).toMatchObject({ status: 'running', startedAt: 100 })
    expect(turn.endedAt).toBeUndefined()
    const model = nodeById(flow.nodes, 'model:assistant:1:1')
    expect(model).toMatchObject({ status: 'running', startedAt: 100, firstTokenAt: 120 })
    expect(model.endedAt).toBeUndefined()
    const tool = nodeById(flow.nodes, 'tool:call-running')
    expect(tool.status).toBe('running')
    expect(tool.startedAt).toBe(Date.parse('2026-01-01T00:00:00.200Z'))
    expect(tool.endedAt).toBeUndefined()
    const workflow = nodeById(flow.nodes, 'workflow:run-live')
    expect(workflow).toMatchObject({ status: 'running', startedAt: 300 })
    expect(workflow.endedAt).toBeUndefined()
    const member = nodeById(flow.nodes, 'workflow:run-live:member:1')
    expect(member).toMatchObject({ status: 'running', startedAt: 310 })
    expect(member.endedAt).toBeUndefined()
    const teamMember = nodeById(flow.nodes, 'team-member:team-1:member-prov')
    expect(teamMember).toMatchObject({ status: 'provisioning', startedAt: 400, updatedAt: 410 })
    expect(teamMember.endedAt).toBeUndefined()
    expect(nodeById(flow.nodes, 'team-task:team-1:task-pending').endedAt).toBeUndefined()
    expect(nodeById(flow.nodes, 'team-message:team-1:message-queued').endedAt).toBeUndefined()
    expect(nodeById(flow.nodes, 'subagent:child-live').startedAt).toBeUndefined()
    expect(nodeById(flow.nodes, 'subagent:child-live').endedAt).toBeUndefined()
    expect(nodeById(flow.nodes, 'agent:session-root').startedAt).toBeUndefined()
    expect(flow.nodes.some((node) => node.id === 'user:u1')).toBe(false)
  })

  it('handles malformed, duplicate, missing-parent and cyclic input deterministically', () => {
    const malformed = [
      null,
      42,
      {},
      { kind: 'assistant-message' },
      { kind: 'assistant-message', id: 5 },
      { kind: 'tool', id: 'bad-tool', tool: null },
      { kind: 'workflow', id: 'bad-wf', workflow: { id: 'run-bad', status: 'weird', stages: 'nope' } },
      { kind: 'team', id: 'bad-team', activity: { kind: 'member', teamId: '', memberId: 'x' } },
      { kind: 'user-message', id: 'u-ok', markdown: 'first', source: 'user' },
      { kind: 'user-message', id: 'u-ok', markdown: 'duplicate', source: 'user' },
      {
        kind: 'tool',
        id: 'tool-a',
        tool: {
          id: 'tool-a',
          parentCallId: 'tool-b',
          name: 'first-name',
          category: 'tool',
          title: 'a',
          status: 'completed',
          metadata: {},
        },
      },
      {
        kind: 'tool',
        id: 'tool-a',
        tool: {
          id: 'tool-a',
          parentCallId: 'tool-b',
          name: 'duplicate-name',
          category: 'tool',
          title: 'a',
          status: 'completed',
          metadata: {},
        },
      },
      {
        kind: 'tool',
        id: 'tool-b',
        tool: {
          id: 'tool-b',
          parentCallId: 'tool-a',
          name: 'second-name',
          category: 'tool',
          title: 'b',
          status: 'completed',
          metadata: {},
        },
      },
      {
        kind: 'tool',
        id: 'tool-c',
        tool: {
          id: 'tool-c',
          parentCallId: 'missing-parent',
          name: 'orphan',
          category: 'tool',
          title: 'c',
          status: 'completed',
          metadata: {},
        },
      },
    ] as unknown as TimelineNode[]
    const source: AgentFlowSource = {
      sessionId: 'session-root',
      activeTurn: 'bad' as unknown as number,
      closedTurns: [1, 'bad' as unknown as number],
      turnTimings: {
        bogus: { startedAt: 1 },
        '2': { startedAt: -5, endedAt: 'bad' as unknown as number },
      },
      subagents: [
        { kind: 'child', id: 5 } as unknown as SubagentView,
        { kind: 'child', id: 'a', parentSessionId: 'b', activity: 'running' } as unknown as SubagentView,
        { kind: 'child', id: 'b', parentSessionId: 'a', activity: 'running' } as unknown as SubagentView,
      ],
      nodes: malformed,
    }
    const flow = buildAgentFlow(source)
    expect(flow.nodes.filter((node) => node.kind === 'user').map((node) => node.id)).toEqual(['user:u-ok'])
    expect(flow.nodes.filter((node) => node.kind === 'tool').map((node) => node.id)).toEqual([
      'tool:tool-a',
      'tool:tool-b',
      'tool:tool-c',
    ])
    expect(nodeById(flow.nodes, 'tool:tool-a').label).toBe('first-name')
    expect(flow.nodes.some((node) => node.id === 'workflow:run-bad')).toBe(true)
    expect(nodeById(flow.nodes, 'workflow:run-bad').status).toBe('unknown')
    expect(flow.nodes.filter((node) => node.kind === 'team')).toHaveLength(0)
    const subagentEdges = flow.edges.filter((entry) => entry.kind === 'agent-subagent')
    expect(subagentEdges).toHaveLength(1)
    expect(acyclic(flow.edges)).toBe(true)
    const toolEdges = flow.edges.filter((entry) => entry.kind === 'tool-subcall')
    expect(toolEdges).toHaveLength(1)
    expect(toolEdges[0]).toMatchObject({ from: 'tool:tool-b', to: 'tool:tool-a' })
    expect(flow.edges.some((entry) => entry.to === 'tool:tool-c' && entry.kind === 'tool-subcall')).toBe(
      false,
    )
    expect(JSON.stringify(buildAgentFlow(source))).toBe(JSON.stringify(flow))
  })

  it('caps node count, keeps the newest window and marks truncation', () => {
    const nodes: TimelineNode[] = Array.from({ length: 600 }, (_, index) => ({
      kind: 'user-message',
      id: `u${index}`,
      markdown: `message ${index}`,
      source: 'user',
    }))
    const flow = buildAgentFlow({ nodes })
    expect(flow.truncated).toBe(true)
    expect(flow.nodes).toHaveLength(AGENT_FLOW_MAX_NODES)
    expect(flow.nodes[0]?.id).toBe('user:u88')
    expect(flow.nodes.at(-1)?.id).toBe('user:u599')
    expect(JSON.stringify(buildAgentFlow({ nodes }))).toBe(JSON.stringify(flow))
  })

  it('caps edge count and marks truncation without dropping nodes', () => {
    const nodes: TimelineNode[] = []
    for (let index = 0; index < 250; index += 1) {
      nodes.push({
        kind: 'team',
        id: `team:member:team-1:member-${index}`,
        activity: {
          kind: 'member',
          id: `team:member:team-1:member-${index}`,
          teamId: 'team-1',
          memberId: `member-${index}`,
          name: `Member ${index}`,
          phase: 'active',
        },
      })
      nodes.push({
        kind: 'team',
        id: `team:task:team-1:task-${index}`,
        activity: {
          kind: 'task',
          id: `team:task:team-1:task-${index}`,
          teamId: 'team-1',
          taskId: `task-${index}`,
          subject: `Task ${index}`,
          status: 'in_progress',
          ownerId: `member-${index}`,
          blockedByCount: 0,
          writeScopeCount: 0,
        },
      })
    }
    const flow = buildAgentFlow({ sessionId: 'session-root', nodes })
    expect(flow.truncated).toBe(true)
    expect(flow.edges).toHaveLength(AGENT_FLOW_MAX_EDGES)
    expect(flow.nodes.length).toBeLessThanOrEqual(AGENT_FLOW_MAX_NODES)
    expect(flow.nodes.length).toBeGreaterThan(500)
  })

  it('memoises unchanged source fields and recomputes when they change', () => {
    const project = createAgentFlowProjector()
    const source: AgentFlowSource = {
      sessionId: 'session-root',
      turnTimings: { '1': { startedAt: 1_000, endedAt: 2_000, endReason: 'completed' } },
      nodes: [
        {
          kind: 'assistant-message',
          id: 'assistant:1:1',
          markdown: 'answer',
          streaming: false,
          turn: 1,
          step: 1,
          timing: { stepStartTime: 1_000, firstTokenTime: null, completedTime: 2_000 },
        },
      ],
    }
    const first = project(source)
    expect(project(source)).toBe(first)
    expect(project({ ...source })).toBe(first)
    const next = project({ ...source, activeTurn: 2 })
    expect(next).not.toBe(first)
    expect(buildAgentFlow({ ...source, activeTurn: 2 })).toEqual(next)
  })

  it('uses structured identity labels, stable tool suffixes and unambiguous step models', () => {
    const flow = buildAgentFlow({
      sessionId: 'session-root',
      sessionTitle: '  Investigate parser  ',
      sessionPresetName: 'Standard mode',
      subagents: [
        {
          kind: 'child',
          id: 'child-1',
          name: 'Worker',
          label: 'Task label',
          activity: 'inactive',
          parentSessionId: 'session-root',
          mode: 'one-shot',
          hasChildren: false,
        },
      ],
      nodes: [
        {
          kind: 'assistant-message',
          id: 'assistant:1:1',
          markdown: 'RESPONSE_BODY_SECRET',
          streaming: false,
          turn: 1,
          step: 1,
          modelLabel: 'deepseek-chat',
          timing: { stepStartTime: 100, firstTokenTime: 120, completedTime: 200 },
        },
        {
          kind: 'tool',
          id: 'call-parent',
          tool: {
            id: 'call-parent',
            name: 'bash',
            category: 'execution',
            title: 'bash',
            status: 'completed',
            turn: 1,
            step: 1,
            metadata: {},
          },
        },
        {
          kind: 'tool',
          id: 'call-parent:ptc:1',
          tool: {
            id: 'call-parent:ptc:1',
            parentCallId: 'call-parent',
            name: 'bash',
            category: 'execution',
            title: 'bash',
            status: 'completed',
            metadata: {},
          },
        },
        {
          kind: 'workflow',
          id: 'workflow:run-2',
          workflow: {
            id: 'run-2',
            sessionId: 'session-root',
            name: '',
            status: 'running',
            stages: [],
          },
        },
        {
          kind: 'team',
          id: 'team:member:team-1:member-1',
          activity: {
            kind: 'member',
            id: 'team:member:team-1:member-1',
            teamId: 'team-1',
            memberId: 'member-1',
            name: 'Planner',
            phase: 'active',
          },
        },
      ],
    })
    expect(nodeById(flow.nodes, 'agent:session-root')).toMatchObject({ label: 'Investigate parser' })
    expect(nodeById(flow.nodes, 'model:assistant:1:1')).toMatchObject({
      label: 'deepseek-chat',
      modelLabel: 'deepseek-chat',
    })
    expect(nodeById(flow.nodes, 'tool:call-parent')).toMatchObject({
      label: 'bash',
      shortId: 'call-parent',
      stepModel: 'deepseek-chat',
    })
    expect(nodeById(flow.nodes, 'tool:call-parent:ptc:1')).toMatchObject({
      label: 'bash',
      shortId: 'call-parent:ptc:1',
      stepModel: 'deepseek-chat',
    })
    expect(nodeById(flow.nodes, 'subagent:child-1')).toMatchObject({ label: 'Worker · Task label' })
    expect(nodeById(flow.nodes, 'workflow:run-2')).toMatchObject({ label: 'run-2' })
    expect(nodeById(flow.nodes, 'team:team-1')).toMatchObject({ label: 'team-1' })
    expect(JSON.stringify(flow)).not.toContain('RESPONSE_BODY_SECRET')

    const presetFlow = buildAgentFlow({
      sessionId: 'session-root',
      sessionTitle: '   ',
      sessionPresetName: 'Standard mode',
      nodes: [],
    })
    expect(nodeById(presetFlow.nodes, 'agent:session-root').label).toBe('Standard mode')
    const fallbackFlow = buildAgentFlow({ sessionId: 'session-root', nodes: [] })
    expect(nodeById(fallbackFlow.nodes, 'agent:session-root').label).toBeUndefined()
  })

  it('emits one invocation edge per tool and falls back from model-tool to turn-tool', () => {
    const flow = buildAgentFlow({
      sessionId: 'session-root',
      nodes: [
        {
          kind: 'assistant-message',
          id: 'assistant:1:1',
          markdown: 'answer',
          streaming: false,
          turn: 1,
          step: 1,
          modelLabel: 'deepseek-chat',
          timing: { stepStartTime: 100, firstTokenTime: 120, completedTime: 200 },
        },
        {
          kind: 'tool',
          id: 'call-parent',
          tool: {
            id: 'call-parent',
            name: 'bash',
            category: 'execution',
            title: 'bash',
            status: 'completed',
            turn: 1,
            step: 1,
            metadata: {},
          },
        },
        {
          kind: 'tool',
          id: 'call-parent:ptc:1',
          tool: {
            id: 'call-parent:ptc:1',
            parentCallId: 'call-parent',
            name: 'bash',
            category: 'execution',
            title: 'bash',
            status: 'completed',
            metadata: {},
          },
        },
        {
          kind: 'tool',
          id: 'call-other',
          tool: {
            id: 'call-other',
            name: 'cat',
            category: 'filesystem',
            title: 'cat',
            status: 'completed',
            turn: 2,
            step: 1,
            metadata: {},
          },
        },
      ],
    })
    const incoming = (to: string): readonly AgentFlowEdge[] =>
      flow.edges.filter(
        (entry) =>
          entry.to === to &&
          (entry.kind === 'model-tool' || entry.kind === 'turn-tool' || entry.kind === 'tool-subcall'),
      )
    expect(incoming('tool:call-parent').map((entry) => entry.kind)).toEqual(['model-tool'])
    expect(incoming('tool:call-parent:ptc:1').map((entry) => entry.kind)).toEqual(['tool-subcall'])
    expect(incoming('tool:call-other').map((entry) => entry.kind)).toEqual(['turn-tool'])
    expect(flow.edges.every((entry) => entry.from !== entry.to)).toBe(true)
    expect(edge(flow.edges, 'tool:call-parent', 'tool:call-parent:ptc:1', 'tool-subcall')).toBeDefined()
  })

  it('emits agent lane descriptors with recursive lineage and per-node ownership', () => {
    const flow = buildAgentFlow({
      sessionId: 'session-root',
      parentSessionId: 'parent-session',
      sessionTitle: 'Lead work',
      sessionPresetName: 'Deep mode',
      subagents: [
        {
          kind: 'child',
          id: 'superadmin0',
          name: 'superadmin0',
          label: 'Prepare',
          activity: 'running',
          parentSessionId: 'session-root',
          mode: 'one-shot',
          hasChildren: true,
        },
        {
          kind: 'child',
          id: 'superadmin1',
          name: 'superadmin1',
          label: 'Check',
          activity: 'inactive',
          parentSessionId: 'session-root',
          mode: 'one-shot',
          hasChildren: true,
        },
        {
          kind: 'child',
          id: 'admin',
          name: 'admin',
          label: 'Review',
          activity: 'inactive',
          parentSessionId: 'superadmin0',
          mode: 'one-shot',
          hasChildren: false,
        },
      ],
      nodes: [
        {
          kind: 'assistant-message',
          id: 'assistant:1:1',
          markdown: 'SECRET_LEAD_RESPONSE',
          streaming: false,
          turn: 1,
          step: 1,
          modelLabel: 'deepseek-chat',
          timing: { stepStartTime: 100, firstTokenTime: 110, completedTime: 200 },
        },
        {
          kind: 'workflow',
          id: 'workflow:run-1',
          workflow: {
            id: 'run-1',
            sessionId: 'session-root',
            name: 'audit',
            status: 'running',
            stages: [
              {
                id: 'value:1:scan',
                phase: 'scan',
                members: [{ seq: 1, label: 'member task', childId: 'member-child', status: 'running' }],
              },
            ],
          },
        },
      ],
    })
    expect(flow.agents).toEqual([
      {
        id: 'agent:session-root',
        parentId: 'agent:parent-session',
        name: 'Deep mode',
        label: 'Lead work',
        preset: 'Deep mode',
        depth: 0,
        sourceId: 'session-root',
      },
      {
        id: 'agent:superadmin0',
        parentId: 'agent:session-root',
        name: 'superadmin0',
        label: 'Prepare',
        status: 'running',
        depth: 1,
        sourceId: 'superadmin0',
      },
      {
        id: 'agent:superadmin1',
        parentId: 'agent:session-root',
        name: 'superadmin1',
        label: 'Check',
        status: 'inactive',
        depth: 1,
        sourceId: 'superadmin1',
      },
      {
        id: 'agent:admin',
        parentId: 'agent:superadmin0',
        name: 'admin',
        label: 'Review',
        status: 'inactive',
        depth: 2,
        sourceId: 'admin',
      },
      {
        id: 'agent:member-child',
        parentId: 'agent:session-root',
        label: 'member task',
        status: 'running',
        depth: 1,
        sourceId: 'member-child',
      },
    ])
    expect(nodeById(flow.nodes, 'agent:session-root')).toMatchObject({ agentId: 'agent:session-root' })
    expect(nodeById(flow.nodes, 'subagent:superadmin0')).toMatchObject({ agentId: 'agent:superadmin0' })
    expect(nodeById(flow.nodes, 'subagent:admin')).toMatchObject({ agentId: 'agent:admin' })
    expect(nodeById(flow.nodes, 'workflow:run-1:member:1')).toMatchObject({
      agentId: 'agent:member-child',
    })
    expect(nodeById(flow.nodes, 'subagent:member-child')).toMatchObject({
      agentId: 'agent:member-child',
    })
    expect(nodeById(flow.nodes, 'model:assistant:1:1')).toMatchObject({
      agentId: 'agent:session-root',
    })
    const serialized = JSON.stringify(flow)
    expect(serialized).not.toContain('SECRET_LEAD_RESPONSE')
  })

  it('propagates a bounded sanitised structured preset on the root agent only', () => {
    const flow = buildAgentFlow({
      sessionId: 'session-root',
      sessionTitle: 'Lead work',
      sessionPresetName: '  Admin /home/private/preset.txt token=abc  ',
      nodes: [],
    })
    expect(flow.agents).toHaveLength(1)
    expect(flow.agents[0]).toMatchObject({
      id: 'agent:session-root',
      name: 'Admin [path] token=[redacted]',
      label: 'Lead work',
      preset: 'Admin [path] token=[redacted]',
    })

    const bounded = buildAgentFlow({
      sessionId: 'session-root',
      sessionPresetName: 'p'.repeat(AGENT_FLOW_MAX_LABEL_LENGTH * 2),
      nodes: [],
    })
    expect(bounded.agents[0]?.preset).toHaveLength(AGENT_FLOW_MAX_LABEL_LENGTH)
    expect(bounded.agents[0]?.preset?.endsWith('…')).toBe(true)

    const absent = buildAgentFlow({ sessionId: 'session-root', nodes: [] })
    expect(absent.agents[0]?.preset).toBeUndefined()
  })

  it('lets a child session projection emit its own root agent lane', () => {
    const flow = buildAgentFlow({
      sessionId: 'superadmin0',
      ownerAgentId: 'superadmin0',
      sessionTitle: 'Child session title',
      nodes: [
        {
          kind: 'assistant-message',
          id: 'assistant:1:1',
          markdown: 'SECRET_CHILD_RESPONSE',
          streaming: false,
          turn: 1,
          step: 1,
          modelLabel: 'deepseek-chat',
          timing: { stepStartTime: 100, firstTokenTime: 110, completedTime: 200 },
        },
      ],
    })
    expect(flow.agents).toEqual([
      {
        id: 'agent:superadmin0',
        label: 'Child session title',
        depth: 0,
        sourceId: 'superadmin0',
      },
    ])
    expect(flow.nodes.every((node) => node.agentId === 'agent:superadmin0')).toBe(true)
    expect(JSON.stringify(flow)).not.toContain('SECRET_CHILD_RESPONSE')
  })
})

describe('buildAgentFlowPayload', () => {
  it('builds real multi-line message payloads from structured user and assistant nodes only', () => {
    const user = buildAgentFlowPayload({
      kind: 'user-message',
      id: 'u1',
      markdown: 'Line one\r\nLine two /home/george/private.txt token=abc123',
    })
    expect(user).toEqual({
      kind: 'message',
      role: 'user',
      markdown: 'Line one\nLine two /home/george/private.txt token=abc123',
      truncated: false,
    })

    const assistant = buildAgentFlowPayload({
      kind: 'assistant-message',
      id: 'assistant:1:1',
      markdown: 'RESPONSE /home/private/out.txt password=secret',
      streaming: false,
      reasoning: { markdown: 'THINKING\nLine two token=xyz', streaming: false },
    })
    expect(assistant).toEqual({
      kind: 'message',
      role: 'assistant',
      markdown: 'RESPONSE /home/private/out.txt password=secret',
      reasoning: 'THINKING\nLine two token=xyz',
      truncated: false,
    })

    expect(
      buildAgentFlowPayload({
        kind: 'assistant-message',
        id: 'assistant:2:1',
        markdown: '',
        streaming: false,
      }),
    ).toEqual({ kind: 'message', role: 'assistant', markdown: '', truncated: false })

    expect(
      buildAgentFlowPayload({
        kind: 'user-message',
        id: 'u-control',
        markdown: 'A\r\nB\rC\tD\u0000E\u007fF',
      }),
    ).toEqual({
      kind: 'message',
      role: 'user',
      markdown: 'A\nB\nC\tD E F',
      truncated: false,
    })
  })

  it('keeps projection labels sanitised while payloads preserve transcript content', () => {
    const flow = buildAgentFlow({
      sessionId: 'session-root',
      nodes: [
        {
          kind: 'workflow',
          id: 'workflow:run-1',
          workflow: {
            id: 'run-1',
            sessionId: 'session-root',
            name: 'audit /home/private/plan.txt token=abc',
            status: 'running',
            stages: [],
          },
        },
        { kind: 'user-message', id: 'u1', markdown: '/home/private/prompt.txt\ntoken=secret' },
      ],
    })
    expect(nodeById(flow.nodes, 'workflow:run-1').label).toBe('audit [path] token=[redacted]')
    expect(JSON.stringify(flow)).not.toContain('/home/private')
    expect(
      buildAgentFlowPayload({
        kind: 'user-message',
        id: 'u1',
        markdown: '/home/private/prompt.txt\ntoken=secret',
      }),
    ).toEqual({
      kind: 'message',
      role: 'user',
      markdown: '/home/private/prompt.txt\ntoken=secret',
      truncated: false,
    })
  })

  it('builds tool payloads from structured summaries and error only', () => {
    const node: TimelineNode = {
      kind: 'tool',
      id: 'call-1',
      tool: {
        id: 'call-1',
        name: 'read',
        category: 'filesystem',
        title: 'read /home/private/title.txt',
        status: 'failed',
        inputSummary: 'INPUT /home/private/in.txt password=abc',
        outputSummary: 'OUTPUT /home/private/out.txt',
        error: 'ERROR /home/private/err.txt',
        locations: [{ path: '/home/private/in.txt', line: 3 }],
        metadata: { jobId: 'job-1', requestId: 'req-1', providerRequestId: 'prov-1' },
      },
    }
    const payload = buildAgentFlowPayload(node)
    expect(payload).toEqual({
      kind: 'tool',
      input: 'INPUT /home/private/in.txt password=abc',
      output: 'OUTPUT /home/private/out.txt',
      error: 'ERROR /home/private/err.txt',
      truncated: false,
    })
    const serialized = JSON.stringify(payload)
    for (const content of [
      '/home/private/in.txt',
      'password=abc',
      '/home/private/out.txt',
      '/home/private/err.txt',
    ])
      expect(serialized, content).toContain(content)
    for (const secret of [
      '/home/private/title.txt',
      'job-1',
      'req-1',
      'prov-1',
      'locations',
      'metadata',
      'inputSummary',
      'outputSummary',
    ])
      expect(serialized, secret).not.toContain(secret)
  })

  it('returns no payload for other node kinds and malformed nodes', () => {
    expect(
      buildAgentFlowPayload({
        kind: 'workflow',
        id: 'workflow:run-1',
        workflow: { id: 'run-1', sessionId: 'session-root', name: 'audit', status: 'running', stages: [] },
      }),
    ).toBeUndefined()
    expect(
      buildAgentFlowPayload({
        kind: 'turn-terminal',
        id: 'turn-terminal:1',
        turn: 1,
        sequence: 2,
        reason: 'aborted',
      }),
    ).toBeUndefined()
    expect(buildAgentFlowPayload(undefined)).toBeUndefined()
    expect(
      buildAgentFlowPayload({ kind: 'tool', id: 'bad', tool: null } as unknown as TimelineNode),
    ).toBeUndefined()
  })

  it('clips every payload field to its cap and sets explicit truncation flags', () => {
    const user = buildAgentFlowPayload({
      kind: 'user-message',
      id: 'u1',
      markdown: 'x'.repeat(AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH + 10),
    })
    expect(user).toMatchObject({ kind: 'message', role: 'user', truncated: true })
    if (user?.kind !== 'message') throw new Error('Expected message payload')
    expect(user.markdown).toHaveLength(AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH)
    expect(user.markdown.endsWith('…')).toBe(true)

    const assistant = buildAgentFlowPayload({
      kind: 'assistant-message',
      id: 'assistant:1:1',
      markdown: 'short',
      streaming: false,
      reasoning: { markdown: 'y'.repeat(AGENT_FLOW_PAYLOAD_MAX_REASONING_LENGTH + 10), streaming: false },
    })
    expect(assistant).toMatchObject({ kind: 'message', role: 'assistant', truncated: true })
    if (assistant?.kind !== 'message') throw new Error('Expected message payload')
    expect(assistant.markdown).toBe('short')
    expect(assistant.reasoning).toHaveLength(AGENT_FLOW_PAYLOAD_MAX_REASONING_LENGTH)
    expect(assistant.reasoning?.endsWith('…')).toBe(true)

    const tool = buildAgentFlowPayload({
      kind: 'tool',
      id: 'call-1',
      tool: {
        id: 'call-1',
        name: 'bash',
        category: 'execution',
        title: 'bash',
        status: 'failed',
        inputSummary: 'i'.repeat(AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH + 10),
        outputSummary: 'o'.repeat(AGENT_FLOW_PAYLOAD_MAX_TOOL_OUTPUT_LENGTH + 10),
        error: 'e'.repeat(AGENT_FLOW_PAYLOAD_MAX_TOOL_ERROR_LENGTH + 10),
        metadata: {},
      },
    })
    expect(tool?.kind).toBe('tool')
    expect(tool?.truncated).toBe(true)
    if (tool?.kind !== 'tool') throw new Error('Expected tool payload')
    expect(tool.input).toHaveLength(AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH)
    expect(tool.output).toHaveLength(AGENT_FLOW_PAYLOAD_MAX_TOOL_OUTPUT_LENGTH)
    expect(tool.error).toHaveLength(AGENT_FLOW_PAYLOAD_MAX_TOOL_ERROR_LENGTH)

    const exact = 'a'.repeat(AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH)
    expect(buildAgentFlowPayload({ kind: 'user-message', id: 'u2', markdown: exact })).toEqual({
      kind: 'message',
      role: 'user',
      markdown: exact,
      truncated: false,
    })
  })
})

describe('timeline timing retention for the flow projection', () => {
  it('keeps mapped turn, workflow member and team event times through the reducer', () => {
    const events: BackendEvent[] = [
      { type: 'turn.started', sessionId: 'session-1', turn: 1, time: 1_000 },
      {
        type: 'workflow.started',
        sessionId: 'session-1',
        time: 3_000,
        workflow: { id: 'run-1', sessionId: 'session-1', name: 'audit', status: 'running', stages: [] },
      },
      {
        type: 'workflow.member.started',
        sessionId: 'session-1',
        time: 3_100,
        runId: 'run-1',
        phase: 'scan',
        member: { seq: 1, label: 'check', childId: 'child-1', status: 'running' },
      },
      {
        type: 'workflow.member.ended',
        sessionId: 'session-1',
        time: 3_400,
        runId: 'run-1',
        seq: 1,
        outcome: 'completed',
      },
      {
        type: 'workflow.ended',
        sessionId: 'session-1',
        time: 3_500,
        runId: 'run-1',
        stopReason: 'completed',
      },
      {
        type: 'team.updated',
        sessionId: 'session-1',
        time: 4_000,
        activity: {
          kind: 'member',
          id: 'team:member:team-1:member-1',
          teamId: 'team-1',
          memberId: 'member-1',
          name: 'Planner',
          phase: 'active',
        },
      },
      { type: 'turn.ended', sessionId: 'session-1', turn: 1, reason: 'completed', time: 5_000 },
    ]
    const state = reduceTimelineBatch(
      { sessionId: 'session-1', nodes: [], lastSequence: -1 },
      events.map((event, index) => ({ sequence: index + 1, event })),
    )
    expect(state.turnTimings?.['1']).toEqual({
      startedAt: 1_000,
      endedAt: 5_000,
      endReason: 'completed',
    })
    expect(state.nodes.find((node) => node.kind === 'workflow')).toMatchObject({
      kind: 'workflow',
      startedAt: 3_000,
      endedAt: 3_500,
      memberTimings: [{ seq: 1, startedAt: 3_100, endedAt: 3_400 }],
    })
    expect(state.nodes.find((node) => node.kind === 'team')).toMatchObject({
      kind: 'team',
      startedAt: 4_000,
      updatedAt: 4_000,
    })

    const flow = buildAgentFlow(state)
    expect(nodeById(flow.nodes, 'turn:1')).toMatchObject({
      status: 'completed',
      startedAt: 1_000,
      endedAt: 5_000,
    })
    expect(nodeById(flow.nodes, 'workflow:run-1')).toMatchObject({
      status: 'completed',
      startedAt: 3_000,
      endedAt: 3_500,
    })
    expect(nodeById(flow.nodes, 'workflow:run-1:member:1')).toMatchObject({
      status: 'completed',
      startedAt: 3_100,
      endedAt: 3_400,
    })
    expect(nodeById(flow.nodes, 'team-member:team-1:member-1')).toMatchObject({
      status: 'active',
      startedAt: 4_000,
      updatedAt: 4_000,
    })
  })

  it('omits turn boundary times when events arrived without a valid time', () => {
    const state = reduceTimelineBatch({ sessionId: 'session-1', nodes: [], lastSequence: -1 }, [
      { sequence: 1, event: { type: 'turn.started', sessionId: 'session-1', turn: 1 } },
      { sequence: 2, event: { type: 'turn.ended', sessionId: 'session-1', turn: 1, reason: 'completed' } },
    ])
    expect(state.turnTimings?.['1']).toEqual({ endReason: 'completed' })
    const flow = buildAgentFlow(state)
    const turn = nodeById(flow.nodes, 'turn:1')
    expect(turn.status).toBe('completed')
    expect(turn.startedAt).toBeUndefined()
    expect(turn.endedAt).toBeUndefined()
  })
})
