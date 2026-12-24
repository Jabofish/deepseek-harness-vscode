import type { AgentFlowAgent, AgentFlowEdge, AgentFlowNode, AgentFlowRole } from '@dsh-vscode/timeline'
import { describe, expect, it } from 'vitest'
import {
  FLOW_CARD_HEIGHT_UNITS,
  FLOW_SECTION_HEIGHT_UNITS,
  FLOW_ZOOM_DEFAULT_PERCENT,
  FLOW_ZOOM_MAX_PERCENT,
  FLOW_ZOOM_MIN_PERCENT,
  clampFlowZoom,
  layoutFlowGraph,
  type FlowCardPlacement,
  type FlowContainerPlacement,
  type FlowGraphLayout,
} from './flow-layout.js'

function node(
  id: string,
  role: AgentFlowRole,
  kind: AgentFlowNode['kind'],
  agentId = 'agent:root',
  extra: Partial<AgentFlowNode> = {},
): AgentFlowNode {
  return { id, agentId, role, kind, status: 'unknown', ...extra }
}

function edge(from: string, to: string, kind: AgentFlowEdge['kind']): AgentFlowEdge {
  return { id: `${from}->${to}:${kind}`, from, to, kind }
}

function agent(id: string, parentId?: string, extra: Partial<AgentFlowAgent> = {}): AgentFlowAgent {
  return {
    id,
    ...(parentId === undefined ? {} : { parentId }),
    depth: parentId === undefined ? 0 : 1,
    ...extra,
  }
}

function cardById(layout: FlowGraphLayout, id: string): FlowCardPlacement {
  const found = layout.cards.find((entry) => entry.node.id === id)
  if (found === undefined) throw new Error(`Missing card ${id}`)
  return found
}

function containerById(layout: FlowGraphLayout, id: string): FlowContainerPlacement {
  const found = layout.containers.find((entry) => entry.id === id)
  if (found === undefined) throw new Error(`Missing container ${id}`)
  return found
}

function edgeKinds(layout: FlowGraphLayout, to?: string): string[] {
  return layout.edges
    .filter((entry) => to === undefined || entry.edge.to === to)
    .map((entry) => entry.edge.kind)
}

describe('causal agent flow graph layout', () => {
  it('lays out model and tool cards as primitives with multiple parents and orthogonal causal arrows', () => {
    const agents = [agent('agent:root')]
    const nodes = [
      node('agent:root', 'agent', 'agent'),
      node('turn:1', 'agent', 'turn', 'agent:root', { turn: 1, startedAt: 500 }),
      node('model:a1', 'model', 'model', 'agent:root', {
        label: 'deepseek-chat',
        turn: 1,
        step: 1,
        startedAt: 1_000,
      }),
      node('tool:t1', 'tool', 'tool', 'agent:root', {
        label: 'shell',
        shortId: 't1',
        startedAt: 1_200,
      }),
      node('tool:t2', 'tool', 'tool', 'agent:root', {
        label: 'read_file',
        shortId: 't2',
        startedAt: 1_300,
      }),
      node('tool:t3', 'tool', 'tool', 'agent:root', {
        label: 'run_code',
        shortId: 't3',
        startedAt: 1_400,
      }),
    ]
    const edges = [
      edge('agent:root', 'turn:1', 'agent-turn'),
      edge('turn:1', 'model:a1', 'turn-model'),
      edge('model:a1', 'tool:t1', 'model-tool'),
      edge('model:a1', 'tool:t2', 'model-tool'),
      edge('tool:t1', 'tool:t3', 'tool-subcall'),
      edge('model:a1', 'tool:t3', 'model-tool'),
    ]
    const layout = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(layout).not.toHaveProperty('roles')
    expect(layout).not.toHaveProperty('columns')
    const root = containerById(layout, 'agent:root')
    expect(root.depth).toBe(0)
    expect(root.parentContainerId).toBeUndefined()
    expect(layout.containers.some((entry) => entry.node?.kind === 'agent')).toBe(false)
    expect(layout.cards.some((entry) => entry.node.kind === 'agent')).toBe(false)

    const turn = cardById(layout, 'turn:1')
    const model = cardById(layout, 'model:a1')
    const tool1 = cardById(layout, 'tool:t1')
    const tool2 = cardById(layout, 'tool:t2')
    const tool3 = cardById(layout, 'tool:t3')
    expect(model.node.kind).toBe('model')
    expect(tool1.node.kind).toBe('tool')
    expect(model.containerId).toBe('agent:root')
    expect(tool1.containerId).toBe('agent:root')

    // Parent above causal children; parallel fan-out shares a row side by side.
    expect(turn.y).toBeLessThan(model.y)
    expect(model.y).toBeLessThan(tool1.y)
    expect(tool1.row).toBe(tool2.row)
    expect(tool1.column).not.toBe(tool2.column)
    expect(tool1.y).toBe(tool2.y)
    expect(tool1.x).not.toBe(tool2.x)
    expect(tool1.x).toBeLessThan(tool2.x)
    // Turn markers are compact full-width section bands, not card-sized agents.
    expect(turn.height).toBe(FLOW_SECTION_HEIGHT_UNITS)
    expect(model.height).toBe(FLOW_CARD_HEIGHT_UNITS)
    expect(turn.width).toBeGreaterThan(model.width)
    // A join node sits below both of its causal parents.
    expect(tool3.y).toBeGreaterThan(tool1.y)
    expect(tool3.y).toBeGreaterThan(model.y)

    // Every causal edge is drawn as an orthogonal arrow path.
    expect(edgeKinds(layout, 'tool:t1')).toEqual(['model-tool'])
    expect(edgeKinds(layout, 'tool:t2')).toEqual(['model-tool'])
    expect(edgeKinds(layout, 'tool:t3').sort()).toEqual(['model-tool', 'tool-subcall'])
    expect(edgeKinds(layout)).toEqual(
      expect.arrayContaining(['agent-turn', 'turn-model', 'model-tool', 'tool-subcall']),
    )
    const joinEdges = layout.edges.filter((entry) => entry.edge.to === 'tool:t3')
    expect(joinEdges).toHaveLength(2)
    for (const entry of layout.edges) {
      expect(entry.path).toMatch(/^M /u)
      expect(entry.path).toMatch(/[HV]/u)
      expect(entry.edge.id).toBeTruthy()
    }
    expect(layout.visibleNodeIds.has('model:a1')).toBe(true)
    expect(layout.visibleNodeIds.has('agent:root')).toBe(false)
  })

  it('draws concurrent tool calls and workflow members as separate sibling branches', () => {
    const agents = [agent('agent:root')]
    const nodes = [
      node('model:a1', 'model', 'model', 'agent:root', { startedAt: 100 }),
      node('tool:t1', 'tool', 'tool', 'agent:root', { label: 'grep', startedAt: 200 }),
      node('tool:t2', 'tool', 'tool', 'agent:root', { label: 'read_file', startedAt: 300 }),
      node('workflow:wf', 'workflow', 'workflow', 'agent:root', { label: 'audit', startedAt: 400 }),
      node('workflow:wf:member:1', 'workflow', 'workflow-member', 'agent:member1', {
        label: 'first',
        startedAt: 500,
      }),
      node('workflow:wf:member:2', 'workflow', 'workflow-member', 'agent:member2', {
        label: 'second',
        startedAt: 600,
      }),
    ]
    const edges = [
      edge('model:a1', 'tool:t1', 'model-tool'),
      edge('model:a1', 'tool:t2', 'model-tool'),
      edge('workflow:wf', 'workflow:wf:member:1', 'workflow-member'),
      edge('workflow:wf', 'workflow:wf:member:2', 'workflow-member'),
    ]
    const layout = layoutFlowGraph(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
    })
    const tool1 = cardById(layout, 'tool:t1')
    const tool2 = cardById(layout, 'tool:t2')
    expect(tool1.row).toBe(tool2.row)
    expect(tool1.x).not.toBe(tool2.x)
    expect(edgeKinds(layout, 'tool:t1')).toEqual(['model-tool'])
    expect(edgeKinds(layout, 'tool:t2')).toEqual(['model-tool'])

    const member1 = containerById(layout, 'workflow:wf:member:1')
    const member2 = containerById(layout, 'workflow:wf:member:2')
    expect(member1.parentContainerId).toBe('agent:root')
    expect(member2.parentContainerId).toBe('agent:root')
    expect(member1.row).toBe(member2.row)
    expect(member1.column).not.toBe(member2.column)
    expect(member1.x).not.toBe(member2.x)
    expect(cardById(layout, 'workflow:wf').y).toBeLessThan(member1.y)
    expect(edgeKinds(layout, 'workflow:wf:member:1')).toEqual(['workflow-member'])
    expect(edgeKinds(layout, 'workflow:wf:member:2')).toEqual(['workflow-member'])
    // Agent invocations are containers, never ordinary cards.
    expect(layout.cards.some((entry) => entry.node.kind === 'workflow-member')).toBe(false)
  })

  it('orders sequential turns vertically with their sub-graphs and shares a row only for fan-out siblings', () => {
    const agents = [agent('agent:root')]
    const nodes = [
      node('turn:3', 'agent', 'turn', 'agent:root', { turn: 3, startedAt: 100 }),
      node('model:a3', 'model', 'model', 'agent:root', {
        label: 'deepseek-chat',
        turn: 3,
        step: 1,
        startedAt: 200,
      }),
      node('tool:t31', 'tool', 'tool', 'agent:root', { label: 'grep', startedAt: 250 }),
      node('tool:t32', 'tool', 'tool', 'agent:root', { label: 'read_file', startedAt: 260 }),
      node('turn:4', 'agent', 'turn', 'agent:root', { turn: 4, startedAt: 500 }),
      node('model:a4', 'model', 'model', 'agent:root', {
        label: 'deepseek-chat',
        turn: 4,
        step: 1,
        startedAt: 600,
      }),
      node('tool:t41', 'tool', 'tool', 'agent:root', { label: 'shell', startedAt: 650 }),
    ]
    const edges = [
      edge('agent:root', 'turn:3', 'agent-turn'),
      edge('turn:3', 'model:a3', 'turn-model'),
      edge('model:a3', 'tool:t31', 'model-tool'),
      edge('model:a3', 'tool:t32', 'model-tool'),
      edge('agent:root', 'turn:4', 'agent-turn'),
      edge('turn:4', 'model:a4', 'turn-model'),
      edge('model:a4', 'tool:t41', 'model-tool'),
    ]
    const layout = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    const turn3 = cardById(layout, 'turn:3')
    const model3 = cardById(layout, 'model:a3')
    const tool31 = cardById(layout, 'tool:t31')
    const tool32 = cardById(layout, 'tool:t32')
    const turn4 = cardById(layout, 'turn:4')
    const model4 = cardById(layout, 'model:a4')
    const tool4 = cardById(layout, 'tool:t41')

    // A turn's model/tool sub-graph sits under its turn section.
    expect(turn3.y).toBeLessThan(model3.y)
    expect(model3.y).toBeLessThan(tool31.y)
    // Parallel tool calls from one model request share a row, with separate edges.
    expect(tool31.row).toBe(tool32.row)
    expect(tool31.y).toBe(tool32.y)
    expect(tool31.x).toBeLessThan(tool32.x)
    expect(edgeKinds(layout, 'tool:t31')).toEqual(['model-tool'])
    expect(edgeKinds(layout, 'tool:t32')).toEqual(['model-tool'])
    expect(layout.edges.filter((entry) => entry.edge.from === 'model:a3')).toHaveLength(2)
    // The next turn starts below the entire previous branch, never beside it.
    expect(turn4.y).toBeGreaterThan(tool32.y)
    expect(turn4.y).toBeGreaterThan(model3.y)
    expect(turn4.row).toBeGreaterThan(turn3.row)
    expect(model4.y).toBeGreaterThan(turn4.y)
    expect(tool4.y).toBeGreaterThan(model4.y)
  })

  it('stacks independent root items vertically and places fan-in joins below every parent', () => {
    const agents = [agent('agent:root'), agent('agent:child', 'agent:root', { name: 'child', label: 'Work' })]
    const nodes = [
      node('user:u1', 'agent', 'user', 'agent:root'),
      node('turn:1', 'agent', 'turn', 'agent:root', { turn: 1, startedAt: 100 }),
      node('workflow:wf', 'workflow', 'workflow', 'agent:root', { label: 'audit', startedAt: 200 }),
      node('subagent:child', 'subagent', 'subagent', 'agent:child', {
        label: 'child · Work',
        startedAt: 300,
      }),
      node('model:m1', 'model', 'model', 'agent:root', { label: 'deepseek-chat', startedAt: 400 }),
      node('model:m2', 'model', 'model', 'agent:root', { label: 'deepseek-chat', startedAt: 500 }),
      node('tool:join', 'tool', 'tool', 'agent:root', { label: 'shell', startedAt: 600 }),
    ]
    const edges = [
      edge('agent:root', 'user:u1', 'agent-user'),
      edge('agent:root', 'turn:1', 'agent-turn'),
      edge('agent:root', 'workflow:wf', 'agent-workflow'),
      edge('agent:root', 'subagent:child', 'agent-subagent'),
      edge('model:m1', 'tool:join', 'model-tool'),
      edge('model:m2', 'tool:join', 'model-tool'),
    ]
    const layout = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    const user = cardById(layout, 'user:u1')
    const turn = cardById(layout, 'turn:1')
    const workflow = cardById(layout, 'workflow:wf')
    const subagent = containerById(layout, 'subagent:child')
    const model1 = cardById(layout, 'model:m1')
    const model2 = cardById(layout, 'model:m2')
    const join = cardById(layout, 'tool:join')

    // Independent root-level items stack vertically in structured order.
    expect(new Set([user.row, turn.row, workflow.row, subagent.row, model1.row, model2.row]).size).toBe(6)
    expect(user.y).toBeLessThan(turn.y)
    expect(turn.y).toBeLessThan(workflow.y)
    expect(workflow.y).toBeLessThan(subagent.y)
    expect(subagent.y).toBeLessThan(model1.y)
    expect(model1.y).toBeLessThan(model2.y)
    // A multi-parent join sits below all of its causal parents.
    expect(join.y).toBeGreaterThan(model1.y)
    expect(join.y).toBeGreaterThan(model2.y)
    expect(join.row).toBeGreaterThan(model1.row)
    expect(join.row).toBeGreaterThan(model2.row)
    expect(edgeKinds(layout, 'tool:join')).toEqual(['model-tool', 'model-tool'])
  })

  it('nests agent contexts recursively for subagents, workflow members and team members', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:superadmin0', 'agent:root', { name: 'superadmin0', label: 'Prepare parser' }),
      agent('agent:admin', 'agent:superadmin0', { name: 'admin', label: 'Check patch' }),
      agent('agent:superadmin1', 'agent:root', { name: 'superadmin1', label: 'Verify output' }),
    ]
    const nodes = [
      node('agent:root', 'agent', 'agent'),
      node('subagent:superadmin0', 'subagent', 'subagent', 'agent:superadmin0', {
        label: 'superadmin0 · Prepare parser',
      }),
      node('subagent:superadmin1', 'subagent', 'subagent', 'agent:superadmin1', {
        label: 'superadmin1 · Verify output',
      }),
      node('workflow:wf', 'workflow', 'workflow', 'agent:root', { label: 'audit', startedAt: 100 }),
      node('workflow:wf:member:1', 'workflow', 'workflow-member', 'agent:superadmin0', {
        label: 'check',
        startedAt: 150,
      }),
      node('agent:superadmin0', 'agent', 'agent', 'agent:superadmin0'),
      node('turn:s0', 'agent', 'turn', 'agent:superadmin0', { turn: 1, startedAt: 200 }),
      node('model:s0', 'model', 'model', 'agent:superadmin0', {
        label: 'deepseek-chat',
        startedAt: 300,
      }),
      node('agent:admin', 'agent', 'agent', 'agent:admin'),
      node('turn:admin', 'agent', 'turn', 'agent:admin', { turn: 1, startedAt: 400 }),
      node('model:admin', 'model', 'model', 'agent:admin', {
        label: 'deepseek-chat',
        startedAt: 500,
      }),
      node('team:team-1', 'team', 'team', 'agent:root', { label: 'team-1', startedAt: 600 }),
      node('team-member:team-1:m1', 'team', 'team-member', 'agent:root', {
        label: 'Planner',
        startedAt: 700,
      }),
      node('team-task:team-1:t1', 'team', 'team-task', 'agent:root', {
        label: 'Verify mapping',
        startedAt: 800,
      }),
      node('team-message:team-1:msg1', 'team', 'team-message', 'agent:root', {
        label: 'Planner',
        startedAt: 900,
      }),
    ]
    const edges = [
      edge('agent:root', 'subagent:superadmin0', 'agent-subagent'),
      edge('agent:root', 'subagent:superadmin1', 'agent-subagent'),
      edge('workflow:wf', 'workflow:wf:member:1', 'workflow-member'),
      edge('workflow:wf:member:1', 'subagent:superadmin0', 'member-child'),
      edge('agent:root', 'workflow:wf', 'agent-workflow'),
      edge('agent:superadmin0', 'turn:s0', 'agent-turn'),
      edge('turn:s0', 'model:s0', 'turn-model'),
      edge('agent:admin', 'turn:admin', 'agent-turn'),
      edge('turn:admin', 'model:admin', 'turn-model'),
      edge('agent:root', 'team:team-1', 'agent-team'),
      edge('team:team-1', 'team-member:team-1:m1', 'team-member'),
      edge('team:team-1', 'team-task:team-1:t1', 'team-task'),
      edge('team-member:team-1:m1', 'team-task:team-1:t1', 'task-owner'),
      edge('team:team-1', 'team-message:team-1:msg1', 'team-message'),
      edge('team-message:team-1:msg1', 'team-member:team-1:m1', 'message-target'),
    ]
    const layout = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(layout.spawnNodeIdByAgent.get('agent:superadmin0')).toBe('subagent:superadmin0')
    expect(layout.spawnNodeIdByAgent.get('agent:superadmin1')).toBe('subagent:superadmin1')
    expect(layout.spawnNodeIdByAgent.get('agent:admin')).toBe('spawn:agent:admin')
    expect(layout.syntheticNodeIds.has('spawn:agent:admin')).toBe(true)

    expect(containerById(layout, 'workflow:wf:member:1')).toMatchObject({
      depth: 1,
      parentContainerId: 'agent:root',
    })
    // member-child outranks the direct agent-subagent edge, so the subagent
    // context nests inside the workflow member context.
    expect(containerById(layout, 'subagent:superadmin0')).toMatchObject({
      depth: 2,
      parentContainerId: 'workflow:wf:member:1',
    })
    expect(containerById(layout, 'spawn:agent:admin')).toMatchObject({
      depth: 3,
      parentContainerId: 'subagent:superadmin0',
      synthetic: true,
    })
    const turnS0 = cardById(layout, 'turn:s0')
    const modelS0 = cardById(layout, 'model:s0')
    expect(turnS0.containerId).toBe('subagent:superadmin0')
    expect(modelS0.containerId).toBe('subagent:superadmin0')
    expect(turnS0.y).toBeLessThan(modelS0.y)
    expect(cardById(layout, 'turn:admin').containerId).toBe('spawn:agent:admin')
    expect(cardById(layout, 'model:admin').containerId).toBe('spawn:agent:admin')
    expect(cardById(layout, 'workflow:wf').containerId).toBe('agent:root')

    const teamMember = containerById(layout, 'team-member:team-1:m1')
    expect(teamMember.node?.kind).toBe('team-member')
    expect(teamMember.parentContainerId).toBe('agent:root')
    expect(containerById(layout, 'subagent:superadmin1').parentContainerId).toBe('agent:root')

    // A card can have several causal parents; both task edges are preserved.
    expect(edgeKinds(layout, 'team-task:team-1:t1').sort()).toEqual(['task-owner', 'team-task'])
    expect(edgeKinds(layout, 'team-member:team-1:m1').sort()).toEqual(['message-target', 'team-member'])
    expect(edgeKinds(layout, 'subagent:superadmin0').sort()).toEqual(['agent-subagent', 'member-child'])
    expect(edgeKinds(layout)).toEqual(
      expect.arrayContaining([
        'workflow-member',
        'member-child',
        'team-member',
        'team-task',
        'team-message',
        'task-owner',
        'message-target',
      ]),
    )
    // Generic agent markers and invocation kinds are not ordinary cards.
    expect(layout.cards.some((entry) => entry.node.kind === 'agent')).toBe(false)
    expect(
      layout.cards.some((entry) => ['subagent', 'workflow-member', 'team-member'].includes(entry.node.kind)),
    ).toBe(false)
    expect(layout.displayNodes.some((entry) => entry.kind === 'agent')).toBe(false)

    // Complete nested list: root children start at depth 0, container children follow.
    expect(layout.listPlacements).toHaveLength(layout.displayNodes.length)
    const listDepth = (id: string): number | undefined =>
      layout.listPlacements.find((entry) => entry.node.id === id)?.depth
    expect(listDepth('workflow:wf:member:1')).toBe(0)
    expect(listDepth('subagent:superadmin0')).toBe(1)
    expect(listDepth('turn:s0')).toBe(2)
    expect(listDepth('spawn:agent:admin')).toBe(2)
    expect(listDepth('model:admin')).toBe(3)
    expect(layout.listPlacements.find((entry) => entry.node.id === 'turn:s0')?.parentId).toBe(
      'subagent:superadmin0',
    )
  })

  it('hides collapsed context descendants, compacts the graph and keeps the full list', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:superadmin0', 'agent:root', { name: 'superadmin0', label: 'Prepare parser' }),
      agent('agent:admin', 'agent:superadmin0', { name: 'admin', label: 'Check patch' }),
    ]
    const nodes = [
      node('subagent:superadmin0', 'subagent', 'subagent', 'agent:superadmin0', { label: 'child' }),
      node('workflow:wf', 'workflow', 'workflow', 'agent:root', { label: 'audit', startedAt: 100 }),
      node('workflow:wf:member:1', 'workflow', 'workflow-member', 'agent:superadmin0', {
        label: 'check',
        startedAt: 150,
      }),
      node('turn:s0', 'agent', 'turn', 'agent:superadmin0', { turn: 1, startedAt: 200 }),
      node('model:s0', 'model', 'model', 'agent:superadmin0', { startedAt: 300 }),
      node('turn:admin', 'agent', 'turn', 'agent:admin', { turn: 1, startedAt: 400 }),
      node('model:admin', 'model', 'model', 'agent:admin', { startedAt: 500 }),
    ]
    const edges = [
      edge('workflow:wf', 'workflow:wf:member:1', 'workflow-member'),
      edge('workflow:wf:member:1', 'subagent:superadmin0', 'member-child'),
      edge('agent:superadmin0', 'turn:s0', 'agent-turn'),
      edge('turn:s0', 'model:s0', 'turn-model'),
      edge('agent:admin', 'turn:admin', 'agent-turn'),
      edge('turn:admin', 'model:admin', 'turn-model'),
    ]
    const expanded = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(expanded.visibleNodeIds.has('model:s0')).toBe(true)
    expect(expanded.visibleNodeIds.has('model:admin')).toBe(true)
    expect(expanded.cards).toHaveLength(5)
    expect(expanded.containers).toHaveLength(4)

    const collapsed = layoutFlowGraph(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: new Set(['workflow:wf:member:1']),
    })
    expect(collapsed.visibleNodeIds.has('workflow:wf:member:1')).toBe(true)
    expect(collapsed.visibleNodeIds.has('subagent:superadmin0')).toBe(false)
    expect(collapsed.visibleNodeIds.has('turn:s0')).toBe(false)
    expect(collapsed.visibleNodeIds.has('model:s0')).toBe(false)
    expect(collapsed.visibleNodeIds.has('spawn:agent:admin')).toBe(false)
    expect(collapsed.visibleNodeIds.has('model:admin')).toBe(false)
    expect(containerById(collapsed, 'workflow:wf:member:1').collapsed).toBe(true)
    expect(collapsed.cards.map((entry) => entry.node.id)).toEqual(['workflow:wf'])
    expect(edgeKinds(collapsed, 'workflow:wf:member:1')).toEqual(['workflow-member'])
    expect(edgeKinds(collapsed)).not.toContain('member-child')
    expect(edgeKinds(collapsed)).not.toContain('turn-model')
    expect(collapsed.listPlacements).toHaveLength(expanded.listPlacements.length)
    expect(collapsed.listPlacements.some((entry) => entry.node.id === 'model:admin')).toBe(true)
    // Compaction: the remaining card moves up once descendants are hidden.
    expect(cardById(collapsed, 'workflow:wf').y).toBe(cardById(expanded, 'workflow:wf').y)
    expect(containerById(collapsed, 'workflow:wf:member:1').height).toBeLessThan(
      containerById(expanded, 'workflow:wf:member:1').height,
    )

    const nestedCollapse = layoutFlowGraph(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: new Set(['subagent:superadmin0']),
    })
    expect(nestedCollapse.visibleNodeIds.has('subagent:superadmin0')).toBe(true)
    expect(nestedCollapse.visibleNodeIds.has('turn:s0')).toBe(false)
    expect(nestedCollapse.visibleNodeIds.has('model:s0')).toBe(false)
    expect(nestedCollapse.visibleNodeIds.has('spawn:agent:admin')).toBe(false)
    expect(edgeKinds(nestedCollapse, 'subagent:superadmin0')).toContain('member-child')

    const rootCollapsed = layoutFlowGraph(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: new Set(['agent:root']),
    })
    expect(rootCollapsed.containers.map((entry) => entry.id)).toEqual(['agent:root'])
    expect(rootCollapsed.cards).toHaveLength(0)
    expect(rootCollapsed.containers[0]?.collapsed).toBe(true)
    expect(rootCollapsed.visibleNodeIds.size).toBe(0)
    expect(rootCollapsed.listPlacements).toHaveLength(expanded.listPlacements.length)
  })

  it('filters cards and contexts by matching ids, keeps ancestors, compacts and restores', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:child-a', 'agent:root', { name: 'child-a', label: 'Alpha task' }),
      agent('agent:child-b', 'agent:root', { name: 'child-b', label: 'Beta task' }),
    ]
    const nodes = [
      node('user:hidden-first', 'agent', 'user', 'agent:root', { startedAt: 50 }),
      node('model:m1', 'model', 'model', 'agent:root', { label: 'keep model', startedAt: 100 }),
      node('tool:t1', 'tool', 'tool', 'agent:root', { label: 'keep tool', startedAt: 150 }),
      node('tool:t2', 'tool', 'tool', 'agent:root', { label: 'hide tool', startedAt: 200 }),
      node('model:m2', 'model', 'model', 'agent:root', { label: 'hide model', startedAt: 250 }),
      node('subagent:child-a', 'subagent', 'subagent', 'agent:child-a', {
        label: 'alpha',
        startedAt: 300,
      }),
      node('model:ca', 'model', 'model', 'agent:child-a', { label: 'keep child model', startedAt: 310 }),
      node('subagent:child-b', 'subagent', 'subagent', 'agent:child-b', {
        label: 'beta',
        startedAt: 400,
      }),
      node('model:cb', 'model', 'model', 'agent:child-b', { label: 'hide child model', startedAt: 410 }),
    ]
    const edges = [
      edge('model:m1', 'tool:t1', 'model-tool'),
      edge('model:m1', 'tool:t2', 'model-tool'),
      edge('model:m2', 'tool:t1', 'model-tool'),
      edge('model:cb', 'tool:t1', 'model-tool'),
    ]
    const baseline = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(baseline.cards).toHaveLength(7)
    expect(baseline.containers).toHaveLength(3)
    expect(baseline.visibleNodeIds.has('user:hidden-first')).toBe(true)
    expect(baseline.visibleNodeIds.has('model:cb')).toBe(true)

    const searchMatchIds = new Set(['model:m1', 'tool:t1', 'model:ca'])
    const filtered = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root', searchMatchIds })
    expect(filtered.cards.map((entry) => entry.node.id).sort()).toEqual(['model:ca', 'model:m1', 'tool:t1'])
    expect(containerById(filtered, 'subagent:child-a').node?.id).toBe('subagent:child-a')
    expect(filtered.visibleNodeIds.has('subagent:child-a')).toBe(true)
    expect(filtered.visibleNodeIds.has('model:ca')).toBe(true)
    expect(filtered.visibleNodeIds.has('tool:t1')).toBe(true)
    expect(filtered.visibleNodeIds.has('user:hidden-first')).toBe(false)
    expect(filtered.visibleNodeIds.has('tool:t2')).toBe(false)
    expect(filtered.visibleNodeIds.has('model:m2')).toBe(false)
    expect(filtered.visibleNodeIds.has('subagent:child-b')).toBe(false)
    expect(filtered.visibleNodeIds.has('model:cb')).toBe(false)
    expect(filtered.containers.map((entry) => entry.id).sort()).toEqual(['agent:root', 'subagent:child-a'])

    // Only edges between visible endpoints remain.
    expect(filtered.edges.map((entry) => [entry.edge.from, entry.edge.to])).toEqual([['model:m1', 'tool:t1']])
    expect(edgeKinds(filtered)).toEqual(['model-tool'])

    // Filtered list keeps ancestor containers/depth and hides non-matching leaves.
    expect(filtered.listPlacements.map((entry) => entry.node.id)).toEqual([
      'model:m1',
      'tool:t1',
      'subagent:child-a',
      'model:ca',
    ])
    expect(filtered.listPlacements.find((entry) => entry.node.id === 'model:ca')).toMatchObject({
      depth: 1,
      parentId: 'subagent:child-a',
    })

    // Hidden rows take no space: the remaining root items move up and the container shrinks.
    expect(cardById(filtered, 'model:m1').y).toBeLessThan(cardById(baseline, 'model:m1').y)
    expect(filtered.containers.find((entry) => entry.id === 'agent:root')?.height).toBeLessThan(
      baseline.containers.find((entry) => entry.id === 'agent:root')?.height ?? 0,
    )

    // A context whose own title matches stays visible while its non-matching leaves hide.
    const ownTitle = layoutFlowGraph(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
      searchMatchIds: new Set(['subagent:child-b']),
    })
    expect(ownTitle.visibleNodeIds.has('subagent:child-b')).toBe(true)
    expect(ownTitle.visibleNodeIds.has('model:cb')).toBe(false)
    expect(ownTitle.visibleNodeIds.has('subagent:child-a')).toBe(false)
    expect(ownTitle.cards).toHaveLength(0)

    // Clearing the filter restores the complete graph exactly.
    const cleared = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(cleared).toEqual(baseline)
  })

  it('keeps search matches visible inside collapsed contexts and restores collapse state', () => {
    const agents = [agent('agent:root'), agent('agent:child', 'agent:root', { name: 'child' })]
    const nodes = [
      node('user:u', 'agent', 'user', 'agent:root', { startedAt: 50 }),
      node('model:m', 'model', 'model', 'agent:root', { label: 'deepseek-chat', startedAt: 100 }),
      node('subagent:child', 'subagent', 'subagent', 'agent:child', {
        label: 'child',
        startedAt: 200,
      }),
      node('model:child', 'model', 'model', 'agent:child', { label: 'keep me', startedAt: 300 }),
    ]
    const collapsedIds = new Set(['subagent:child'])
    const collapsed = layoutFlowGraph(nodes, [], { agents, rootAgentId: 'agent:root', collapsedIds })
    expect(collapsed.visibleNodeIds.has('subagent:child')).toBe(true)
    expect(collapsed.visibleNodeIds.has('model:child')).toBe(false)
    expect(containerById(collapsed, 'subagent:child').collapsed).toBe(true)

    const searchMatchIds = new Set(['model:child'])
    const searching = layoutFlowGraph(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds,
      searchMatchIds,
    })
    expect(searching.visibleNodeIds.has('model:child')).toBe(true)
    expect(searching.visibleNodeIds.has('subagent:child')).toBe(true)
    expect(containerById(searching, 'subagent:child').collapsed).toBe(false)
    expect(searching.cards.map((entry) => entry.node.id)).toEqual(['model:child'])

    // Collapsing a matching context while searching hides its descendants, but the
    // filtered list keeps the structural match.
    const searchCollapsed = layoutFlowGraph(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds,
      searchMatchIds,
      searchCollapsedIds: new Set(['subagent:child']),
    })
    expect(searchCollapsed.visibleNodeIds.has('model:child')).toBe(false)
    expect(containerById(searchCollapsed, 'subagent:child').collapsed).toBe(true)
    expect(searchCollapsed.listPlacements.map((entry) => entry.node.id)).toEqual([
      'subagent:child',
      'model:child',
    ])

    // A previously collapsed root is also expanded for matches while searching.
    const rootCollapsed = new Set(['agent:root'])
    const rootSearch = layoutFlowGraph(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: rootCollapsed,
      searchMatchIds,
    })
    expect(rootSearch.visibleNodeIds.has('model:child')).toBe(true)
    expect(containerById(rootSearch, 'agent:root').collapsed).toBe(false)
    const rootSearchCollapsed = layoutFlowGraph(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: rootCollapsed,
      searchMatchIds,
      searchCollapsedIds: new Set(['agent:root']),
    })
    expect(rootSearchCollapsed.visibleNodeIds.has('model:child')).toBe(false)
    expect(containerById(rootSearchCollapsed, 'agent:root').collapsed).toBe(true)

    // Clearing the search restores the original collapse state.
    const restored = layoutFlowGraph(nodes, [], { agents, rootAgentId: 'agent:root', collapsedIds })
    expect(restored).toEqual(collapsed)
  })

  it('keeps malformed cyclic graphs deterministic and omits self/dangling edges', () => {
    const agents = [agent('agent:root')]
    const nodes = [
      node('tool:a', 'tool', 'tool', 'agent:root', { startedAt: 100 }),
      node('tool:b', 'tool', 'tool', 'agent:root', { startedAt: 200 }),
    ]
    const edges = [
      edge('tool:a', 'tool:b', 'tool-subcall'),
      edge('tool:b', 'tool:a', 'tool-subcall'),
      edge('tool:a', 'tool:a', 'tool-subcall'),
      { id: 'dangling', from: 'tool:missing', to: 'tool:a', kind: 'tool-subcall' as const },
    ]
    const first = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    const second = layoutFlowGraph(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(first).toEqual(second)
    expect(first.cards.map((entry) => entry.node.id)).toEqual(['tool:a', 'tool:b'])
    expect(first.edges).toHaveLength(2)
    expect(first.edges.map((entry) => entry.path).every((path) => /^M /u.test(path))).toBe(true)
    expect(edgeKinds(first, 'tool:a')).toEqual(['tool-subcall'])
    expect(edgeKinds(first, 'tool:b')).toEqual(['tool-subcall'])
  })

  it('creates stable synthetic spawn containers for discovered child agents without a projection node', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:child-a', 'agent:root', { name: 'child-a', label: 'First task' }),
      agent('agent:child-b', 'agent:root', { name: 'child-b', label: 'Second task' }),
    ]
    const nodes = [
      node('turn:root', 'agent', 'turn', 'agent:root', { startedAt: 100 }),
      node('subagent:child-a', 'subagent', 'subagent', 'agent:child-a', { label: 'child-a · First task' }),
    ]
    const layout = layoutFlowGraph(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: new Set(),
    })
    expect(layout.syntheticNodeIds.has('spawn:agent:child-b')).toBe(true)
    expect(layout.spawnNodeIdByAgent.get('agent:child-a')).toBe('subagent:child-a')
    expect(layout.spawnNodeIdByAgent.get('agent:child-b')).toBe('spawn:agent:child-b')
    const synthetic = containerById(layout, 'spawn:agent:child-b')
    expect(synthetic.node?.label).toBe('child-b · Second task')
    expect(synthetic.parentContainerId).toBe('agent:root')
    expect(synthetic.depth).toBe(1)
    expect(layout.cards.some((entry) => entry.node.id === 'spawn:agent:child-b')).toBe(false)
    expect(layout.listPlacements.some((entry) => entry.synthetic)).toBe(true)
  })

  it('handles a full 512-node projection deterministically and keeps zoom bounded', () => {
    const nodes = Array.from({ length: 512 }, (_value, index) =>
      node(`user:u${index}`, 'agent', 'user', 'agent:root'),
    )
    const first = layoutFlowGraph(nodes, [], { agents: [agent('agent:root')], rootAgentId: 'agent:root' })
    const second = layoutFlowGraph(nodes, [], { agents: [agent('agent:root')], rootAgentId: 'agent:root' })
    expect(first.cards).toHaveLength(512)
    expect(first.listPlacements).toHaveLength(512)
    expect(first).toEqual(second)
    expect(clampFlowZoom(0)).toBe(FLOW_ZOOM_MIN_PERCENT)
    expect(clampFlowZoom(FLOW_ZOOM_DEFAULT_PERCENT)).toBe(100)
    expect(clampFlowZoom(500)).toBe(FLOW_ZOOM_MAX_PERCENT)
  })
})

it('routes a later model around intervening cards', () => {
  const graph = layoutFlowGraph(
    [node('t', 'agent', 'turn'), node('a', 'model', 'model'), node('b', 'model', 'model')],
    [edge('t', 'a', 'turn-model'), edge('t', 'b', 'turn-model')],
  )
  const path = graph.edges.find((item) => item.toId === 'b')!.path
  const lane = Number(/H ([\d.]+)/u.exec(path)?.[1])
  expect(lane).toBeGreaterThan(0)
  expect(lane).toBeLessThan(cardById(graph, 'a').x)
})
it('stacks workflow members with non-overlapping execution times', () => {
  const graph = layoutFlowGraph(
    [
      node('w', 'workflow', 'workflow'),
      node('a', 'workflow', 'workflow-member', 'agent:a', { startedAt: 10, endedAt: 20 }),
      node('b', 'workflow', 'workflow-member', 'agent:b', { startedAt: 30, endedAt: 40 }),
    ],
    [edge('w', 'a', 'workflow-member'), edge('w', 'b', 'workflow-member')],
    { agents: [agent('agent:root')] },
  )
  expect(containerById(graph, 'a').row).toBeLessThan(containerById(graph, 'b').row)
})
