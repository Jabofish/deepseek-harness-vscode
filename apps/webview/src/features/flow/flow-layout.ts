import type { AgentFlowAgent, AgentFlowEdge, AgentFlowNode } from '@dsh-vscode/timeline'

/**
 * Deterministic nested vertical flow tree for the Flow view.
 *
 * The diagram is a single top-to-bottom flow. A node's children are indented
 * directly beneath it: a model request owns its tool calls, a tool owns its
 * PTC sub-calls, a sub-agent spawn owns the child agent's own roots, and
 * workflow/team nodes own their members, tasks and messages. The primary
 * parent is chosen deterministically from structured projection edges; every
 * remaining relation stays in the details/list text.
 *
 * Hidden generic agent-marker nodes are not rendered. A discovered child agent
 * without a visible spawn/member node gets one stable synthetic spawn node so
 * its loaded timeline has a place to nest and loading/error states stay inline.
 * Collapsing a node hides its descendants and compacts the flattened flow.
 */
export const FLOW_MAX_AGENT_DEPTH = 4
export const FLOW_MAX_CHILD_AGENTS = 23
export const FLOW_ZOOM_MIN_PERCENT = 50
export const FLOW_ZOOM_MAX_PERCENT = 200
export const FLOW_ZOOM_STEP_PERCENT = 10
export const FLOW_ZOOM_DEFAULT_PERCENT = 100
const FLOW_LAYOUT_UNIT_REM = 0.1

/** Primary-parent edge priorities per target node kind. Higher wins. */
const PRIMARY_PARENT_PRIORITY: Readonly<
  Partial<Record<AgentFlowNode['kind'], ReadonlyMap<AgentFlowEdge['kind'], number>>>
> = {
  model: new Map([['turn-model', 10]]),
  tool: new Map([
    ['tool-subcall', 30],
    ['model-tool', 20],
    ['turn-tool', 10],
  ]),
  'workflow-member': new Map([['workflow-member', 10]]),
  subagent: new Map([
    ['member-child', 20],
    ['agent-subagent', 10],
  ]),
  'team-member': new Map([['team-member', 10]]),
  'team-task': new Map([
    ['team-task', 20],
    ['task-owner', 10],
  ]),
  'team-message': new Map([['team-message', 10]]),
}

export interface FlowTreePlacement {
  readonly node: AgentFlowNode
  readonly depth: number
  readonly parentId?: string
  readonly hasChildren: boolean
  readonly collapsed: boolean
  readonly synthetic: boolean
}

export interface FlowTreeLayout {
  /** Visible flattened rows for the diagram; collapsed descendants are omitted. */
  readonly placements: readonly FlowTreePlacement[]
  /** Complete flattened tree rows for the non-visual list alternative. */
  readonly fullPlacements: readonly FlowTreePlacement[]
  readonly visibleNodeIds: ReadonlySet<string>
  readonly syntheticNodeIds: ReadonlySet<string>
  /** Spawn/member node that receives each child agent's inline status state. */
  readonly spawnNodeIdByAgent: ReadonlyMap<string, string>
  readonly displayNodes: readonly AgentFlowNode[]
  readonly rootAgentId: string
}

export interface FlowLayoutOptions {
  readonly agents?: readonly AgentFlowAgent[]
  readonly rootAgentId?: string
  readonly collapsedIds?: ReadonlySet<string>
}

export function clampFlowZoom(percent: number): number {
  return Math.min(FLOW_ZOOM_MAX_PERCENT, Math.max(FLOW_ZOOM_MIN_PERCENT, Math.round(percent)))
}

export function flowNodeTime(node: AgentFlowNode): number | undefined {
  return node.startedAt ?? node.firstTokenAt ?? node.updatedAt ?? node.endedAt
}

export function orderFlowNodes(nodes: readonly AgentFlowNode[]): readonly AgentFlowNode[] {
  const indexed = nodes.map((node, index) => ({ node, index, time: flowNodeTime(node) }))
  indexed.sort((left, right) => {
    if (left.time !== undefined && right.time !== undefined)
      return left.time - right.time || left.index - right.index
    if (left.time !== undefined && right.time === undefined) return -1
    if (left.time === undefined && right.time !== undefined) return 1
    return left.index - right.index
  })
  return indexed.map((entry) => entry.node)
}

export function layoutRem(units: number): string {
  return `${Number((units * FLOW_LAYOUT_UNIT_REM).toFixed(3))}rem`
}

export function layoutFlowTree(
  nodes: readonly AgentFlowNode[],
  edges: readonly AgentFlowEdge[],
  options: FlowLayoutOptions = {},
): FlowTreeLayout {
  const collapsedIds = options.collapsedIds ?? new Set<string>()
  const agentMap = new Map<string, AgentFlowAgent>()
  for (const agent of options.agents ?? []) {
    if (agent.id !== '' && !agentMap.has(agent.id)) agentMap.set(agent.id, agent)
  }
  for (const node of nodes) {
    if (!agentMap.has(node.agentId)) agentMap.set(node.agentId, { id: node.agentId })
  }
  if (agentMap.size === 0) agentMap.set('agent:unscoped', { id: 'agent:unscoped' })
  const rootAgentId =
    options.rootAgentId !== undefined && agentMap.has(options.rootAgentId)
      ? options.rootAgentId
      : ([...agentMap.values()].find((agent) => agent.depth === 0)?.id ??
        agentMap.keys().next().value ??
        'agent:unscoped')

  const baseVisible = nodes.filter((node) => node.kind !== 'agent')
  const baseVisibleIds = new Set(baseVisible.map((node) => node.id))
  const syntheticNodeIds = new Set<string>()
  const syntheticNodes: AgentFlowNode[] = []
  const spawnNodeIdByAgent = new Map<string, string>()
  for (const agent of agentMap.values()) {
    if (agent.id === rootAgentId) continue
    const owned = baseVisible.filter((node) => node.agentId === agent.id)
    let spawn =
      owned.find((node) => node.kind === 'subagent') ?? owned.find((node) => node.kind === 'workflow-member')
    if (spawn === undefined) {
      const syntheticId = `spawn:${agent.id}`
      if (!baseVisibleIds.has(syntheticId)) {
        const parts = [agent.name, agent.label].filter(
          (value): value is string => value !== undefined && value.trim() !== '',
        )
        spawn = {
          id: syntheticId,
          agentId: agent.id,
          kind: 'subagent',
          role: 'subagent',
          status: agent.status ?? 'unknown',
          ...(parts.length === 0 ? {} : { label: parts.join(' · ') }),
        }
        syntheticNodes.push(spawn)
        syntheticNodeIds.add(spawn.id)
      } else {
        spawn = baseVisible.find((node) => node.id === syntheticId)
      }
    }
    if (spawn !== undefined) spawnNodeIdByAgent.set(agent.id, spawn.id)
  }
  const displayNodes = [...baseVisible, ...syntheticNodes]
  const displayById = new Map(displayNodes.map((node) => [node.id, node]))

  const parentPriority = new Map<string, number>()
  const parentEdgeIndex = new Map<string, number>()
  const parentByNode = new Map<string, string>()
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    const edge = edges[edgeIndex]
    if (edge === undefined || edge.from === edge.to) continue
    const target = displayById.get(edge.to)
    if (target === undefined) continue
    const priority = PRIMARY_PARENT_PRIORITY[target.kind]?.get(edge.kind)
    if (priority === undefined) continue
    const parent = displayById.get(edge.from)
    if (parent === undefined) continue
    const currentPriority = parentPriority.get(target.id)
    const currentEdge = parentEdgeIndex.get(target.id)
    if (
      currentPriority === undefined ||
      priority > currentPriority ||
      (priority === currentPriority && edgeIndex < (currentEdge ?? Number.POSITIVE_INFINITY))
    ) {
      parentByNode.set(target.id, parent.id)
      parentPriority.set(target.id, priority)
      parentEdgeIndex.set(target.id, edgeIndex)
    }
  }

  // A synthetic spawn for a discovered child agent attaches beneath its
  // parent agent's spawn/member node; otherwise it stays top-level.
  for (const synthetic of syntheticNodes) {
    const agent = agentMap.get(synthetic.agentId)
    const parentId = agent?.parentId
    if (
      parentId === undefined ||
      parentId === synthetic.agentId ||
      parentId === rootAgentId ||
      parentByNode.has(synthetic.id)
    )
      continue
    const parentSpawn = spawnNodeIdByAgent.get(parentId)
    if (parentSpawn !== undefined && parentSpawn !== synthetic.id) parentByNode.set(synthetic.id, parentSpawn)
  }

  // Timeline roots from a loaded child projection have only hidden agent
  // marker parents in their own projection; nest them under the child's
  // spawn/member node. Generic spawn/member nodes themselves stay where their
  // structured parent puts them (or at top level).
  for (const node of displayNodes) {
    if (parentByNode.has(node.id) || node.agentId === rootAgentId) continue
    if (node.kind === 'subagent' || node.kind === 'workflow-member') {
      const parentAgentId = agentMap.get(node.agentId)?.parentId
      if (parentAgentId !== undefined && parentAgentId !== rootAgentId && parentAgentId !== node.agentId) {
        const parentSpawn = spawnNodeIdByAgent.get(parentAgentId)
        if (parentSpawn !== undefined && parentSpawn !== node.id) parentByNode.set(node.id, parentSpawn)
      }
      continue
    }
    const spawnId = spawnNodeIdByAgent.get(node.agentId)
    if (spawnId !== undefined && spawnId !== node.id) parentByNode.set(node.id, spawnId)
  }

  // Drop self-parent and cyclic primary edges deterministically. Doing this in
  // display order leaves a valid forest with stable top-level roots.
  for (const node of displayNodes) {
    const parentId = parentByNode.get(node.id)
    if (parentId === undefined) continue
    if (parentId === node.id || !displayById.has(parentId)) {
      parentByNode.delete(node.id)
      continue
    }
    let cursor: string | undefined = parentId
    const visited = new Set<string>()
    while (cursor !== undefined) {
      if (cursor === node.id || visited.has(cursor)) {
        parentByNode.delete(node.id)
        break
      }
      visited.add(cursor)
      cursor = parentByNode.get(cursor)
    }
  }

  const indexById = new Map(displayNodes.map((node, index) => [node.id, index]))
  const childrenByParent = new Map<string, AgentFlowNode[]>()
  const roots: AgentFlowNode[] = []
  for (const node of displayNodes) {
    const parentId = parentByNode.get(node.id)
    if (parentId === undefined) {
      roots.push(node)
      continue
    }
    const children = childrenByParent.get(parentId) ?? []
    children.push(node)
    childrenByParent.set(parentId, children)
  }
  const compareNodes = (left: AgentFlowNode, right: AgentFlowNode): number => {
    const leftTime = flowNodeTime(left)
    const rightTime = flowNodeTime(right)
    if (leftTime !== undefined && rightTime === undefined) return -1
    if (leftTime === undefined && rightTime !== undefined) return 1
    if (leftTime !== undefined && rightTime !== undefined && leftTime !== rightTime)
      return leftTime - rightTime
    return (indexById.get(left.id) ?? 0) - (indexById.get(right.id) ?? 0)
  }
  roots.sort(compareNodes)
  for (const children of childrenByParent.values()) children.sort(compareNodes)

  const fullPlacements: FlowTreePlacement[] = []
  const visitFull = (node: AgentFlowNode, depth: number, parentId: string | undefined): void => {
    const children = childrenByParent.get(node.id) ?? []
    fullPlacements.push({
      node,
      depth,
      ...(parentId === undefined ? {} : { parentId }),
      hasChildren: children.length > 0,
      collapsed: false,
      synthetic: syntheticNodeIds.has(node.id),
    })
    for (const child of children) visitFull(child, depth + 1, node.id)
  }
  for (const root of roots) visitFull(root, 0, undefined)

  const placements: FlowTreePlacement[] = []
  const visibleNodeIds = new Set<string>()
  const visitVisible = (node: AgentFlowNode, depth: number, parentId: string | undefined): void => {
    const children = childrenByParent.get(node.id) ?? []
    const hasChildren = children.length > 0
    const collapsed = hasChildren && collapsedIds.has(node.id)
    placements.push({
      node,
      depth,
      ...(parentId === undefined ? {} : { parentId }),
      hasChildren,
      collapsed,
      synthetic: syntheticNodeIds.has(node.id),
    })
    visibleNodeIds.add(node.id)
    if (collapsed) return
    for (const child of children) visitVisible(child, depth + 1, node.id)
  }
  for (const root of roots) visitVisible(root, 0, undefined)

  return {
    placements,
    fullPlacements,
    visibleNodeIds,
    syntheticNodeIds,
    spawnNodeIdByAgent,
    displayNodes,
    rootAgentId,
  }
}

/** Backwards-compatible alias for callers using the layout module directly. */
export const layoutFlowDiagram = layoutFlowTree
