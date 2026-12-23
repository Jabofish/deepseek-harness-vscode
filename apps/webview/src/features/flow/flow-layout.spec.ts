import type { AgentFlowAgent, AgentFlowEdge, AgentFlowNode, AgentFlowRole } from '@dsh-vscode/timeline'
import { describe, expect, it } from 'vitest'
import {
  FLOW_ZOOM_DEFAULT_PERCENT,
  FLOW_ZOOM_MAX_PERCENT,
  FLOW_ZOOM_MIN_PERCENT,
  clampFlowZoom,
  layoutFlowTree,
  type FlowTreePlacement,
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

function placementById(layout: ReturnType<typeof layoutFlowTree>, id: string): FlowTreePlacement {
  const found = layout.placements.find((entry) => entry.node.id === id)
  if (found === undefined) throw new Error(`Missing placement ${id}`)
  return found
}

describe('nested vertical flow tree', () => {
  it('lays out one vertical tree with model tools and PTC subcalls indented under their parents', () => {
    const agents = [agent('agent:root')]
    const nodes = [
      node('agent:root', 'agent', 'agent'),
      node('user:u1', 'agent', 'user'),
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
        turn: 1,
        step: 1,
        startedAt: 1_200,
      }),
      node('tool:t2', 'tool', 'tool', 'agent:root', {
        label: 'shell',
        shortId: 't2',
        startedAt: 1_300,
      }),
    ]
    const edges = [
      edge('agent:root', 'user:u1', 'agent-user'),
      edge('agent:root', 'turn:1', 'agent-turn'),
      edge('turn:1', 'model:a1', 'turn-model'),
      edge('model:a1', 'tool:t1', 'model-tool'),
      edge('tool:t1', 'tool:t2', 'tool-subcall'),
    ]
    const layout = layoutFlowTree(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(layout.placements.map((entry) => [entry.node.id, entry.depth, entry.parentId])).toEqual([
      ['turn:1', 0, undefined],
      ['model:a1', 1, 'turn:1'],
      ['tool:t1', 2, 'model:a1'],
      ['tool:t2', 3, 'tool:t1'],
      ['user:u1', 0, undefined],
    ])
    expect(layout.placements.some((entry) => entry.node.id === 'agent:root')).toBe(false)
    for (const [index, placement] of layout.placements.entries()) {
      if (placement.parentId === undefined) continue
      const parentIndex = layout.placements.findIndex((entry) => entry.node.id === placement.parentId)
      expect(parentIndex, placement.node.id).toBeGreaterThanOrEqual(0)
      expect(parentIndex, placement.node.id).toBeLessThan(index)
      expect(placement.depth).toBeGreaterThan(0)
    }
    expect(layout.fullPlacements).toHaveLength(layout.placements.length)
  })

  it('nests workflow members, child agent timelines, recursive synthetic spawns and team nodes', () => {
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
    const layout = layoutFlowTree(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(layout.spawnNodeIdByAgent.get('agent:superadmin0')).toBe('subagent:superadmin0')
    expect(layout.spawnNodeIdByAgent.get('agent:superadmin1')).toBe('subagent:superadmin1')
    expect(layout.spawnNodeIdByAgent.get('agent:admin')).toBe('spawn:agent:admin')
    expect(layout.syntheticNodeIds.has('spawn:agent:admin')).toBe(true)
    expect(placementById(layout, 'workflow:wf:member:1')).toMatchObject({
      depth: 1,
      parentId: 'workflow:wf',
    })
    expect(placementById(layout, 'subagent:superadmin0')).toMatchObject({
      depth: 2,
      parentId: 'workflow:wf:member:1',
    })
    expect(placementById(layout, 'turn:s0')).toMatchObject({
      depth: 3,
      parentId: 'subagent:superadmin0',
    })
    expect(placementById(layout, 'model:s0')).toMatchObject({ depth: 4, parentId: 'turn:s0' })
    expect(placementById(layout, 'spawn:agent:admin')).toMatchObject({
      depth: 3,
      parentId: 'subagent:superadmin0',
      synthetic: true,
    })
    expect(placementById(layout, 'turn:admin')).toMatchObject({
      depth: 4,
      parentId: 'spawn:agent:admin',
    })
    expect(placementById(layout, 'model:admin')).toMatchObject({
      depth: 5,
      parentId: 'turn:admin',
    })
    expect(placementById(layout, 'team:team-1').depth).toBe(0)
    expect(placementById(layout, 'team-member:team-1:m1')).toMatchObject({
      depth: 1,
      parentId: 'team:team-1',
    })
    expect(placementById(layout, 'team-task:team-1:t1')).toMatchObject({
      depth: 1,
      parentId: 'team:team-1',
    })
    expect(placementById(layout, 'team-message:team-1:msg1')).toMatchObject({
      depth: 1,
      parentId: 'team:team-1',
    })
    expect(layout.placements.some((entry) => entry.node.kind === 'agent')).toBe(false)
    expect(layout.displayNodes.some((entry) => entry.kind === 'agent')).toBe(false)
  })

  it('prefers tool-subcall over model-tool and team grouping over task-owner, without cycles', () => {
    const agents = [agent('agent:root')]
    const nodes = [
      node('model:a1', 'model', 'model', 'agent:root', { startedAt: 100 }),
      node('tool:t1', 'tool', 'tool', 'agent:root', { label: 'run_code', startedAt: 200 }),
      node('tool:t2', 'tool', 'tool', 'agent:root', { label: 'read_file', startedAt: 300 }),
      node('team:team-1', 'team', 'team', 'agent:root', { startedAt: 400 }),
      node('team-member:team-1:m1', 'team', 'team-member', 'agent:root', { startedAt: 500 }),
      node('team-task:team-1:t1', 'team', 'team-task', 'agent:root', { startedAt: 600 }),
    ]
    const edges = [
      edge('model:a1', 'tool:t1', 'model-tool'),
      edge('model:a1', 'tool:t2', 'model-tool'),
      edge('tool:t1', 'tool:t2', 'tool-subcall'),
      edge('team:team-1', 'team-member:team-1:m1', 'team-member'),
      edge('team:team-1', 'team-task:team-1:t1', 'team-task'),
      edge('team-member:team-1:m1', 'team-task:team-1:t1', 'task-owner'),
    ]
    const layout = layoutFlowTree(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(placementById(layout, 'tool:t2')).toMatchObject({
      depth: 2,
      parentId: 'tool:t1',
    })
    expect(placementById(layout, 'team-task:team-1:t1')).toMatchObject({
      depth: 1,
      parentId: 'team:team-1',
    })

    const cyclicNodes = [
      node('tool:a', 'tool', 'tool', 'agent:root', { startedAt: 100 }),
      node('tool:b', 'tool', 'tool', 'agent:root', { startedAt: 200 }),
    ]
    const cyclicEdges = [edge('tool:a', 'tool:b', 'tool-subcall'), edge('tool:b', 'tool:a', 'tool-subcall')]
    const first = layoutFlowTree(cyclicNodes, cyclicEdges, { agents, rootAgentId: 'agent:root' })
    const second = layoutFlowTree(cyclicNodes, cyclicEdges, { agents, rootAgentId: 'agent:root' })
    expect(first).toEqual(second)
    expect(first.placements.map((entry) => entry.node.id)).toEqual(['tool:a', 'tool:b'])
    expect(first.placements.filter((entry) => entry.parentId === undefined)).toHaveLength(1)
  })

  it('collapses subtrees, hides descendants and compacts the visible flow while keeping the full tree for the list', () => {
    const agents = [agent('agent:root')]
    const nodes = [
      node('turn:1', 'agent', 'turn', 'agent:root', { startedAt: 100 }),
      node('model:a1', 'model', 'model', 'agent:root', { startedAt: 200 }),
      node('tool:t1', 'tool', 'tool', 'agent:root', { startedAt: 300 }),
      node('tool:t2', 'tool', 'tool', 'agent:root', { startedAt: 400 }),
      node('user:u1', 'agent', 'user', 'agent:root'),
    ]
    const edges = [
      edge('turn:1', 'model:a1', 'turn-model'),
      edge('model:a1', 'tool:t1', 'model-tool'),
      edge('tool:t1', 'tool:t2', 'tool-subcall'),
    ]
    const expanded = layoutFlowTree(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(expanded.placements).toHaveLength(5)
    const collapsed = layoutFlowTree(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: new Set(['tool:t1']),
    })
    expect(collapsed.placements.map((entry) => entry.node.id)).toEqual([
      'turn:1',
      'model:a1',
      'tool:t1',
      'user:u1',
    ])
    expect(placementById(collapsed, 'tool:t1').collapsed).toBe(true)
    expect(placementById(collapsed, 'tool:t1').hasChildren).toBe(true)
    expect(collapsed.visibleNodeIds.has('tool:t2')).toBe(false)
    expect(collapsed.visibleNodeIds.has('tool:t1')).toBe(true)
    expect(collapsed.fullPlacements.map((entry) => entry.node.id)).toEqual(
      expanded.placements.map((entry) => entry.node.id),
    )
    expect(collapsed.fullPlacements.find((entry) => entry.node.id === 'tool:t2')?.depth).toBe(3)
    expect(collapsed.placements.map((entry) => entry.depth)).toEqual([0, 1, 2, 0])
  })

  it('creates stable synthetic spawn nodes for discovered child agents without a projection node', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:child-a', 'agent:root', { name: 'child-a', label: 'First task' }),
      agent('agent:child-b', 'agent:root', { name: 'child-b', label: 'Second task' }),
    ]
    const nodes = [
      node('turn:root', 'agent', 'turn', 'agent:root', { startedAt: 100 }),
      node('subagent:child-a', 'subagent', 'subagent', 'agent:child-a', { label: 'child-a · First task' }),
    ]
    const layout = layoutFlowTree(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
      collapsedIds: new Set(),
    })
    expect(layout.syntheticNodeIds.has('spawn:agent:child-b')).toBe(true)
    expect(layout.spawnNodeIdByAgent.get('agent:child-a')).toBe('subagent:child-a')
    expect(layout.spawnNodeIdByAgent.get('agent:child-b')).toBe('spawn:agent:child-b')
    const synthetic = placementById(layout, 'spawn:agent:child-b')
    expect(synthetic.node.label).toBe('child-b · Second task')
    expect(synthetic.depth).toBe(0)
  })

  it('handles a full 512-node projection deterministically and keeps zoom bounded', () => {
    const nodes = Array.from({ length: 512 }, (_value, index) =>
      node(`user:u${index}`, 'agent', 'user', 'agent:root'),
    )
    const first = layoutFlowTree(nodes, [], { agents: [agent('agent:root')], rootAgentId: 'agent:root' })
    const second = layoutFlowTree(nodes, [], { agents: [agent('agent:root')], rootAgentId: 'agent:root' })
    expect(first.placements).toHaveLength(512)
    expect(first).toEqual(second)
    expect(clampFlowZoom(0)).toBe(FLOW_ZOOM_MIN_PERCENT)
    expect(clampFlowZoom(FLOW_ZOOM_DEFAULT_PERCENT)).toBe(100)
    expect(clampFlowZoom(500)).toBe(FLOW_ZOOM_MAX_PERCENT)
  })
})
