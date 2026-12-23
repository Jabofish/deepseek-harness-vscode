import type { AgentFlowEdge, AgentFlowNode, AgentFlowRole } from '@dsh-vscode/timeline'
import { describe, expect, it } from 'vitest'
import {
  FLOW_COLUMN_WIDTH_UNITS,
  FLOW_ZOOM_DEFAULT_PERCENT,
  FLOW_ZOOM_MAX_PERCENT,
  FLOW_ZOOM_MIN_PERCENT,
  FLOW_ROW_HEIGHT_UNITS,
  clampFlowZoom,
  layoutFlowDiagram,
} from './flow-layout.js'

function node(
  id: string,
  role: AgentFlowRole,
  kind: AgentFlowNode['kind'],
  extra: Partial<AgentFlowNode> = {},
): AgentFlowNode {
  return { id, role, kind, status: 'unknown', ...extra }
}

function edge(from: string, to: string, kind: AgentFlowEdge['kind']): AgentFlowEdge {
  return { id: `${from}->${to}:${kind}`, from, to, kind }
}

describe('flow layout', () => {
  it('places roles in columns and sequence/time downward with parent-before-child paths', () => {
    const nodes: readonly AgentFlowNode[] = [
      node('turn:1', 'agent', 'turn', { startedAt: 500 }),
      node('model:a1', 'model', 'model', { startedAt: 1_000 }),
      node('tool:t1', 'tool', 'tool', { startedAt: 1_500 }),
      node('tool:t2', 'tool', 'tool', { startedAt: 2_000 }),
    ]
    const edges: readonly AgentFlowEdge[] = [
      edge('turn:1', 'model:a1', 'turn-model'),
      edge('model:a1', 'tool:t1', 'model-tool'),
      edge('tool:t1', 'tool:t2', 'tool-subcall'),
    ]
    const layout = layoutFlowDiagram(nodes, edges)
    expect(layout.roles).toEqual(['agent', 'model', 'tool'])
    expect(layout.columns).toBe(3)
    expect(layout.rows).toBe(4)
    expect(
      layout.placements.map((placement) => ({
        id: placement.node.id,
        column: placement.column,
        row: placement.row,
      })),
    ).toEqual([
      { id: 'turn:1', column: 0, row: 0 },
      { id: 'model:a1', column: 1, row: 1 },
      { id: 'tool:t1', column: 2, row: 2 },
      { id: 'tool:t2', column: 2, row: 3 },
    ])
    const paths = new Map(layout.edges.map((entry) => [entry.edge.kind, entry.path]))
    expect(paths.get('turn-model')).toBe('M 65 128 V 148 H 195 V 168')
    expect(paths.get('model-tool')).toBe('M 195 268 V 288 H 325 V 308')
    // Same role column: straight vertical downward.
    expect(paths.get('tool-subcall')).toBe('M 325 408 V 448')
    expect(layout.widthUnits).toBe(3 * FLOW_COLUMN_WIDTH_UNITS)
    expect(layout.heightUnits).toBe(4 * FLOW_ROW_HEIGHT_UNITS)
  })

  it('groups nested sub-invocation subtrees from structured edges only', () => {
    const nodes: readonly AgentFlowNode[] = [
      node('agent:session-1', 'agent', 'agent'),
      node('turn:1', 'agent', 'turn', { startedAt: 500 }),
      node('workflow:wf-1', 'workflow', 'workflow', { startedAt: 1_000, label: 'audit' }),
      node('workflow:wf-1:member:1', 'workflow', 'workflow-member', {
        startedAt: 1_500,
        label: 'check',
      }),
      node('subagent:child-1', 'subagent', 'subagent', { label: 'Child one' }),
      node('team:team-1', 'team', 'team'),
      node('team-member:team-1:member-1', 'team', 'team-member', { label: 'Planner' }),
    ]
    const edges: readonly AgentFlowEdge[] = [
      edge('agent:session-1', 'turn:1', 'agent-turn'),
      edge('agent:session-1', 'workflow:wf-1', 'agent-workflow'),
      edge('workflow:wf-1', 'workflow:wf-1:member:1', 'workflow-member'),
      edge('workflow:wf-1:member:1', 'subagent:child-1', 'member-child'),
      edge('agent:session-1', 'subagent:child-1', 'agent-subagent'),
      edge('agent:session-1', 'team:team-1', 'agent-team'),
      edge('team:team-1', 'team-member:team-1:member-1', 'team-member'),
    ]
    const layout = layoutFlowDiagram(nodes, edges)
    const groups = layout.groups.map((group) => ({
      id: group.id,
      depth: group.depth,
      nodes: group.nodes.map((entry) => entry.id),
      collapsed: group.collapsed,
    }))
    expect(groups).toEqual([
      {
        id: 'workflow:wf-1',
        depth: 0,
        nodes: ['workflow:wf-1', 'workflow:wf-1:member:1', 'subagent:child-1'],
        collapsed: false,
      },
      {
        id: 'workflow:wf-1:member:1',
        depth: 1,
        nodes: ['workflow:wf-1:member:1', 'subagent:child-1'],
        collapsed: false,
      },
    ])
    // Agent→turn/team edges and a lone subagent do not create groups.
    expect(layout.groups.some((group) => group.id === 'subagent:child-1')).toBe(false)
    expect(layout.groups.some((group) => group.id === 'team:team-1')).toBe(false)
    const rowOf = (id: string): number =>
      layout.placements.find((placement) => placement.node.id === id)?.row ?? -1
    for (const edgeEntry of edges) {
      if (layout.visibleNodeIds.has(edgeEntry.from) && layout.visibleNodeIds.has(edgeEntry.to))
        expect(rowOf(edgeEntry.from)).toBeLessThan(rowOf(edgeEntry.to))
    }
  })

  it('hides collapsed descendants and edges, removes empty columns and compacts rows', () => {
    const nodes: readonly AgentFlowNode[] = [
      node('agent:session-1', 'agent', 'agent'),
      node('turn:1', 'agent', 'turn', { startedAt: 500 }),
      node('workflow:wf-1', 'workflow', 'workflow', { startedAt: 1_000, label: 'audit' }),
      node('workflow:wf-1:member:1', 'workflow', 'workflow-member', {
        startedAt: 1_500,
        label: 'check',
      }),
      node('subagent:child-1', 'subagent', 'subagent', { label: 'Child one' }),
      node('team:team-1', 'team', 'team'),
      node('team-member:team-1:member-1', 'team', 'team-member', { label: 'Planner' }),
    ]
    const edges: readonly AgentFlowEdge[] = [
      edge('agent:session-1', 'turn:1', 'agent-turn'),
      edge('agent:session-1', 'workflow:wf-1', 'agent-workflow'),
      edge('workflow:wf-1', 'workflow:wf-1:member:1', 'workflow-member'),
      edge('workflow:wf-1:member:1', 'subagent:child-1', 'member-child'),
      edge('agent:session-1', 'subagent:child-1', 'agent-subagent'),
      edge('agent:session-1', 'team:team-1', 'agent-team'),
      edge('team:team-1', 'team-member:team-1:member-1', 'team-member'),
    ]
    const expanded = layoutFlowDiagram(nodes, edges)
    const collapsed = layoutFlowDiagram(nodes, edges, new Set(['workflow:wf-1']))
    expect(collapsed.visibleNodeIds.has('workflow:wf-1')).toBe(true)
    expect(collapsed.visibleNodeIds.has('workflow:wf-1:member:1')).toBe(false)
    expect(collapsed.visibleNodeIds.has('subagent:child-1')).toBe(false)
    expect(collapsed.roles).toEqual(['agent', 'workflow', 'team'])
    expect(collapsed.rows).toBe(collapsed.placements.length)
    expect(collapsed.placements.map((placement) => placement.row)).toEqual(
      collapsed.placements.map((_, index) => index),
    )
    expect(collapsed.edges.some((entry) => entry.edge.kind === 'workflow-member')).toBe(false)
    expect(collapsed.edges.some((entry) => entry.edge.kind === 'member-child')).toBe(false)
    expect(collapsed.edges.some((entry) => entry.edge.kind === 'agent-subagent')).toBe(false)
    expect(collapsed.edges.some((entry) => entry.edge.kind === 'agent-workflow')).toBe(true)
    expect(collapsed.groups).toHaveLength(1)
    expect(collapsed.groups[0]).toMatchObject({
      id: 'workflow:wf-1',
      collapsed: true,
      depth: 0,
    })
    expect(collapsed.groups[0]?.nodes.map((entry) => entry.id)).toEqual(['workflow:wf-1'])
    const expandedWorkflow = expanded.groups.find((group) => group.id === 'workflow:wf-1')
    expect(collapsed.groups[0]?.height).toBeLessThan(expandedWorkflow?.height ?? 0)

    const nested = layoutFlowDiagram(nodes, edges, new Set(['workflow:wf-1:member:1']))
    expect(nested.visibleNodeIds.has('workflow:wf-1:member:1')).toBe(true)
    expect(nested.visibleNodeIds.has('subagent:child-1')).toBe(false)
    expect(nested.groups.map((group) => [group.id, group.depth, group.collapsed])).toEqual([
      ['workflow:wf-1', 0, false],
      ['workflow:wf-1:member:1', 1, true],
    ])
    expect(nested.groups[0]?.nodes.map((entry) => entry.id)).toEqual([
      'workflow:wf-1',
      'workflow:wf-1:member:1',
    ])
    expect(nested.groups[1]?.nodes.map((entry) => entry.id)).toEqual(['workflow:wf-1:member:1'])
    expect(nested.edges.some((entry) => entry.edge.kind === 'member-child')).toBe(false)
    expect(nested.edges.some((entry) => entry.edge.kind === 'workflow-member')).toBe(true)
  })

  it('does not create a group for a lone subagent with no descendants', () => {
    const layout = layoutFlowDiagram(
      [
        node('agent:session-1', 'agent', 'agent'),
        node('subagent:child-1', 'subagent', 'subagent', { label: 'Child one' }),
      ],
      [edge('agent:session-1', 'subagent:child-1', 'agent-subagent')],
    )
    expect(layout.groups).toEqual([])
  })

  it('keeps cyclic malformed input deterministic with upward fallback paths', () => {
    const nodes: readonly AgentFlowNode[] = [
      node('a', 'tool', 'tool', { startedAt: 100 }),
      node('b', 'tool', 'tool', { startedAt: 200 }),
    ]
    const edges: readonly AgentFlowEdge[] = [edge('a', 'b', 'tool-subcall'), edge('b', 'a', 'tool-subcall')]
    const first = layoutFlowDiagram(nodes, edges)
    expect(layoutFlowDiagram(nodes, edges)).toEqual(first)
    expect(first.placements.map((placement) => placement.row)).toEqual([0, 1])
    expect(first.edges).toHaveLength(2)
    expect(first.edges.map((entry) => entry.path).every((path) => /^M /u.test(path))).toBe(true)
  })

  it('clamps zoom percentages to the diagram bounds', () => {
    expect(clampFlowZoom(0)).toBe(FLOW_ZOOM_MIN_PERCENT)
    expect(clampFlowZoom(FLOW_ZOOM_DEFAULT_PERCENT)).toBe(100)
    expect(clampFlowZoom(500)).toBe(FLOW_ZOOM_MAX_PERCENT)
  })
})
