import type { AgentFlowEdge, AgentFlowNode, AgentFlowRole } from '@dsh-vscode/timeline'

/**
 * Deterministic fixed-cell diagram layout.
 *
 * One unit is 0.1rem so CSS grid cells and SVG viewBox coordinates share the
 * same numbers without reading layout from the DOM. `flow.css` uses the
 * matching node inset (`--dsh-flow-node-inset: 0.4rem`). Role lanes are rows;
 * each lane's ordered nodes occupy consecutive columns, so sequence/time moves
 * left-to-right and roles stack vertically.
 */
export const FLOW_LABEL_WIDTH_UNITS = 60
export const FLOW_AXIS_HEIGHT_UNITS = 24
export const FLOW_COLUMN_WIDTH_UNITS = 130
export const FLOW_ROW_HEIGHT_UNITS = 100
export const FLOW_NODE_INSET_UNITS = 4
const FLOW_LAYOUT_UNIT_REM = 0.1

export interface FlowLane {
  readonly role: AgentFlowRole
  readonly nodes: readonly AgentFlowNode[]
}

export interface FlowDiagramPlacement {
  readonly node: AgentFlowNode
  readonly column: number
  readonly row: number
}

export interface FlowDiagramEdgePath {
  readonly edge: AgentFlowEdge
  readonly path: string
}

export interface FlowDiagramLayout {
  readonly columns: number
  readonly rows: number
  /** Canvas width in layout units (see `layoutRem`). */
  readonly widthUnits: number
  /** Canvas height in layout units (see `layoutRem`). */
  readonly heightUnits: number
  readonly placements: readonly FlowDiagramPlacement[]
  readonly edges: readonly FlowDiagramEdgePath[]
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
  return `${units * FLOW_LAYOUT_UNIT_REM}rem`
}

export function layoutFlowDiagram(
  lanes: readonly FlowLane[],
  edges: readonly AgentFlowEdge[],
): FlowDiagramLayout {
  const rows = lanes.length
  const columns = Math.max(1, ...lanes.map((lane) => lane.nodes.length))
  const placements: FlowDiagramPlacement[] = []
  for (const [row, lane] of lanes.entries()) {
    for (const [column, node] of lane.nodes.entries()) placements.push({ node, column, row })
  }
  const placementById = new Map(placements.map((placement) => [placement.node.id, placement]))
  const edgePaths: FlowDiagramEdgePath[] = []
  for (const edge of edges) {
    const from = placementById.get(edge.from)
    const to = placementById.get(edge.to)
    if (from === undefined || to === undefined || from.node.id === to.node.id) continue
    const path = orthogonalEdgePath(from, to)
    if (path !== undefined) edgePaths.push({ edge, path })
  }
  return {
    columns,
    rows,
    widthUnits: FLOW_LABEL_WIDTH_UNITS + columns * FLOW_COLUMN_WIDTH_UNITS,
    heightUnits: FLOW_AXIS_HEIGHT_UNITS + rows * FLOW_ROW_HEIGHT_UNITS,
    placements,
    edges: edgePaths,
  }
}

function cellRect(placement: FlowDiagramPlacement): CellRect {
  const left = FLOW_LABEL_WIDTH_UNITS + placement.column * FLOW_COLUMN_WIDTH_UNITS
  const top = FLOW_AXIS_HEIGHT_UNITS + placement.row * FLOW_ROW_HEIGHT_UNITS
  const right = left + FLOW_COLUMN_WIDTH_UNITS
  const bottom = top + FLOW_ROW_HEIGHT_UNITS
  return { left, right, top, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 }
}

function cardRect(placement: FlowDiagramPlacement): CellRect {
  const cell = cellRect(placement)
  const inset = FLOW_NODE_INSET_UNITS
  return {
    left: cell.left + inset,
    right: cell.right - inset,
    top: cell.top + inset,
    bottom: cell.bottom - inset,
    cx: cell.cx,
    cy: cell.cy,
  }
}

function coordinate(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function orthogonalEdgePath(from: FlowDiagramPlacement, to: FlowDiagramPlacement): string | undefined {
  const source = cardRect(from)
  const target = cardRect(to)
  if (from.column < to.column) {
    const x1 = source.right
    const y1 = source.cy
    const x2 = target.left
    const y2 = target.cy
    if (from.row === to.row) return `M ${coordinate(x1)} ${coordinate(y1)} H ${coordinate(x2)}`
    const turnX = FLOW_LABEL_WIDTH_UNITS + (from.column + 1) * FLOW_COLUMN_WIDTH_UNITS
    return `M ${coordinate(x1)} ${coordinate(y1)} H ${coordinate(turnX)} V ${coordinate(y2)} H ${coordinate(x2)}`
  }
  if (from.column > to.column) {
    const x1 = source.left
    const y1 = source.cy
    const x2 = target.right
    const y2 = target.cy
    if (from.row === to.row) return `M ${coordinate(x1)} ${coordinate(y1)} H ${coordinate(x2)}`
    const turnX = FLOW_LABEL_WIDTH_UNITS + from.column * FLOW_COLUMN_WIDTH_UNITS
    return `M ${coordinate(x1)} ${coordinate(y1)} H ${coordinate(turnX)} V ${coordinate(y2)} H ${coordinate(x2)}`
  }
  const x = source.cx
  if (from.row < to.row) return `M ${coordinate(x)} ${coordinate(source.bottom)} V ${coordinate(target.top)}`
  if (from.row > to.row) return `M ${coordinate(x)} ${coordinate(source.top)} V ${coordinate(target.bottom)}`
  return undefined
}
