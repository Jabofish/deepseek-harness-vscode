import {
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
import type { SubagentDiagnosticView, SubagentView, TokenUsage } from '@dsh-vscode/domain'
import {
  AGENT_FLOW_MAX_EDGES,
  AGENT_FLOW_MAX_NODES,
  createAgentFlowProjector,
  type AgentFlowEdge,
  type AgentFlowNode,
  type AgentFlowProjection,
  type AgentFlowRole,
  type AgentFlowSource,
} from '@dsh-vscode/timeline'
import type { TimelineState } from '@dsh-vscode/timeline'

import { useI18n, type Locale, type Translate } from '../../i18n.js'
import { Icon, type IconName } from '../../ui/Icon.js'
import {
  clampFlowZoom,
  FLOW_COLUMN_WIDTH_UNITS,
  FLOW_GROUP_HEADER_HEIGHT_UNITS,
  FLOW_GROUP_HEADER_INSET_UNITS,
  FLOW_GROUP_HEADER_TOP_INSET_UNITS,
  FLOW_ROW_HEIGHT_UNITS,
  FLOW_ZOOM_DEFAULT_PERCENT,
  FLOW_ZOOM_MAX_PERCENT,
  FLOW_ZOOM_MIN_PERCENT,
  FLOW_ZOOM_STEP_PERCENT,
  flowNodeTime,
  hiddenFlowNodeIds,
  layoutFlowDiagram,
  layoutRem,
  orderFlowNodes,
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

type FlowViewMode = 'diagram' | 'list'

export interface FlowViewProps {
  readonly sessionId: string | undefined
  readonly timeline: Pick<TimelineState, 'nodes' | 'sessionId' | 'activeTurn' | 'closedTurns' | 'turnTimings'>
  readonly subagents: readonly (SubagentView | SubagentDiagnosticView)[]
  readonly parentSessionId?: string | undefined
  readonly omittedNodeIds?: readonly string[] | undefined
  readonly panelId?: string | undefined
  readonly panelLabelledBy?: string | undefined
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

function relationLabel(edge: AgentFlowEdge, t: Translate): string {
  return t(`flow.relation.${edge.kind}`)
}

function nodeDisplayName(node: AgentFlowNode | undefined, t: Translate): string {
  if (node === undefined) return t('flow.unknown')
  return node.label ?? kindLabel(node.kind, t)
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

function nodeCountLabel(count: number, t: Translate): string {
  if (count === 1) return t('flow.count', { count })
  return t('flow.count.plural', { count })
}

function peerLabel(peer: AgentFlowNode | undefined, t: Translate): string {
  if (peer === undefined) return t('flow.unknown')
  return `${roleLabel(peer.role, t)} · ${peer.label ?? kindLabel(peer.kind, t)}`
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
      relation: relationLabel(view.edge, t),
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

/**
 * Flow tab: deterministic top-to-bottom role columns ordered by structured
 * time (or projection sequence where time is unknown) with collapsible
 * sub-invocation groups, an accessible list alternative, and a details pane
 * over the same safe projection. Deep bodies stay in the chat transcript and
 * are only reachable through "Show in conversation".
 */
export const FlowView = memo(function FlowView(props: FlowViewProps): ReactElement {
  const { t, locale } = useI18n()
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [zoomPercent, setZoomPercent] = useState(FLOW_ZOOM_DEFAULT_PERCENT)
  const [mode, setMode] = useState<FlowViewMode>('diagram')
  const rawMarkerId = useId()
  const markerId = `dsh-flow-arrow-${rawMarkerId.replace(/[^A-Za-z0-9_-]/gu, '')}`
  const relatedMarkerId = `${markerId}-related`
  const previousSessionRef = useRef(props.sessionId)
  const selectedControlRef = useRef<HTMLButtonElement | null>(null)
  const groupToggleRefs = useRef(new Map<string, HTMLButtonElement>())
  const pendingGroupFocusRef = useRef<string | undefined>(undefined)
  const shellRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (previousSessionRef.current === props.sessionId) return
    previousSessionRef.current = props.sessionId
    setSelectedId(undefined)
    setCollapsedGroups(new Set())
    setZoomPercent(FLOW_ZOOM_DEFAULT_PERCENT)
    selectedControlRef.current = null
    pendingGroupFocusRef.current = undefined
  }, [props.sessionId])

  // The projector is session-scoped; source fields are compared by reference so
  // turn timing, catalogue and lineage changes invalidate the projection even
  // when the transcript node array identity did not change.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a session switch starts a fresh projector cache
  const project = useMemo(() => createAgentFlowProjector(), [props.sessionId])
  const source = useMemo<AgentFlowSource>(
    () => ({
      nodes: props.timeline.nodes,
      sessionId: props.sessionId ?? props.timeline.sessionId,
      activeTurn: props.timeline.activeTurn,
      closedTurns: props.timeline.closedTurns,
      turnTimings: props.timeline.turnTimings,
      subagents: props.subagents,
      parentSessionId: props.parentSessionId,
    }),
    [
      props.parentSessionId,
      props.sessionId,
      props.subagents,
      props.timeline.activeTurn,
      props.timeline.closedTurns,
      props.timeline.nodes,
      props.timeline.sessionId,
      props.timeline.turnTimings,
    ],
  )
  const projection: AgentFlowProjection = useMemo(() => project(source), [project, source])
  const orderedNodes = useMemo(() => orderFlowNodes(projection.nodes), [projection.nodes])
  const empty = orderedNodes.every((node) => node.kind === 'agent')
  const diagram = useMemo(
    () => layoutFlowDiagram(projection.nodes, projection.edges, collapsedGroups),
    [collapsedGroups, projection.edges, projection.nodes],
  )
  const zoomScale = zoomPercent / 100
  const diagramStyles = useMemo<{
    readonly canvas: CSSProperties
    readonly frame: CSSProperties
    readonly headers: CSSProperties
  }>(
    () => ({
      canvas: {
        gridTemplateColumns: `repeat(${diagram.columns}, ${layoutRem(FLOW_COLUMN_WIDTH_UNITS)})`,
        gridTemplateRows: `repeat(${diagram.rows}, ${layoutRem(FLOW_ROW_HEIGHT_UNITS)})`,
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
        gridTemplateColumns: `repeat(${diagram.columns}, ${layoutRem(FLOW_COLUMN_WIDTH_UNITS * zoomScale)})`,
      },
    }),
    [diagram, zoomScale],
  )
  const nodeById = useMemo(() => new Map(projection.nodes.map((node) => [node.id, node])), [projection.nodes])
  const relationsByNode = useMemo(() => {
    const relations = new Map<string, { incoming: AgentFlowEdge[]; outgoing: AgentFlowEdge[] }>()
    for (const edge of projection.edges) {
      const outgoing = relations.get(edge.from) ?? { incoming: [], outgoing: [] }
      outgoing.outgoing.push(edge)
      relations.set(edge.from, outgoing)
      const incoming = relations.get(edge.to) ?? { incoming: [], outgoing: [] }
      incoming.incoming.push(edge)
      relations.set(edge.to, incoming)
    }
    return relations
  }, [projection.edges])
  const presentSourceIds = useMemo(
    () => new Set(props.timeline.nodes.map((node) => node.id)),
    [props.timeline.nodes],
  )
  const omittedSourceIds = useMemo(() => new Set(props.omittedNodeIds ?? []), [props.omittedNodeIds])
  const selectedCandidate = selectedId === undefined ? undefined : nodeById.get(selectedId)
  const selected =
    selectedCandidate !== undefined && (mode === 'list' || diagram.visibleNodeIds.has(selectedCandidate.id))
      ? selectedCandidate
      : undefined
  const selectedRelations = useMemo(
    () => (selected === undefined ? [] : relationsForNode(selected.id, relationsByNode, nodeById)),
    [nodeById, relationsByNode, selected],
  )
  useLayoutEffect(() => {
    const pending = pendingGroupFocusRef.current
    if (pending === undefined) return
    const button = groupToggleRefs.current.get(pending)
    pendingGroupFocusRef.current = undefined
    if (button !== undefined && button.isConnected) button.focus()
  }, [collapsedGroups, diagram])
  const toggleGroup = useCallback(
    (groupId: string): void => {
      pendingGroupFocusRef.current = groupId
      const next = new Set(collapsedGroups)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      setCollapsedGroups(next)
      if (
        selectedId !== undefined &&
        hiddenFlowNodeIds(projection.nodes, projection.edges, next).has(selectedId)
      ) {
        setSelectedId(undefined)
        selectedControlRef.current = null
      }
    },
    [collapsedGroups, projection.edges, projection.nodes, selectedId],
  )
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
    if (selectedId === undefined) return { edgeIds, nodeIds }
    for (const edge of projection.edges) {
      if (edge.from !== selectedId && edge.to !== selectedId) continue
      edgeIds.add(edge.id)
      const other: string = edge.from === selectedId ? edge.to : edge.from
      if (other !== selectedId) nodeIds.add(other)
    }
    return { edgeIds, nodeIds }
  }, [projection.edges, selectedId])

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

  // A session with no activity yet projects only the session's structural
  // agent root; treat that as the empty state rather than an agent-only lane.
  const visibleNodeCount = empty ? 0 : orderedNodes.length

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
        <span className="dsh-flow__count">{nodeCountLabel(visibleNodeCount, t)}</span>
      </div>
      {projection.truncated ? (
        <p className="dsh-flow__truncated" role="status">
          {t('flow.truncated', { nodes: AGENT_FLOW_MAX_NODES, edges: AGENT_FLOW_MAX_EDGES })}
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
                {diagram.roles.map((role, column) => (
                  <h3
                    key={role}
                    className="dsh-flow__lane-head"
                    data-flow-role={role}
                    style={{ gridColumn: column + 1 }}
                  >
                    <Icon name={ROLE_ICON[role]} />
                    <span>{roleLabel(role, t)}</span>
                  </h3>
                ))}
              </div>
              <div className="dsh-flow__canvas-frame" style={diagramStyles.frame}>
                <div className="dsh-flow__canvas" style={diagramStyles.canvas}>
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
                              relation: relationLabel(edge, t),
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
                {orderedNodes.map((node) => (
                  <FlowListRow
                    key={node.id}
                    node={node}
                    selected={selectedId === node.id}
                    related={related.nodeIds.has(node.id)}
                    locale={locale}
                    t={t}
                    relationLines={relationLines(node.id, relationsByNode, nodeById, t)}
                    onSelect={selectNode}
                    onKeyDown={handleNodeKeyDown}
                  />
                ))}
              </ol>
            </div>
          )}
        </div>
        {selected === undefined ? null : (
          <FlowDetails
            node={selected}
            locale={locale}
            t={t}
            relations={selectedRelations}
            sourcePresent={selected.sourceId !== undefined && presentSourceIds.has(selected.sourceId)}
            sourceOmitted={selected.sourceId !== undefined && omittedSourceIds.has(selected.sourceId)}
            canShow={selected.sourceId !== undefined && props.onShowInConversation !== undefined}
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
  return (
    <button
      className="dsh-flow__node"
      type="button"
      data-flow-role={node.role}
      data-flow-node-id={node.id}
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
      <span className="dsh-flow__node-label" title={node.label}>
        {node.label ?? kindLabel(node.kind, t)}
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
  readonly selected: boolean
  readonly related: boolean
  readonly locale: Locale
  readonly t: Translate
  readonly relationLines: readonly string[]
  readonly onSelect: (nodeId: string, opener?: HTMLButtonElement) => void
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>, nodeId: string) => void
}): ReactElement {
  const { node, t, locale } = props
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
        <span className="dsh-flow__list-label">{node.label ?? t('flow.unknown')}</span>
        <span className="dsh-flow__list-meta">
          <span>
            {t('flow.fact.status')}: {statusLabel(node.status, t)}
          </span>
          <span>
            {t('flow.fact.model')}: {node.modelLabel ?? t('flow.unknown')}
          </span>
          <span>
            {t('flow.fact.turn')}: {node.turn === undefined ? t('flow.unknown') : String(node.turn)}
          </span>
          <span>
            {t('flow.fact.step')}: {node.step === undefined ? t('flow.unknown') : String(node.step)}
          </span>
          <span>
            {t('flow.fact.started')}: {formatFlowTime(node.startedAt, locale, t)}
          </span>
          <span>
            {t('flow.fact.ended')}: {formatFlowTime(node.endedAt, locale, t)}
          </span>
          <span>
            {t('flow.fact.firstToken')}: {formatFlowTime(node.firstTokenAt, locale, t)}
          </span>
          <span>
            {t('flow.fact.usage')}: {usageText(node.usage, locale, t)}
          </span>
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
  const linkNote =
    sourceId === undefined
      ? t('flow.noSourceNode')
      : !props.sourcePresent
        ? t('flow.sourceUnavailable')
        : undefined
  const canShow = props.canShow && sourceId !== undefined && props.sourcePresent
  return (
    <aside
      ref={asideRef}
      tabIndex={-1}
      className="dsh-flow__details"
      role="region"
      aria-label={t('flow.detailsAria', { node: node.label ?? kindLabel(node.kind, t) })}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        props.onClose()
      }}
    >
      <header className="dsh-flow__details-header">
        <h4 className="dsh-flow__details-title" data-flow-role={node.role}>
          <Icon name={ROLE_ICON[node.role]} />
          <span>
            {kindLabel(node.kind, t)} · {node.label ?? t('flow.unknown')}
          </span>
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
        <dt>{t('flow.fact.id')}</dt>
        <dd>{node.id}</dd>
        <dt>{t('flow.fact.kind')}</dt>
        <dd>{kindLabel(node.kind, t)}</dd>
        <dt>{t('flow.fact.role')}</dt>
        <dd>
          <span className="dsh-flow__role" data-flow-role={node.role}>
            <Icon name={ROLE_ICON[node.role]} />
            <span>{roleLabel(node.role, t)}</span>
          </span>
        </dd>
        <dt>{t('flow.fact.label')}</dt>
        <dd>{node.label ?? t('flow.unknown')}</dd>
        <dt>{t('flow.fact.status')}</dt>
        <dd>{statusLabel(node.status, t)}</dd>
        <dt>{t('flow.fact.model')}</dt>
        <dd>{node.modelLabel ?? t('flow.unknown')}</dd>
        <dt>{t('flow.fact.turn')}</dt>
        <dd>{node.turn === undefined ? t('flow.unknown') : String(node.turn)}</dd>
        <dt>{t('flow.fact.step')}</dt>
        <dd>{node.step === undefined ? t('flow.unknown') : String(node.step)}</dd>
        <dt>{t('flow.fact.started')}</dt>
        <dd>{formatFlowTime(node.startedAt, locale, t)}</dd>
        <dt>{t('flow.fact.ended')}</dt>
        <dd>{formatFlowTime(node.endedAt, locale, t)}</dd>
        <dt>{t('flow.fact.firstToken')}</dt>
        <dd>{formatFlowTime(node.firstTokenAt, locale, t)}</dd>
        <dt>{t('flow.fact.usage')}</dt>
        <dd>{usageText(node.usage, locale, t)}</dd>
        {node.kind === 'model' ? (
          <>
            <dt>{t('flow.fact.requestId')}</dt>
            <dd>{t('flow.unknown')}</dd>
            <dt>{t('flow.fact.prompt')}</dt>
            <dd>{t('flow.unknown')}</dd>
            <dt>{t('flow.fact.response')}</dt>
            <dd>{t('flow.unknown')}</dd>
          </>
        ) : null}
        {node.kind === 'team-member' ? (
          <>
            <dt>{t('flow.fact.session')}</dt>
            <dd>{t('flow.unknown')}</dd>
          </>
        ) : null}
        {node.kind === 'tool' ? (
          <>
            <dt>{t('flow.fact.job')}</dt>
            <dd>{t('flow.unknown')}</dd>
          </>
        ) : null}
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
                  relation: relationLabel(relation.edge, t),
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
