import type { AgentFlowAgent, AgentFlowEdge, AgentFlowNode, AgentFlowRole } from '@dsh-vscode/timeline'
import { describe, expect, it } from 'vitest'
import {
  FLOW_LANE_WIDTH_UNITS,
  FLOW_MAX_AGENT_LANES,
  FLOW_ROW_HEIGHT_UNITS,
  FLOW_ZOOM_DEFAULT_PERCENT,
  FLOW_ZOOM_MAX_PERCENT,
  FLOW_ZOOM_MIN_PERCENT,
  clampFlowZoom,
  layoutFlowDiagram,
  type FlowDiagramPlacement,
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

function agent(id: string, parentId?: string, depth = parentId === undefined ? 0 : 1): AgentFlowAgent {
  return {
    id,
    ...(parentId === undefined ? {} : { parentId }),
    depth,
    ...(id === 'agent:root' ? {} : { sourceId: id.slice('agent:'.length) }),
  }
}

describe('agent swimlane layout', () => {
  it('orders agent columns depth-first and places owning nodes downward within each lane', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:superadmin0', 'agent:root'),
      agent('agent:superadmin1', 'agent:root'),
      agent('agent:admin', 'agent:superadmin0'),
    ]
    const nodes = [
      node('turn:1', 'agent', 'turn', 'agent:root', { startedAt: 100 }),
      node('model:a1', 'model', 'model', 'agent:root', { startedAt: 200 }),
      node('tool:t1', 'tool', 'tool', 'agent:root', { startedAt: 300 }),
      node('subagent:superadmin0', 'subagent', 'subagent', 'agent:superadmin0'),
      node('model:s0', 'model', 'model', 'agent:superadmin0', { startedAt: 400 }),
      node('model:s1', 'model', 'model', 'agent:superadmin1', { startedAt: 350 }),
      node('turn:admin', 'agent', 'turn', 'agent:admin', { startedAt: 500 }),
    ]
    const layout = layoutFlowDiagram(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
    })
    expect(layout.lanes.map((lane) => [lane.agent.id, lane.depth, lane.root])).toEqual([
      ['agent:root', 0, true],
      ['agent:superadmin0', 1, false],
      ['agent:admin', 2, false],
      ['agent:superadmin1', 1, false],
    ])
    expect(layout.columns).toBe(4)
    expect(layout.widthUnits).toBe(4 * FLOW_LANE_WIDTH_UNITS)
    const placement = (id: string): FlowDiagramPlacement | undefined =>
      layout.placements.find((entry) => entry.node.id === id)
    expect(placement('turn:1')).toMatchObject({ column: 0 })
    expect(placement('model:a1')).toMatchObject({ column: 0 })
    expect(placement('tool:t1')).toMatchObject({ column: 0 })
    expect(placement('model:s0')).toMatchObject({ column: 1 })
    expect(placement('turn:admin')).toMatchObject({ column: 2 })
    expect(placement('model:s1')).toMatchObject({ column: 3 })
    expect(placement('turn:1')!.row).toBeLessThan(placement('model:a1')!.row)
    expect(placement('model:a1')!.row).toBeLessThan(placement('tool:t1')!.row)
    // Generic agent/subagent marker cards are represented by lane headers.
    expect(layout.visibleNodeIds.has('subagent:superadmin0')).toBe(false)
    expect(layout.lanes[1]?.representativeNodeId).toBe('subagent:superadmin0')
    expect(layout.rows).toBe(6)
    expect(layout.heightUnits).toBe(6 * FLOW_ROW_HEIGHT_UNITS)
  })

  it('draws cross-lane lineage arrows once per child and prefers member-child over agent-subagent', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:child-a', 'agent:root'),
      agent('agent:child-b', 'agent:root'),
    ]
    const nodes = [
      node('agent:root', 'agent', 'agent', 'agent:root'),
      node('turn:1', 'agent', 'turn', 'agent:root'),
      node('model:a1', 'model', 'model', 'agent:root', { turn: 1, step: 1 }),
      node('tool:t1', 'tool', 'tool', 'agent:root', { turn: 1, step: 1 }),
      node('tool:t2', 'tool', 'tool', 'agent:root'),
      node('subagent:child-a', 'subagent', 'subagent', 'agent:child-a', { label: 'childA' }),
      node('subagent:child-b', 'subagent', 'subagent', 'agent:child-b', { label: 'childB' }),
      node('workflow:wf', 'workflow', 'workflow', 'agent:root'),
      node('workflow:wf:member:1', 'workflow', 'workflow-member', 'agent:child-b', {
        label: 'memberB',
      }),
      node('model:ca', 'model', 'model', 'agent:child-a', { startedAt: 500 }),
      node('turn:cb', 'agent', 'turn', 'agent:child-b', { startedAt: 600 }),
    ]
    const edges = [
      edge('model:a1', 'tool:t1', 'model-tool'),
      edge('tool:t1', 'tool:t2', 'tool-subcall'),
      edge('agent:root', 'subagent:child-a', 'agent-subagent'),
      edge('workflow:wf', 'workflow:wf:member:1', 'workflow-member'),
      edge('agent:root', 'subagent:child-b', 'agent-subagent'),
      edge('workflow:wf', 'subagent:child-b', 'member-child'),
      edge('turn:1', 'model:a1', 'turn-model'),
    ]
    const layout = layoutFlowDiagram(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
    })
    expect(layout.edges.map((entry) => entry.edge.kind)).toEqual(['model-tool', 'tool-subcall'])
    expect(layout.lineageEdges.map((entry) => [entry.parentId, entry.childId, entry.kind])).toEqual([
      ['agent:root', 'agent:child-a', 'agent-subagent'],
      ['agent:root', 'agent:child-b', 'member-child'],
    ])
    expect(layout.lineageEdges).toHaveLength(2)
    for (const lineage of layout.lineageEdges) {
      expect(lineage.path).toMatch(/^M -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?(?: [HV] -?\d+(?:\.\d+)?)+$/u)
    }
    expect(layout.groups.map((group) => group.id)).toEqual(['tool:t1'])
  })

  it('collapses a child lane, hides its nodes and descendant lanes, and compacts columns and rows', () => {
    const agents = [
      agent('agent:root'),
      agent('agent:superadmin0', 'agent:root'),
      agent('agent:admin', 'agent:superadmin0'),
      agent('agent:superadmin1', 'agent:root'),
    ]
    const nodes = [
      node('turn:root', 'agent', 'turn', 'agent:root', { startedAt: 100 }),
      node('model:root', 'model', 'model', 'agent:root', { startedAt: 200 }),
      node('model:s0', 'model', 'model', 'agent:superadmin0', { startedAt: 300 }),
      node('turn:admin', 'agent', 'turn', 'agent:admin', { startedAt: 400 }),
      node('model:admin', 'model', 'model', 'agent:admin', { startedAt: 500 }),
      node('model:s1', 'model', 'model', 'agent:superadmin1', { startedAt: 600 }),
    ]
    const expanded = layoutFlowDiagram(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
    })
    expect(expanded.lanes).toHaveLength(4)
    expect(expanded.rows).toBe(6)

    const collapsed = layoutFlowDiagram(nodes, [], {
      agents,
      rootAgentId: 'agent:root',
      collapsedLanes: new Set(['agent:superadmin0']),
    })
    expect(collapsed.lanes.map((lane) => [lane.agent.id, lane.column, lane.collapsed])).toEqual([
      ['agent:root', 0, false],
      ['agent:superadmin0', 1, true],
      ['agent:superadmin1', 2, false],
    ])
    expect(collapsed.columns).toBe(3)
    expect(collapsed.widthUnits).toBe(3 * FLOW_LANE_WIDTH_UNITS)
    expect(collapsed.visibleNodeIds.has('model:s0')).toBe(false)
    expect(collapsed.visibleNodeIds.has('turn:admin')).toBe(false)
    expect(collapsed.visibleNodeIds.has('model:admin')).toBe(false)
    expect(collapsed.visibleNodeIds.has('model:root')).toBe(true)
    expect(collapsed.visibleNodeIds.has('model:s1')).toBe(true)
    expect(collapsed.placements.map((entry) => entry.row)).toEqual(
      collapsed.placements.map((_entry, index) => index),
    )
    expect(collapsed.rows).toBe(3)
    expect(collapsed.lineageEdges.map((entry) => entry.childId)).toEqual([
      'agent:superadmin0',
      'agent:superadmin1',
    ])
    expect(collapsed.lanes[1]?.representativeNodeId).toBeUndefined()
    expect(collapsed.lanes[1]?.agent.id).toBe('agent:superadmin0')
  })

  it('keeps PTC sub-invocation groups inside their lane and compacts on group collapse', () => {
    const agents = [agent('agent:root'), agent('agent:child', 'agent:root')]
    const nodes = [
      node('model:a1', 'model', 'model', 'agent:root', { startedAt: 100 }),
      node('tool:t1', 'tool', 'tool', 'agent:root', { startedAt: 200, label: 'bash' }),
      node('tool:t2', 'tool', 'tool', 'agent:root', { startedAt: 300, label: 'bash' }),
      node('turn:child', 'agent', 'turn', 'agent:child', { startedAt: 400 }),
    ]
    const edges = [edge('model:a1', 'tool:t1', 'model-tool'), edge('tool:t1', 'tool:t2', 'tool-subcall')]
    const expanded = layoutFlowDiagram(nodes, edges, { agents, rootAgentId: 'agent:root' })
    expect(expanded.groups).toHaveLength(1)
    expect(expanded.groups[0]).toMatchObject({ id: 'tool:t1', collapsed: false })
    expect(expanded.groups[0]?.nodes.map((entry) => entry.id)).toEqual(['tool:t1', 'tool:t2'])
    expect(expanded.groups[0]?.x).toBe(flowMargin())

    const collapsed = layoutFlowDiagram(nodes, edges, {
      agents,
      rootAgentId: 'agent:root',
      collapsedGroups: new Set(['tool:t1']),
    })
    expect(collapsed.groups).toHaveLength(1)
    expect(collapsed.groups[0]).toMatchObject({ id: 'tool:t1', collapsed: true })
    expect(collapsed.groups[0]?.nodes.map((entry) => entry.id)).toEqual(['tool:t1'])
    expect(collapsed.visibleNodeIds.has('tool:t1')).toBe(true)
    expect(collapsed.visibleNodeIds.has('tool:t2')).toBe(false)
    expect(collapsed.rows).toBe(3)
  })

  it('handles agent lineage cycles deterministically and enforces the lane bound', () => {
    const cyclicAgents = [agent('agent:a', 'agent:b'), agent('agent:b', 'agent:a')]
    const cyclic = layoutFlowDiagram(
      [node('turn:a', 'agent', 'turn', 'agent:a'), node('turn:b', 'agent', 'turn', 'agent:b')],
      [],
      { agents: cyclicAgents },
    )
    expect(
      layoutFlowDiagram(
        [node('turn:a', 'agent', 'turn', 'agent:a'), node('turn:b', 'agent', 'turn', 'agent:b')],
        [],
        { agents: cyclicAgents },
      ),
    ).toEqual(cyclic)
    expect(cyclic.lanes).toHaveLength(2)
    expect(new Set(cyclic.lanes.map((lane) => lane.agent.id))).toEqual(new Set(['agent:a', 'agent:b']))

    const manyAgents: AgentFlowAgent[] = [agent('agent:root')]
    const manyNodes: AgentFlowNode[] = [node('turn:root', 'agent', 'turn', 'agent:root')]
    for (let index = 0; index < FLOW_MAX_AGENT_LANES + 5; index += 1) {
      const id = `agent:child-${index}`
      manyAgents.push(agent(id, 'agent:root'))
      manyNodes.push(node(`turn:child-${index}`, 'agent', 'turn', id))
    }
    const bounded = layoutFlowDiagram(manyNodes, [], {
      agents: manyAgents,
      rootAgentId: 'agent:root',
    })
    expect(bounded.lanes).toHaveLength(FLOW_MAX_AGENT_LANES)
    expect(bounded.lanesTruncated).toBe(true)
    expect(bounded.columns).toBe(FLOW_MAX_AGENT_LANES)
    expect(bounded.widthUnits).toBe(FLOW_MAX_AGENT_LANES * FLOW_LANE_WIDTH_UNITS)
    expect(
      bounded.placements.every((placement) =>
        bounded.lanes.some((lane) => lane.agent.id === placement.node.agentId),
      ),
    ).toBe(true)
  })

  it('clamps zoom percentages to the diagram bounds', () => {
    expect(clampFlowZoom(0)).toBe(FLOW_ZOOM_MIN_PERCENT)
    expect(clampFlowZoom(FLOW_ZOOM_DEFAULT_PERCENT)).toBe(100)
    expect(clampFlowZoom(500)).toBe(FLOW_ZOOM_MAX_PERCENT)
  })
})

function flowMargin(): number {
  return 2
}
