import type { AgentFlowAgent, AgentFlowEdge, AgentFlowEdgeKind, AgentFlowNode } from '@dsh-vscode/timeline'

/**
 * Deterministic fixed-cell swimlane layout for the Flow view.
 *
 * One layout unit is 0.1rem, so the CSS grid cells and the SVG viewBox share
 * the same numbers without measuring the DOM. Columns are agent instances
 * ordered depth-first by lineage; sequence/time moves downward. Each visible
 * node receives one vertical row in a deterministic topological order so
 * invocation connectors can leave the source bottom and enter the target top.
 * Child lanes are collapsible: collapsing one hides its own nodes and every
 * descendant lane's nodes, removes those columns, and compacts rows.
 */
export const FLOW_LANE_WIDTH_UNITS = 180
export const FLOW_ROW_HEIGHT_UNITS = 140
export const FLOW_NODE_TOP_INSET_UNITS = 28
export const FLOW_NODE_SIDE_INSET_UNITS = 4
export const FLOW_NODE_BOTTOM_INSET_UNITS = 12
export const FLOW_GROUP_MARGIN_UNITS = 2
export const FLOW_GROUP_HEADER_HEIGHT_UNITS = 20
export const FLOW_GROUP_HEADER_INSET_UNITS = 6
export const FLOW_GROUP_HEADER_TOP_INSET_UNITS = 2
export const FLOW_MAX_AGENT_LANES = 24
export const FLOW_MAX_AGENT_DEPTH = 4
const FLOW_ROUTE_GAP_OFFSET_UNITS = 8
const FLOW_LINEAGE_TOP_ANCHOR_UNITS = 2
const FLOW_LINEAGE_TURN_UNITS = 10
const FLOW_LINEAGE_ENTRY_TOP_UNITS = FLOW_NODE_TOP_INSET_UNITS
const FLOW_LAYOUT_UNIT_REM = 0.1
export const FLOW_ZOOM_MIN_PERCENT = 50
export const FLOW_ZOOM_MAX_PERCENT = 200
export const FLOW_ZOOM_STEP_PERCENT = 10
export const FLOW_ZOOM_DEFAULT_PERCENT = 100

const FLOW_MARKER_NODE_KINDS: ReadonlySet<AgentFlowNode['kind']> = new Set(['agent', 'subagent'])
const FLOW_INVOCATION_EDGE_KINDS: ReadonlySet<AgentFlowEdge['kind']> = new Set([
  'model-tool',
  'turn-tool',
  'tool-subcall',
  'task-owner',
  'message-target',
])
const FLOW_LINEAGE_EDGE_PRIORITY: ReadonlyMap<AgentFlowEdge['kind'], number> = new Map([
  ['member-child', 4],
  ['workflow-member', 3],
  ['agent-subagent', 2],
  ['parent-session', 1],
])
const FLOW_TOOL_EDGE_PRIORITY: ReadonlyMap<AgentFlowEdge['kind'], number> = new Map([
  ['tool-subcall', 3],
  ['model-tool', 2],
  ['turn-tool', 1],
])
const FLOW_GROUP_EDGE_KINDS: ReadonlySet<AgentFlowEdge['kind']> = new Set([
  'agent-workflow',
  'workflow-member',
  'agent-subagent',
  'member-child',
])
const FLOW_GROUP_SOURCE_EDGE_KINDS: ReadonlySet<AgentFlowEdge['kind']> = new Set(['tool-subcall'])

export interface FlowDiagramPlacement {
  readonly node: AgentFlowNode
  readonly column: number
  readonly row: number
}

export interface FlowDiagramEdgePath {
  readonly edge: AgentFlowEdge
  readonly path: string
}

export interface FlowDiagramGroup {
  readonly id: string
  readonly root: AgentFlowNode
  readonly nodes: readonly AgentFlowNode[]
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly depth: number
  readonly collapsed: boolean
}

export interface FlowDiagramLane {
  readonly agent: AgentFlowAgent
  readonly column: number
  readonly depth: number
  readonly root: boolean
  readonly collapsed: boolean
  readonly representativeNodeId?: string
}

export interface FlowDiagramLineagePath {
  readonly id: string
  readonly parentId: string
  readonly childId: string
  readonly kind: AgentFlowEdgeKind
  readonly path: string
}

export interface FlowDiagramLayout {
  readonly lanes: readonly FlowDiagramLane[]
  readonly columns: number
  readonly rows: number
  /** Canvas width in layout units (see `layoutRem`). */
  readonly widthUnits: number
  /** Canvas height in layout units (see `layoutRem`). */
  readonly heightUnits: number
  readonly placements: readonly FlowDiagramPlacement[]
  readonly edges: readonly FlowDiagramEdgePath[]
  readonly lineageEdges: readonly FlowDiagramLineagePath[]
  readonly groups: readonly FlowDiagramGroup[]
  readonly visibleNodeIds: ReadonlySet<string>
  readonly representativeNodeIds: ReadonlySet<string>
  readonly lanesTruncated: boolean
}

export interface FlowLayoutOptions {
  readonly agents?: readonly AgentFlowAgent[]
  readonly rootAgentId?: string
  readonly collapsedGroups?: ReadonlySet<string>
  readonly collapsedLanes?: ReadonlySet<string>
}

interface CellRect {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly cx: number
  readonly cy: number
}

export function layoutRem(units: number): string {
  return `${Number((units * FLOW_LAYOUT_UNIT_REM).toFixed(3))}rem`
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
    if (left.time !== undefined) return -1
    if (right.time !== undefined) return 1
    return left.index - right.index
  })
  return indexed.map((entry) => entry.node)
}

export function layoutFlowDiagram(
  nodes: readonly AgentFlowNode[],
  edges: readonly AgentFlowEdge[],
  options: FlowLayoutOptions = {},
): FlowDiagramLayout {
  const collapsedGroups = options.collapsedGroups ?? new Set()
  const collapsedLanes = options.collapsedLanes ?? new Set()
  const laneOrder = orderLanes(nodes, options.agents ?? deriveAgents(nodes), options.rootAgentId)
  const visibleLanes = laneOrder.ordered.filter((lane) => {
    let parentId = lane.agent.parentId
    const visited = new Set<string>([lane.agent.id])
    while (parentId !== undefined && !visited.has(parentId)) {
      if (parentId === laneOrder.rootAgentId) return true
      if (collapsedLanes.has(parentId)) return false
      visited.add(parentId)
      parentId = laneOrder.parentById.get(parentId)
    }
    return lane.agent.id === laneOrder.rootAgentId || parentId === undefined
  })
  const visibleLaneIds = new Set(visibleLanes.map((lane) => lane.agent.id))
  const hiddenAgentIds = new Set<string>()
  for (const lane of laneOrder.ordered) {
    if (lane.agent.id === laneOrder.rootAgentId) continue
    if (collapsedLanes.has(lane.agent.id)) hiddenAgentIds.add(lane.agent.id)
    if (!visibleLaneIds.has(lane.agent.id)) hiddenAgentIds.add(lane.agent.id)
    let parentId = laneOrder.parentById.get(lane.agent.id)
    const visited = new Set<string>([lane.agent.id])
    while (parentId !== undefined && !visited.has(parentId)) {
      if (collapsedLanes.has(parentId)) {
        hiddenAgentIds.add(lane.agent.id)
        break
      }
      visited.add(parentId)
      parentId = laneOrder.parentById.get(parentId)
    }
  }
  const columnByAgent = new Map(visibleLanes.map((lane, index) => [lane.agent.id, index]))
  const nodeOwner = new Map(nodes.map((node) => [node.id, node.agentId]))
  const displayableNodes = nodes.filter(
    (node) =>
      !FLOW_MARKER_NODE_KINDS.has(node.kind) &&
      columnByAgent.has(node.agentId) &&
      !hiddenAgentIds.has(node.agentId),
  )
  const displayableIds = new Set(displayableNodes.map((node) => node.id))

  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const rawGroups = buildGroups(nodes, edges, orderFlowNodes(nodes), nodeById)
  const candidateGroups = rawGroups.flatMap((group) => {
    const rootNode = nodeById.get(group.id)
    if (rootNode === undefined || !displayableIds.has(rootNode.id)) return []
    const visibleMembers = [...group.allIds]
      .map((id) => nodeById.get(id))
      .filter((node): node is AgentFlowNode => node !== undefined && displayableIds.has(node.id))
    if (visibleMembers.length < 2) return []
    const memberLanes = new Set(visibleMembers.map((node) => node.agentId))
    if (memberLanes.size !== 1) return []
    return [{ group, root: rootNode, memberIds: new Set(visibleMembers.map((node) => node.id)) }]
  })
  const hiddenGroupNodeIds = new Set<string>()
  for (const candidate of candidateGroups) {
    if (!collapsedGroups.has(candidate.group.id)) continue
    for (const id of candidate.group.descendants) hiddenGroupNodeIds.add(id)
  }
  const visibleNodes = displayableNodes.filter((node) => !hiddenGroupNodeIds.has(node.id))
  const visibleNodeIds = new Set(visibleNodes.map((node) => node.id))
  const orderedVisible = topologicalOrder(visibleNodes, edges)
  const placements: FlowDiagramPlacement[] = orderedVisible.map((node, row) => ({
    node,
    column: columnByAgent.get(node.agentId) ?? 0,
    row,
  }))
  const placementById = new Map(placements.map((placement) => [placement.node.id, placement]))
  const toolChoices = new Map<string, AgentFlowEdge>()
  for (const edge of edges) {
    if (
      !visibleNodeIds.has(edge.from) ||
      !visibleNodeIds.has(edge.to) ||
      !FLOW_INVOCATION_EDGE_KINDS.has(edge.kind)
    )
      continue
    const priority = FLOW_TOOL_EDGE_PRIORITY.get(edge.kind)
    if (priority === undefined) continue
    const current = toolChoices.get(edge.to)
    const currentPriority = current === undefined ? -1 : (FLOW_TOOL_EDGE_PRIORITY.get(current.kind) ?? -1)
    if (priority > currentPriority) toolChoices.set(edge.to, edge)
  }
  const edgePaths: FlowDiagramEdgePath[] = []
  for (const edge of edges) {
    if (!visibleNodeIds.has(edge.from) || !visibleNodeIds.has(edge.to)) continue
    if (!FLOW_INVOCATION_EDGE_KINDS.has(edge.kind)) continue
    if (FLOW_TOOL_EDGE_PRIORITY.has(edge.kind) && toolChoices.get(edge.to) !== edge) continue
    const from = placementById.get(edge.from)
    const to = placementById.get(edge.to)
    if (from === undefined || to === undefined || from.node.id === to.node.id) continue
    const path = orthogonalEdgePath(from, to)
    if (path !== undefined) edgePaths.push({ edge, path })
  }

  const lineageEdges = buildLineageEdges(visibleLanes, placements, edges, nodeOwner)
  const groupLayouts = buildGroupLayouts(
    candidateGroups,
    placements,
    placementById,
    visibleNodeIds,
    columnByAgent,
    collapsedGroups,
  )
  const lanes: FlowDiagramLane[] = visibleLanes.map((lane) => {
    const representative = representativeNodeFor(lane.agent.id, nodes)
    return {
      agent: lane.agent,
      column: columnByAgent.get(lane.agent.id) ?? 0,
      depth: lane.depth,
      root: lane.agent.id === laneOrder.rootAgentId,
      collapsed: lane.agent.id !== laneOrder.rootAgentId && collapsedLanes.has(lane.agent.id),
      ...(representative === undefined ? {} : { representativeNodeId: representative }),
    }
  })
  const representativeNodeIds = new Set(
    lanes.flatMap((lane) => (lane.representativeNodeId === undefined ? [] : [lane.representativeNodeId])),
  )
  const rows = placements.length
  return {
    lanes,
    columns: lanes.length,
    rows,
    widthUnits: lanes.length * FLOW_LANE_WIDTH_UNITS,
    heightUnits: rows * FLOW_ROW_HEIGHT_UNITS,
    placements,
    edges: edgePaths,
    lineageEdges,
    groups: groupLayouts,
    visibleNodeIds,
    representativeNodeIds,
    lanesTruncated: laneOrder.lanesTruncated,
  }
}

function deriveAgents(nodes: readonly AgentFlowNode[]): readonly AgentFlowAgent[] {
  const seen = new Set<string>()
  const agents: AgentFlowAgent[] = []
  for (const node of nodes) {
    if (seen.has(node.agentId)) continue
    seen.add(node.agentId)
    agents.push({ id: node.agentId })
  }
  return agents
}

interface OrderedLane {
  readonly agent: AgentFlowAgent
  readonly depth: number
}

function orderLanes(
  nodes: readonly AgentFlowNode[],
  agents: readonly AgentFlowAgent[],
  requestedRootId: string | undefined,
): {
  readonly ordered: readonly OrderedLane[]
  readonly rootAgentId: string
  readonly parentById: ReadonlyMap<string, string>
  readonly lanesTruncated: boolean
} {
  const agentById = new Map<string, AgentFlowAgent>()
  for (const agent of agents) if (agent.id !== '' && !agentById.has(agent.id)) agentById.set(agent.id, agent)
  for (const node of nodes)
    if (!agentById.has(node.agentId)) agentById.set(node.agentId, { id: node.agentId })
  if (agentById.size === 0) agentById.set('agent:unscoped', { id: 'agent:unscoped' })
  const inputOrder = [...agentById.keys()]
  const orderIndex = new Map(inputOrder.map((id, index) => [id, index]))
  const roots = new Set<string>()
  const children = new Map<string, AgentFlowAgent[]>()
  const parentById = new Map<string, string>()
  for (const agent of agentById.values()) {
    const parentId =
      agent.parentId !== undefined && agent.parentId !== agent.id && agentById.has(agent.parentId)
        ? agent.parentId
        : undefined
    if (parentId === undefined) roots.add(agent.id)
    else {
      parentById.set(agent.id, parentId)
      const list = children.get(parentId) ?? []
      list.push(agent)
      children.set(parentId, list)
    }
  }
  for (const list of children.values())
    list.sort((left, right) => (orderIndex.get(left.id) ?? 0) - (orderIndex.get(right.id) ?? 0))
  const rootCandidates = [...roots].sort(
    (left, right) => (orderIndex.get(left) ?? 0) - (orderIndex.get(right) ?? 0),
  )
  const rootAgentId =
    requestedRootId !== undefined && agentById.has(requestedRootId)
      ? requestedRootId
      : (rootCandidates[0] ?? inputOrder[0] ?? 'agent:unscoped')
  const ordered: OrderedLane[] = []
  const visited = new Set<string>()
  let lanesTruncated = false
  const visit = (id: string, depth: number): void => {
    if (visited.has(id)) return
    if (ordered.length >= FLOW_MAX_AGENT_LANES) {
      lanesTruncated = true
      return
    }
    const agent = agentById.get(id)
    if (agent === undefined) return
    visited.add(id)
    ordered.push({ agent, depth })
    for (const child of children.get(id) ?? []) visit(child.id, depth + 1)
  }
  visit(rootAgentId, 0)
  for (const id of rootCandidates) visit(id, 0)
  for (const id of inputOrder) {
    if (visited.has(id)) continue
    visit(id, 0)
  }
  if (ordered.length >= FLOW_MAX_AGENT_LANES && visited.size < agentById.size) lanesTruncated = true
  return { ordered, rootAgentId, parentById, lanesTruncated }
}

function representativeNodeFor(agentId: string, nodes: readonly AgentFlowNode[]): string | undefined {
  const owned = nodes.filter((node) => node.agentId === agentId)
  return (
    owned.find(
      (node) =>
        node.id === agentId &&
        (node.kind === 'agent' || node.kind === 'subagent' || node.kind === 'workflow-member'),
    )?.id ??
    owned.find((node) => node.kind === 'agent' || node.kind === 'subagent' || node.kind === 'workflow-member')
      ?.id
  )
}

interface RawGroup {
  readonly id: string
  readonly root: AgentFlowNode
  readonly descendants: ReadonlySet<string>
  readonly allIds: ReadonlySet<string>
}

function buildGroups(
  nodes: readonly AgentFlowNode[],
  edges: readonly AgentFlowEdge[],
  ordered: readonly AgentFlowNode[],
  nodeById: ReadonlyMap<string, AgentFlowNode>,
): readonly RawGroup[] {
  const outgoing = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.from === edge.to || !nodeById.has(edge.from) || !nodeById.has(edge.to)) continue
    const targets = outgoing.get(edge.from) ?? []
    if (!targets.includes(edge.to)) targets.push(edge.to)
    outgoing.set(edge.from, targets)
  }
  const rootIds = new Set<string>()
  for (const edge of edges) {
    if (edge.from === edge.to || !nodeById.has(edge.from) || !nodeById.has(edge.to)) continue
    if (FLOW_GROUP_SOURCE_EDGE_KINDS.has(edge.kind)) rootIds.add(edge.from)
    else if (FLOW_GROUP_EDGE_KINDS.has(edge.kind)) rootIds.add(edge.to)
  }
  const groups: RawGroup[] = []
  for (const root of ordered) {
    if (!rootIds.has(root.id)) continue
    const descendants = new Set<string>()
    const stack = [...(outgoing.get(root.id) ?? [])]
    while (stack.length > 0) {
      const id = stack.pop()
      if (id === undefined || id === root.id || descendants.has(id)) continue
      descendants.add(id)
      for (const next of outgoing.get(id) ?? []) {
        if (next !== root.id && !descendants.has(next)) stack.push(next)
      }
    }
    if (descendants.size === 0) continue
    groups.push({ id: root.id, root, descendants, allIds: new Set([root.id, ...descendants]) })
  }
  return groups
}

function buildGroupLayouts(
  candidates: readonly {
    readonly group: RawGroup
    readonly root: AgentFlowNode
    readonly memberIds: ReadonlySet<string>
  }[],
  placements: readonly FlowDiagramPlacement[],
  placementById: ReadonlyMap<string, FlowDiagramPlacement>,
  visibleNodeIds: ReadonlySet<string>,
  columnByAgent: ReadonlyMap<string, number>,
  collapsedGroups: ReadonlySet<string>,
): readonly FlowDiagramGroup[] {
  const layouts: FlowDiagramGroup[] = []
  for (const candidate of candidates) {
    if (!visibleNodeIds.has(candidate.group.id) || !placementById.has(candidate.group.id)) continue
    const members = placements.filter((placement) => candidate.memberIds.has(placement.node.id))
    if (members.length === 0) continue
    const first = members[0]
    if (first === undefined) continue
    let minRow = first.row
    let maxRow = first.row
    const laneIds = new Set<string>()
    for (const placement of members) {
      minRow = Math.min(minRow, placement.row)
      maxRow = Math.max(maxRow, placement.row)
      laneIds.add(placement.node.agentId)
    }
    if (laneIds.size !== 1) continue
    const column = columnByAgent.get(first.node.agentId) ?? first.column
    const x = column * FLOW_LANE_WIDTH_UNITS + FLOW_GROUP_MARGIN_UNITS
    const y = minRow * FLOW_ROW_HEIGHT_UNITS + FLOW_GROUP_MARGIN_UNITS
    layouts.push({
      id: candidate.group.id,
      root: candidate.root,
      nodes: members.map((placement) => placement.node),
      x,
      y,
      width: FLOW_LANE_WIDTH_UNITS - 2 * FLOW_GROUP_MARGIN_UNITS,
      height: (maxRow - minRow + 1) * FLOW_ROW_HEIGHT_UNITS - 2 * FLOW_GROUP_MARGIN_UNITS,
      depth: 0,
      collapsed: collapsedGroups.has(candidate.group.id),
    })
  }
  return layouts.sort(
    (left, right) =>
      Math.min(...left.nodes.map((node) => node.updatedAt ?? node.startedAt ?? 0)) -
        Math.min(...right.nodes.map((node) => node.updatedAt ?? node.startedAt ?? 0)) ||
      left.id.localeCompare(right.id),
  )
}

function buildLineageEdges(
  visibleLanes: readonly OrderedLane[],
  placements: readonly FlowDiagramPlacement[],
  edges: readonly AgentFlowEdge[],
  nodeOwner: ReadonlyMap<string, string>,
): readonly FlowDiagramLineagePath[] {
  const laneById = new Map(visibleLanes.map((lane, index) => [lane.agent.id, { lane, column: index }]))
  const bestKind = new Map<string, { readonly kind: AgentFlowEdgeKind; readonly priority: number }>()
  for (const edge of edges) {
    const priority = FLOW_LINEAGE_EDGE_PRIORITY.get(edge.kind)
    if (priority === undefined) continue
    const fromAgent = nodeOwner.get(edge.from)
    const toAgent = nodeOwner.get(edge.to)
    if (fromAgent === undefined || toAgent === undefined || fromAgent === toAgent) continue
    const key = `${fromAgent}\u0000${toAgent}`
    const current = bestKind.get(key)
    if (current === undefined || priority > current.priority) bestKind.set(key, { kind: edge.kind, priority })
  }
  const result: FlowDiagramLineagePath[] = []
  for (const { lane, column } of laneById.values()) {
    const parentId = lane.agent.parentId
    if (parentId === undefined || parentId === lane.agent.id) continue
    const parent = laneById.get(parentId)
    if (parent === undefined) continue
    const kind = bestKind.get(`${parentId}\u0000${lane.agent.id}`)?.kind ?? 'agent-subagent'
    const entryRows = placements
      .filter((placement) => placement.node.agentId === lane.agent.id)
      .map((placement) => placement.row)
    const targetY =
      entryRows.length === 0
        ? FLOW_LINEAGE_ENTRY_TOP_UNITS
        : Math.min(...entryRows) * FLOW_ROW_HEIGHT_UNITS + FLOW_NODE_TOP_INSET_UNITS
    const x1 = parent.column * FLOW_LANE_WIDTH_UNITS + FLOW_LANE_WIDTH_UNITS / 2
    const x2 = column * FLOW_LANE_WIDTH_UNITS + FLOW_LANE_WIDTH_UNITS / 2
    const path =
      x1 === x2
        ? `M ${coordinate(x1)} ${coordinate(FLOW_LINEAGE_TOP_ANCHOR_UNITS)} V ${coordinate(targetY)}`
        : `M ${coordinate(x1)} ${coordinate(FLOW_LINEAGE_TOP_ANCHOR_UNITS)} V ${coordinate(FLOW_LINEAGE_TURN_UNITS)} H ${coordinate(x2)} V ${coordinate(targetY)}`
    result.push({ id: `lineage:${parentId}->${lane.agent.id}`, parentId, childId: lane.agent.id, kind, path })
  }
  return result
}

function topologicalOrder(
  nodes: readonly AgentFlowNode[],
  edges: readonly AgentFlowEdge[],
): readonly AgentFlowNode[] {
  const ordered = orderFlowNodes(nodes)
  const nodeById = new Map(ordered.map((node) => [node.id, node]))
  const priority = new Map(ordered.map((node, index) => [node.id, index]))
  const adjacency = new Map<string, string[]>()
  const indegree = new Map(ordered.map((node) => [node.id, 0]))
  for (const edge of edges) {
    if (edge.from === edge.to || !nodeById.has(edge.from) || !nodeById.has(edge.to)) continue
    const targets = adjacency.get(edge.from) ?? []
    targets.push(edge.to)
    adjacency.set(edge.from, targets)
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1)
  }
  const ready = ordered.filter((node) => (indegree.get(node.id) ?? 0) === 0)
  const sortReady = (): void => {
    ready.sort((left, right) => (priority.get(left.id) ?? 0) - (priority.get(right.id) ?? 0))
  }
  sortReady()
  const result: AgentFlowNode[] = []
  const done = new Set<string>()
  while (ready.length > 0) {
    const node = ready.shift()
    if (node === undefined) break
    done.add(node.id)
    result.push(node)
    for (const nextId of adjacency.get(node.id) ?? []) {
      const next = indegree.get(nextId)
      if (next === undefined) continue
      const remaining = next - 1
      indegree.set(nextId, remaining)
      if (remaining === 0) {
        const target = nodeById.get(nextId)
        if (target !== undefined) ready.push(target)
      }
    }
    sortReady()
  }
  if (done.size < ordered.length) {
    for (const node of ordered) if (!done.has(node.id)) result.push(node)
  }
  return result
}

function cardRect(placement: FlowDiagramPlacement): CellRect {
  const left = placement.column * FLOW_LANE_WIDTH_UNITS + FLOW_NODE_SIDE_INSET_UNITS
  const right = (placement.column + 1) * FLOW_LANE_WIDTH_UNITS - FLOW_NODE_SIDE_INSET_UNITS
  const top = placement.row * FLOW_ROW_HEIGHT_UNITS + FLOW_NODE_TOP_INSET_UNITS
  const bottom = (placement.row + 1) * FLOW_ROW_HEIGHT_UNITS - FLOW_NODE_BOTTOM_INSET_UNITS
  return { left, right, top, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 }
}

function coordinate(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function orthogonalEdgePath(from: FlowDiagramPlacement, to: FlowDiagramPlacement): string | undefined {
  const source = cardRect(from)
  const target = cardRect(to)
  if (to.row > from.row) {
    const x1 = source.cx
    const y1 = source.bottom
    const x2 = target.cx
    const y2 = target.top
    if (from.column === to.column) return `M ${coordinate(x1)} ${coordinate(y1)} V ${coordinate(y2)}`
    const turnY = (from.row + 1) * FLOW_ROW_HEIGHT_UNITS + FLOW_ROUTE_GAP_OFFSET_UNITS
    return `M ${coordinate(x1)} ${coordinate(y1)} V ${coordinate(turnY)} H ${coordinate(x2)} V ${coordinate(y2)}`
  }
  if (to.row < from.row) {
    const x1 = source.cx
    const y1 = source.top
    const x2 = target.cx
    const y2 = target.bottom
    if (from.column === to.column) return `M ${coordinate(x1)} ${coordinate(y1)} V ${coordinate(y2)}`
    const turnY = from.row * FLOW_ROW_HEIGHT_UNITS + FLOW_ROUTE_GAP_OFFSET_UNITS
    return `M ${coordinate(x1)} ${coordinate(y1)} V ${coordinate(turnY)} H ${coordinate(x2)} V ${coordinate(y2)}`
  }
  return undefined
}
