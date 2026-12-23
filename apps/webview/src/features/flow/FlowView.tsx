import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react'
import type {
  AgentPresetDescriptor,
  SubagentCatalog,
  SubagentDiagnosticView,
  SubagentView,
  TokenUsage,
} from '@dsh-vscode/domain'
import {
  AGENT_FLOW_MAX_EDGES,
  AGENT_FLOW_MAX_NODES,
  agentFlowId,
  createAgentFlowProjector,
  type AgentFlowAgent,
  type AgentFlowEdge,
  type AgentFlowNode,
  type AgentFlowProjection,
  type AgentFlowRole,
  type AgentFlowSource,
  type TimelineState,
} from '@dsh-vscode/timeline'

import { useI18n, type Locale, type Translate } from '../../i18n.js'
import { Icon, type IconName } from '../../ui/Icon.js'
import { presetDisplayName } from '../settings/preset-display.js'
import { formatSubagentDuration } from '../subagents/subagent-display.js'
import {
  clampFlowZoom,
  FLOW_GROUP_HEADER_HEIGHT_UNITS,
  FLOW_GROUP_HEADER_INSET_UNITS,
  FLOW_GROUP_HEADER_TOP_INSET_UNITS,
  FLOW_LANE_WIDTH_UNITS,
  FLOW_MAX_AGENT_DEPTH,
  FLOW_MAX_AGENT_LANES,
  FLOW_ROW_HEIGHT_UNITS,
  FLOW_ZOOM_DEFAULT_PERCENT,
  FLOW_ZOOM_MAX_PERCENT,
  FLOW_ZOOM_MIN_PERCENT,
  FLOW_ZOOM_STEP_PERCENT,
  flowNodeTime,
  layoutFlowDiagram,
  layoutRem,
  orderFlowNodes,
  type FlowDiagramLane,
} from './flow-layout.js'
import './flow.css'

const ROLE_ICON: Record<AgentFlowRole, IconName> = {
  agent: 'person',
  model: 'model',
  tool: 'tool',
  subagent: 'branch',
  workflow: 'plan',
  team: 'users',
}

const FLOW_AGENT_DISCOVERY_CONCURRENCY = 4
const FLOW_CHILD_AGENT_LIMIT = FLOW_MAX_AGENT_LANES - 1

type FlowViewMode = 'diagram' | 'list'
type LaneErrorKind = 'catalogue' | 'unavailable' | 'load'

interface LaneError {
  readonly kind: LaneErrorKind
}

interface ChildDiscoveryState {
  readonly key: string
  readonly agents: readonly AgentFlowAgent[]
  readonly projections: ReadonlyMap<string, AgentFlowProjection>
  readonly loading: ReadonlySet<string>
  readonly errors: ReadonlyMap<string, LaneError>
  readonly truncated: boolean
}

interface DiscoveryTask {
  readonly agentId: string
  readonly rawId: string
  readonly depth: number
  readonly parentAgentId: string
}

interface DiscoveryRun {
  readonly generation: number
  readonly controller: AbortController
  retry(agentId: string): boolean
}

export interface FlowViewProps {
  readonly sessionId: string | undefined
  readonly timeline: Pick<TimelineState, 'nodes' | 'sessionId' | 'activeTurn' | 'closedTurns' | 'turnTimings'>
  readonly subagents: readonly (SubagentView | SubagentDiagnosticView)[]
  readonly parentSessionId?: string | undefined
  readonly sessionTitle?: string | undefined
  readonly sessionPreset?: string | undefined
  readonly presets?: readonly AgentPresetDescriptor[] | undefined
  readonly omittedNodeIds?: readonly string[] | undefined
  readonly panelId?: string | undefined
  readonly panelLabelledBy?: string | undefined
  readonly loadAgentFlow?: (
    sessionId: string,
    signal?: AbortSignal,
  ) => Promise<AgentFlowProjection | undefined>
  readonly loadAgentChildren?: (
    sessionId: string,
    signal?: AbortSignal,
  ) => Promise<SubagentCatalog | undefined>
  readonly onShowInConversation?: ((sourceId: string) => void) | undefined
}

interface FlowRelationView {
  readonly key: string
  readonly direction: 'incoming' | 'outgoing'
  readonly edge: AgentFlowEdge
  readonly peer: AgentFlowNode | undefined
}

interface FlowRelations {
  readonly incoming: readonly AgentFlowEdge[]
  readonly outgoing: readonly AgentFlowEdge[]
}

function roleLabel(role: AgentFlowRole, t: Translate): string {
  return t(`flow.role.${role}`)
}

function kindLabel(kind: AgentFlowNode['kind'], t: Translate): string {
  return t(`flow.kind.${kind}`)
}

function statusLabel(status: AgentFlowNode['status'], t: Translate): string {
  return t(`flow.status.${status}`)
}

function relationLabel(kind: AgentFlowEdge['kind'], t: Translate): string {
  return t(`flow.relation.${kind}`)
}

function baseNodeLabel(node: AgentFlowNode, t: Translate): string {
  if (node.label !== undefined) return node.label
  if (node.kind === 'turn')
    return node.turn === undefined ? kindLabel(node.kind, t) : t('flow.label.turn', { turn: node.turn })
  if (node.kind === 'user') return t('flow.label.user')
  if (node.kind === 'agent') return t('flow.label.rootAgent')
  return kindLabel(node.kind, t)
}

function nodeDisplayName(node: AgentFlowNode | undefined, t: Translate): string {
  if (node === undefined) return t('flow.unknown')
  const label = baseNodeLabel(node, t)
  if (node.kind === 'tool' && node.shortId !== undefined) return `${label} · ${node.shortId}`
  return label
}

function formatFlowTime(value: number | undefined, locale: Locale, t: Translate): string {
  if (value === undefined || !Number.isFinite(value)) return t('flow.unknown')
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(new Date(value))
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target.closest('[role="textbox"]') !== null) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function usageText(usage: TokenUsage | undefined, locale: Locale, t: Translate): string {
  if (usage === undefined) return t('flow.unknown')
  const formatter = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US')
  const input = formatter.format(usage.inputTokens)
  const output = formatter.format(usage.outputTokens)
  if (usage.totalTokens === undefined) return t('flow.usageValue', { input, output })
  return t('flow.usageValueTotal', {
    input,
    output,
    total: formatter.format(usage.totalTokens),
  })
}

function finiteTime(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function flowDurationMs(node: AgentFlowNode): number | undefined {
  if (!finiteTime(node.startedAt) || !finiteTime(node.endedAt)) return undefined
  if (node.endedAt < node.startedAt) return undefined
  return node.endedAt - node.startedAt
}

interface FlowFact {
  readonly key: string
  readonly label: string
  readonly value: string
}

function flowFacts(
  node: AgentFlowNode,
  locale: Locale,
  t: Translate,
  agentLabel?: string,
): readonly FlowFact[] {
  const facts: FlowFact[] = []
  const add = (key: string, labelKey: string, value: string): void => {
    facts.push({ key, label: t(labelKey), value })
  }
  add('id', 'flow.fact.id', node.id)
  add('status', 'flow.fact.status', statusLabel(node.status, t))
  if (agentLabel !== undefined) add('agent', 'flow.fact.agent', agentLabel)
  if (node.kind === 'model' && node.modelLabel !== undefined) add('model', 'flow.fact.model', node.modelLabel)
  if (node.kind === 'tool' && node.stepModel !== undefined)
    add('stepModel', 'flow.fact.stepModel', node.stepModel)
  if (node.kind !== 'turn' && node.turn !== undefined) add('turn', 'flow.fact.turn', String(node.turn))
  if (node.step !== undefined) add('step', 'flow.fact.step', String(node.step))
  if (finiteTime(node.startedAt))
    add('started', 'flow.fact.started', formatFlowTime(node.startedAt, locale, t))
  if (finiteTime(node.endedAt)) add('ended', 'flow.fact.ended', formatFlowTime(node.endedAt, locale, t))
  if (finiteTime(node.updatedAt) && node.updatedAt !== node.startedAt && node.updatedAt !== node.endedAt)
    add('updated', 'flow.fact.updated', formatFlowTime(node.updatedAt, locale, t))
  const duration = flowDurationMs(node)
  if (duration !== undefined) add('duration', 'flow.fact.duration', formatSubagentDuration(duration, t))
  if (node.kind === 'model' && finiteTime(node.firstTokenAt))
    add('firstToken', 'flow.fact.firstToken', formatFlowTime(node.firstTokenAt, locale, t))
  if (node.usage !== undefined && node.kind !== 'tool')
    add('usage', 'flow.fact.usage', usageText(node.usage, locale, t))
  return facts
}

function nodeCountLabel(count: number, t: Translate): string {
  if (count === 1) return t('flow.count', { count })
  return t('flow.count.plural', { count })
}

function peerLabel(peer: AgentFlowNode | undefined, t: Translate): string {
  if (peer === undefined) return t('flow.unknown')
  return `${roleLabel(peer.role, t)} · ${nodeDisplayName(peer, t)}`
}

function relationLines(
  nodeId: string,
  relationsByNode: ReadonlyMap<string, FlowRelations>,
  nodeById: ReadonlyMap<string, AgentFlowNode>,
  t: Translate,
): readonly string[] {
  const relations = relationsByNode.get(nodeId)
  if (relations === undefined) return []
  const views: FlowRelationView[] = [
    ...relations.incoming.map((edge) => ({
      key: `in:${edge.id}`,
      direction: 'incoming' as const,
      edge,
      peer: nodeById.get(edge.from),
    })),
    ...relations.outgoing.map((edge) => ({
      key: `out:${edge.id}`,
      direction: 'outgoing' as const,
      edge,
      peer: nodeById.get(edge.to),
    })),
  ]
  return views.map((view) =>
    t('flow.relationItem', {
      direction: view.direction === 'incoming' ? t('flow.incoming') : t('flow.outgoing'),
      relation: relationLabel(view.edge.kind, t),
      peer: peerLabel(view.peer, t),
    }),
  )
}

function relationsForNode(
  nodeId: string,
  relationsByNode: ReadonlyMap<string, FlowRelations>,
  nodeById: ReadonlyMap<string, AgentFlowNode>,
): readonly FlowRelationView[] {
  const relations = relationsByNode.get(nodeId)
  if (relations === undefined) return []
  return [
    ...relations.incoming.map((edge) => ({
      key: `in:${edge.id}`,
      direction: 'incoming' as const,
      edge,
      peer: nodeById.get(edge.from),
    })),
    ...relations.outgoing.map((edge) => ({
      key: `out:${edge.id}`,
      direction: 'outgoing' as const,
      edge,
      peer: nodeById.get(edge.to),
    })),
  ]
}

function laneAgentLabel(agent: AgentFlowAgent, root: boolean, t: Translate): string {
  if (root) return agent.label ?? agent.name ?? t('flow.label.rootAgent')
  const parts = [agent.name, agent.label].filter(
    (value): value is string => value !== undefined && value.trim() !== '',
  )
  if (parts.length > 0) return parts.join(' · ')
  return agent.sourceId ?? t('flow.label.childAgent')
}

function laneAgentRole(lane: FlowDiagramLane, nodeById: ReadonlyMap<string, AgentFlowNode>): AgentFlowRole {
  if (lane.root) return 'agent'
  const representative =
    lane.representativeNodeId === undefined ? undefined : nodeById.get(lane.representativeNodeId)
  if (representative?.kind === 'workflow-member') return 'workflow'
  return 'subagent'
}

function laneAgentIcon(role: AgentFlowRole): IconName {
  if (role === 'workflow') return 'plan'
  if (role === 'subagent') return 'branch'
  return 'person'
}

function subagentAgentDescriptor(
  entry: SubagentView | SubagentDiagnosticView,
  agentId: string,
  parentId: string,
  depth: number,
): AgentFlowAgent {
  if (entry.kind === 'diagnostic') {
    return { id: agentId, parentId, status: 'unavailable', depth, sourceId: entry.id }
  }
  return {
    id: agentId,
    parentId,
    ...(entry.name === undefined || entry.name.trim() === '' ? {} : { name: entry.name }),
    ...(entry.label === undefined || entry.label.trim() === '' ? {} : { label: entry.label }),
    status: entry.activity === 'running' ? 'running' : 'inactive',
    depth,
    sourceId: entry.id,
  }
}

function mergeAgent(existing: AgentFlowAgent | undefined, incoming: AgentFlowAgent): AgentFlowAgent {
  if (existing === undefined) return incoming
  return {
    id: existing.id,
    ...((existing.parentId ?? incoming.parentId) === undefined
      ? {}
      : { parentId: existing.parentId ?? incoming.parentId }),
    ...((existing.name ?? incoming.name) === undefined ? {} : { name: existing.name ?? incoming.name }),
    ...((existing.label ?? incoming.label) === undefined ? {} : { label: existing.label ?? incoming.label }),
    ...((existing.status ?? incoming.status) === undefined
      ? {}
      : { status: existing.status ?? incoming.status }),
    ...((existing.depth ?? incoming.depth) === undefined ? {} : { depth: existing.depth ?? incoming.depth }),
    ...((existing.sourceId ?? incoming.sourceId) === undefined
      ? {}
      : { sourceId: existing.sourceId ?? incoming.sourceId }),
  }
}

function mergeAgentList(
  base: readonly AgentFlowAgent[],
  incoming: readonly AgentFlowAgent[],
): readonly AgentFlowAgent[] {
  const order = base.map((agent) => agent.id)
  const byId = new Map(base.map((agent) => [agent.id, agent]))
  for (const agent of incoming) {
    const existing = byId.get(agent.id)
    if (existing === undefined) {
      byId.set(agent.id, agent)
      order.push(agent.id)
    } else {
      byId.set(agent.id, mergeAgent(existing, agent))
    }
  }
  return order.flatMap((id) => {
    const agent = byId.get(id)
    return agent === undefined ? [] : [agent]
  })
}

function laneErrorKind(error: unknown): LaneErrorKind {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code
    if (code === 'PERMISSION_DENIED' || code === 'DSH_NOT_FOUND') return 'catalogue'
    if (code === 'CAPABILITY_UNAVAILABLE') return 'unavailable'
  }
  return 'load'
}

function laneErrorText(kind: LaneErrorKind, t: Translate): string {
  if (kind === 'catalogue') return t('flow.lane.error.catalogue')
  if (kind === 'unavailable') return t('flow.lane.error.unavailable')
  return t('flow.lane.error.load')
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function directAgentDescriptors(
  entries: readonly (SubagentView | SubagentDiagnosticView)[],
  rootAgentId: string,
): readonly AgentFlowAgent[] {
  const agents: AgentFlowAgent[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (entry.kind !== 'child' && entry.kind !== 'diagnostic') continue
    const agentId = agentFlowId(entry.id)
    if (agentId === undefined || seen.has(agentId)) continue
    seen.add(agentId)
    agents.push(subagentAgentDescriptor(entry, agentId, rootAgentId, 1))
  }
  return agents
}

/**
 * Flow tab: deterministic top-to-bottom agent swimlanes (columns are agent
 * instances ordered depth-first by lineage), collapsible child lanes and
 * PTC/workflow groups, zoom, an accessible complete list alternative, and a
 * details pane over the same safe projection. Deep bodies stay in the chat
 * transcript and are only reachable through "Show in conversation".
 */
export const FlowView = memo(function FlowView(props: FlowViewProps): ReactElement {
  const { t, locale } = useI18n()
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [collapsedLanes, setCollapsedLanes] = useState<ReadonlySet<string>>(() => new Set())
  const [zoomPercent, setZoomPercent] = useState(FLOW_ZOOM_DEFAULT_PERCENT)
  const [mode, setMode] = useState<FlowViewMode>('diagram')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [childState, setChildState] = useState<ChildDiscoveryState>(() => ({
    key: '',
    agents: [],
    projections: new Map(),
    loading: new Set(),
    errors: new Map(),
    truncated: false,
  }))
  const rawMarkerId = useId()
  const markerId = `dsh-flow-arrow-${rawMarkerId.replace(/[^A-Za-z0-9_-]/gu, '')}`
  const relatedMarkerId = `${markerId}-related`
  const previousSessionRef = useRef(props.sessionId)
  const selectedControlRef = useRef<HTMLButtonElement | null>(null)
  const groupToggleRefs = useRef(new Map<string, HTMLButtonElement>())
  const laneToggleRefs = useRef(new Map<string, HTMLButtonElement>())
  const pendingFocusRef = useRef<{ readonly kind: 'group' | 'lane'; readonly id: string } | undefined>(
    undefined,
  )
  const shellRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const directEntriesRef = useRef(props.subagents)
  directEntriesRef.current = props.subagents
  const loadAgentFlowRef = useRef(props.loadAgentFlow)
  loadAgentFlowRef.current = props.loadAgentFlow
  const loadAgentChildrenRef = useRef(props.loadAgentChildren)
  loadAgentChildrenRef.current = props.loadAgentChildren
  const discoveryGenerationRef = useRef(0)
  const discoveryRunRef = useRef<DiscoveryRun | undefined>(undefined)

  useEffect(() => {
    if (previousSessionRef.current === props.sessionId) return
    previousSessionRef.current = props.sessionId
    setSelectedId(undefined)
    setCollapsedGroups(new Set())
    setCollapsedLanes(new Set())
    setZoomPercent(FLOW_ZOOM_DEFAULT_PERCENT)
    selectedControlRef.current = null
    pendingFocusRef.current = undefined
  }, [props.sessionId])

  // The projector is session-scoped; source fields are compared by reference so
  // turn timing, catalogue and lineage changes invalidate the projection even
  // when the transcript node array identity did not change.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a session switch starts a fresh projector cache
  const project = useMemo(() => createAgentFlowProjector(), [props.sessionId])
  const rootPresetName = useMemo(() => {
    const presetId = props.sessionPreset?.trim()
    if (presetId === undefined || presetId === '') return undefined
    const preset = props.presets?.find((entry) => entry.id === presetId)
    return presetDisplayName(preset ?? { id: presetId, trust: 'system', isDefault: false }, t)
  }, [props.presets, props.sessionPreset, t])
  const source = useMemo<AgentFlowSource>(
    () => ({
      nodes: props.timeline.nodes,
      sessionId: props.sessionId ?? props.timeline.sessionId,
      activeTurn: props.timeline.activeTurn,
      closedTurns: props.timeline.closedTurns,
      turnTimings: props.timeline.turnTimings,
      subagents: props.subagents,
      parentSessionId: props.parentSessionId,
      sessionTitle: props.sessionTitle,
      sessionPresetName: rootPresetName,
    }),
    [
      props.parentSessionId,
      props.sessionId,
      props.subagents,
      props.sessionTitle,
      props.timeline.activeTurn,
      props.timeline.closedTurns,
      props.timeline.nodes,
      props.timeline.sessionId,
      props.timeline.turnTimings,
      rootPresetName,
    ],
  )
  const projection: AgentFlowProjection = useMemo(() => project(source), [project, source])
  const rootAgentId =
    projection.agents[0]?.id ??
    agentFlowId(props.sessionId ?? props.timeline.sessionId ?? '') ??
    'agent:unscoped'
  const sessionKey = props.sessionId ?? props.timeline.sessionId
  const directChildKey = useMemo(
    () => props.subagents.map((entry) => `${entry.kind}:${entry.id}`).join('|'),
    [props.subagents],
  )
  const hasFlowLoader = props.loadAgentFlow !== undefined
  const hasChildrenLoader = props.loadAgentChildren !== undefined
  const discoveryKey = `${sessionKey ?? ''}\u0000${rootAgentId}\u0000${directChildKey}\u0000${refreshVersion}\u0000${hasFlowLoader ? '1' : '0'}${hasChildrenLoader ? '1' : '0'}`
  const directAgents = useMemo(
    () => directAgentDescriptors(props.subagents, rootAgentId),
    [props.subagents, rootAgentId],
  )
  const initialLoading = useMemo(() => {
    const loading = new Set<string>()
    if (props.loadAgentFlow === undefined) return loading
    for (const entry of props.subagents) {
      if (entry.kind !== 'child' || loading.size >= FLOW_CHILD_AGENT_LIMIT) continue
      const agentId = agentFlowId(entry.id)
      if (agentId !== undefined) loading.add(agentId)
    }
    return loading
  }, [props.loadAgentFlow, props.subagents])
  const initialChildState = useMemo<ChildDiscoveryState>(
    () => ({
      key: discoveryKey,
      agents: directAgents,
      projections: new Map(),
      loading: initialLoading,
      errors: new Map(),
      truncated: directAgents.length > FLOW_CHILD_AGENT_LIMIT,
    }),
    [directAgents, discoveryKey, initialLoading],
  )
  const activeChildState = childState.key === discoveryKey ? childState : initialChildState

  const mergedAgents = useMemo(
    () => mergeAgentList(projection.agents, activeChildState.agents),
    [activeChildState.agents, projection.agents],
  )
  const mergedEdgesAndNodes = useMemo(() => {
    const nodes = new Map<string, AgentFlowNode>()
    const edges = new Map<string, AgentFlowEdge>()
    for (const node of projection.nodes) nodes.set(node.id, node)
    for (const edge of projection.edges) edges.set(edge.id, edge)
    for (const agent of mergedAgents) {
      const child = activeChildState.projections.get(agent.id)
      if (child === undefined) continue
      for (const node of child.nodes) if (!nodes.has(node.id)) nodes.set(node.id, node)
      for (const edge of child.edges) if (!edges.has(edge.id)) edges.set(edge.id, edge)
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()] }
  }, [activeChildState.projections, mergedAgents, projection.edges, projection.nodes])
  const mergedNodes = mergedEdgesAndNodes.nodes
  const mergedEdges = mergedEdgesAndNodes.edges
  const orderedNodes = useMemo(() => {
    const result: AgentFlowNode[] = []
    const seen = new Set<string>()
    for (const agent of mergedAgents) {
      for (const node of orderFlowNodes(mergedNodes.filter((entry) => entry.agentId === agent.id))) {
        if (seen.has(node.id)) continue
        seen.add(node.id)
        result.push(node)
      }
    }
    for (const node of orderFlowNodes(mergedNodes)) {
      if (seen.has(node.id)) continue
      seen.add(node.id)
      result.push(node)
    }
    return result
  }, [mergedAgents, mergedNodes])
  const rootOrderedNodes = useMemo(() => orderFlowNodes(projection.nodes), [projection.nodes])
  const rootEmpty = rootOrderedNodes.every((node) => node.kind === 'agent')
  const hasChildActivity = mergedNodes.some(
    (node) => node.agentId !== rootAgentId && node.kind !== 'agent' && node.kind !== 'subagent',
  )
  const empty = rootEmpty && !hasChildActivity && mergedAgents.length <= 1
  const diagram = useMemo(
    () =>
      layoutFlowDiagram(mergedNodes, mergedEdges, {
        agents: mergedAgents,
        rootAgentId,
        collapsedGroups,
        collapsedLanes,
      }),
    [collapsedGroups, collapsedLanes, mergedAgents, mergedEdges, mergedNodes, rootAgentId],
  )
  const zoomScale = zoomPercent / 100
  const diagramStyles = useMemo<{
    readonly canvas: CSSProperties
    readonly frame: CSSProperties
    readonly headers: CSSProperties
  }>(
    () => ({
      canvas: {
        gridTemplateColumns: `repeat(${diagram.columns}, ${layoutRem(FLOW_LANE_WIDTH_UNITS)})`,
        ...(diagram.rows === 0
          ? {}
          : { gridTemplateRows: `repeat(${diagram.rows}, ${layoutRem(FLOW_ROW_HEIGHT_UNITS)})` }),
        width: layoutRem(diagram.widthUnits),
        height: layoutRem(diagram.heightUnits),
        transform: `scale(${zoomScale})`,
      },
      frame: {
        width: layoutRem(diagram.widthUnits * zoomScale),
        height: layoutRem(diagram.heightUnits * zoomScale),
      },
      headers: {
        width: layoutRem(diagram.widthUnits * zoomScale),
        gridTemplateColumns: `repeat(${diagram.columns}, ${layoutRem(FLOW_LANE_WIDTH_UNITS * zoomScale)})`,
      },
    }),
    [diagram, zoomScale],
  )
  const nodeById = useMemo(() => new Map(mergedNodes.map((node) => [node.id, node])), [mergedNodes])
  const agentById = useMemo(() => new Map(mergedAgents.map((agent) => [agent.id, agent])), [mergedAgents])
  const relationsByNode = useMemo(() => {
    const relations = new Map<string, { incoming: AgentFlowEdge[]; outgoing: AgentFlowEdge[] }>()
    for (const edge of mergedEdges) {
      const outgoing = relations.get(edge.from) ?? { incoming: [], outgoing: [] }
      outgoing.outgoing.push(edge)
      relations.set(edge.from, outgoing)
      const incoming = relations.get(edge.to) ?? { incoming: [], outgoing: [] }
      incoming.incoming.push(edge)
      relations.set(edge.to, incoming)
    }
    return relations
  }, [mergedEdges])
  const presentSourceIds = useMemo(
    () => new Set(props.timeline.nodes.map((node) => node.id)),
    [props.timeline.nodes],
  )
  const childNodeIds = useMemo(() => {
    const ids = new Set<string>()
    for (const child of activeChildState.projections.values())
      for (const node of child.nodes) ids.add(node.id)
    return ids
  }, [activeChildState.projections])
  const omittedSourceIds = useMemo(() => new Set(props.omittedNodeIds ?? []), [props.omittedNodeIds])
  const selectedCandidate = selectedId === undefined ? undefined : nodeById.get(selectedId)
  const selected =
    selectedCandidate !== undefined &&
    (mode === 'list' ||
      diagram.visibleNodeIds.has(selectedCandidate.id) ||
      diagram.representativeNodeIds.has(selectedCandidate.id))
      ? selectedCandidate
      : undefined
  const selectedRelations = useMemo(
    () => (selected === undefined ? [] : relationsForNode(selected.id, relationsByNode, nodeById)),
    [nodeById, relationsByNode, selected],
  )
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current
    if (pending === undefined) return
    const button =
      pending.kind === 'group'
        ? groupToggleRefs.current.get(pending.id)
        : laneToggleRefs.current.get(pending.id)
    pendingFocusRef.current = undefined
    if (button !== undefined && button.isConnected) button.focus()
  }, [collapsedGroups, collapsedLanes, diagram])
  const clearSelectionIfHidden = useCallback(
    (nextGroups: ReadonlySet<string>, nextLanes: ReadonlySet<string>): void => {
      if (selectedId === undefined) return
      const nextLayout = layoutFlowDiagram(mergedNodes, mergedEdges, {
        agents: mergedAgents,
        rootAgentId,
        collapsedGroups: nextGroups,
        collapsedLanes: nextLanes,
      })
      if (
        nextLayout.visibleNodeIds.has(selectedId) ||
        nextLayout.representativeNodeIds.has(selectedId) ||
        mode === 'list'
      )
        return
      setSelectedId(undefined)
      selectedControlRef.current = null
    },
    [mergedAgents, mergedEdges, mergedNodes, mode, rootAgentId, selectedId],
  )
  const toggleGroup = useCallback(
    (groupId: string): void => {
      pendingFocusRef.current = { kind: 'group', id: groupId }
      const next = new Set(collapsedGroups)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      setCollapsedGroups(next)
      clearSelectionIfHidden(next, collapsedLanes)
    },
    [clearSelectionIfHidden, collapsedGroups, collapsedLanes],
  )
  const toggleLane = useCallback(
    (agentId: string): void => {
      if (agentId === rootAgentId) return
      pendingFocusRef.current = { kind: 'lane', id: agentId }
      const next = new Set(collapsedLanes)
      if (next.has(agentId)) next.delete(agentId)
      else next.add(agentId)
      setCollapsedLanes(next)
      clearSelectionIfHidden(collapsedGroups, next)
    },
    [clearSelectionIfHidden, collapsedGroups, collapsedLanes, rootAgentId],
  )
  const retryLane = useCallback((agentId: string): void => {
    const run = discoveryRunRef.current
    if (run === undefined || !run.retry(agentId)) setRefreshVersion((value) => value + 1)
  }, [])
  const refreshFlow = useCallback((): void => {
    setSelectedId(undefined)
    selectedControlRef.current = null
    setRefreshVersion((value) => value + 1)
  }, [])

  useEffect(() => {
    if (sessionKey === undefined) {
      discoveryRunRef.current?.controller.abort()
      discoveryRunRef.current = undefined
      return
    }
    const generation = ++discoveryGenerationRef.current
    const controller = new AbortController()
    const loadFlow = loadAgentFlowRef.current
    const loadChildren = loadAgentChildrenRef.current
    const key = discoveryKey
    const directAgentsForRun = directAgentDescriptors(directEntriesRef.current, rootAgentId)
    const initialLoadingForRun = new Set<string>()
    if (loadFlow !== undefined) {
      for (const entry of directEntriesRef.current) {
        if (entry.kind !== 'child' || initialLoadingForRun.size >= FLOW_CHILD_AGENT_LIMIT) continue
        const agentId = agentFlowId(entry.id)
        if (agentId !== undefined) initialLoadingForRun.add(agentId)
      }
    }
    const initialBase: ChildDiscoveryState = {
      key,
      agents: directAgentsForRun,
      projections: new Map(),
      loading: initialLoadingForRun,
      errors: new Map(),
      truncated: directAgentsForRun.length > FLOW_CHILD_AGENT_LIMIT,
    }
    const tasks: DiscoveryTask[] = []
    const tasksByAgent = new Map<string, DiscoveryTask>()
    const seenAgents = new Set<string>()
    let nextIndex = 0
    let active = 0
    let addedChildren = 0
    let boundsTruncated = initialBase.truncated
    const update = (updateState: (previous: ChildDiscoveryState) => ChildDiscoveryState): void => {
      if (controller.signal.aborted || generation !== discoveryGenerationRef.current) return
      setChildState((previous) => updateState(previous.key === key ? previous : initialBase))
    }
    const removeValue = <T,>(set: ReadonlySet<T>, value: T): Set<T> => {
      const next = new Set(set)
      next.delete(value)
      return next
    }
    const addValue = <T,>(set: ReadonlySet<T>, value: T): Set<T> => {
      const next = new Set(set)
      next.add(value)
      return next
    }
    const processTask = async (task: DiscoveryTask): Promise<void> => {
      if (controller.signal.aborted || generation !== discoveryGenerationRef.current) return
      if (loadFlow === undefined) return
      update((previous) => ({
        ...previous,
        loading: addValue(previous.loading, task.agentId),
        errors: new Map([...previous.errors].filter(([id]) => id !== task.agentId)),
      }))
      let childProjection: AgentFlowProjection | undefined
      try {
        childProjection = await loadFlow(task.rawId, controller.signal)
      } catch (error) {
        if (controller.signal.aborted || generation !== discoveryGenerationRef.current || isAbortError(error))
          return
        update((previous) => ({
          ...previous,
          loading: removeValue(previous.loading, task.agentId),
          errors: new Map(previous.errors).set(task.agentId, { kind: laneErrorKind(error) }),
        }))
        return
      }
      if (controller.signal.aborted || generation !== discoveryGenerationRef.current) return
      if (childProjection === undefined) {
        update((previous) => ({
          ...previous,
          loading: removeValue(previous.loading, task.agentId),
          errors: new Map(previous.errors).set(task.agentId, { kind: 'load' }),
        }))
        return
      }
      update((previous) => {
        const projections = new Map(previous.projections)
        projections.set(task.agentId, childProjection)
        return {
          ...previous,
          agents: mergeAgentList(previous.agents, childProjection.agents),
          projections,
          loading: removeValue(previous.loading, task.agentId),
          errors: new Map([...previous.errors].filter(([id]) => id !== task.agentId)),
        }
      })
      if (task.depth >= FLOW_MAX_AGENT_DEPTH || loadChildren === undefined) return
      let catalog: SubagentCatalog | undefined
      try {
        catalog = await loadChildren(task.rawId, controller.signal)
      } catch (error) {
        if (controller.signal.aborted || generation !== discoveryGenerationRef.current || isAbortError(error))
          return
        update((previous) => ({
          ...previous,
          errors: new Map(previous.errors).set(task.agentId, { kind: laneErrorKind(error) }),
        }))
        return
      }
      if (controller.signal.aborted || generation !== discoveryGenerationRef.current) return
      if (catalog === undefined) {
        update((previous) => ({
          ...previous,
          errors: new Map(previous.errors).set(task.agentId, { kind: 'catalogue' }),
        }))
        return
      }
      const newDescriptors: AgentFlowAgent[] = []
      const newLoading = new Set<string>()
      for (const entry of catalog.entries) {
        if (entry.kind !== 'child' && entry.kind !== 'diagnostic') continue
        if (addedChildren >= FLOW_CHILD_AGENT_LIMIT) {
          boundsTruncated = true
          break
        }
        const rawId = entry.id
        const agentId = agentFlowId(rawId)
        if (agentId === undefined || seenAgents.has(agentId)) continue
        seenAgents.add(agentId)
        addedChildren += 1
        newDescriptors.push(subagentAgentDescriptor(entry, agentId, task.agentId, task.depth + 1))
        if (entry.kind === 'child' && loadFlow !== undefined) {
          const childTask: DiscoveryTask = {
            agentId,
            rawId,
            depth: task.depth + 1,
            parentAgentId: task.agentId,
          }
          tasks.push(childTask)
          tasksByAgent.set(agentId, childTask)
          newLoading.add(agentId)
        }
      }
      if (newDescriptors.length > 0 || boundsTruncated) {
        update((previous) => {
          let loading = previous.loading
          for (const agentId of newLoading) loading = addValue(loading, agentId)
          return {
            ...previous,
            agents: mergeAgentList(previous.agents, newDescriptors),
            loading,
            truncated: previous.truncated || boundsTruncated,
          }
        })
      }
    }
    const pump = (): void => {
      if (controller.signal.aborted || generation !== discoveryGenerationRef.current) return
      while (active < FLOW_AGENT_DISCOVERY_CONCURRENCY && nextIndex < tasks.length) {
        const task = tasks[nextIndex]
        nextIndex += 1
        if (task === undefined) continue
        active += 1
        void processTask(task)
          .catch(() => undefined)
          .finally(() => {
            active -= 1
            pump()
          })
      }
    }
    const directEntries = directEntriesRef.current
    for (const entry of directEntries) {
      if (entry.kind !== 'child' && entry.kind !== 'diagnostic') continue
      const agentId = agentFlowId(entry.id)
      if (agentId === undefined || seenAgents.has(agentId)) continue
      seenAgents.add(agentId)
      addedChildren = seenAgents.size
      if (entry.kind === 'child' && loadFlow !== undefined && tasks.length < FLOW_CHILD_AGENT_LIMIT) {
        const task: DiscoveryTask = {
          agentId,
          rawId: entry.id,
          depth: 1,
          parentAgentId: rootAgentId,
        }
        tasks.push(task)
        tasksByAgent.set(agentId, task)
      }
    }
    const run: DiscoveryRun = {
      generation,
      controller,
      retry: (agentId: string): boolean => {
        const task = tasksByAgent.get(agentId)
        if (task === undefined || controller.signal.aborted || generation !== discoveryGenerationRef.current)
          return false
        tasks.push(task)
        pump()
        return true
      },
    }
    discoveryRunRef.current = run
    // An explicit Refresh also refreshes the root catalogue so a child that was
    // previously rejected as not-yet-listed can be read after the catalogue
    // update. The lane action still reports the rejection until this succeeds.
    if (refreshVersion > 0 && loadChildren !== undefined) {
      void loadChildren(sessionKey, controller.signal).catch(() => undefined)
    }
    void Promise.resolve().then(() => pump())
    return () => {
      controller.abort()
      if (discoveryRunRef.current?.generation === generation) discoveryRunRef.current = undefined
    }
  }, [discoveryKey, refreshVersion, rootAgentId, sessionKey])

  const adjustZoom = useCallback((delta: number): void => {
    setZoomPercent((previous) => clampFlowZoom(previous + delta))
  }, [])
  const resetZoom = useCallback((): void => {
    setZoomPercent(FLOW_ZOOM_DEFAULT_PERCENT)
  }, [])

  useEffect(() => {
    if (mode !== 'diagram' || empty) return
    const viewport = viewportRef.current
    if (viewport === null) return
    const handleWheel = (event: WheelEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      event.preventDefault()
      event.stopPropagation()
      if (event.deltaY === 0) return
      adjustZoom(event.deltaY < 0 ? FLOW_ZOOM_STEP_PERCENT : -FLOW_ZOOM_STEP_PERCENT)
    }
    viewport.addEventListener('wheel', handleWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', handleWheel)
  }, [adjustZoom, empty, mode])

  useEffect(() => {
    if (mode !== 'diagram' || empty) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return
      if (isEditableTarget(event.target)) return
      let delta: number | undefined
      let reset = false
      if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') {
        delta = FLOW_ZOOM_STEP_PERCENT
      } else if (event.key === '-' || event.code === 'NumpadSubtract') {
        delta = -FLOW_ZOOM_STEP_PERCENT
      } else if (event.key === '0' || event.code === 'Numpad0') {
        reset = true
      } else {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      if (reset) resetZoom()
      else if (delta !== undefined) adjustZoom(delta)
    }
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true })
  }, [adjustZoom, empty, mode, resetZoom])

  const related = useMemo<{ edgeIds: Set<string>; nodeIds: Set<string> }>(() => {
    const edgeIds = new Set<string>()
    const nodeIds = new Set<string>()
    if (selected === undefined) return { edgeIds, nodeIds }
    for (const edge of mergedEdges) {
      if (edge.from !== selected.id && edge.to !== selected.id) continue
      edgeIds.add(edge.id)
      const other: string = edge.from === selected.id ? edge.to : edge.from
      if (other !== selected.id) nodeIds.add(other)
    }
    return { edgeIds, nodeIds }
  }, [mergedEdges, selected])

  const selectNode = useCallback((nodeId: string, opener?: HTMLButtonElement): void => {
    if (opener !== undefined) selectedControlRef.current = opener
    setSelectedId(nodeId)
  }, [])

  const closeDetails = useCallback((): void => {
    const nodeId = selectedId
    setSelectedId(undefined)
    const opener = selectedControlRef.current
    selectedControlRef.current = null
    if (opener !== null && opener.isConnected) {
      opener.focus()
      return
    }
    if (nodeId === undefined) return
    const target = Array.from(
      shellRef.current?.querySelectorAll<HTMLButtonElement>('[data-flow-node-id]') ?? [],
    ).find((button) => button.dataset.flowNodeId === nodeId)
    target?.focus()
  }, [selectedId])

  const handleNodeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, nodeId: string): void => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        selectNode(nodeId, event.currentTarget)
        return
      }
      const buttons = Array.from(
        shellRef.current?.querySelectorAll<HTMLButtonElement>('[data-flow-node-id]') ?? [],
      )
      const currentIndex = buttons.indexOf(event.currentTarget)
      if (currentIndex < 0) return
      let nextIndex: number | undefined
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
        nextIndex = (currentIndex + 1) % buttons.length
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
        nextIndex = (currentIndex - 1 + buttons.length) % buttons.length
      else if (event.key === 'Home') nextIndex = 0
      else if (event.key === 'End') nextIndex = buttons.length - 1
      if (nextIndex === undefined) return
      event.preventDefault()
      buttons[nextIndex]?.focus()
    },
    [selectNode],
  )

  const showInConversation = useCallback(
    (sourceId: string): void => {
      if (!presentSourceIds.has(sourceId)) return
      props.onShowInConversation?.(sourceId)
    },
    [presentSourceIds, props],
  )

  const visibleNodeCount = empty ? 0 : orderedNodes.length
  const selectedAgentId = selected?.agentId

  return (
    <div
      ref={shellRef}
      id={props.panelId}
      role={props.panelId === undefined ? undefined : 'tabpanel'}
      aria-labelledby={props.panelLabelledBy}
      tabIndex={props.panelId === undefined ? undefined : 0}
      className="dsh-flow-shell"
    >
      <div className="dsh-flow__toolbar">
        <div className="dsh-flow__views" role="group" aria-label={t('flow.view.aria')}>
          <button
            type="button"
            className="dsh-flow__view-button"
            aria-pressed={mode === 'diagram'}
            onClick={() => setMode('diagram')}
          >
            {t('flow.view.diagram')}
          </button>
          <button
            type="button"
            className="dsh-flow__view-button"
            aria-pressed={mode === 'list'}
            onClick={() => setMode('list')}
          >
            {t('flow.view.list')}
          </button>
        </div>
        <div className="dsh-flow__zoom" role="group" aria-label={t('flow.zoom.controls')}>
          <button
            type="button"
            className="dsh-flow__zoom-button"
            aria-label={t('flow.zoom.out')}
            title={t('flow.zoom.out')}
            disabled={mode === 'list' || empty || zoomPercent <= FLOW_ZOOM_MIN_PERCENT}
            onClick={() => adjustZoom(-FLOW_ZOOM_STEP_PERCENT)}
          >
            <Icon name="remove" />
          </button>
          <span
            className="dsh-flow__zoom-value"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            aria-label={t('flow.zoom.value', { value: zoomPercent })}
          >
            {`${zoomPercent}%`}
          </span>
          <button
            type="button"
            className="dsh-flow__zoom-button"
            aria-label={t('flow.zoom.in')}
            title={t('flow.zoom.in')}
            disabled={mode === 'list' || empty || zoomPercent >= FLOW_ZOOM_MAX_PERCENT}
            onClick={() => adjustZoom(FLOW_ZOOM_STEP_PERCENT)}
          >
            <Icon name="add" />
          </button>
          <button
            type="button"
            className="dsh-flow__zoom-button"
            aria-label={t('flow.zoom.reset')}
            title={t('flow.zoom.reset')}
            disabled={mode === 'list' || empty || zoomPercent === FLOW_ZOOM_DEFAULT_PERCENT}
            onClick={resetZoom}
          >
            <Icon name="refresh" />
          </button>
        </div>
        <button
          type="button"
          className="dsh-flow__view-button dsh-flow__refresh-button"
          aria-label={t('flow.refresh')}
          title={t('flow.refresh')}
          onClick={refreshFlow}
        >
          <Icon name="refresh" />
          <span>{t('flow.refresh')}</span>
        </button>
        <span className="dsh-flow__count">{nodeCountLabel(visibleNodeCount, t)}</span>
      </div>
      {projection.truncated ? (
        <p className="dsh-flow__truncated" role="status">
          {t('flow.truncated', { nodes: AGENT_FLOW_MAX_NODES, edges: AGENT_FLOW_MAX_EDGES })}
        </p>
      ) : null}
      {diagram.lanesTruncated || activeChildState.truncated ? (
        <p className="dsh-flow__truncated" role="status">
          {t('flow.lane.truncatedLanes', { count: FLOW_MAX_AGENT_LANES })}
        </p>
      ) : null}
      <div className="dsh-flow__stage">
        <div ref={viewportRef} className="dsh-flow__viewport">
          {empty ? (
            <p className="dsh-flow__empty">{t('flow.empty')}</p>
          ) : mode === 'diagram' ? (
            <div className="dsh-flow__diagram" role="group" aria-label={t('flow.diagramAria')}>
              <p className="dsh-flow__axis-label">
                <Icon name="arrow-down" />
                <span>{t('flow.axis')}</span>
              </p>
              <div className="dsh-flow__headers" style={diagramStyles.headers}>
                {diagram.lanes.map((lane) => {
                  const agentLabel = laneAgentLabel(lane.agent, lane.root, t)
                  const laneNode =
                    lane.representativeNodeId === undefined
                      ? undefined
                      : nodeById.get(lane.representativeNodeId)
                  const laneRole = laneAgentRole(lane, nodeById)
                  const error = activeChildState.errors.get(lane.agent.id)
                  const loading = activeChildState.loading.has(lane.agent.id)
                  const truncated =
                    !lane.root && activeChildState.projections.get(lane.agent.id)?.truncated === true
                  const indent = `calc(var(--dsh-space-2) + ${Math.min(lane.depth, 8)} * var(--dsh-space-2))`
                  return (
                    <div
                      key={lane.agent.id}
                      className="dsh-flow__lane-head"
                      data-flow-lane={lane.agent.id}
                      data-flow-lane-head={lane.agent.id}
                      data-flow-lane-depth={lane.depth}
                      data-flow-lane-column={lane.column}
                      data-flow-role={laneRole}
                      {...(selectedAgentId === lane.agent.id ? { 'data-related': 'true' } : {})}
                      style={{ gridColumn: lane.column + 1 }}
                    >
                      <div className="dsh-flow__lane-head-top" style={{ paddingInlineStart: indent }}>
                        {lane.representativeNodeId === undefined || laneNode === undefined ? (
                          <span className="dsh-flow__lane-identity" title={agentLabel}>
                            <Icon name={laneAgentIcon(laneRole)} />
                            <span>{agentLabel}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="dsh-flow__lane-identity"
                            data-flow-lane-details={lane.representativeNodeId}
                            aria-pressed={selectedId === lane.representativeNodeId}
                            aria-label={t('flow.lane.details', { agent: agentLabel })}
                            title={agentLabel}
                            onClick={(event) => selectNode(lane.representativeNodeId!, event.currentTarget)}
                          >
                            <Icon name={laneAgentIcon(laneRole)} />
                            <span>{agentLabel}</span>
                          </button>
                        )}
                        {lane.root ? null : (
                          <button
                            type="button"
                            className="dsh-flow__lane-toggle"
                            data-flow-lane-toggle={lane.agent.id}
                            aria-expanded={!lane.collapsed}
                            aria-label={
                              lane.collapsed
                                ? t('flow.lane.expand', { agent: agentLabel })
                                : t('flow.lane.collapse', { agent: agentLabel })
                            }
                            title={
                              lane.collapsed
                                ? t('flow.lane.expand', { agent: agentLabel })
                                : t('flow.lane.collapse', { agent: agentLabel })
                            }
                            ref={(element) => {
                              if (element === null) laneToggleRefs.current.delete(lane.agent.id)
                              else laneToggleRefs.current.set(lane.agent.id, element)
                            }}
                            onClick={() => toggleLane(lane.agent.id)}
                          >
                            <Icon name={lane.collapsed ? 'chevron-right' : 'chevron-down'} />
                          </button>
                        )}
                      </div>
                      <div className="dsh-flow__lane-meta" style={{ paddingInlineStart: indent }}>
                        {lane.agent.status === undefined ? null : (
                          <span className="dsh-flow__lane-status">{statusLabel(lane.agent.status, t)}</span>
                        )}
                        {loading ? (
                          <span className="dsh-flow__lane-state" role="status">
                            {t('flow.lane.loading')}
                          </span>
                        ) : null}
                        {truncated ? (
                          <span className="dsh-flow__lane-note">{t('flow.lane.truncated')}</span>
                        ) : null}
                        {error === undefined ? null : (
                          <span className="dsh-flow__lane-error" role="alert">
                            {laneErrorText(error.kind, t)}{' '}
                            <button
                              type="button"
                              className="dsh-flow__lane-retry"
                              aria-label={t('flow.lane.retryAgent', { agent: agentLabel })}
                              title={t('flow.lane.retryAgent', { agent: agentLabel })}
                              onClick={() => retryLane(lane.agent.id)}
                            >
                              {t('flow.lane.retry')}
                            </button>
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="dsh-flow__canvas-frame" style={diagramStyles.frame}>
                <div className="dsh-flow__canvas" style={diagramStyles.canvas}>
                  {diagram.lanes.map((lane) => (
                    <div
                      key={`lane-background:${lane.agent.id}`}
                      className={`dsh-flow__lane-bg${lane.root ? ' dsh-flow__lane-bg--root' : ''}${lane.collapsed ? ' dsh-flow__lane-bg--collapsed' : ''}`}
                      aria-hidden="true"
                      data-flow-lane={lane.agent.id}
                      data-flow-lane-depth={lane.depth}
                      data-flow-lane-column={lane.column}
                      {...(selectedAgentId === lane.agent.id ? { 'data-related': 'true' } : {})}
                      style={{
                        left: layoutRem(lane.column * FLOW_LANE_WIDTH_UNITS),
                        top: 0,
                        width: layoutRem(FLOW_LANE_WIDTH_UNITS),
                        height: layoutRem(diagram.heightUnits),
                      }}
                    />
                  ))}
                  {diagram.groups.map((group) => (
                    <div
                      key={`group-background:${group.id}`}
                      className="dsh-flow__group"
                      aria-hidden="true"
                      data-flow-group={group.id}
                      data-flow-group-depth={group.depth}
                      style={{
                        left: layoutRem(group.x),
                        top: layoutRem(group.y),
                        width: layoutRem(group.width),
                        height: layoutRem(group.height),
                      }}
                    />
                  ))}
                  <svg
                    className="dsh-flow__edges"
                    viewBox={`0 0 ${diagram.widthUnits} ${diagram.heightUnits}`}
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <defs>
                      <marker
                        id={markerId}
                        viewBox="0 0 8 8"
                        refX="7"
                        refY="4"
                        markerWidth="8"
                        markerHeight="8"
                        markerUnits="userSpaceOnUse"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 0 L 8 4 L 0 8 z" className="dsh-flow__edge-arrow" />
                      </marker>
                      <marker
                        id={relatedMarkerId}
                        viewBox="0 0 8 8"
                        refX="7"
                        refY="4"
                        markerWidth="8"
                        markerHeight="8"
                        markerUnits="userSpaceOnUse"
                        orient="auto-start-reverse"
                      >
                        <path
                          d="M 0 0 L 8 4 L 0 8 z"
                          className="dsh-flow__edge-arrow dsh-flow__edge-arrow--related"
                        />
                      </marker>
                    </defs>
                    {diagram.edges.map(({ edge, path }) => {
                      const isRelated = related.edgeIds.has(edge.id)
                      return (
                        <g
                          key={edge.id}
                          className={`dsh-flow__edge${isRelated ? ' dsh-flow__edge--related' : ''}`}
                          data-flow-edge={edge.id}
                          data-flow-kind={edge.kind}
                          data-flow-from={edge.from}
                          data-flow-to={edge.to}
                          {...(isRelated ? { 'data-related': 'true' } : {})}
                        >
                          <title>
                            {t('flow.edgeLabel', {
                              from: nodeDisplayName(nodeById.get(edge.from), t),
                              to: nodeDisplayName(nodeById.get(edge.to), t),
                              relation: relationLabel(edge.kind, t),
                            })}
                          </title>
                          <path
                            className="dsh-flow__edge-path"
                            d={path}
                            markerEnd={`url(#${isRelated ? relatedMarkerId : markerId})`}
                          />
                        </g>
                      )
                    })}
                    {diagram.lineageEdges.map((lineage) => {
                      const parent = agentById.get(lineage.parentId)
                      const child = agentById.get(lineage.childId)
                      const fromLabel =
                        parent === undefined
                          ? t('flow.unknown')
                          : laneAgentLabel(parent, parent.id === rootAgentId, t)
                      const toLabel =
                        child === undefined
                          ? t('flow.unknown')
                          : laneAgentLabel(child, child.id === rootAgentId, t)
                      const isRelated =
                        selectedAgentId === lineage.parentId || selectedAgentId === lineage.childId
                      return (
                        <g
                          key={lineage.id}
                          className={`dsh-flow__edge dsh-flow__lineage${isRelated ? ' dsh-flow__edge--related' : ''}`}
                          data-flow-lineage={lineage.id}
                          data-flow-kind={lineage.kind}
                          data-flow-from-agent={lineage.parentId}
                          data-flow-to-agent={lineage.childId}
                          {...(isRelated ? { 'data-related': 'true' } : {})}
                        >
                          <title>
                            {t('flow.edgeLabel', {
                              from: fromLabel,
                              to: toLabel,
                              relation: relationLabel(lineage.kind, t),
                            })}
                          </title>
                          <path
                            className="dsh-flow__edge-path"
                            d={lineage.path}
                            markerEnd={`url(#${isRelated ? relatedMarkerId : markerId})`}
                          />
                        </g>
                      )
                    })}
                  </svg>
                  {diagram.groups.map((group) => {
                    const root = group.root
                    const expanded = !group.collapsed
                    const groupName = nodeDisplayName(root, t)
                    const label = t('flow.groupLabel', {
                      kind: kindLabel(root.kind, t),
                      name: groupName,
                    })
                    const toggleLabel = expanded
                      ? t('flow.group.collapse', { group: label })
                      : t('flow.group.expand', { group: label })
                    return (
                      <div
                        key={`group-header:${group.id}`}
                        className="dsh-flow__group-header"
                        data-flow-group={group.id}
                        data-flow-group-depth={group.depth}
                        data-flow-role={root.role}
                        style={{
                          left: layoutRem(group.x + FLOW_GROUP_HEADER_INSET_UNITS),
                          top: layoutRem(group.y + FLOW_GROUP_HEADER_TOP_INSET_UNITS),
                          width: layoutRem(group.width - 2 * FLOW_GROUP_HEADER_INSET_UNITS),
                          height: layoutRem(FLOW_GROUP_HEADER_HEIGHT_UNITS),
                        }}
                      >
                        <span className="dsh-flow__group-label" title={label}>
                          <Icon name={ROLE_ICON[root.role]} />
                          <span>{label}</span>
                        </span>
                        <button
                          type="button"
                          className="dsh-flow__group-toggle"
                          data-flow-group-toggle={group.id}
                          aria-expanded={expanded}
                          aria-label={toggleLabel}
                          title={toggleLabel}
                          ref={(element) => {
                            if (element === null) groupToggleRefs.current.delete(group.id)
                            else groupToggleRefs.current.set(group.id, element)
                          }}
                          onClick={() => toggleGroup(group.id)}
                        >
                          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} />
                        </button>
                      </div>
                    )
                  })}
                  {diagram.placements.map((placement) => (
                    <FlowNodeButton
                      key={placement.node.id}
                      node={placement.node}
                      column={placement.column}
                      row={placement.row}
                      selected={selectedId === placement.node.id}
                      related={related.nodeIds.has(placement.node.id)}
                      locale={locale}
                      t={t}
                      onSelect={selectNode}
                      onKeyDown={handleNodeKeyDown}
                    />
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="dsh-flow__list-wrap" role="group" aria-label={t('flow.listAria')}>
              <ol className="dsh-flow__list">
                {orderedNodes.map((node) => {
                  const agent = agentById.get(node.agentId)
                  const agentLabel =
                    agent === undefined ? node.agentId : laneAgentLabel(agent, agent.id === rootAgentId, t)
                  return (
                    <FlowListRow
                      key={node.id}
                      node={node}
                      agentLabel={agentLabel}
                      selected={selectedId === node.id}
                      related={related.nodeIds.has(node.id)}
                      locale={locale}
                      t={t}
                      relationLines={relationLines(node.id, relationsByNode, nodeById, t)}
                      onSelect={selectNode}
                      onKeyDown={handleNodeKeyDown}
                    />
                  )
                })}
              </ol>
            </div>
          )}
        </div>
        {selected === undefined ? null : (
          <FlowDetails
            node={selected}
            agentLabel={(() => {
              const agent = agentById.get(selected.agentId)
              return agent === undefined
                ? selected.agentId
                : laneAgentLabel(agent, agent.id === rootAgentId, t)
            })()}
            childSource={childNodeIds.has(selected.id)}
            locale={locale}
            t={t}
            relations={selectedRelations}
            sourcePresent={selected.sourceId !== undefined && presentSourceIds.has(selected.sourceId)}
            sourceOmitted={selected.sourceId !== undefined && omittedSourceIds.has(selected.sourceId)}
            canShow={
              selected.sourceId !== undefined &&
              props.onShowInConversation !== undefined &&
              !childNodeIds.has(selected.id)
            }
            onShowInConversation={showInConversation}
            onClose={closeDetails}
          />
        )}
      </div>
    </div>
  )
})

const FlowNodeButton = memo(function FlowNodeButton(props: {
  readonly node: AgentFlowNode
  readonly column: number
  readonly row: number
  readonly selected: boolean
  readonly related: boolean
  readonly locale: Locale
  readonly t: Translate
  readonly onSelect: (nodeId: string, opener?: HTMLButtonElement) => void
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>, nodeId: string) => void
}): ReactElement {
  const { node, t, locale } = props
  const time = flowNodeTime(node)
  const label = baseNodeLabel(node, t)
  const displayLabel = nodeDisplayName(node, t)
  return (
    <button
      className="dsh-flow__node"
      type="button"
      data-flow-role={node.role}
      data-flow-node-id={node.id}
      data-flow-agent-id={node.agentId}
      {...(node.shortId === undefined ? {} : { 'data-flow-short-id': node.shortId })}
      {...(props.related ? { 'data-related': 'true' } : {})}
      style={{ gridColumn: props.column + 1, gridRow: props.row + 1 }}
      aria-pressed={props.selected}
      onClick={(event) => props.onSelect(node.id, event.currentTarget)}
      onKeyDown={(event) => props.onKeyDown(event, node.id)}
    >
      <span className="dsh-flow__node-role">
        <Icon name={ROLE_ICON[node.role]} />
        <span>{roleLabel(node.role, t)}</span>
      </span>
      <span className="dsh-flow__node-label" title={displayLabel}>
        {label}
        {node.shortId === undefined ? null : <span className="dsh-flow__node-id"> · {node.shortId}</span>}
      </span>
      <span className="dsh-flow__node-meta">
        <span className="dsh-flow__node-kind">{kindLabel(node.kind, t)}</span>
        <span className="dsh-flow__node-status">{statusLabel(node.status, t)}</span>
        <span className="dsh-flow__node-time">
          {time === undefined ? t('flow.unknown') : formatFlowTime(time, locale, t)}
        </span>
      </span>
    </button>
  )
})

const FlowListRow = memo(function FlowListRow(props: {
  readonly node: AgentFlowNode
  readonly agentLabel: string
  readonly selected: boolean
  readonly related: boolean
  readonly locale: Locale
  readonly t: Translate
  readonly relationLines: readonly string[]
  readonly onSelect: (nodeId: string, opener?: HTMLButtonElement) => void
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>, nodeId: string) => void
}): ReactElement {
  const { node, t, locale } = props
  const facts = flowFacts(node, locale, t, props.agentLabel)
  return (
    <li
      className="dsh-flow__list-item"
      data-flow-role={node.role}
      data-selected={props.selected}
      {...(props.related ? { 'data-related': 'true' } : {})}
    >
      <button
        className="dsh-flow__list-row"
        type="button"
        data-flow-node-id={node.id}
        aria-pressed={props.selected}
        onClick={(event) => props.onSelect(node.id, event.currentTarget)}
        onKeyDown={(event) => props.onKeyDown(event, node.id)}
      >
        <span className="dsh-flow__list-role">
          <Icon name={ROLE_ICON[node.role]} />
          <span>{roleLabel(node.role, t)}</span>
          <span>{kindLabel(node.kind, t)}</span>
        </span>
        <span className="dsh-flow__list-label">{nodeDisplayName(node, t)}</span>
        <span className="dsh-flow__list-meta">
          {facts.map((fact) => (
            <span key={fact.key}>
              {fact.label}: {fact.value}
            </span>
          ))}
        </span>
      </button>
      <p className="dsh-flow__list-relations">
        {t('flow.relations')}:{' '}
        {props.relationLines.length === 0 ? t('flow.noRelations') : props.relationLines.join(' · ')}
      </p>
    </li>
  )
})

function FlowDetails(props: {
  readonly node: AgentFlowNode
  readonly agentLabel: string
  readonly childSource: boolean
  readonly locale: Locale
  readonly t: Translate
  readonly relations: readonly FlowRelationView[]
  readonly sourcePresent: boolean
  readonly sourceOmitted: boolean
  readonly canShow: boolean
  readonly onShowInConversation: (sourceId: string) => void
  readonly onClose: () => void
}): ReactElement {
  const { node, t, locale } = props
  const asideRef = useRef<HTMLElement>(null)
  useEffect(() => {
    asideRef.current?.focus()
  }, [])
  const sourceId = node.sourceId
  const linkNote = props.childSource
    ? t('flow.childSourceUnavailable')
    : sourceId === undefined
      ? t('flow.noSourceNode')
      : !props.sourcePresent
        ? t('flow.sourceUnavailable')
        : undefined
  const canShow = props.canShow && !props.childSource && sourceId !== undefined && props.sourcePresent
  const facts = flowFacts(node, locale, t, props.agentLabel)
  const displayName = nodeDisplayName(node, t)
  return (
    <aside
      ref={asideRef}
      tabIndex={-1}
      className="dsh-flow__details"
      role="region"
      aria-label={t('flow.detailsAria', { node: displayName })}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        props.onClose()
      }}
    >
      <header className="dsh-flow__details-header">
        <h4 className="dsh-flow__details-title" data-flow-role={node.role}>
          <Icon name={ROLE_ICON[node.role]} />
          <span>{displayName}</span>
          <span className="dsh-flow__details-status">{statusLabel(node.status, t)}</span>
        </h4>
        <button
          type="button"
          className="dsh-icon-button"
          aria-label={t('flow.closeDetails')}
          title={t('flow.closeDetails')}
          onClick={props.onClose}
        >
          <Icon name="close" />
        </button>
      </header>
      <dl className="dsh-flow__facts">
        {facts.map((fact) => (
          <Fragment key={fact.key}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </Fragment>
        ))}
      </dl>
      <div className="dsh-flow__relations" role="group" aria-label={t('flow.relations')}>
        <h4>{t('flow.relations')}</h4>
        {props.relations.length === 0 ? (
          <p className="dsh-flow__details-note">{t('flow.noRelations')}</p>
        ) : (
          <ul>
            {props.relations.map((relation) => (
              <li key={relation.key}>
                {t('flow.relationItem', {
                  direction: relation.direction === 'incoming' ? t('flow.incoming') : t('flow.outgoing'),
                  relation: relationLabel(relation.edge.kind, t),
                  peer: peerLabel(relation.peer, t),
                })}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="dsh-flow__details-actions">
        <button
          type="button"
          className="dsh-button dsh-button--secondary dsh-button--compact"
          disabled={!canShow}
          onClick={() => {
            if (sourceId !== undefined) props.onShowInConversation(sourceId)
          }}
        >
          {t('flow.showInConversation')}
        </button>
      </div>
      {linkNote === undefined ? null : <p className="dsh-flow__details-note">{linkNote}</p>}
      {sourceId !== undefined && props.sourcePresent && props.sourceOmitted ? (
        <p className="dsh-flow__details-note">{t('flow.sourceOmitted')}</p>
      ) : null}
    </aside>
  )
}
