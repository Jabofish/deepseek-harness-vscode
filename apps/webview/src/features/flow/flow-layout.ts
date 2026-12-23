import type { AgentFlowEdge, AgentFlowNode, AgentFlowRole } from '@dsh-vscode/timeline'

/**
 * Deterministic fixed-cell diagram layout for the top-to-bottom Flow view.
 *
 * One layout unit is 0.1rem, so the CSS grid cells and the SVG viewBox share
 * the same numbers without measuring the DOM. Roles are columns across the
 * top (rendered as an unscaled sticky header bar); sequence/time moves
 * downward. Each visible node
 * receives one vertical row in a deterministic topological order so every
 * parent→child connector can leave the source bottom and enter the target top.
 *
 * `flow.css` uses the matching CSS variables/insets:
 * --dsh-flow-header-height, --dsh-flow-column-width, --dsh-flow-row-height,
 * --dsh-flow-node-top-inset, --dsh-flow-node-side-inset and
 * --dsh-flow-node-bottom-inset.
 */
export const FLOW_ROLE_ORDER: readonly AgentFlowRole[] = [
  'agent',
  'model',
  'tool',
  'subagent',
  'workflow',
  'team',
]

export const FLOW_COLUMN_WIDTH_UNITS = 130
export const FLOW_ROW_HEIGHT_UNITS = 140
export const FLOW_NODE_TOP_INSET_UNITS = 28
export const FLOW_NODE_SIDE_INSET_UNITS = 4
export const FLOW_NODE_BOTTOM_INSET_UNITS = 12
export const FLOW_GROUP_MARGIN_UNITS = 2
export const FLOW_GROUP_HEADER_HEIGHT_UNITS = 20
export const FLOW_GROUP_HEADER_INSET_UNITS = 6
export const FLOW_GROUP_HEADER_TOP_INSET_UNITS = 2
const FLOW_ROUTE_GAP_OFFSET_UNITS = 8
const FLOW_LAYOUT_UNIT_REM = 0.1
export const FLOW_ZOOM_MIN_PERCENT = 50
export const FLOW_ZOOM_MAX_PERCENT = 200
export const FLOW_ZOOM_STEP_PERCENT = 10
export const FLOW_ZOOM_DEFAULT_PERCENT = 100

/** Edge kinds whose target starts a grouped sub-invocation subtree. */
const FLOW_GROUP_EDGE_KINDS: ReadonlySet<AgentFlowEdge['kind']> = new Set([
  'agent-workflow',
  'workflow-member',
  'agent-subagent',
  'member-child',
])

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
  /** Stable id: the root node id, also used for collapse state. */
  readonly id: string
  readonly root: AgentFlowNode
  /** Visible nodes in this group, including the root. */
  readonly nodes: readonly AgentFlowNode[]
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly depth: number
  readonly collapsed: boolean
}

export interface FlowDiagramLayout {
  readonly roles: readonly AgentFlowRole[]
  readonly columns: number
  readonly rows: number
  /** Canvas width in layout units (see `layoutRem`). */
  readonly widthUnits: number
  /** Canvas height in layout units (see `layoutRem`). */
  readonly heightUnits: number
  readonly placements: readonly FlowDiagramPlacement[]
  readonly edges: readonly FlowDiagramEdgePath[]
  readonly groups: readonly FlowDiagramGroup[]
  readonly visibleNodeIds: ReadonlySet<string>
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
  collapsedGroupIds: ReadonlySet<string> = new Set(),
): FlowDiagramLayout {
  const ordered = orderFlowNodes(nodes)
  const rawGroups = buildGroups(nodes, edges, ordered)
  const hidden = hiddenForGroups(rawGroups, collapsedGroupIds)
  const visibleNodes = nodes.filter((node) => !hidden.has(node.id))
  const visibleNodeIds = new Set(visibleNodes.map((node) => node.id))
  const visibleEdges = edges.filter((edge) => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to))
  const roles = FLOW_ROLE_ORDER.filter((role) => visibleNodes.some((node) => node.role === role))
  const orderedVisible = topologicalOrder(visibleNodes, visibleEdges)
  const placements: FlowDiagramPlacement[] = orderedVisible.map((node, row) => ({
    node,
    column: Math.max(0, roles.indexOf(node.role)),
    row,
  }))
  const placementById = new Map(placements.map((placement) => [placement.node.id, placement]))
  const rowById = new Map(placements.map((placement) => [placement.node.id, placement.row]))
  const edgePaths: FlowDiagramEdgePath[] = []
  for (const edge of visibleEdges) {
    const from = placementById.get(edge.from)
    const to = placementById.get(edge.to)
    if (from === undefined || to === undefined || from.node.id === to.node.id) continue
    const path = orthogonalEdgePath(from, to)
    if (path !== undefined) edgePaths.push({ edge, path })
  }
  const groups = buildGroupLayouts(
    rawGroups,
    placements,
    placementById,
    visibleNodeIds,
    rowById,
    collapsedGroupIds,
  )
  const columns = roles.length
  const rows = placements.length
  return {
    roles,
    columns,
    rows,
    widthUnits: columns * FLOW_COLUMN_WIDTH_UNITS,
    heightUnits: rows * FLOW_ROW_HEIGHT_UNITS,
    placements,
    edges: edgePaths,
    groups,
    visibleNodeIds,
  }
}

export function hiddenFlowNodeIds(
  nodes: readonly AgentFlowNode[],
  edges: readonly AgentFlowEdge[],
  collapsedGroupIds: ReadonlySet<string>,
): ReadonlySet<string> {
  return hiddenForGroups(buildGroups(nodes, edges, orderFlowNodes(nodes)), collapsedGroupIds)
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
): readonly RawGroup[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const outgoing = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.from === edge.to || !nodeById.has(edge.from) || !nodeById.has(edge.to)) continue
    const targets = outgoing.get(edge.from) ?? []
    if (!targets.includes(edge.to)) targets.push(edge.to)
    outgoing.set(edge.from, targets)
  }
  const rootIds = new Set<string>()
  for (const edge of edges) {
    if (
      FLOW_GROUP_EDGE_KINDS.has(edge.kind) &&
      edge.from !== edge.to &&
      nodeById.has(edge.from) &&
      nodeById.has(edge.to)
    )
      rootIds.add(edge.to)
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
    groups.push({
      id: root.id,
      root,
      descendants,
      allIds: new Set([root.id, ...descendants]),
    })
  }
  return groups
}

function hiddenForGroups(
  groups: readonly RawGroup[],
  collapsedGroupIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const hidden = new Set<string>()
  for (const group of groups) {
    if (!collapsedGroupIds.has(group.id)) continue
    for (const id of group.descendants) hidden.add(id)
  }
  return hidden
}

function groupDepth(group: RawGroup, groups: readonly RawGroup[], seen: Set<string>): number {
  if (seen.has(group.id)) return 0
  seen.add(group.id)
  let parent: RawGroup | undefined
  for (const candidate of groups) {
    if (candidate.id === group.id || !candidate.allIds.has(group.id)) continue
    if (parent === undefined || candidate.allIds.size < parent.allIds.size) parent = candidate
  }
  return parent === undefined ? 0 : 1 + groupDepth(parent, groups, seen)
}

function buildGroupLayouts(
  groups: readonly RawGroup[],
  placements: readonly FlowDiagramPlacement[],
  placementById: ReadonlyMap<string, FlowDiagramPlacement>,
  visibleNodeIds: ReadonlySet<string>,
  rowById: ReadonlyMap<string, number>,
  collapsedGroupIds: ReadonlySet<string>,
): readonly FlowDiagramGroup[] {
  const layouts: FlowDiagramGroup[] = []
  for (const group of groups) {
    if (!visibleNodeIds.has(group.id) || !placementById.has(group.id)) continue
    const members = placements.filter((placement) => group.allIds.has(placement.node.id))
    if (members.length === 0) continue
    const first = members[0]
    if (first === undefined) continue
    let minColumn = first.column
    let maxColumn = first.column
    let minRow = first.row
    let maxRow = first.row
    for (const placement of members) {
      minColumn = Math.min(minColumn, placement.column)
      maxColumn = Math.max(maxColumn, placement.column)
      minRow = Math.min(minRow, placement.row)
      maxRow = Math.max(maxRow, placement.row)
    }
    const x = minColumn * FLOW_COLUMN_WIDTH_UNITS + FLOW_GROUP_MARGIN_UNITS
    const y = minRow * FLOW_ROW_HEIGHT_UNITS + FLOW_GROUP_MARGIN_UNITS
    layouts.push({
      id: group.id,
      root: group.root,
      nodes: members.map((placement) => placement.node),
      x,
      y,
      width: (maxColumn - minColumn + 1) * FLOW_COLUMN_WIDTH_UNITS - 2 * FLOW_GROUP_MARGIN_UNITS,
      height: (maxRow - minRow + 1) * FLOW_ROW_HEIGHT_UNITS - 2 * FLOW_GROUP_MARGIN_UNITS,
      depth: groupDepth(group, groups, new Set()),
      collapsed: collapsedGroupIds.has(group.id),
    })
  }
  return layouts.sort(
    (left, right) =>
      left.depth - right.depth ||
      (rowById.get(left.id) ?? 0) - (rowById.get(right.id) ?? 0) ||
      left.id.localeCompare(right.id),
  )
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
  // A malformed cyclic graph still yields a deterministic layout; the cycle
  // nodes follow the regular sequence order and their back edges route upward.
  if (done.size < ordered.length) {
    for (const node of ordered) if (!done.has(node.id)) result.push(node)
  }
  return result
}

function cardRect(placement: FlowDiagramPlacement): CellRect {
  const left = placement.column * FLOW_COLUMN_WIDTH_UNITS + FLOW_NODE_SIDE_INSET_UNITS
  const right = (placement.column + 1) * FLOW_COLUMN_WIDTH_UNITS - FLOW_NODE_SIDE_INSET_UNITS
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
