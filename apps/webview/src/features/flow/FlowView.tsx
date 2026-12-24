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
  AGENT_FLOW_MAX_AGENTS,
  AGENT_FLOW_MAX_EDGES,
  AGENT_FLOW_MAX_NODES,
  agentFlowId,
  sanitizeAgentFlowLabel,
  buildAgentFlowPayload,
  createAgentFlowProjector,
  type AgentFlowAgent,
  type AgentFlowEdge,
  type AgentFlowNode,
  type AgentFlowPayload,
  type AgentFlowProjection,
  type AgentFlowRole,
  type AgentFlowSource,
  type TimelineNode,
  type TimelineState,
} from '@dsh-vscode/timeline'

import { useI18n, type Locale, type Translate } from '../../i18n.js'
import { Icon, type IconName } from '../../ui/Icon.js'
import { presetDisplayName } from '../settings/preset-display.js'
import { formatSubagentDuration } from '../subagents/subagent-display.js'
import {
  clampFlowZoom,
  FLOW_MAX_AGENT_DEPTH,
  FLOW_MAX_CHILD_AGENTS,
  FLOW_ZOOM_DEFAULT_PERCENT,
  FLOW_ZOOM_MAX_PERCENT,
  FLOW_ZOOM_MIN_PERCENT,
  FLOW_ZOOM_STEP_PERCENT,
  flowNodeTime,
  layoutFlowGraph,
  layoutRem,
  type FlowCardPlacement,
  type FlowContainerPlacement,
} from './flow-layout.js'
import './flow.css'

type FlowPresentationRole = AgentFlowRole | 'turn' | 'user'

const ROLE_ICON: Record<FlowPresentationRole, IconName> = {
  agent: 'person',
  model: 'model',
  tool: 'tool',
  subagent: 'branch',
  workflow: 'plan',
  team: 'users',
  turn: 'clock',
  user: 'conversation-start',
}

const FLOW_AGENT_DISCOVERY_CONCURRENCY = 4
const FLOW_CHILD_AGENT_LIMIT = FLOW_MAX_CHILD_AGENTS

type FlowViewMode = 'diagram' | 'list'
type ChildErrorKind = 'catalogue' | 'unavailable' | 'load'

interface ChildError {
  readonly kind: ChildErrorKind
}

interface ChildDiscoveryState {
  readonly key: string
  readonly agents: readonly AgentFlowAgent[]
  readonly projections: ReadonlyMap<string, AgentFlowProjection>
  readonly loading: ReadonlySet<string>
  readonly errors: ReadonlyMap<string, ChildError>
  readonly truncated: boolean
  readonly depthLimited?: boolean
}

interface DiscoveryTask {
  readonly agentId: string
  readonly rawId: string
  readonly depth: number
  readonly hasChildren: boolean
}

interface DiscoveryRun {
  readonly generation: number
  readonly controller: AbortController
  retry(agentId: string): boolean
}

interface ChildRowStatus {
  readonly agentId: string
  readonly loading: boolean
  readonly error?: ChildError
  readonly truncated: boolean
  readonly agentLabel: string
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
  readonly loadAgentPayload?: (
    sessionId: string,
    sourceId: string,
    signal?: AbortSignal,
  ) => Promise<AgentFlowPayload | undefined>
  readonly loadFullNode?: (nodeId: string, signal?: AbortSignal) => Promise<TimelineNode>
  readonly onShowInConversation?: ((sourceId: string) => void) | undefined
}

type FlowPayloadView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly payload: AgentFlowPayload | undefined }

interface FlowPayloadTarget {
  readonly key: string
  readonly mode: 'local' | 'full' | 'child' | 'unavailable'
  readonly sourceId: string
  readonly childSessionId?: string
  readonly node?: TimelineNode
}

interface CachedPayload {
  readonly version: TimelineNode | AgentFlowProjection | undefined
  readonly payload: AgentFlowPayload | undefined
}
const EMPTY_PAYLOAD_CACHE: ReadonlyMap<string, CachedPayload> = new Map()
const AGENT_CONTEXT_NODE_KINDS: ReadonlySet<AgentFlowNode['kind']> = new Set([
  'agent',
  'subagent',
  'workflow-member',
  'team-member',
])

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

function presentationRoleForNode(node: AgentFlowNode): FlowPresentationRole {
  if (node.kind === 'turn') return 'turn'
  if (node.kind === 'user') return 'user'
  return node.role
}

function roleLabel(role: FlowPresentationRole, t: Translate): string {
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

function formatFlowTime(value: number | undefined, locale: Locale, t: Translate, compact = false): string {
  if (value === undefined || !Number.isFinite(new Date(value).getTime())) return t('flow.unknown')
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    ...(compact ? { hourCycle: 'h23' as const } : { dateStyle: 'medium' as const }),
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

function formatFlowDuration(duration: number, t: Translate): string {
  return duration > 0 && duration < 1000
    ? t('flow.durationMs', { ms: duration })
    : formatSubagentDuration(duration, t)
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
  if (duration !== undefined) add('duration', 'flow.fact.duration', formatFlowDuration(duration, t))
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

function peerLabel(
  peer: AgentFlowNode | undefined,
  t: Translate,
  labelForNode: (node: AgentFlowNode) => string,
): string {
  if (peer === undefined) return t('flow.unknown')
  return `${roleLabel(presentationRoleForNode(peer), t)} · ${labelForNode(peer)} [${peer.id}]`
}

function relationLines(
  nodeId: string,
  relationsByNode: ReadonlyMap<string, FlowRelations>,
  nodeById: ReadonlyMap<string, AgentFlowNode>,
  t: Translate,
  labelForNode: (node: AgentFlowNode) => string,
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
      peer: peerLabel(view.peer, t, labelForNode),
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

function resolvedPresetLabel(
  preset: string | undefined,
  presets: readonly AgentPresetDescriptor[] | undefined,
  t: Translate,
): string | undefined {
  const presetId = preset?.trim()
  if (presetId === undefined || presetId === '') return undefined
  const descriptor = presets?.find((entry) => entry.id === presetId)
  return descriptor === undefined ? presetId : presetDisplayName(descriptor, t)
}

function agentDisplayLabel(
  agent: AgentFlowAgent,
  root: boolean,
  presets: readonly AgentPresetDescriptor[] | undefined,
  t: Translate,
): string {
  const parts: string[] = []
  const presetLabel = resolvedPresetLabel(agent.preset, presets, t)
  const candidates = root ? [presetLabel, agent.label, agent.name] : [presetLabel, agent.name, agent.label]
  for (const candidate of candidates) {
    const value = candidate?.trim()
    if (value === undefined || value === '' || parts.includes(value)) continue
    parts.push(value)
  }
  const label = sanitizeAgentFlowLabel(parts.join(' · '))
  if (label !== undefined) return label
  if (root) return t('flow.label.rootAgent')
  return sanitizeAgentFlowLabel(agent.sourceId) ?? t('flow.label.childAgent')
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
  const name = sanitizeAgentFlowLabel(entry.name)
  const label = sanitizeAgentFlowLabel(entry.label)
  return {
    id: agentId,
    parentId,
    ...(name === undefined ? {} : { name }),
    ...(label === undefined ? {} : { label }),
    status: entry.mode === 'external' ? 'unavailable' : entry.activity === 'running' ? 'running' : 'inactive',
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
    ...((existing.preset ?? incoming.preset) === undefined
      ? {}
      : { preset: existing.preset ?? incoming.preset }),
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

function childErrorKind(error: unknown): ChildErrorKind {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code
    if (code === 'PERMISSION_DENIED' || code === 'DSH_NOT_FOUND') return 'catalogue'
    if (code === 'CAPABILITY_UNAVAILABLE') return 'unavailable'
  }
  return 'load'
}

function childErrorText(kind: ChildErrorKind, t: Translate): string {
  if (kind === 'catalogue') return t('flow.child.error.catalogue')
  if (kind === 'unavailable') return t('flow.child.error.unavailable')
  return t('flow.child.error.load')
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function isReadableChild(entry: SubagentView | SubagentDiagnosticView): entry is SubagentView {
  return entry.kind === 'child' && entry.mode !== 'external'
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
 * Flow tab: a deterministic causal node-link graph. Model and tool cards are
 * the primitive nodes; agent invocations render as containing context
 * rectangles with nested sub-graphs and orthogonal causal arrows between
 * nodes and containers. Contexts collapse with focus restoration, zoom is
 * bounded, and an accessible nested list alternative and details pane share
 * the same safe projection. Only the selected node lazily reads its bounded
 * payload into the details pane; the transcript link stays available.
 */
export const FlowView = memo(function FlowView(props: FlowViewProps): ReactElement {
  const { t, locale } = useI18n()
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [searchDraft, setSearchDraft] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchCollapsedIds, setSearchCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())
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
  const [payloadCache, setPayloadCache] = useState<{
    readonly discoveryKey: string | undefined
    readonly entries: ReadonlyMap<string, CachedPayload>
  }>(() => ({ discoveryKey: undefined, entries: EMPTY_PAYLOAD_CACHE }))
  const [payloadErrorKey, setPayloadErrorKey] = useState<string | undefined>()
  const [payloadRetryVersion, setPayloadRetryVersion] = useState(0)
  const previousSessionRef = useRef(props.sessionId)
  const selectedControlRef = useRef<HTMLButtonElement | null>(null)
  const pendingFocusRef = useRef<string | undefined>(undefined)
  const rawMarkerId = useId()
  const markerId = `dsh-flow-arrow-${rawMarkerId.replace(/[^A-Za-z0-9_-]/gu, '')}`
  const relatedMarkerId = `${markerId}-related`
  const shellRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const directEntriesRef = useRef(props.subagents)
  directEntriesRef.current = props.subagents
  const loadAgentFlowRef = useRef(props.loadAgentFlow)
  loadAgentFlowRef.current = props.loadAgentFlow
  const loadAgentChildrenRef = useRef(props.loadAgentChildren)
  loadAgentChildrenRef.current = props.loadAgentChildren
  const loadAgentPayloadRef = useRef(props.loadAgentPayload)
  loadAgentPayloadRef.current = props.loadAgentPayload
  const loadFullNodeRef = useRef(props.loadFullNode)
  loadFullNodeRef.current = props.loadFullNode
  const discoveryGenerationRef = useRef(0)
  const discoveryRunRef = useRef<DiscoveryRun | undefined>(undefined)
  const payloadGenerationRef = useRef(0)
  const payloadTargetRef = useRef<FlowPayloadTarget | undefined>(undefined)

  useEffect(() => {
    if (previousSessionRef.current === props.sessionId) return
    previousSessionRef.current = props.sessionId
    setSelectedId(undefined)
    setCollapsedIds(new Set())
    setSearchDraft('')
    setSearchQuery('')
    setSearchCollapsedIds(new Set())
    setZoomPercent(FLOW_ZOOM_DEFAULT_PERCENT)
    selectedControlRef.current = null
    pendingFocusRef.current = undefined
  }, [props.sessionId])

  const sessionKey = props.sessionId ?? props.timeline.sessionId
  useEffect(() => {
    setPayloadCache({ discoveryKey: undefined, entries: EMPTY_PAYLOAD_CACHE })
    setPayloadErrorKey(undefined)
  }, [sessionKey])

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
  const directChildKey = useMemo(
    () =>
      JSON.stringify(
        props.subagents.map((entry) => [
          entry.id,
          entry.kind === 'child' ? [entry.mode, entry.hasChildren] : entry.kind,
        ]),
      ),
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
      if (!isReadableChild(entry) || loading.size >= FLOW_CHILD_AGENT_LIMIT) continue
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
      truncated: props.subagents.filter(isReadableChild).length > FLOW_CHILD_AGENT_LIMIT,
    }),
    [directAgents, discoveryKey, initialLoading, props.subagents],
  )
  const activeChildState = childState.key === discoveryKey ? childState : initialChildState

  const graph = useMemo(() => {
    const agents = mergeAgentList(projection.agents, activeChildState.agents)
    const merged = agents.slice(0, AGENT_FLOW_MAX_AGENTS)
    const agentIds = new Set(merged.map((agent) => agent.id))
    // Reserve a visible spawn per child, including synthetic containers.
    const pending = new Set(agentIds)
    pending.delete(rootAgentId)
    const nodes = new Map<string, AgentFlowNode>()
    const edges = new Map<string, AgentFlowEdge>()
    const childNodeIds = new Set<string>()
    let truncated = agents.length !== merged.length
    const include = (part: AgentFlowProjection, owner?: string): void => {
      // Agent and spawn references link sessions. Other ids are session-local.
      const ids = new Map<string, string>()
      for (const node of part.nodes) {
        const id =
          owner === undefined || node.kind === 'agent' || node.kind === 'subagent'
            ? node.id
            : `${node.id}~${owner}`
        ids.set(node.id, id)
        if (nodes.has(id)) continue
        if (node.kind === 'subagent' || node.kind === 'workflow-member') pending.delete(node.agentId)
        if (!agentIds.has(node.agentId) || nodes.size + pending.size >= AGENT_FLOW_MAX_NODES) {
          truncated = true
          continue
        }
        nodes.set(id, id === node.id ? node : { ...node, id })
        if (owner !== undefined) childNodeIds.add(id)
      }
      for (const edge of part.edges) {
        const from = ids.get(edge.from) ?? edge.from
        const to = ids.get(edge.to) ?? edge.to
        if (!nodes.has(from) || !nodes.has(to)) continue
        const id = owner === undefined ? edge.id : `${edge.id}~${owner}`
        if (edges.size >= AGENT_FLOW_MAX_EDGES) {
          truncated = true
          break
        }
        edges.set(id, { ...edge, id, from, to })
      }
    }
    include(projection)
    for (const agent of merged) {
      const child = activeChildState.projections.get(agent.id)
      if (child !== undefined) include(child, agent.id)
    }
    return { agents: merged, nodes: [...nodes.values()], edges: [...edges.values()], childNodeIds, truncated }
  }, [projection, activeChildState.agents, activeChildState.projections, rootAgentId])
  const { agents: mergedAgents, nodes: mergedNodes, edges: mergedEdges, childNodeIds } = graph
  const agentById = useMemo(() => new Map(mergedAgents.map((agent) => [agent.id, agent])), [mergedAgents])
  const displayLabelForNode = useCallback(
    (node: AgentFlowNode): string => {
      const agent = agentById.get(node.agentId)
      if (agent === undefined) return nodeDisplayName(node, t)
      const hasIdentity =
        agent.preset !== undefined ||
        agent.name !== undefined ||
        agent.label !== undefined ||
        agent.sourceId !== undefined
      if (!hasIdentity) return nodeDisplayName(node, t)
      if (node.kind === 'agent') return agentDisplayLabel(agent, agent.id === rootAgentId, props.presets, t)
      if (node.agentId !== rootAgentId && AGENT_CONTEXT_NODE_KINDS.has(node.kind))
        return agentDisplayLabel(agent, false, props.presets, t)
      return nodeDisplayName(node, t)
    },
    [agentById, props.presets, rootAgentId, t],
  )
  const baseLayout = useMemo(
    () => layoutFlowGraph(mergedNodes, mergedEdges, { agents: mergedAgents, rootAgentId }),
    [mergedAgents, mergedEdges, mergedNodes, rootAgentId],
  )
  const computeSearchMatchIds = useCallback(
    (query: string): ReadonlySet<string> => {
      const needle = query.toLocaleLowerCase()
      const matches = new Set<string>()
      for (const node of baseLayout.displayNodes) {
        if (displayLabelForNode(node).toLocaleLowerCase().includes(needle)) matches.add(node.id)
      }
      return matches
    },
    [baseLayout.displayNodes, displayLabelForNode],
  )
  const searchActive = searchQuery !== ''
  const searchMatchIds = useMemo(
    () => (searchQuery === '' ? undefined : computeSearchMatchIds(searchQuery)),
    [computeSearchMatchIds, searchQuery],
  )
  const statusHeightByAgent = useMemo(() => {
    const heights = new Map<string, number>()
    for (const agent of mergedAgents) {
      const id = agent.id
      const title = agentDisplayLabel(agent, id === rootAgentId, props.presets, t)
      const height =
        (title.replace(/[^\x20-\x7e]/gu, 'xx').length > 26 ? 12 : 0) +
        (activeChildState.loading.has(id) ? 14 : 0) +
        (activeChildState.errors.has(id) ? 32 : 0) +
        (activeChildState.projections.get(id)?.truncated ? 22 : 0)
      if (height > 0) heights.set(id, height)
    }
    return heights
  }, [activeChildState, mergedAgents, props.presets, rootAgentId, t])
  const graphLayout = useMemo(
    () =>
      layoutFlowGraph(mergedNodes, mergedEdges, {
        agents: mergedAgents,
        statusHeightByAgent,
        rootAgentId,
        collapsedIds,
        ...(searchMatchIds === undefined ? {} : { searchMatchIds }),
        ...(searchActive ? { searchCollapsedIds } : {}),
      }),
    [
      collapsedIds,
      statusHeightByAgent,
      mergedAgents,
      mergedEdges,
      mergedNodes,
      rootAgentId,
      searchActive,
      searchCollapsedIds,
      searchMatchIds,
    ],
  )
  const empty = baseLayout.displayNodes.length === 0
  const nodeById = useMemo(() => {
    const nodes = new Map<string, AgentFlowNode>()
    for (const node of mergedNodes) nodes.set(node.id, node)
    for (const node of graphLayout.displayNodes) nodes.set(node.id, node)
    return nodes
  }, [mergedNodes, graphLayout.displayNodes])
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
  const timelineNodeById = useMemo(() => {
    const byId = new Map<string, TimelineNode>()
    for (const node of props.timeline.nodes) byId.set(node.id, node)
    return byId
  }, [props.timeline.nodes])
  const presentSourceIds = useMemo(() => new Set(timelineNodeById.keys()), [timelineNodeById])
  const omittedSourceIds = useMemo(() => new Set(props.omittedNodeIds ?? []), [props.omittedNodeIds])
  const searchHasMatches = searchMatchIds === undefined || searchMatchIds.size > 0
  const listPlacementIds = useMemo(
    () => new Set(graphLayout.listPlacements.map((placement) => placement.node.id)),
    [graphLayout.listPlacements],
  )
  const selectedCandidate = selectedId === undefined ? undefined : nodeById.get(selectedId)
  const selectedVisible =
    selectedCandidate !== undefined &&
    (mode === 'list'
      ? !searchActive || listPlacementIds.has(selectedCandidate.id)
      : graphLayout.visibleNodeIds.has(selectedCandidate.id))
  const selected = selectedVisible ? selectedCandidate : undefined
  const selectedRelations = useMemo(
    () => (selected === undefined ? [] : relationsForNode(selected.id, relationsByNode, nodeById)),
    [nodeById, relationsByNode, selected],
  )
  const childStatusByNodeId = useMemo(() => {
    const statuses = new Map<string, ChildRowStatus>()
    for (const [agentId, nodeId] of graphLayout.spawnNodeIdByAgent) {
      if (agentId === rootAgentId) continue
      const loading = activeChildState.loading.has(agentId)
      const error = activeChildState.errors.get(agentId)
      const truncated = activeChildState.projections.get(agentId)?.truncated === true
      if (!loading && error === undefined && !truncated) continue
      const agent = agentById.get(agentId)
      statuses.set(nodeId, {
        agentId,
        loading,
        ...(error === undefined ? {} : { error }),
        truncated,
        agentLabel: agent === undefined ? agentId : agentDisplayLabel(agent, false, props.presets, t),
      })
    }
    return statuses
  }, [activeChildState, agentById, props.presets, rootAgentId, t, graphLayout.spawnNodeIdByAgent])
  const rootAgent = agentById.get(rootAgentId)
  const rootAgentLabel =
    rootAgent === undefined ? t('flow.label.rootAgent') : agentDisplayLabel(rootAgent, true, props.presets, t)
  const activePayloadCache = useMemo(
    () => (payloadCache.discoveryKey === discoveryKey ? payloadCache.entries : EMPTY_PAYLOAD_CACHE),
    [payloadCache, discoveryKey],
  )
  const hasFullNodeLoader = props.loadFullNode !== undefined
  const hasAgentPayloadLoader = props.loadAgentPayload !== undefined
  const payloadTarget = useMemo<FlowPayloadTarget | undefined>(() => {
    if (selected === undefined) return undefined
    const sourceId = selected.sourceId
    if (sourceId === undefined) return undefined
    const baseKey = `${sessionKey ?? ''}\u0000${sourceId}`
    const childNode = selected.agentId !== rootAgentId || childNodeIds.has(selected.id)
    if (childNode) {
      const childSessionId = agentById.get(selected.agentId)?.sourceId
      if (childSessionId === undefined || !hasAgentPayloadLoader)
        return { key: `${baseKey}\u0000unavailable`, mode: 'unavailable', sourceId }
      return {
        key: `${baseKey}\u0000child\u0000${childSessionId}`,
        mode: 'child',
        sourceId,
        childSessionId,
      }
    }
    const timelineNode = timelineNodeById.get(sourceId)
    if (timelineNode !== undefined && !omittedSourceIds.has(sourceId))
      return { key: `${baseKey}\u0000local`, mode: 'local', sourceId, node: timelineNode }
    if (!hasFullNodeLoader) return { key: `${baseKey}\u0000unavailable`, mode: 'unavailable', sourceId }
    return { key: `${baseKey}\u0000full`, mode: 'full', sourceId }
  }, [
    agentById,
    childNodeIds,
    hasAgentPayloadLoader,
    hasFullNodeLoader,
    omittedSourceIds,
    rootAgentId,
    selected,
    sessionKey,
    timelineNodeById,
  ])
  payloadTargetRef.current = payloadTarget
  const localPayload = useMemo(
    () => (payloadTarget?.mode === 'local' ? buildAgentFlowPayload(payloadTarget.node) : undefined),
    [payloadTarget],
  )
  const payloadVersion =
    payloadTarget?.mode === 'child' && selected !== undefined
      ? activeChildState.projections.get(selected.agentId)
      : payloadTarget === undefined
        ? undefined
        : timelineNodeById.get(payloadTarget.sourceId)
  const payloadKey = payloadTarget?.key
  const payloadMode = payloadTarget?.mode
  const payloadSourceId = payloadTarget?.sourceId
  const payloadChildSessionId = payloadTarget?.childSessionId
  useEffect(() => {
    if (payloadKey === undefined || payloadMode === 'local' || payloadMode === 'unavailable') return
    if (activePayloadCache.has(payloadKey) && activePayloadCache.get(payloadKey)?.version === payloadVersion)
      return
    const loadFull = loadFullNodeRef.current
    const loadChild = loadAgentPayloadRef.current
    if (payloadMode === 'full' && loadFull === undefined) return
    if (payloadMode === 'child' && (loadChild === undefined || payloadChildSessionId === undefined)) return
    const generation = ++payloadGenerationRef.current
    const controller = new AbortController()
    const key = payloadKey
    setPayloadErrorKey((previous) => (previous === key ? undefined : previous))
    const run = async (): Promise<void> => {
      try {
        let payload: AgentFlowPayload | undefined
        if (payloadMode === 'full') {
          const node = await loadFull!(payloadSourceId!, controller.signal)
          if (
            controller.signal.aborted ||
            generation !== payloadGenerationRef.current ||
            payloadTargetRef.current?.key !== key
          )
            return
          payload = buildAgentFlowPayload(node)
        } else {
          payload = await loadChild!(payloadChildSessionId!, payloadSourceId!, controller.signal)
        }
        if (
          controller.signal.aborted ||
          generation !== payloadGenerationRef.current ||
          payloadTargetRef.current?.key !== key
        )
          return
        setPayloadCache((previous) => {
          const entries = new Map(
            previous.discoveryKey === discoveryKey ? previous.entries : EMPTY_PAYLOAD_CACHE,
          )
          entries.delete(key)
          // Each payload already has strict per-field length limits.
          if (entries.size >= 8) entries.delete(entries.keys().next().value!)
          entries.set(key, { version: payloadVersion, payload })
          return { discoveryKey, entries }
        })
        setPayloadErrorKey((previous) => (previous === key ? undefined : previous))
      } catch (error) {
        if (
          controller.signal.aborted ||
          generation !== payloadGenerationRef.current ||
          payloadTargetRef.current?.key !== key ||
          isAbortError(error)
        )
          return
        setPayloadErrorKey(key)
      }
    }
    void run()
    return () => {
      controller.abort()
    }
  }, [
    activePayloadCache,
    payloadChildSessionId,
    payloadKey,
    payloadMode,
    payloadRetryVersion,
    payloadSourceId,
    payloadVersion,
    discoveryKey,
  ])
  const payloadView = useMemo<FlowPayloadView | undefined>(() => {
    if (payloadTarget === undefined) return undefined
    if (payloadTarget.mode === 'local') return { status: 'ready', payload: localPayload }
    if (payloadTarget.mode === 'unavailable') return { status: 'ready', payload: undefined }
    const cached = activePayloadCache.get(payloadTarget.key)
    if (cached !== undefined && cached.version === payloadVersion)
      return { status: 'ready', payload: cached.payload }
    if (payloadErrorKey === payloadTarget.key) return { status: 'error' }
    return { status: 'loading' }
  }, [activePayloadCache, localPayload, payloadErrorKey, payloadTarget, payloadVersion])
  const retryPayload = useCallback((): void => {
    setPayloadErrorKey(undefined)
    setPayloadRetryVersion((value) => value + 1)
  }, [])
  const zoomScale = zoomPercent / 100
  const chartStyle = useMemo<CSSProperties>(() => ({ zoom: zoomScale }), [zoomScale])
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current
    if (pending === undefined) return
    pendingFocusRef.current = undefined
    const button = Array.from(
      shellRef.current?.querySelectorAll<HTMLButtonElement>('[data-flow-node-toggle]') ?? [],
    ).find((entry) => entry.dataset.flowNodeToggle === pending)
    if (button !== undefined && button.isConnected) button.focus()
  }, [collapsedIds, graphLayout])
  const clearSelectionIfHidden = useCallback(
    (
      nextCollapsed: ReadonlySet<string>,
      nextSearch?: {
        readonly matchIds: ReadonlySet<string>
        readonly collapsedIds: ReadonlySet<string>
      },
    ): void => {
      if (selectedId === undefined) return
      if (mode === 'list' && nextSearch === undefined) return
      const nextLayout = layoutFlowGraph(mergedNodes, mergedEdges, {
        agents: mergedAgents,
        rootAgentId,
        collapsedIds: nextCollapsed,
        ...(nextSearch === undefined
          ? {}
          : { searchMatchIds: nextSearch.matchIds, searchCollapsedIds: nextSearch.collapsedIds }),
      })
      const stillVisible =
        mode === 'list'
          ? nextLayout.listPlacements.some((placement) => placement.node.id === selectedId)
          : nextLayout.visibleNodeIds.has(selectedId)
      if (stillVisible) return
      setSelectedId(undefined)
      selectedControlRef.current = null
    },
    [mergedAgents, mergedEdges, mergedNodes, mode, rootAgentId, selectedId],
  )
  const applySearch = useCallback(
    (raw: string): void => {
      const query = raw.trim()
      setSearchQuery(query)
      setSearchCollapsedIds(new Set())
      if (query === '') {
        clearSelectionIfHidden(collapsedIds)
        return
      }
      clearSelectionIfHidden(collapsedIds, {
        matchIds: computeSearchMatchIds(query),
        collapsedIds: new Set(),
      })
    },
    [clearSelectionIfHidden, collapsedIds, computeSearchMatchIds],
  )
  const clearSearch = useCallback((): void => {
    setSearchDraft('')
    applySearch('')
    searchInputRef.current?.focus()
  }, [applySearch])
  const toggleContainer = useCallback(
    (containerId: string): void => {
      pendingFocusRef.current = containerId
      if (searchActive) {
        const next = new Set(searchCollapsedIds)
        if (next.has(containerId)) next.delete(containerId)
        else next.add(containerId)
        setSearchCollapsedIds(next)
        clearSelectionIfHidden(collapsedIds, {
          matchIds: searchMatchIds ?? new Set<string>(),
          collapsedIds: next,
        })
        return
      }
      const next = new Set(collapsedIds)
      if (next.has(containerId)) next.delete(containerId)
      else next.add(containerId)
      setCollapsedIds(next)
      clearSelectionIfHidden(next)
    },
    [clearSelectionIfHidden, collapsedIds, searchActive, searchCollapsedIds, searchMatchIds],
  )
  const retryChild = useCallback((agentId: string): void => {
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
        if (!isReadableChild(entry) || initialLoadingForRun.size >= FLOW_CHILD_AGENT_LIMIT) continue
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
      truncated: directEntriesRef.current.filter(isReadableChild).length > FLOW_CHILD_AGENT_LIMIT,
    }
    const tasks: DiscoveryTask[] = []
    const tasksByAgent = new Map<string, DiscoveryTask>()
    const seenAgents = new Set<string>()
    let nextIndex = 0
    let active = false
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
    const processTask = async (task: DiscoveryTask): Promise<SubagentCatalog | undefined> => {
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
          errors: new Map(previous.errors).set(task.agentId, { kind: childErrorKind(error) }),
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
      if (task.depth >= FLOW_MAX_AGENT_DEPTH) {
        if (task.hasChildren) update((previous) => ({ ...previous, depthLimited: true }))
        return
      }
      if (loadChildren === undefined) return
      let catalog: SubagentCatalog | undefined
      try {
        catalog = await loadChildren(task.rawId, controller.signal)
      } catch (error) {
        if (controller.signal.aborted || generation !== discoveryGenerationRef.current || isAbortError(error))
          return
        update((previous) => ({
          ...previous,
          errors: new Map(previous.errors).set(task.agentId, { kind: childErrorKind(error) }),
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
      return catalog
    }
    const scheduleChildren = (task: DiscoveryTask, catalog: SubagentCatalog): void => {
      const newDescriptors: AgentFlowAgent[] = []
      const newLoading = new Set<string>()
      for (const entry of catalog.entries) {
        if (entry.kind !== 'child' && entry.kind !== 'diagnostic') continue
        if (isReadableChild(entry) && addedChildren >= FLOW_CHILD_AGENT_LIMIT) {
          boundsTruncated = true
          break
        }
        const rawId = entry.id
        const agentId = agentFlowId(rawId)
        if (agentId === undefined || seenAgents.has(agentId)) continue
        seenAgents.add(agentId)
        if (isReadableChild(entry)) addedChildren += 1
        newDescriptors.push(subagentAgentDescriptor(entry, agentId, task.agentId, task.depth + 1))
        if (isReadableChild(entry) && loadFlow !== undefined) {
          const childTask: DiscoveryTask = {
            agentId,
            rawId,
            depth: task.depth + 1,
            hasChildren: entry.hasChildren,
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
      if (active || nextIndex >= tasks.length) return
      const batch = tasks.slice(nextIndex, nextIndex + FLOW_AGENT_DISCOVERY_CONCURRENCY)
      nextIndex += batch.length
      active = true
      // Fetch concurrently, then allocate the remaining slots in catalogue order.
      void Promise.all(batch.map(processTask)).then((results) => {
        if (controller.signal.aborted || generation !== discoveryGenerationRef.current) return
        results.forEach((catalog, index) => {
          const task = batch[index]
          if (task !== undefined && catalog !== undefined) scheduleChildren(task, catalog)
        })
        active = false
        pump()
      })
    }
    const directEntries = directEntriesRef.current
    for (const entry of directEntries) {
      if (entry.kind !== 'child' && entry.kind !== 'diagnostic') continue
      const agentId = agentFlowId(entry.id)
      if (agentId === undefined || seenAgents.has(agentId)) continue
      seenAgents.add(agentId)
      if (isReadableChild(entry)) addedChildren += 1
      if (isReadableChild(entry) && loadFlow !== undefined && tasks.length < FLOW_CHILD_AGENT_LIMIT) {
        const task: DiscoveryTask = {
          agentId,
          rawId: entry.id,
          depth: 1,
          hasChildren: entry.hasChildren,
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
    // update. The inline child error remains until the refresh succeeds.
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
      if (
        !(event.target instanceof Node) ||
        !shellRef.current?.contains(event.target) ||
        isEditableTarget(event.target)
      )
        return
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

  const visibleNodeCount = empty ? 0 : graphLayout.listPlacements.length
  const selectedAgentLabel =
    selected === undefined
      ? undefined
      : (() => {
          const agent = agentById.get(selected.agentId)
          return agent === undefined
            ? selected.agentId
            : agentDisplayLabel(agent, selected.agentId === rootAgentId, props.presets, t)
        })()
  const selectedDisplayLabel = selected === undefined ? undefined : displayLabelForNode(selected)
  const childSource =
    selected !== undefined && (selected.agentId !== rootAgentId || childNodeIds.has(selected.id))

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
        <form
          className="dsh-flow__search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            applySearch(searchDraft)
          }}
        >
          <Icon name="search" />
          <input
            ref={searchInputRef}
            type="search"
            className="dsh-flow__search-input"
            aria-label={t('flow.search.label')}
            placeholder={t('flow.search.placeholder')}
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              applySearch(searchDraft)
            }}
          />
          <button
            type="button"
            className="dsh-flow__zoom-button dsh-flow__search-clear"
            aria-label={t('flow.search.clear')}
            title={t('flow.search.clear')}
            disabled={searchDraft === '' && searchQuery === ''}
            onClick={clearSearch}
          >
            <Icon name="close" />
          </button>
        </form>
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
      {projection.truncated || graph.truncated ? (
        <p className="dsh-flow__truncated" role="status">
          {t('flow.truncated', { nodes: AGENT_FLOW_MAX_NODES, edges: AGENT_FLOW_MAX_EDGES })}
        </p>
      ) : null}
      {activeChildState.depthLimited ? (
        <p className="dsh-flow__truncated" role="status">
          {t('flow.child.depthLimit', { depth: FLOW_MAX_AGENT_DEPTH })}
        </p>
      ) : null}
      {activeChildState.truncated ? (
        <p className="dsh-flow__truncated" role="status">
          {t('flow.child.truncatedCount', { count: FLOW_CHILD_AGENT_LIMIT })}
        </p>
      ) : null}
      <div className="dsh-flow__stage">
        <div ref={viewportRef} className="dsh-flow__viewport">
          {empty ? (
            <p className="dsh-flow__empty">{t('flow.empty')}</p>
          ) : searchActive && !searchHasMatches ? (
            <p className="dsh-flow__empty dsh-flow__no-results" role="status">
              {t('flow.search.noMatches', { query: searchQuery })}
            </p>
          ) : mode === 'diagram' ? (
            <div className="dsh-flow__diagram" role="group" aria-label={t('flow.diagramAria')}>
              <div className="dsh-flow__chart" data-flow-zoom={zoomPercent} style={chartStyle}>
                <div
                  className="dsh-flow__canvas"
                  style={{
                    width: `calc(${graphLayout.widthUnits} * var(--dsh-flow-unit-x, 0.1rem))`,
                    height: layoutRem(graphLayout.heightUnits),
                  }}
                >
                  <div className="dsh-flow__containers" aria-hidden="true">
                    {graphLayout.containers.map((container) => (
                      <div
                        key={container.id}
                        className="dsh-flow__container"
                        data-flow-container={container.id}
                        data-flow-role={container.node?.role ?? 'agent'}
                        data-flow-depth={container.depth}
                        {...(container.parentContainerId === undefined
                          ? {}
                          : { 'data-flow-parent-container': container.parentContainerId })}
                        data-flow-collapsed={container.collapsed ? 'true' : 'false'}
                        {...(container.synthetic ? { 'data-synthetic': 'true' } : {})}
                        style={{
                          left: horizontal(container.x, graphLayout.widthUnits),
                          top: layoutRem(container.y),
                          width: horizontal(container.width, graphLayout.widthUnits),
                          height: layoutRem(container.height),
                        }}
                      />
                    ))}
                  </div>
                  <svg
                    className="dsh-flow__edges"
                    preserveAspectRatio="none"
                    viewBox={`0 0 ${graphLayout.widthUnits} ${graphLayout.heightUnits}`}
                    width={layoutRem(graphLayout.widthUnits)}
                    height={layoutRem(graphLayout.heightUnits)}
                    aria-hidden="true"
                    focusable="false"
                  >
                    <defs>
                      <marker
                        id={markerId}
                        viewBox="0 0 8 8"
                        refX="7"
                        refY="4"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto"
                      >
                        <path d="M 0 0 L 8 4 L 0 8 z" className="dsh-flow__edge-arrow" />
                      </marker>
                      <marker
                        id={relatedMarkerId}
                        viewBox="0 0 8 8"
                        refX="7"
                        refY="4"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto"
                      >
                        <path
                          d="M 0 0 L 8 4 L 0 8 z"
                          className="dsh-flow__edge-arrow dsh-flow__edge-arrow--related"
                        />
                      </marker>
                    </defs>
                    {graphLayout.edges.map((entry) => {
                      const isRelated = related.edgeIds.has(entry.edge.id)
                      return (
                        <g
                          key={entry.edge.id}
                          className={`dsh-flow__edge${isRelated ? ' dsh-flow__edge--related' : ''}`}
                          data-flow-edge={entry.edge.id}
                          data-flow-edge-kind={entry.edge.kind}
                          data-flow-edge-from={entry.fromId}
                          data-flow-edge-to={entry.toId}
                        >
                          <path
                            className="dsh-flow__edge-path"
                            d={entry.path}
                            markerEnd={`url(#${isRelated ? relatedMarkerId : markerId})`}
                          />
                        </g>
                      )
                    })}
                  </svg>
                  {graphLayout.cards.map((placement) => (
                    <FlowCard
                      graphWidth={graphLayout.widthUnits}
                      key={placement.node.id}
                      placement={placement}
                      selected={selectedId === placement.node.id}
                      related={related.nodeIds.has(placement.node.id)}
                      locale={locale}
                      t={t}
                      onSelect={selectNode}
                      onKeyDown={handleNodeKeyDown}
                    />
                  ))}
                  <div className="dsh-flow__container-headers">
                    {graphLayout.containers.map((container) => (
                      <FlowContainerHeader
                        graphWidth={graphLayout.widthUnits}
                        key={container.id}
                        container={container}
                        label={
                          container.id === rootAgentId || container.node === undefined
                            ? rootAgentLabel
                            : displayLabelForNode(container.node)
                        }
                        rootAgentStatus={rootAgent?.status}
                        selected={selectedId === container.node?.id}
                        related={container.node !== undefined && related.nodeIds.has(container.node.id)}
                        childStatus={childStatusByNodeId.get(container.id)}
                        locale={locale}
                        t={t}
                        onSelect={selectNode}
                        onKeyDown={handleNodeKeyDown}
                        onToggle={toggleContainer}
                        onRetry={retryChild}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="dsh-flow__list-wrap" role="group" aria-label={t('flow.listAria')}>
              <ol className="dsh-flow__list">
                {graphLayout.listPlacements.map((placement) => {
                  const agent = agentById.get(placement.node.agentId)
                  const agentLabel =
                    agent === undefined
                      ? placement.node.agentId
                      : agentDisplayLabel(agent, agent.id === rootAgentId, props.presets, t)
                  return (
                    <FlowListRow
                      childStatus={childStatusByNodeId.get(placement.node.id)}
                      onRetry={retryChild}
                      key={placement.node.id}
                      node={placement.node}
                      nodeLabel={displayLabelForNode(placement.node)}
                      agentLabel={agentLabel}
                      depth={placement.depth}
                      {...(placement.parentId === undefined ? {} : { parentId: placement.parentId })}
                      selected={selectedId === placement.node.id}
                      related={related.nodeIds.has(placement.node.id)}
                      locale={locale}
                      t={t}
                      relationLines={relationLines(
                        placement.node.id,
                        relationsByNode,
                        nodeById,
                        t,
                        displayLabelForNode,
                      )}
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
            displayName={selectedDisplayLabel ?? selected.agentId}
            agentLabel={selectedAgentLabel ?? selected.agentId}
            childSource={childSource}
            locale={locale}
            t={t}
            relations={selectedRelations}
            labelForNode={displayLabelForNode}
            payload={payloadView}
            onRetryPayload={retryPayload}
            sourcePresent={selected.sourceId !== undefined && presentSourceIds.has(selected.sourceId)}
            sourceOmitted={selected.sourceId !== undefined && omittedSourceIds.has(selected.sourceId)}
            canShow={
              selected.sourceId !== undefined && props.onShowInConversation !== undefined && !childSource
            }
            onShowInConversation={showInConversation}
            onClose={closeDetails}
          />
        )}
      </div>
    </div>
  )
})

// Use the same horizontal scale for SVG edges, headers and cards on narrow panels.
function horizontal(value: number, width: number): string {
  return `${(100 * value) / width}%`
}

const FlowContainerHeader = memo(function FlowContainerHeader(props: {
  readonly graphWidth: number
  readonly container: FlowContainerPlacement
  readonly label: string
  readonly rootAgentStatus?: AgentFlowNode['status'] | undefined
  readonly selected: boolean
  readonly related: boolean
  readonly childStatus?: ChildRowStatus | undefined
  readonly locale: Locale
  readonly t: Translate
  readonly onSelect: (nodeId: string, opener?: HTMLButtonElement) => void
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>, nodeId: string) => void
  readonly onToggle: (containerId: string) => void
  readonly onRetry: (agentId: string) => void
}): ReactElement {
  const { container, t } = props
  const node = container.node
  const role: AgentFlowRole = node?.role ?? 'agent'
  const label = props.label
  const status = node?.status ?? props.rootAgentStatus ?? 'unknown'
  const toggleLabel = container.collapsed
    ? t('flow.node.expand', { node: label })
    : t('flow.node.collapse', { node: label })
  const childStatus = props.childStatus
  const roleContent = (
    <>
      <Icon name={ROLE_ICON[role]} />
      <span className="dsh-flow__context-role">{roleLabel(role, t)}</span>
      <span className="dsh-flow__context-label" title={label}>
        {label}
      </span>
      <span className="dsh-flow__node-status">{statusLabel(status, t)}</span>
    </>
  )
  return (
    <div
      className="dsh-flow__container-header"
      data-flow-container-header={container.id}
      data-flow-role={role}
      data-flow-depth={container.depth}
      data-flow-row={container.row}
      data-flow-column={container.column}
      {...(container.parentContainerId === undefined
        ? {}
        : { 'data-flow-parent-container': container.parentContainerId })}
      {...(container.synthetic ? { 'data-synthetic': 'true' } : {})}
      style={{
        left: horizontal(container.x, props.graphWidth),
        top: layoutRem(container.y),
        width: horizontal(container.width, props.graphWidth),
        height: layoutRem(container.headerHeight),
      }}
    >
      <div className="dsh-flow__container-title">
        {node === undefined ? (
          <span className="dsh-flow__context" data-flow-context={container.id}>
            {roleContent}
          </span>
        ) : (
          <button
            type="button"
            className="dsh-flow__context-button"
            data-flow-role={role}
            data-flow-node-id={node.id}
            data-flow-agent-id={node.agentId}
            data-flow-kind={node.kind}
            data-flow-depth={container.depth}
            {...(props.related ? { 'data-related': 'true' } : {})}
            aria-pressed={props.selected}
            onClick={(event) => props.onSelect(node.id, event.currentTarget)}
            onKeyDown={(event) => props.onKeyDown(event, node.id)}
          >
            {roleContent}
          </button>
        )}
        <button
          type="button"
          className="dsh-flow__group-toggle"
          data-flow-group-toggle={container.id}
          data-flow-node-toggle={container.id}
          aria-expanded={!container.collapsed}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => props.onToggle(container.id)}
        >
          <Icon name={container.collapsed ? 'chevron-right' : 'chevron-down'} />
        </button>
      </div>
      <FlowChildStatus childStatus={childStatus} t={t} onRetry={props.onRetry} />
    </div>
  )
})

function FlowChildStatus(props: {
  readonly childStatus: ChildRowStatus | undefined
  readonly t: Translate
  readonly onRetry: (agentId: string) => void
}): ReactElement | null {
  const { childStatus, t } = props
  return childStatus === undefined ? null : (
    <div className="dsh-flow__container-status" data-flow-child-status={childStatus.agentId}>
      {childStatus.loading ? (
        <p className="dsh-flow__child-state" role="status">
          {t('flow.child.loading')}
        </p>
      ) : null}
      {childStatus.error === undefined ? null : (
        <p className="dsh-flow__child-error" role="alert">
          {childErrorText(childStatus.error.kind, t)}{' '}
          <button
            type="button"
            className="dsh-flow__child-retry"
            data-flow-child-retry={childStatus.agentId}
            aria-label={t('flow.child.retryAgent', { agent: childStatus.agentLabel })}
            title={t('flow.child.retryAgent', { agent: childStatus.agentLabel })}
            onClick={() => {
              props.onRetry(childStatus.agentId)
            }}
          >
            {t('flow.child.retry')}
          </button>
        </p>
      )}
      {childStatus.truncated ? <p className="dsh-flow__child-note">{t('flow.child.truncated')}</p> : null}
    </div>
  )
}

const FlowCard = memo(function FlowCard(props: {
  readonly graphWidth: number
  readonly placement: FlowCardPlacement
  readonly selected: boolean
  readonly related: boolean
  readonly locale: Locale
  readonly t: Translate
  readonly onSelect: (nodeId: string, opener?: HTMLButtonElement) => void
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>, nodeId: string) => void
}): ReactElement {
  const { placement, t, locale } = props
  const { node } = placement
  const time = flowNodeTime(node)
  const duration = flowDurationMs(node)
  const label = baseNodeLabel(node, t)
  const displayLabel = nodeDisplayName(node, t)
  const primitive = node.kind === 'model' || node.kind === 'tool' ? node.kind : undefined
  const presentationRole = presentationRoleForNode(node)
  return (
    <button
      className={`dsh-flow__node dsh-flow__card${node.kind === 'turn' ? ' dsh-flow__node--section' : ''}`}
      type="button"
      data-flow-role={presentationRole}
      data-flow-node-id={node.id}
      data-flow-agent-id={node.agentId}
      data-flow-kind={node.kind}
      data-flow-card="true"
      {...(node.kind === 'turn' ? { 'data-flow-section': 'true' } : {})}
      {...(primitive === undefined ? {} : { 'data-flow-primitive': primitive })}
      data-flow-depth={placement.depth}
      data-flow-row={placement.row}
      data-flow-column={placement.column}
      data-flow-container-id={placement.containerId}
      {...(placement.parentId === undefined ? {} : { 'data-flow-parent-id': placement.parentId })}
      {...(node.shortId === undefined ? {} : { 'data-flow-short-id': node.shortId })}
      {...(props.related ? { 'data-related': 'true' } : {})}
      aria-pressed={props.selected}
      style={{
        left: horizontal(placement.x, props.graphWidth),
        top: layoutRem(placement.y),
        width: horizontal(placement.width, props.graphWidth),
        height: layoutRem(placement.height),
      }}
      onClick={(event) => props.onSelect(node.id, event.currentTarget)}
      onKeyDown={(event) => props.onKeyDown(event, node.id)}
    >
      <span className="dsh-flow__node-role">
        <Icon name={ROLE_ICON[presentationRole]} />
        <span>{roleLabel(presentationRole, t)}</span>
      </span>
      <span className="dsh-flow__node-label" title={displayLabel}>
        {label}
        {node.shortId === undefined ? null : <span className="dsh-flow__node-id"> · {node.shortId}</span>}
      </span>
      <span className="dsh-flow__node-meta">
        <span className="dsh-flow__node-status">{statusLabel(node.status, t)}</span>
        {time === undefined ? null : (
          <span className="dsh-flow__node-time" title={formatFlowTime(time, locale, t)}>
            {formatFlowTime(time, locale, t, true)}
          </span>
        )}
        {duration === undefined ? null : (
          <span className="dsh-flow__node-duration">{formatFlowDuration(duration, t)}</span>
        )}
        {node.usage === undefined || node.kind === 'tool' ? null : (
          <span className="dsh-flow__node-usage">{usageText(node.usage, locale, t)}</span>
        )}
      </span>
    </button>
  )
})

const FlowListRow = memo(function FlowListRow(props: {
  readonly childStatus: ChildRowStatus | undefined
  readonly onRetry: (agentId: string) => void
  readonly node: AgentFlowNode
  readonly nodeLabel: string
  readonly agentLabel: string
  readonly depth: number
  readonly parentId?: string | undefined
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
  const presentationRole = presentationRoleForNode(node)
  return (
    <li
      className="dsh-flow__list-item"
      data-flow-role={presentationRole}
      data-flow-depth={props.depth}
      data-flow-node-row={node.id}
      {...(props.parentId === undefined ? {} : { 'data-flow-parent-id': props.parentId })}
      data-selected={props.selected}
      {...(props.related ? { 'data-related': 'true' } : {})}
      style={{
        paddingInlineStart: `calc(var(--dsh-space-2) + ${props.depth} * var(--dsh-space-3))`,
      }}
    >
      <button
        className="dsh-flow__list-row"
        type="button"
        data-flow-node-id={node.id}
        data-flow-depth={props.depth}
        aria-pressed={props.selected}
        onClick={(event) => props.onSelect(node.id, event.currentTarget)}
        onKeyDown={(event) => props.onKeyDown(event, node.id)}
      >
        <span className="dsh-flow__list-role">
          <Icon name={ROLE_ICON[presentationRole]} />
          <span>{roleLabel(presentationRole, t)}</span>
          <span>{kindLabel(node.kind, t)}</span>
        </span>
        <span className="dsh-flow__list-label">{props.nodeLabel}</span>
        <span className="dsh-flow__list-meta">
          {facts.map((fact) => (
            <span key={fact.key}>
              {fact.label}: {fact.value}
            </span>
          ))}
        </span>
      </button>
      <FlowChildStatus childStatus={props.childStatus} t={t} onRetry={props.onRetry} />
      <p className="dsh-flow__list-relations">
        {t('flow.relations')}:{' '}
        {props.relationLines.length === 0 ? t('flow.noRelations') : props.relationLines.join(' · ')}
      </p>
    </li>
  )
})

function FlowPayloadField(props: { readonly label: string; readonly text: string }): ReactElement {
  return (
    <div className="dsh-flow__payload-field">
      <h5>{props.label}</h5>
      <pre className="dsh-flow__payload-text">{props.text}</pre>
    </div>
  )
}

function FlowPayloadContent(props: {
  readonly payload: FlowPayloadView
  readonly t: Translate
  readonly onRetry: () => void
}): ReactElement {
  const { payload, t } = props
  const heading = <h4>{t('flow.payload.heading')}</h4>
  if (payload.status === 'loading') {
    return (
      <div className="dsh-flow__payload" data-flow-payload="loading">
        {heading}
        <p className="dsh-flow__payload-state" role="status">
          {t('flow.payload.loading')}
        </p>
      </div>
    )
  }
  if (payload.status === 'error') {
    return (
      <div className="dsh-flow__payload" data-flow-payload="error">
        {heading}
        <p className="dsh-flow__payload-error" role="alert">
          {t('flow.payload.error')}{' '}
          <button
            type="button"
            className="dsh-flow__child-retry"
            data-flow-payload-retry="true"
            onClick={props.onRetry}
          >
            {t('flow.payload.retry')}
          </button>
        </p>
      </div>
    )
  }
  const value = payload.payload
  if (value === undefined) {
    return (
      <div className="dsh-flow__payload" data-flow-payload="unavailable">
        {heading}
        <p className="dsh-flow__details-note">{t('flow.payload.unavailable')}</p>
      </div>
    )
  }
  const fields: { readonly key: string; readonly label: string; readonly text: string }[] = []
  if (value.kind === 'message') {
    if (value.role === 'user') {
      fields.push({ key: 'prompt', label: t('flow.payload.prompt'), text: value.markdown })
    } else {
      fields.push({ key: 'response', label: t('flow.payload.response'), text: value.markdown })
      if (value.reasoning !== undefined)
        fields.push({ key: 'reasoning', label: t('flow.payload.reasoning'), text: value.reasoning })
    }
  } else {
    if (value.input !== undefined)
      fields.push({ key: 'input', label: t('flow.payload.toolInput'), text: value.input })
    if (value.output !== undefined)
      fields.push({ key: 'output', label: t('flow.payload.toolOutput'), text: value.output })
    if (value.error !== undefined)
      fields.push({ key: 'error', label: t('flow.payload.toolError'), text: value.error })
  }
  return (
    <div className="dsh-flow__payload" data-flow-payload={value.truncated ? 'truncated' : 'ready'}>
      {heading}
      {fields.length === 0 ? (
        <p className="dsh-flow__details-note">{t('flow.payload.unavailable')}</p>
      ) : (
        fields.map((field) => <FlowPayloadField key={field.key} label={field.label} text={field.text} />)
      )}
      {value.truncated ? <p className="dsh-flow__payload-truncated">{t('flow.payload.truncated')}</p> : null}
    </div>
  )
}

function FlowDetails(props: {
  readonly node: AgentFlowNode
  readonly displayName: string
  readonly agentLabel: string
  readonly childSource: boolean
  readonly locale: Locale
  readonly t: Translate
  readonly relations: readonly FlowRelationView[]
  readonly labelForNode: (node: AgentFlowNode) => string
  readonly payload?: FlowPayloadView | undefined
  readonly onRetryPayload: () => void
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
  const displayName = props.displayName
  const presentationRole = presentationRoleForNode(node)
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
        <h4 className="dsh-flow__details-title" data-flow-role={presentationRole}>
          <Icon name={ROLE_ICON[presentationRole]} />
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
      {props.payload === undefined ? null : (
        <FlowPayloadContent payload={props.payload} t={t} onRetry={props.onRetryPayload} />
      )}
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
                  peer: peerLabel(relation.peer, t, props.labelForNode),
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
