import type { AgentFlowAgent, AgentFlowEdge, AgentFlowNode } from '@dsh-vscode/timeline'

/**
 * Deterministic causal node-link graph layout for the Flow view.
 *
 * Nodes are invocations and edges are causal dependencies from the structured
 * agent-flow projection. Model/tool/turn/user/workflow/team nodes are cards;
 * agent invocations (root, subagents, workflow members and team members) are
 * containing rectangles whose inner sub-graphs are laid out recursively.
 *
 * Placement uses fixed layout units (0.1rem) computed in this module — no DOM
 * measurement and no graph library. Within each container a horizontal row is
 * only shared by concurrent siblings that receive control flow from the same
 * causal parent event (parallel tool calls under one model request, or
 * workflow/team members under one workflow/team). Independent root items and
 * sequential branches (turns, user messages, separate workflows/teams/subagent
 * spawns, model steps) stack vertically in chronological/structured order, and
 * multi-parent joins sit below all of their parents. Edges are routed as
 * orthogonal SVG paths between the computed rectangles. Collapsing a container
 * hides its descendants and compacts the remaining graph while the list
 * alternative keeps the complete structure.
 */
export const FLOW_MAX_AGENT_DEPTH = 4
export const FLOW_MAX_CHILD_AGENTS = 23
export const FLOW_ZOOM_MIN_PERCENT = 50
export const FLOW_ZOOM_MAX_PERCENT = 200
export const FLOW_ZOOM_STEP_PERCENT = 10
export const FLOW_ZOOM_DEFAULT_PERCENT = 100

const FLOW_LAYOUT_UNIT_REM = 0.1
export const FLOW_CARD_WIDTH_UNITS = 170
export const FLOW_CARD_HEIGHT_UNITS = 48
export const FLOW_SECTION_HEIGHT_UNITS = 34
export const FLOW_CONTAINER_MIN_WIDTH_UNITS = 190
export const FLOW_CONTAINER_HEADER_UNITS = 31
export const FLOW_CONTAINER_HEADER_GAP_UNITS = 10
export const FLOW_CONTAINER_PADDING_UNITS = 14
export const FLOW_ROW_GAP_UNITS = 19
export const FLOW_COLUMN_GAP_UNITS = 26
const FLOW_ROUTE_GAP_UNITS = 9
const FLOW_ROUTE_OFFSET_UNITS = 7

const FLOW_CONTAINER_KINDS: ReadonlySet<AgentFlowNode['kind']> = new Set([
  'subagent',
  'workflow-member',
  'team-member',
])

/** Parent kinds whose children are concurrent siblings issued by one event. */
const FLOW_CONCURRENT_PARENT_KINDS: ReadonlySet<AgentFlowNode['kind']> = new Set([
  'model',
  'tool',
  'workflow',
  'team',
])

/** Incoming edge priorities for deciding which container holds a child context. */
const CONTAINER_PARENT_PRIORITY: Readonly<Partial<Record<AgentFlowEdge['kind'], number>>> = {
  'member-child': 60,
  'workflow-member': 50,
  'agent-subagent': 40,
  'agent-workflow': 35,
  'team-member': 30,
  'team-task': 25,
  'team-message': 20,
  'message-target': 15,
  'task-owner': 15,
  'parent-session': 10,
  'agent-turn': 10,
  'agent-user': 10,
  'agent-team': 10,
}

export interface FlowListPlacement {
  readonly node: AgentFlowNode
  /** Nesting depth in the containment list; root children start at 0. */
  readonly depth: number
  readonly containerId: string
  readonly parentId?: string
  readonly synthetic: boolean
}

export interface FlowCardPlacement {
  readonly node: AgentFlowNode
  readonly containerId: string
  readonly parentId?: string
  readonly depth: number
  readonly row: number
  readonly column: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface FlowContainerPlacement {
  readonly id: string
  readonly node?: AgentFlowNode
  readonly agentId: string
  readonly parentContainerId?: string
  /** Distance from the root container: root is 0. */
  readonly depth: number
  readonly row: number
  readonly column: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly headerHeight: number
  readonly collapsed: boolean
  readonly hasChildren: boolean
  readonly childNodeIds: readonly string[]
  readonly synthetic: boolean
}

export interface FlowGraphEdge {
  readonly edge: AgentFlowEdge
  readonly path: string
  readonly fromId: string
  readonly toId: string
}

export interface FlowGraphLayout {
  readonly rootAgentId: string
  readonly rootContainerId: string
  readonly widthUnits: number
  readonly heightUnits: number
  readonly cards: readonly FlowCardPlacement[]
  readonly containers: readonly FlowContainerPlacement[]
  readonly edges: readonly FlowGraphEdge[]
  readonly visibleNodeIds: ReadonlySet<string>
  readonly syntheticNodeIds: ReadonlySet<string>
  readonly spawnNodeIdByAgent: ReadonlyMap<string, string>
  readonly displayNodes: readonly AgentFlowNode[]
  readonly listPlacements: readonly FlowListPlacement[]
}

export interface FlowLayoutOptions {
  readonly agents?: readonly AgentFlowAgent[]
  readonly rootAgentId?: string
  readonly statusHeightByAgent?: ReadonlyMap<string, number>
  readonly collapsedIds?: ReadonlySet<string>
  /**
   * Search filter: when present, only matching cards/containers and the
   * ancestor containers that hold them stay visible. Collapse state is ignored
   * while searching so matches inside previously collapsed contexts remain
   * visible.
   */
  readonly searchMatchIds?: ReadonlySet<string>
  /** Contexts explicitly collapsed by the user while a search filter is active. */
  readonly searchCollapsedIds?: ReadonlySet<string>
}

interface ChildItem {
  readonly kind: 'card' | 'container'
  readonly id: string
  readonly node: AgentFlowNode
}

interface PlannedItem extends ChildItem {
  readonly width: number
  readonly height: number
  readonly row: number
  readonly column: number
}

interface PlannedRow {
  readonly items: readonly PlannedItem[]
  readonly width: number
  readonly height: number
}

interface ContainerPlan {
  readonly width: number
  readonly height: number
  readonly rows: readonly PlannedRow[]
}

interface VisualRect {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly cx: number
  readonly cy: number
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

export function layoutFlowGraph(
  nodes: readonly AgentFlowNode[],
  edges: readonly AgentFlowEdge[],
  options: FlowLayoutOptions = {},
): FlowGraphLayout {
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
  const rootContainerId = rootAgentId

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
  const displayIndex = new Map(displayNodes.map((node, index) => [node.id, index]))
  const allNodeById = new Map(nodes.map((node) => [node.id, node]))

  const containerNodes = displayNodes.filter((node) => FLOW_CONTAINER_KINDS.has(node.kind))
  const containerNodeById = new Map(containerNodes.map((node) => [node.id, node]))
  const containerNodeIds = new Set(containerNodeById.keys())
  const cardNodes = displayNodes.filter((node) => !containerNodeIds.has(node.id))

  const homeContainerByAgent = new Map<string, string>()
  for (const agent of agentMap.values()) {
    if (agent.id === rootAgentId) {
      homeContainerByAgent.set(agent.id, rootContainerId)
      continue
    }
    const spawnId = spawnNodeIdByAgent.get(agent.id)
    homeContainerByAgent.set(
      agent.id,
      spawnId !== undefined && containerNodeIds.has(spawnId) ? spawnId : rootContainerId,
    )
  }
  const homeContainerForAgent = (agentId: string): string => {
    if (agentId === rootAgentId) return rootContainerId
    const home = homeContainerByAgent.get(agentId)
    if (home !== undefined) return home
    return containerNodeIds.has(agentId) ? agentId : rootContainerId
  }

  const cardContainerId = new Map<string, string>()
  for (const card of cardNodes) cardContainerId.set(card.id, homeContainerForAgent(card.agentId))

  // Resolve a node id to the container it lives in (or is itself).
  const parentCandidateForSource = (nodeId: string): string | undefined => {
    if (nodeId === rootContainerId) return rootContainerId
    if (containerNodeIds.has(nodeId)) return nodeId
    const cardContainer = cardContainerId.get(nodeId)
    if (cardContainer !== undefined) return cardContainer
    const node = allNodeById.get(nodeId)
    if (node !== undefined && node.kind === 'agent') return homeContainerForAgent(nodeId)
    if (homeContainerByAgent.has(nodeId)) return homeContainerByAgent.get(nodeId)
    return undefined
  }

  const incomingEdgeIndexes = new Map<string, number[]>()
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    const edge = edges[edgeIndex]
    if (edge === undefined || edge.from === edge.to) continue
    const list = incomingEdgeIndexes.get(edge.to) ?? []
    list.push(edgeIndex)
    incomingEdgeIndexes.set(edge.to, list)
  }

  const proposedParent = new Map<string, string>()
  for (const containerNode of containerNodes) {
    let parent: string | undefined
    let bestPriority = Number.NEGATIVE_INFINITY
    let bestEdgeIndex = Number.POSITIVE_INFINITY
    for (const edgeIndex of incomingEdgeIndexes.get(containerNode.id) ?? []) {
      const edge = edges[edgeIndex]
      if (edge === undefined) continue
      const sourceContainer = parentCandidateForSource(edge.from)
      if (sourceContainer === undefined || sourceContainer === containerNode.id) continue
      const priority = CONTAINER_PARENT_PRIORITY[edge.kind] ?? 0
      if (priority > bestPriority || (priority === bestPriority && edgeIndex < bestEdgeIndex)) {
        parent = sourceContainer
        bestPriority = priority
        bestEdgeIndex = edgeIndex
      }
    }
    const agent = agentMap.get(containerNode.agentId)
    if (
      parent === undefined &&
      agent !== undefined &&
      agent.id !== rootAgentId &&
      agent.parentId !== undefined &&
      agent.parentId !== agent.id
    ) {
      const candidate = homeContainerForAgent(agent.parentId)
      if (candidate !== containerNode.id) parent = candidate
    }
    proposedParent.set(containerNode.id, parent ?? rootContainerId)
  }

  // Drop cyclic containment deterministically so every container has a valid
  // path back to the root context.
  const isValidParent = (containerId: string): boolean => {
    const visited = new Set<string>([containerId])
    let cursor = proposedParent.get(containerId) ?? rootContainerId
    while (cursor !== rootContainerId) {
      if (visited.has(cursor) || !containerNodeIds.has(cursor)) return false
      visited.add(cursor)
      cursor = proposedParent.get(cursor) ?? rootContainerId
    }
    return true
  }
  for (let pass = 0; pass < containerNodes.length; pass += 1) {
    let changed = false
    for (const containerNode of containerNodes) {
      if (proposedParent.get(containerNode.id) === rootContainerId) continue
      if (isValidParent(containerNode.id)) continue
      proposedParent.set(containerNode.id, rootContainerId)
      changed = true
    }
    if (!changed) break
  }
  for (const containerNode of containerNodes) {
    const parent = proposedParent.get(containerNode.id) ?? rootContainerId
    if (!containerNodeIds.has(parent) && parent !== rootContainerId)
      proposedParent.set(containerNode.id, rootContainerId)
  }

  // Timestamps order fully timed projections chronologically; when any node
  // lacks a timestamp, the transcript's own structured order is the total
  // order so untimed boundaries (turns, user messages) never drift past later
  // timed events.
  const timelineTimeOrder = displayNodes.every((node) => flowNodeTime(node) !== undefined)
  const compareNodes = (left: AgentFlowNode, right: AgentFlowNode): number => {
    if (timelineTimeOrder) {
      const leftTime = flowNodeTime(left)
      const rightTime = flowNodeTime(right)
      if (leftTime !== undefined && rightTime !== undefined && leftTime !== rightTime)
        return leftTime - rightTime
    }
    return (displayIndex.get(left.id) ?? 0) - (displayIndex.get(right.id) ?? 0)
  }

  const childrenByContainer = new Map<string, ChildItem[]>()
  const addChild = (containerId: string, item: ChildItem): void => {
    const children = childrenByContainer.get(containerId) ?? []
    children.push(item)
    childrenByContainer.set(containerId, children)
  }
  for (const card of cardNodes) {
    const containerId = cardContainerId.get(card.id) ?? rootContainerId
    addChild(containerId, { kind: 'card', id: card.id, node: card })
  }
  for (const containerNode of containerNodes) {
    const parent = proposedParent.get(containerNode.id) ?? rootContainerId
    addChild(parent, { kind: 'container', id: containerNode.id, node: containerNode })
  }
  const sortedChildren = new Map<string, readonly ChildItem[]>()
  const fullChildren = (containerId: string): readonly ChildItem[] => {
    const cached = sortedChildren.get(containerId)
    if (cached !== undefined) return cached
    const sorted = [...(childrenByContainer.get(containerId) ?? [])].sort((left, right) =>
      compareNodes(left.node, right.node),
    )
    sortedChildren.set(containerId, sorted)
    return sorted
  }

  const containerDepth = new Map<string, number>()
  containerDepth.set(rootContainerId, 0)
  const depthOfContainer = (containerId: string): number => {
    const cached = containerDepth.get(containerId)
    if (cached !== undefined) return cached
    const parent = proposedParent.get(containerId)
    const depth = parent === undefined ? 0 : depthOfContainer(parent) + 1
    containerDepth.set(containerId, depth)
    return depth
  }
  for (const containerNode of containerNodes) depthOfContainer(containerNode.id)

  const searchMatchIds = options.searchMatchIds
  const searchActive = searchMatchIds !== undefined
  const searchCollapsedIds = options.searchCollapsedIds ?? new Set<string>()
  const subtreeMatchCache = new Map<string, boolean>()
  const subtreeHasMatch = (containerId: string): boolean => {
    const cached = subtreeMatchCache.get(containerId)
    if (cached !== undefined) return cached
    let matched = false
    for (const item of fullChildren(containerId)) {
      if (item.kind === 'card') {
        if (searchMatchIds?.has(item.id) === true) matched = true
      } else if (searchMatchIds?.has(item.id) === true || subtreeHasMatch(item.id)) {
        matched = true
      }
    }
    subtreeMatchCache.set(containerId, matched)
    return matched
  }

  const filteredCards = new Set<string>()
  const filteredContainers = new Set<string>([rootContainerId])
  for (const card of cardNodes) {
    if (searchMatchIds === undefined || searchMatchIds.has(card.id)) filteredCards.add(card.id)
  }
  for (const containerNode of containerNodes) {
    if (
      searchMatchIds === undefined ||
      searchMatchIds.has(containerNode.id) ||
      subtreeHasMatch(containerNode.id)
    ) {
      filteredContainers.add(containerNode.id)
    }
  }

  const listPlacements: FlowListPlacement[] = []
  const visitList = (containerId: string, depth: number): void => {
    for (const item of fullChildren(containerId)) {
      if (item.kind === 'card' ? !filteredCards.has(item.id) : !filteredContainers.has(item.id)) continue
      listPlacements.push({
        node: item.node,
        depth,
        containerId,
        ...(containerId === rootContainerId ? {} : { parentId: containerId }),
        synthetic: syntheticNodeIds.has(item.node.id),
      })
      if (item.kind === 'container') visitList(item.id, depth + 1)
    }
  }
  visitList(rootContainerId, 0)

  const hiddenCards = new Set<string>()
  const hiddenContainers = new Set<string>()
  if (searchMatchIds !== undefined) {
    for (const card of cardNodes) {
      if (!filteredCards.has(card.id)) hiddenCards.add(card.id)
    }
    for (const containerNode of containerNodes) {
      if (!filteredContainers.has(containerNode.id)) hiddenContainers.add(containerNode.id)
    }
  }
  const hideDescendants = (containerId: string): void => {
    for (const item of fullChildren(containerId)) {
      if (item.kind === 'card') {
        hiddenCards.add(item.id)
      } else {
        hiddenContainers.add(item.id)
        hideDescendants(item.id)
      }
    }
  }
  for (const containerId of collapsedIds) {
    if (containerId !== rootContainerId && !containerNodeIds.has(containerId)) continue
    // A search temporarily expands every context so matches inside previously
    // collapsed containers stay visible; the saved collapse state is restored
    // when the filter is cleared.
    if (searchActive && !searchCollapsedIds.has(containerId)) continue
    hideDescendants(containerId)
  }
  if (searchActive) {
    for (const containerId of searchCollapsedIds) {
      if (containerId !== rootContainerId && !containerNodeIds.has(containerId)) continue
      hideDescendants(containerId)
    }
  }

  const visibleCardIds = new Set(cardNodes.map((node) => node.id).filter((id) => !hiddenCards.has(id)))
  const visibleContainerIds = new Set<string>([rootContainerId])
  for (const containerNode of containerNodes) {
    if (!hiddenContainers.has(containerNode.id)) visibleContainerIds.add(containerNode.id)
  }
  const visibleChildren = (containerId: string): readonly ChildItem[] =>
    fullChildren(containerId).filter((item) =>
      item.kind === 'card' ? visibleCardIds.has(item.id) : visibleContainerIds.has(item.id),
    )

  const visualIdOfNode = (nodeId: string): string | undefined => {
    if (visibleCardIds.has(nodeId)) return nodeId
    if (visibleContainerIds.has(nodeId)) return nodeId
    const node = allNodeById.get(nodeId)
    if (node !== undefined && node.kind === 'agent') {
      const home = homeContainerForAgent(nodeId)
      return visibleContainerIds.has(home) ? home : undefined
    }
    if (homeContainerByAgent.has(nodeId)) {
      const home = homeContainerByAgent.get(nodeId)
      if (home !== undefined && visibleContainerIds.has(home)) return home
    }
    return undefined
  }

  const planCache = new Map<string, ContainerPlan>()
  const headerHeight = (id: string): number => {
    const node = containerNodeById.get(id)
    return FLOW_CONTAINER_HEADER_UNITS + (options.statusHeightByAgent?.get(node?.agentId ?? rootAgentId) ?? 0)
  }
  const planFor = (containerId: string): ContainerPlan => {
    const cached = planCache.get(containerId)
    if (cached !== undefined) return cached
    const items = visibleChildren(containerId)
    const itemById = new Map(items.map((item) => [item.id, item]))
    const orderedIds = items.map((item) => item.id)
    const itemIds = new Set(orderedIds)
    const priority = new Map(orderedIds.map((id, index) => [id, index]))

    const localParents = new Map<string, Set<string>>()
    const seenPairs = new Set<string>()
    for (const edge of edges) {
      if (edge.from === edge.to) continue
      const fromId = visualIdOfNode(edge.from)
      const toId = visualIdOfNode(edge.to)
      if (fromId === undefined || toId === undefined || fromId === toId) continue
      if (!itemIds.has(toId) || !itemIds.has(fromId)) continue
      if (fromId === containerId) continue
      const key = `${fromId}\u0000${toId}`
      if (seenPairs.has(key)) continue
      seenPairs.add(key)
      const parents = localParents.get(toId) ?? new Set<string>()
      parents.add(fromId)
      localParents.set(toId, parents)
    }

    interface LayoutUnit {
      readonly id: string
      readonly order: number
      readonly items: ChildItem[]
    }
    const units: LayoutUnit[] = []
    const unitByKey = new Map<string, LayoutUnit>()
    const fanoutGroups = new Map<string, string>()
    const unitByItem = new Map<string, string>()
    for (const id of orderedIds) {
      const item = itemById.get(id)
      if (item === undefined) continue
      const parents = localParents.get(id)
      let unitKey = `item:${id}`
      if (parents !== undefined && parents.size === 1) {
        const parentId = parents.values().next().value
        const parentItem = parentId === undefined ? undefined : itemById.get(parentId)
        if (parentItem !== undefined && FLOW_CONCURRENT_PARENT_KINDS.has(parentItem.node.kind)) {
          unitKey = fanoutGroups.get(parentItem.id) ?? `fanout:${parentItem.id}`
          // Shared workflow ancestry does not imply concurrency across stages.
          const start = item.node.startedAt
          if (
            item.node.kind === 'workflow-member' &&
            start !== undefined &&
            unitByKey
              .get(unitKey)
              ?.items.some((peer) => peer.node.endedAt !== undefined && peer.node.endedAt <= start)
          ) {
            unitKey = `fanout:${parentItem.id}:${id}`
            fanoutGroups.set(parentItem.id, unitKey)
          }
        }
      }
      let unit = unitByKey.get(unitKey)
      if (unit === undefined) {
        unit = { id: unitKey, order: priority.get(id) ?? 0, items: [] }
        unitByKey.set(unitKey, unit)
        units.push(unit)
      }
      unit.items.push(item)
      unitByItem.set(id, unit.id)
    }

    const unitById = new Map(units.map((unit) => [unit.id, unit]))
    const unitSuccessors = new Map<string, Set<string>>()
    const unitParents = new Map<string, Set<string>>()
    const unitIndegree = new Map<string, number>(units.map((unit) => [unit.id, 0]))
    const addUnitDependency = (fromUnit: string, toUnit: string): void => {
      if (fromUnit === toUnit) return
      const successors = unitSuccessors.get(fromUnit) ?? new Set<string>()
      if (successors.has(toUnit)) return
      successors.add(toUnit)
      unitSuccessors.set(fromUnit, successors)
      const parents = unitParents.get(toUnit) ?? new Set<string>()
      parents.add(fromUnit)
      unitParents.set(toUnit, parents)
      unitIndegree.set(toUnit, (unitIndegree.get(toUnit) ?? 0) + 1)
    }
    for (const [toId, parents] of localParents) {
      const toUnit = unitByItem.get(toId)
      if (toUnit === undefined) continue
      for (const parentId of parents) {
        const fromUnit = unitByItem.get(parentId)
        if (fromUnit !== undefined) addUnitDependency(fromUnit, toUnit)
      }
    }

    const rootRank = new Map<string, number>()
    const rootUnits = units
      .filter((unit) => (unitIndegree.get(unit.id) ?? 0) === 0)
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
    rootUnits.forEach((unit, index) => rootRank.set(unit.id, index))
    const ready = rootUnits.map((unit) => unit.id)
    const sortReady = (): void => {
      ready.sort((left, right) => {
        const leftUnit = unitById.get(left)
        const rightUnit = unitById.get(right)
        return (
          (rootRank.get(left) ?? 0) - (rootRank.get(right) ?? 0) ||
          (leftUnit?.order ?? 0) - (rightUnit?.order ?? 0) ||
          left.localeCompare(right)
        )
      })
    }
    sortReady()
    const orderedUnits: LayoutUnit[] = []
    while (ready.length > 0) {
      const id = ready.shift()
      if (id === undefined) break
      const unit = unitById.get(id)
      if (unit === undefined) continue
      orderedUnits.push(unit)
      for (const next of unitSuccessors.get(id) ?? []) {
        const remaining = (unitIndegree.get(next) ?? 0) - 1
        unitIndegree.set(next, remaining)
        if (remaining !== 0) continue
        let rank = 0
        for (const parent of unitParents.get(next) ?? []) {
          rank = Math.max(rank, rootRank.get(parent) ?? 0)
        }
        rootRank.set(next, rank)
        ready.push(next)
      }
      sortReady()
    }
    if (orderedUnits.length < units.length) {
      const processedIds = new Set(orderedUnits.map((unit) => unit.id))
      const remaining = units
        .filter((unit) => !processedIds.has(unit.id))
        .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
      for (const unit of remaining) {
        if (!rootRank.has(unit.id)) {
          let rank = 0
          for (const parent of unitParents.get(unit.id) ?? []) {
            rank = Math.max(rank, rootRank.get(parent) ?? 0)
          }
          rootRank.set(unit.id, rank)
        }
        orderedUnits.push(unit)
      }
    }

    const itemSize = (item: ChildItem): { width: number; height: number } => {
      if (item.kind === 'container') {
        const childPlan = planFor(item.id)
        return { width: childPlan.width, height: childPlan.height }
      }
      if (item.node.kind === 'turn') {
        return { width: 0, height: FLOW_SECTION_HEIGHT_UNITS }
      }
      const label = [item.node.label, item.node.shortId].join(' ')
      const extraLine = label.replace(/[^\x20-\x7e]/gu, 'xx').length > 30 ? 12 : 0
      const usageLine = item.node.usage !== undefined && item.node.kind !== 'tool' ? 13 : 0
      return { width: FLOW_CARD_WIDTH_UNITS, height: FLOW_CARD_HEIGHT_UNITS + extraLine + usageLine }
    }
    const measuredRows = orderedUnits.map((unit) => ({
      unit,
      entries: unit.items.map((item) => ({ item, ...itemSize(item) })),
    }))
    let contentRowWidth = 0
    for (const row of measuredRows) {
      if (row.entries.some((entry) => entry.item.node.kind === 'turn')) continue
      const rowWidth = row.entries.reduce(
        (width, entry, index) => width + entry.width + (index > 0 ? FLOW_COLUMN_GAP_UNITS : 0),
        0,
      )
      contentRowWidth = Math.max(contentRowWidth, rowWidth)
    }
    const sectionWidth = Math.max(FLOW_CARD_WIDTH_UNITS, contentRowWidth)

    const rows: PlannedRow[] = []
    for (let rowIndex = 0; rowIndex < measuredRows.length; rowIndex += 1) {
      const entries = measuredRows[rowIndex]?.entries ?? []
      let width = 0
      let height = 0
      const planned: PlannedItem[] = []
      entries.forEach((entry, column) => {
        const entryWidth = entry.item.node.kind === 'turn' ? sectionWidth : entry.width
        planned.push({
          kind: entry.item.kind,
          id: entry.item.id,
          node: entry.item.node,
          width: entryWidth,
          height: entry.height,
          row: rowIndex,
          column,
        })
        width += entryWidth + (column > 0 ? FLOW_COLUMN_GAP_UNITS : 0)
        height = Math.max(height, entry.height)
      })
      rows.push({ items: planned, width, height })
    }
    const bodyWidth = rows.reduce((max, row) => Math.max(max, row.width), 0)
    const bodyHeight = rows.reduce(
      (total, row, index) => total + row.height + (index > 0 ? FLOW_ROW_GAP_UNITS : 0),
      0,
    )
    const topOffset = headerHeight(containerId) + FLOW_CONTAINER_HEADER_GAP_UNITS
    const plan: ContainerPlan = {
      width: Math.max(FLOW_CONTAINER_MIN_WIDTH_UNITS, FLOW_CONTAINER_PADDING_UNITS * 2 + bodyWidth),
      height: topOffset + bodyHeight + FLOW_CONTAINER_PADDING_UNITS,
      rows,
    }
    planCache.set(containerId, plan)
    return plan
  }

  const cards: FlowCardPlacement[] = []
  const containers: FlowContainerPlacement[] = []
  const place = (
    containerId: string,
    x: number,
    y: number,
    depth: number,
    row: number,
    column: number,
    parentContainerId: string | undefined,
  ): void => {
    const plan = planFor(containerId)
    const containerNode = containerNodeById.get(containerId)
    containers.push({
      id: containerId,
      ...(containerNode === undefined ? {} : { node: containerNode }),
      agentId: containerNode?.agentId ?? rootAgentId,
      ...(parentContainerId === undefined ? {} : { parentContainerId }),
      depth,
      row,
      column,
      x,
      y,
      width: plan.width,
      height: plan.height,
      headerHeight: headerHeight(containerId),
      collapsed: searchActive ? searchCollapsedIds.has(containerId) : collapsedIds.has(containerId),
      hasChildren: (childrenByContainer.get(containerId)?.length ?? 0) > 0,
      childNodeIds: plan.rows.flatMap((rowPlan) => rowPlan.items.map((item) => item.id)),
      synthetic: containerNode === undefined ? false : syntheticNodeIds.has(containerNode.id),
    })
    let rowY = y + headerHeight(containerId) + FLOW_CONTAINER_HEADER_GAP_UNITS
    for (const rowPlan of plan.rows) {
      let columnX = x + FLOW_CONTAINER_PADDING_UNITS
      for (const item of rowPlan.items) {
        if (item.kind === 'card') {
          cards.push({
            node: item.node,
            containerId,
            ...(containerId === rootContainerId ? {} : { parentId: containerId }),
            depth: depth + 1,
            row: item.row,
            column: item.column,
            x: columnX,
            y: rowY,
            width: item.width,
            height: item.height,
          })
        } else {
          place(item.id, columnX, rowY, depth + 1, item.row, item.column, containerId)
        }
        columnX += item.width + FLOW_COLUMN_GAP_UNITS
      }
      rowY += rowPlan.height + FLOW_ROW_GAP_UNITS
    }
  }
  place(rootContainerId, 0, 0, 0, 0, 0, undefined)

  const cardsById = new Map(cards.map((card) => [card.node.id, card]))
  const containersById = new Map(containers.map((container) => [container.id, container]))
  const cardRect = (card: FlowCardPlacement): VisualRect => ({
    left: card.x,
    right: card.x + card.width,
    top: card.y,
    bottom: card.y + card.height,
    cx: card.x + card.width / 2,
    cy: card.y + card.height / 2,
  })
  const containerHeaderRect = (container: FlowContainerPlacement): VisualRect => ({
    left: container.x,
    right: container.x + container.width,
    top: container.y,
    bottom: container.y + container.headerHeight,
    cx: container.x + container.width / 2,
    cy: container.y + container.headerHeight / 2,
  })
  const visualRect = (visualId: string): VisualRect | undefined => {
    const card = cardsById.get(visualId)
    if (card !== undefined) return cardRect(card)
    const container = containersById.get(visualId)
    if (container !== undefined) return containerHeaderRect(container)
    return undefined
  }

  const visibleEdges: { edge: AgentFlowEdge; fromId: string; toId: string }[] = []
  for (const edge of edges) {
    if (edge.from === edge.to) continue
    const fromId = visualIdOfNode(edge.from)
    const toId = visualIdOfNode(edge.to)
    if (fromId === undefined || toId === undefined || fromId === toId) continue
    if (visualRect(fromId) === undefined || visualRect(toId) === undefined) continue
    visibleEdges.push({ edge, fromId, toId })
  }
  const edgeOrdinals = new Map<string, number>()
  const obstacles = [...cards.map(cardRect), ...containers.map(containerHeaderRect)]
  const graphEdges: FlowGraphEdge[] = []
  for (const entry of visibleEdges) {
    const key = `${entry.fromId}\u0000${entry.toId}`
    const ordinal = edgeOrdinals.get(key) ?? 0
    edgeOrdinals.set(key, ordinal + 1)
    const fromRect = visualRect(entry.fromId)
    const toRect = visualRect(entry.toId)
    if (fromRect === undefined || toRect === undefined) continue
    const path = orthogonalEdgePath(fromRect, toRect, ordinal, obstacles)
    if (path === undefined) continue
    graphEdges.push({
      edge: entry.edge,
      path,
      fromId: entry.fromId,
      toId: entry.toId,
    })
  }

  cards.sort(
    (left, right) => left.y - right.y || left.x - right.x || left.node.id.localeCompare(right.node.id),
  )
  containers.sort(
    (left, right) =>
      left.depth - right.depth || left.y - right.y || left.x - right.x || left.id.localeCompare(right.id),
  )
  const rootContainer = containersById.get(rootContainerId)
  const widthUnits = rootContainer?.width ?? FLOW_CONTAINER_MIN_WIDTH_UNITS
  const heightUnits = rootContainer?.height ?? FLOW_CONTAINER_HEADER_UNITS
  const visibleNodeIds = new Set<string>()
  for (const card of cards) visibleNodeIds.add(card.node.id)
  for (const container of containers) {
    if (container.node !== undefined) visibleNodeIds.add(container.node.id)
  }

  return {
    rootAgentId,
    rootContainerId,
    widthUnits,
    heightUnits,
    cards,
    containers,
    edges: graphEdges,
    visibleNodeIds,
    syntheticNodeIds,
    spawnNodeIdByAgent,
    displayNodes,
    listPlacements,
  }
}

/** Backwards-compatible alias for callers using the layout module directly. */
export const layoutFlowDiagram = layoutFlowGraph

function coordinate(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function orthogonalEdgePath(
  source: VisualRect,
  target: VisualRect,
  ordinal: number,
  obstacles: readonly VisualRect[],
): string | undefined {
  const offset = ordinal * FLOW_ROUTE_OFFSET_UNITS
  if (target.top >= source.bottom) {
    const x1 = source.cx
    const y1 = source.bottom
    const x2 = target.cx
    const y2 = target.top
    // Skip-level arrows must not appear to originate at the last intervening card.
    const between = obstacles.filter((box) => box.top >= y1 && box.bottom <= y2)
    if (between.some((box) => box.left < x2 && x2 < box.right)) {
      const lane = Math.min(...between.map((box) => box.left)) - FLOW_CONTAINER_PADDING_UNITS / 2
      const bend = Math.min(FLOW_ROUTE_GAP_UNITS, FLOW_CONTAINER_HEADER_GAP_UNITS / 2)
      return `M ${coordinate(x1)} ${coordinate(y1)} V ${coordinate(y1 + bend)} H ${coordinate(lane)} V ${coordinate(y2 - FLOW_ROUTE_GAP_UNITS)} H ${coordinate(x2)} V ${coordinate(y2)}`
    }
    if (Math.abs(x2 - x1) < 0.5) return `M ${coordinate(x1)} ${coordinate(y1)} V ${coordinate(y2)}`
    const gap = Math.max(FLOW_ROUTE_GAP_UNITS, Math.min(60, (y2 - y1) / 2))
    const turnY = Math.min(y1 + gap + offset, y2 - 1)
    return `M ${coordinate(x1)} ${coordinate(y1)} V ${coordinate(turnY)} H ${coordinate(x2)} V ${coordinate(y2)}`
  }
  if (target.cx >= source.cx) {
    const x1 = source.right
    const y1 = source.cy
    const x2 = target.left
    const y2 = target.cy
    const midX = (x1 + x2) / 2 + offset
    return `M ${coordinate(x1)} ${coordinate(y1)} H ${coordinate(midX)} V ${coordinate(y2)} H ${coordinate(x2)}`
  }
  const x1 = source.left
  const y1 = source.cy
  const x2 = target.right
  const y2 = target.cy
  const midX = (x1 + x2) / 2 - offset
  return `M ${coordinate(x1)} ${coordinate(y1)} H ${coordinate(midX)} V ${coordinate(y2)} H ${coordinate(x2)}`
}
