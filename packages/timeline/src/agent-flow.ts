import type { SubagentDiagnosticView, SubagentView, TokenUsage, TurnEndReasonKind } from '@dsh-vscode/domain'

import type { TimelineNode, TurnTiming } from './nodes.js'
import { projectToolCallTree, type ToolCallTreeNode, type ToolTimelineNode } from './tool-call-tree.js'

/**
 * Pure agent-flow projection for the chat Flow view.
 *
 * Everything in the projected DTO comes from structured timeline, turn,
 * catalogue and team state. Model text, tool input/output, markdown bodies,
 * file/workspace paths and provider request ids never enter the projection.
 * `buildAgentFlowPayload` exposes only the selected node's bounded structured
 * message/tool content on demand; it never synthesizes a body.
 * Times are epoch milliseconds and stay absent when the structured state has
 * no valid time; running or unknown nodes never receive a fabricated end or
 * duration. The results are capped and carry a `truncated` flag.
 */

/**
 * Output caps. Structural context nodes (session agent and catalogue
 * subagents) are kept first; timeline-derived nodes keep the newest
 * `AGENT_FLOW_MAX_NODES` window. Exceeding a cap sets `truncated`. Labels are
 * bounded to `AGENT_FLOW_MAX_LABEL_LENGTH` single-line characters after
 * path/credential redaction.
 */
export const AGENT_FLOW_MAX_NODES = 512
export const AGENT_FLOW_MAX_EDGES = 512
export const AGENT_FLOW_MAX_LABEL_LENGTH = 120
export const AGENT_FLOW_MAX_AGENTS = 512
const AGENT_FLOW_MAX_IDENTIFIER_LENGTH = 200
const AGENT_FLOW_MAX_INPUT_LABEL_LENGTH = 4096
/**
 * Lazy per-node payload caps. Payloads preserve the selected structured
 * transcript content (multi-line text, paths and credential-shaped text
 * included) because it mirrors content the transcript already sent to the
 * Webview; the flow projection labels stay sanitized/redacted separately.
 * Every field is independently bounded so one large message or tool output
 * cannot inflate the response; crossing the cap sets `truncated`.
 */
export const AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH = 65_536
export const AGENT_FLOW_PAYLOAD_MAX_REASONING_LENGTH = 65_536
export const AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH = 65_536
export const AGENT_FLOW_PAYLOAD_MAX_TOOL_OUTPUT_LENGTH = 65_536
export const AGENT_FLOW_PAYLOAD_MAX_TOOL_ERROR_LENGTH = 8_192
/** Hard input inspection bound above every field cap so oversized timeline strings stay cheap. */
const AGENT_FLOW_MAX_PAYLOAD_INPUT_LENGTH = 131_072

export const AGENT_FLOW_ROLES = ['agent', 'model', 'tool', 'subagent', 'workflow', 'team'] as const
export type AgentFlowRole = (typeof AGENT_FLOW_ROLES)[number]

export const AGENT_FLOW_NODE_KINDS = [
  'agent',
  'turn',
  'user',
  'model',
  'tool',
  'subagent',
  'workflow',
  'workflow-member',
  'team',
  'team-member',
  'team-task',
  'team-message',
] as const
export type AgentFlowNodeKind = (typeof AGENT_FLOW_NODE_KINDS)[number]

/** Source status names are preserved; `unknown` marks a fact the timeline cannot establish. */
export const AGENT_FLOW_STATUSES = [
  'unknown',
  'running',
  'inactive',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'blocked',
  'aborted',
  'error',
  'max-tokens',
  'queued',
  'pending',
  'in_progress',
  'provisioning',
  'active',
  'deleted',
  'delivered',
  'unavailable',
] as const
export type AgentFlowStatus = (typeof AGENT_FLOW_STATUSES)[number]

export const AGENT_FLOW_EDGE_KINDS = [
  'agent-turn',
  'agent-user',
  'agent-workflow',
  'agent-team',
  'agent-subagent',
  'parent-session',
  'turn-model',
  'turn-tool',
  'model-tool',
  'tool-subcall',
  'workflow-member',
  'member-child',
  'team-member',
  'team-task',
  'team-message',
  'task-owner',
  'message-target',
] as const
export type AgentFlowEdgeKind = (typeof AGENT_FLOW_EDGE_KINDS)[number]

/** One agent instance lane identity and structured lineage metadata. */
export interface AgentFlowAgent {
  readonly id: string
  readonly parentId?: string
  readonly name?: string
  readonly label?: string
  /** Bounded sanitised structured preset id/display name of the agent session, when known. */
  readonly preset?: string
  readonly status?: AgentFlowStatus
  readonly depth?: number
  /** Safe bounded session/catalogue source id when the agent has one. */
  readonly sourceId?: string
}

/** Stable safe agent-lane id for a session/catalogue agent identity. */
export function agentFlowId(rawId: string): string | undefined {
  return prefixedId('agent', rawId)
}

export interface AgentFlowNode {
  readonly id: string
  /** Owning agent instance id; every node belongs to one agent lane. */
  readonly agentId: string
  readonly kind: AgentFlowNodeKind
  readonly role: AgentFlowRole
  readonly status: AgentFlowStatus
  /** Bounded single-line structured label with paths/credential text redacted. */
  readonly label?: string
  /** Safe short tool-call identity used to disambiguate same-named calls. */
  readonly shortId?: string
  /** Safe identity of the timeline node this flow node links back to, when it has one. */
  readonly sourceId?: string
  readonly turn?: number
  readonly step?: number
  readonly modelLabel?: string
  /** Model name inherited from the owning step for a tool invocation, when unambiguous. */
  readonly stepModel?: string
  readonly usage?: TokenUsage
  readonly startedAt?: number
  readonly endedAt?: number
  /** First streamed token time, when the timeline retained it. */
  readonly firstTokenAt?: number
  /** Latest observed event time for incrementally updated activity rows. */
  readonly updatedAt?: number
}

export interface AgentFlowEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly kind: AgentFlowEdgeKind
}

export interface AgentFlowProjection {
  readonly nodes: readonly AgentFlowNode[]
  readonly edges: readonly AgentFlowEdge[]
  readonly agents: readonly AgentFlowAgent[]
  readonly truncated: boolean
}

/** Selected-node message payload; text comes only from the structured timeline message. */
export interface AgentFlowMessagePayload {
  readonly kind: 'message'
  readonly role: 'user' | 'assistant'
  readonly markdown: string
  readonly reasoning?: string
  readonly truncated: boolean
}

/** Selected-node tool payload; only structured summaries/error are read, never metadata. */
export interface AgentFlowToolPayload {
  readonly kind: 'tool'
  readonly input?: string
  readonly output?: string
  readonly error?: string
  readonly truncated: boolean
}

export type AgentFlowPayload = AgentFlowMessagePayload | AgentFlowToolPayload

/**
 * Build the bounded payload for one selected timeline node from its structured
 * transcript fields. Other node kinds have no flow payload and return
 * `undefined`; prompt, system, provider request bodies and tool metadata are
 * never synthesized.
 */
export function buildAgentFlowPayload(node: TimelineNode | undefined): AgentFlowPayload | undefined {
  if (!isRecord(node) || typeof node.kind !== 'string') return undefined
  switch (node.kind) {
    case 'user-message': {
      const markdown = sanitizePayloadText(node.markdown, AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH)
      return {
        kind: 'message',
        role: 'user',
        markdown: markdown?.text ?? '',
        truncated: markdown?.truncated === true,
      }
    }
    case 'assistant-message': {
      const markdown = sanitizePayloadText(node.markdown, AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH)
      const reasoning = isRecord(node.reasoning)
        ? sanitizePayloadText(node.reasoning.markdown, AGENT_FLOW_PAYLOAD_MAX_REASONING_LENGTH)
        : undefined
      return {
        kind: 'message',
        role: 'assistant',
        markdown: markdown?.text ?? '',
        ...(reasoning === undefined ? {} : { reasoning: reasoning.text }),
        truncated: markdown?.truncated === true || reasoning?.truncated === true,
      }
    }
    case 'tool': {
      const tool = isRecord(node.tool) ? node.tool : undefined
      if (tool === undefined) return undefined
      const input = sanitizePayloadText(tool.inputSummary, AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH)
      const output = sanitizePayloadText(tool.outputSummary, AGENT_FLOW_PAYLOAD_MAX_TOOL_OUTPUT_LENGTH)
      const error = sanitizePayloadText(tool.error, AGENT_FLOW_PAYLOAD_MAX_TOOL_ERROR_LENGTH)
      return {
        kind: 'tool',
        ...(input === undefined ? {} : { input: input.text }),
        ...(output === undefined ? {} : { output: output.text }),
        ...(error === undefined ? {} : { error: error.text }),
        truncated: input?.truncated === true || output?.truncated === true || error?.truncated === true,
      }
    }
    default:
      return undefined
  }
}

/**
 * Inputs for one flow projection. A `TimelineState` satisfies the node/state
 * fields structurally; pass `subagents: state.subagents.entries` and
 * `parentSessionId: state.surface.parentSessionId` for catalogue hierarchy.
 */
export interface AgentFlowSource {
  readonly nodes: readonly TimelineNode[]
  readonly sessionId?: string | undefined
  readonly activeTurn?: number | undefined
  readonly closedTurns?: readonly number[] | undefined
  readonly turnTimings?: Readonly<Record<string, TurnTiming>> | undefined
  readonly subagents?: readonly (SubagentView | SubagentDiagnosticView)[] | undefined
  readonly parentSessionId?: string | undefined
  /** Structured session title or preset display name used for the root agent label. */
  readonly sessionTitle?: string | undefined
  readonly sessionPresetName?: string | undefined
  /** Raw owner session/agent id; child reads pass their own session id. */
  readonly ownerAgentId?: string | undefined
}

interface Candidate {
  node: AgentFlowNode
  readonly isTurn?: boolean
  readonly isUser?: boolean
  readonly turn?: number
  readonly step?: number
  parentAgentFlowId?: string
  readonly workflowRootId?: string
  readonly memberChildId?: string
  readonly teamRootId?: string
  readonly teamScope?: string
  readonly teamMemberId?: string
  readonly taskOwnerMemberId?: string
  readonly messageTargetMemberId?: string
  readonly subagentParentId?: string
  readonly toolNode?: ToolTimelineNode
}

interface SelectedSubagent {
  readonly entry: SubagentView | SubagentDiagnosticView
  readonly rawId: string
  readonly flowId: string
  readonly agentId: string
  readonly rawParentSessionId: string
}

/**
 * Create a memoising projector for immutable Timeline snapshots. It mirrors
 * the Trajectory projector's consumer contract: reuse the projector across
 * renders and pass the same source object/fields; repeated calls with the same
 * references return the previous projection instead of folding the window
 * again. Unchanged nodes still cost one linear scan on structural changes.
 */
export function createAgentFlowProjector(): (source: AgentFlowSource) => AgentFlowProjection {
  let previous:
    | {
        readonly source: AgentFlowSource
        readonly nodes: readonly TimelineNode[]
        readonly sessionId: string | undefined
        readonly activeTurn: number | undefined
        readonly closedTurns: readonly number[] | undefined
        readonly turnTimings: AgentFlowSource['turnTimings']
        readonly subagents: AgentFlowSource['subagents']
        readonly parentSessionId: string | undefined
        readonly sessionTitle: string | undefined
        readonly sessionPresetName: string | undefined
        readonly ownerAgentId: string | undefined
        readonly projection: AgentFlowProjection
      }
    | undefined

  return (source) => {
    if (
      previous !== undefined &&
      (previous.source === source ||
        (previous.nodes === source.nodes &&
          previous.sessionId === source.sessionId &&
          previous.activeTurn === source.activeTurn &&
          previous.closedTurns === source.closedTurns &&
          previous.turnTimings === source.turnTimings &&
          previous.subagents === source.subagents &&
          previous.parentSessionId === source.parentSessionId &&
          previous.sessionTitle === source.sessionTitle &&
          previous.sessionPresetName === source.sessionPresetName &&
          previous.ownerAgentId === source.ownerAgentId))
    )
      return previous.projection
    const projection = buildAgentFlow(source)
    previous = {
      source,
      nodes: source.nodes,
      sessionId: source.sessionId,
      activeTurn: source.activeTurn,
      closedTurns: source.closedTurns,
      turnTimings: source.turnTimings,
      subagents: source.subagents,
      parentSessionId: source.parentSessionId,
      sessionTitle: source.sessionTitle,
      sessionPresetName: source.sessionPresetName,
      ownerAgentId: source.ownerAgentId,
      projection,
    }
    return projection
  }
}

/** Fold the loaded timeline window into a bounded, sanitised flow projection. */
export function buildAgentFlow(source: AgentFlowSource): AgentFlowProjection {
  const input: Partial<AgentFlowSource> = typeof source === 'object' && source !== null ? source : {}
  const nodes: readonly unknown[] = Array.isArray(input.nodes) ? input.nodes : []
  const subagentsInput: readonly unknown[] = Array.isArray(input.subagents) ? input.subagents : []
  const closedTurns = new Set<number>()
  if (Array.isArray(input.closedTurns))
    for (const turn of input.closedTurns) {
      const value = nonNegativeInt(turn)
      if (value !== undefined) closedTurns.add(value)
    }
  const activeTurn = nonNegativeInt(input.activeTurn)
  const turnTimings = readTurnTimings(input.turnTimings)
  const pendingTurns = [...turnTimings.keys()].sort((left, right) => left - right)

  let truncated = false
  const seenNodeIds = new Set<string>()
  interface MutableAgent {
    readonly id: string
    parentId?: string
    name?: string
    label?: string
    preset?: string
    status?: AgentFlowStatus
    sourceId?: string
  }
  const agentById = new Map<string, MutableAgent>()
  const agentOrder: string[] = []
  const registerAgent = (input: {
    readonly id: string
    readonly parentId?: string | undefined
    readonly name?: string | undefined
    readonly label?: string | undefined
    readonly preset?: string | undefined
    readonly status?: AgentFlowStatus | undefined
    readonly sourceId?: string | undefined
  }): void => {
    const existing = agentById.get(input.id)
    if (existing !== undefined) {
      if (existing.parentId === undefined && input.parentId !== undefined) existing.parentId = input.parentId
      if (existing.name === undefined && input.name !== undefined) existing.name = input.name
      if (existing.label === undefined && input.label !== undefined) existing.label = input.label
      if (existing.preset === undefined && input.preset !== undefined) existing.preset = input.preset
      if (existing.status === undefined && input.status !== undefined) existing.status = input.status
      if (existing.sourceId === undefined && input.sourceId !== undefined) existing.sourceId = input.sourceId
      return
    }
    if (agentById.size >= AGENT_FLOW_MAX_AGENTS) {
      truncated = true
      return
    }
    const agent: MutableAgent = {
      id: input.id,
      ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.label === undefined ? {} : { label: input.label }),
      ...(input.preset === undefined ? {} : { preset: input.preset }),
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
    }
    agentById.set(agent.id, agent)
    agentOrder.push(agent.id)
  }
  const parentSessionId = safeIdentifier(input.parentSessionId)
  const currentSessionId = safeIdentifier(input.sessionId)
  const ownerRawId = safeIdentifier(input.ownerAgentId)
  const rootOwnerRawId = ownerRawId ?? currentSessionId
  const rootAgentId =
    rootOwnerRawId === undefined
      ? 'agent:unscoped'
      : (prefixedId('agent', rootOwnerRawId) ?? 'agent:unscoped')
  const parentAgentFlowId = parentSessionId === undefined ? undefined : prefixedId('agent', parentSessionId)
  const sessionTitleLabel = sanitizeLabel(input.sessionTitle)
  const sessionPresetLabel = sanitizeLabel(input.sessionPresetName)
  const rootAgentLabel = sessionTitleLabel ?? sessionPresetLabel
  registerAgent({
    id: rootAgentId,
    ...(parentAgentFlowId === undefined ? {} : { parentId: parentAgentFlowId }),
    ...(sessionPresetLabel === undefined ? {} : { name: sessionPresetLabel }),
    ...(sessionTitleLabel === undefined ? {} : { label: sessionTitleLabel }),
    ...(sessionPresetLabel === undefined ? {} : { preset: sessionPresetLabel }),
    sourceId: rootOwnerRawId,
  })
  const contextCandidates: Candidate[] = []
  const contextById = new Map<string, Candidate>()

  const addContext = (candidate: Candidate | undefined): Candidate | undefined => {
    if (candidate === undefined) return undefined
    const existing = contextById.get(candidate.node.id)
    if (existing !== undefined) return existing
    if (seenNodeIds.has(candidate.node.id)) return undefined
    if (contextCandidates.length >= AGENT_FLOW_MAX_NODES) {
      truncated = true
      return undefined
    }
    seenNodeIds.add(candidate.node.id)
    contextCandidates.push(candidate)
    contextById.set(candidate.node.id, candidate)
    return candidate
  }

  const ensureContextAgent = (rawSessionId: unknown, label?: string): Candidate | undefined => {
    const id = prefixedId('agent', rawSessionId)
    if (id === undefined) return undefined
    const existing = contextById.get(id)
    if (existing !== undefined) {
      if (label !== undefined && existing.node.label === undefined)
        existing.node = { ...existing.node, label }
      return existing
    }
    return addContext({
      node: {
        id,
        agentId: rootAgentId,
        kind: 'agent',
        role: 'agent',
        status: 'unknown',
        ...(label === undefined ? {} : { label }),
      },
    })
  }

  const parentAgent =
    parentSessionId !== undefined && parentSessionId !== currentSessionId
      ? ensureContextAgent(input.parentSessionId)
      : undefined
  const currentAgent =
    currentSessionId === undefined ? undefined : ensureContextAgent(input.sessionId, rootAgentLabel)
  const currentAgentId = currentAgent?.node.id
  if (currentAgent !== undefined && parentAgent !== undefined)
    currentAgent.parentAgentFlowId = parentAgent.node.id

  const selectedSubagents: SelectedSubagent[] = []
  const selectedSubagentFlowIds = new Map<string, string>()
  for (const raw of subagentsInput) {
    if (!isRecord(raw)) continue
    if (raw.kind !== 'child' && raw.kind !== 'diagnostic') continue
    const rawId = typeof raw.id === 'string' ? raw.id : undefined
    const flowId = prefixedId('subagent', rawId)
    const agentId = prefixedId('agent', rawId)
    const rawParentSessionId = typeof raw.parentSessionId === 'string' ? raw.parentSessionId : ''
    const parentSafe = safeIdentifier(rawParentSessionId)
    if (rawId === undefined || flowId === undefined || agentId === undefined || parentSafe === undefined)
      continue
    if (selectedSubagents.some((entry) => entry.flowId === flowId)) continue
    if (selectedSubagents.length >= AGENT_FLOW_MAX_NODES) {
      truncated = true
      break
    }
    selectedSubagents.push({
      entry: raw as unknown as SubagentView | SubagentDiagnosticView,
      rawId,
      flowId,
      agentId,
      rawParentSessionId,
    })
    selectedSubagentFlowIds.set(safeIdentifier(rawId) ?? rawId, flowId)
  }
  for (const selected of selectedSubagents) {
    const parentSafe = safeIdentifier(selected.rawParentSessionId)
    if (parentSafe !== undefined && !selectedSubagentFlowIds.has(parentSafe))
      ensureContextAgent(selected.rawParentSessionId)
    const entry = selected.entry
    const child = entry.kind === 'child' ? entry : undefined
    const diagnostic = entry.kind === 'diagnostic' ? entry : undefined
    const status: AgentFlowStatus =
      diagnostic !== undefined || child?.mode === 'external'
        ? 'unavailable'
        : child?.activity === 'running' || child?.activity === 'inactive'
          ? child.activity
          : 'unknown'
    const childLabels =
      child === undefined
        ? []
        : [sanitizeLabel(child.name), sanitizeLabel(child.label)].filter(
            (value): value is string => value !== undefined,
          )
    const label =
      child === undefined
        ? undefined
        : childLabels.length > 0
          ? sanitizeLabel(childLabels.join(' · '))
          : sanitizeLabel(child.id)
    const name = child === undefined ? undefined : sanitizeLabel(child.name)
    const taskLabel = child === undefined ? undefined : sanitizeLabel(child.label)
    const parentAgentId =
      parentSafe === rootOwnerRawId
        ? rootAgentId
        : parentSafe === undefined
          ? undefined
          : prefixedId('agent', parentSafe)
    registerAgent({
      id: selected.agentId,
      ...(parentAgentId === undefined ? {} : { parentId: parentAgentId }),
      ...(name === undefined ? {} : { name }),
      ...(taskLabel === undefined ? {} : { label: taskLabel }),
      ...(status === 'unknown' ? {} : { status }),
      ...(safeIdentifier(selected.rawId) === undefined ? {} : { sourceId: safeIdentifier(selected.rawId) }),
    })
    const candidate: Candidate = {
      node: {
        id: selected.flowId,
        agentId: selected.agentId,
        kind: 'subagent',
        role: 'subagent',
        status,
        ...(label === undefined ? {} : { label }),
      },
      ...(parentSafe === undefined ? {} : { subagentParentId: parentSafe }),
    }
    const added = addContext(candidate)
    if (added === undefined) {
      truncated = true
      break
    }
  }

  const timelineCapacity = Math.max(0, AGENT_FLOW_MAX_NODES - contextCandidates.length)
  const timelineSlots: (Candidate | undefined)[] = new Array<Candidate | undefined>(timelineCapacity)
  const timelineById = new Map<string, number>()
  let timelineFilled = 0
  let timelineNextSlot = 0
  const emittedTurnIds = new Set<string>()
  let pendingTurnIndex = 0

  const addTimeline = (candidate: Candidate): boolean => {
    if (timelineCapacity <= 0) {
      truncated = true
      return false
    }
    if (seenNodeIds.has(candidate.node.id)) return false
    if (timelineFilled < timelineCapacity) {
      timelineSlots[timelineFilled] = candidate
      timelineById.set(candidate.node.id, timelineFilled)
      timelineFilled += 1
      timelineNextSlot = timelineFilled % timelineCapacity
      seenNodeIds.add(candidate.node.id)
      return true
    }
    const evicted = timelineSlots[timelineNextSlot]
    if (evicted !== undefined) timelineById.delete(evicted.node.id)
    timelineSlots[timelineNextSlot] = candidate
    timelineById.set(candidate.node.id, timelineNextSlot)
    seenNodeIds.add(candidate.node.id)
    timelineNextSlot = (timelineNextSlot + 1) % timelineCapacity
    truncated = true
    return true
  }

  const updateTimelineNode = (id: string, update: (node: AgentFlowNode) => AgentFlowNode): void => {
    const slot = timelineById.get(id)
    if (slot === undefined) return
    const candidate = timelineSlots[slot]
    if (candidate === undefined || candidate.node.id !== id) return
    candidate.node = update(candidate.node)
  }

  const ensureTurn = (turn: number): string => {
    const id = `turn:${turn}`
    if (emittedTurnIds.has(id)) return id
    emittedTurnIds.add(id)
    const timing = turnTimings.get(turn)
    const status = turnStatus(turn, timing, activeTurn, closedTurns)
    const node: AgentFlowNode = {
      id,
      agentId: rootAgentId,
      kind: 'turn',
      role: 'agent',
      status,
      turn,
      ...(timing?.startedAt === undefined ? {} : { startedAt: timing.startedAt }),
      ...(timing?.endedAt === undefined ? {} : { endedAt: timing.endedAt }),
    }
    addTimeline({ node, isTurn: true, turn })
    return id
  }

  const emitPendingTurnsBefore = (limit?: number): void => {
    while (pendingTurnIndex < pendingTurns.length) {
      const turn = pendingTurns[pendingTurnIndex]
      if (turn === undefined) break
      if (limit !== undefined && turn >= limit) break
      pendingTurnIndex += 1
      ensureTurn(turn)
    }
  }

  const ensureTurnFor = (turn: number | undefined): void => {
    if (turn === undefined) return
    emitPendingTurnsBefore(turn)
    ensureTurn(turn)
  }

  const updateTurnUsage = (turn: number | undefined, usage: TokenUsage | undefined): void => {
    if (turn === undefined || usage === undefined) return
    updateTimelineNode(`turn:${turn}`, (node) => ({ ...node, usage }))
  }

  const updateTurnStatus = (turn: number, status: AgentFlowStatus): void => {
    const id = `turn:${turn}`
    updateTimelineNode(id, (node) => (node.status === 'unknown' ? { ...node, status } : node))
  }

  const emitUser = (raw: Record<string, unknown>): void => {
    const rawId = typeof raw.id === 'string' ? raw.id : undefined
    const flowId = prefixedId('user', rawId)
    if (rawId === undefined || flowId === undefined) return
    const source = raw.source
    if (source !== undefined && typeof source !== 'string') return
    const normalizedSource = source?.trim().toLowerCase()
    if (normalizedSource !== undefined && normalizedSource !== 'user') return
    const sourceId = rawIdentifier(rawId)
    addTimeline({
      node: {
        id: flowId,
        agentId: rootAgentId,
        kind: 'user',
        role: 'agent',
        status: 'unknown',
        ...(sourceId === undefined ? {} : { sourceId }),
      },
      isUser: true,
    })
  }

  const emitAssistant = (raw: Record<string, unknown>): void => {
    const rawId = typeof raw.id === 'string' ? raw.id : undefined
    const flowId = prefixedId('model', rawId)
    if (rawId === undefined || flowId === undefined) return
    const turn = nonNegativeInt(raw.turn)
    const step = nonNegativeInt(raw.step)
    ensureTurnFor(turn)
    const timing = isRecord(raw.timing) ? raw.timing : undefined
    const streaming = typeof raw.streaming === 'boolean' ? raw.streaming : undefined
    const status: AgentFlowStatus =
      streaming === true
        ? 'running'
        : raw.interrupted === true
          ? 'interrupted'
          : streaming === false
            ? 'completed'
            : 'unknown'
    const startedAt = epochMs(timing?.stepStartTime)
    const endedAt = streaming === true ? undefined : epochMs(timing?.completedTime)
    const firstTokenAt = epochMs(timing?.firstTokenTime)
    const modelLabel = sanitizeLabel(raw.modelLabel)
    const usage = safeUsage(raw.usage)
    const sourceId = rawIdentifier(rawId)
    const candidate: Candidate = {
      node: {
        id: flowId,
        agentId: rootAgentId,
        kind: 'model',
        role: 'model',
        status,
        ...(modelLabel === undefined ? {} : { label: modelLabel }),
        ...(turn === undefined ? {} : { turn }),
        ...(step === undefined ? {} : { step }),
        ...(modelLabel === undefined ? {} : { modelLabel }),
        ...(usage === undefined ? {} : { usage }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
        ...(sourceId === undefined ? {} : { sourceId }),
      },
      ...(turn === undefined ? {} : { turn }),
      ...(step === undefined ? {} : { step }),
    }
    addTimeline(candidate)
    const turnUsage = safeUsage(raw.turnUsage)
    if (turn !== undefined && turnUsage !== undefined) updateTurnUsage(turn, turnUsage)
    if (turn !== undefined && raw.turnCompleted === true) updateTurnStatus(turn, 'completed')
  }

  const emitTool = (raw: Record<string, unknown>): void => {
    const rawId = typeof raw.id === 'string' ? raw.id : undefined
    const flowId = prefixedId('tool', rawId)
    const tool = isRecord(raw.tool) ? raw.tool : undefined
    if (rawId === undefined || flowId === undefined || tool === undefined) return
    const turn = nonNegativeInt(tool.turn)
    const step = nonNegativeInt(tool.step)
    ensureTurnFor(turn)
    const status = toolStatus(tool.status)
    const startedAt = isoTime(tool.startedAt)
    const terminal = status === 'completed' || status === 'failed' || status === 'cancelled'
    const endedAt = terminal ? isoTime(tool.completedAt) : undefined
    const label = sanitizeLabel(tool.name)
    const shortId = safeIdentifier(rawId, AGENT_FLOW_MAX_LABEL_LENGTH)
    const sourceId = rawIdentifier(rawId)
    addTimeline({
      node: {
        id: flowId,
        agentId: rootAgentId,
        kind: 'tool',
        role: 'tool',
        status,
        ...(label === undefined ? {} : { label }),
        ...(shortId === undefined ? {} : { shortId }),
        ...(turn === undefined ? {} : { turn }),
        ...(step === undefined ? {} : { step }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(sourceId === undefined ? {} : { sourceId }),
      },
      ...(turn === undefined ? {} : { turn }),
      ...(step === undefined ? {} : { step }),
      toolNode: raw as unknown as ToolTimelineNode,
    })
  }

  const emitWorkflow = (raw: Record<string, unknown>): void => {
    const rawId = typeof raw.id === 'string' ? raw.id : undefined
    const workflow = isRecord(raw.workflow) ? raw.workflow : undefined
    const workflowId = workflow === undefined ? undefined : prefixedId('workflow', workflow.id)
    if (rawId === undefined || workflow === undefined || workflowId === undefined) return
    const status = workflowStatus(workflow.status)
    const label = sanitizeLabel(workflow.name) ?? sanitizeLabel(workflow.id)
    const startedAt = epochMs(raw.startedAt)
    const endedAt = epochMs(raw.endedAt)
    const sourceId = rawIdentifier(rawId)
    addTimeline({
      node: {
        id: workflowId,
        agentId: rootAgentId,
        kind: 'workflow',
        role: 'workflow',
        status,
        ...(label === undefined ? {} : { label }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(sourceId === undefined ? {} : { sourceId }),
      },
    })
    const memberTimings = readMemberTimings(raw.memberTimings)
    const members = readWorkflowMembers(workflow.stages)
    for (const member of members) {
      const memberId = `${workflowId}:member:${member.seq}`
      const memberStatus = workflowMemberStatus(member.status)
      const memberTiming = memberTimings.get(member.seq)
      const memberTerminal =
        memberStatus === 'completed' ||
        memberStatus === 'failed' ||
        memberStatus === 'cancelled' ||
        memberStatus === 'interrupted'
      const memberLabel = sanitizeLabel(member.label)
      const memberStartedAt = memberTiming?.startedAt
      const memberEndedAt = memberTerminal ? memberTiming?.endedAt : undefined
      const childFlowId = prefixedId('subagent', member.childId)
      const childRawId = safeIdentifier(member.childId)
      const memberAgentId =
        prefixedId('agent', member.childId) ?? prefixedId('agent', memberId) ?? rootAgentId
      registerAgent({
        id: memberAgentId,
        parentId: rootAgentId,
        ...(memberLabel === undefined ? {} : { label: memberLabel }),
        ...(memberStatus === 'unknown' ? {} : { status: memberStatus }),
        ...(childRawId === undefined ? {} : { sourceId: childRawId }),
      })
      addTimeline({
        node: {
          id: memberId,
          agentId: memberAgentId,
          kind: 'workflow-member',
          role: 'workflow',
          status: memberStatus,
          ...(memberLabel === undefined ? {} : { label: memberLabel }),
          ...(memberStartedAt === undefined ? {} : { startedAt: memberStartedAt }),
          ...(memberEndedAt === undefined ? {} : { endedAt: memberEndedAt }),
        },
        workflowRootId: workflowId,
        ...(childFlowId === undefined ? {} : { memberChildId: childFlowId }),
      })
      if (childFlowId !== undefined && !seenNodeIds.has(childFlowId)) {
        addTimeline({
          node: {
            id: childFlowId,
            agentId: memberAgentId,
            kind: 'subagent',
            role: 'subagent',
            status: 'unknown',
            ...(memberLabel === undefined ? {} : { label: memberLabel }),
          },
        })
      }
    }
  }

  const emitTeam = (raw: Record<string, unknown>): void => {
    const activity = isRecord(raw.activity) ? raw.activity : undefined
    if (activity === undefined) return
    const teamIdSafe = safeIdentifier(activity.teamId)
    const teamRootId = teamIdSafe === undefined ? undefined : `team:${teamIdSafe}`
    if (teamIdSafe === undefined || teamRootId === undefined) return
    const ensureTeamRoot = (): void => {
      const label = sanitizeLabel(teamIdSafe)
      addTimeline({
        node: {
          id: teamRootId,
          agentId: rootAgentId,
          kind: 'team',
          role: 'team',
          status: 'unknown',
          ...(label === undefined ? {} : { label }),
        },
      })
    }
    const startedAt = epochMs(raw.startedAt)
    const updatedAt = epochMs(raw.updatedAt)
    const activityKind = activity.kind
    if (activityKind === 'member') {
      const memberIdSafe = safeIdentifier(activity.memberId)
      if (memberIdSafe === undefined) return
      ensureTeamRoot()
      const phase = teamMemberPhase(activity.phase)
      const label = sanitizeLabel(activity.name)
      const endedAt = phase === 'failed' ? updatedAt : undefined
      addTimeline({
        node: {
          id: `team-member:${teamIdSafe}:${memberIdSafe}`,
          agentId: rootAgentId,
          kind: 'team-member',
          role: 'team',
          status: phase,
          ...(label === undefined ? {} : { label }),
          ...(startedAt === undefined ? {} : { startedAt }),
          ...(endedAt === undefined ? {} : { endedAt }),
          ...(updatedAt === undefined ? {} : { updatedAt }),
        },
        teamRootId,
        teamScope: teamIdSafe,
        teamMemberId: memberIdSafe,
      })
      return
    }
    if (activityKind === 'task') {
      const taskIdSafe = safeIdentifier(activity.taskId)
      if (taskIdSafe === undefined) return
      ensureTeamRoot()
      const status = teamTaskStatus(activity.status)
      const label = sanitizeLabel(activity.subject)
      const terminal = status === 'completed' || status === 'deleted'
      const endedAt = terminal ? updatedAt : undefined
      const ownerId = safeIdentifier(activity.ownerId)
      addTimeline({
        node: {
          id: `team-task:${teamIdSafe}:${taskIdSafe}`,
          agentId: rootAgentId,
          kind: 'team-task',
          role: 'team',
          status,
          ...(label === undefined ? {} : { label }),
          ...(startedAt === undefined ? {} : { startedAt }),
          ...(endedAt === undefined ? {} : { endedAt }),
          ...(updatedAt === undefined ? {} : { updatedAt }),
        },
        teamRootId,
        teamScope: teamIdSafe,
        ...(ownerId === undefined ? {} : { taskOwnerMemberId: ownerId }),
      })
      return
    }
    if (activityKind === 'message.queued' || activityKind === 'message.delivered') {
      const messageIdSafe = safeIdentifier(activity.messageId)
      if (messageIdSafe === undefined) return
      ensureTeamRoot()
      const delivered = activityKind === 'message.delivered'
      const label = sanitizeLabel(activity.senderName)
      const targetId = safeIdentifier(activity.targetId)
      addTimeline({
        node: {
          id: `team-message:${teamIdSafe}:${messageIdSafe}`,
          agentId: rootAgentId,
          kind: 'team-message',
          role: 'team',
          status: delivered ? 'delivered' : 'queued',
          ...(label === undefined ? {} : { label }),
          ...(startedAt === undefined ? {} : { startedAt }),
          ...(delivered && updatedAt !== undefined ? { endedAt: updatedAt } : {}),
          ...(updatedAt === undefined ? {} : { updatedAt }),
        },
        teamRootId,
        teamScope: teamIdSafe,
        ...(targetId === undefined ? {} : { messageTargetMemberId: targetId }),
      })
    }
  }

  const emitTurnTerminal = (raw: Record<string, unknown>): void => {
    const turn = nonNegativeInt(raw.turn)
    if (turn === undefined) return
    ensureTurnFor(turn)
    const reason = safeTurnReason(raw.reason)
    if (reason !== undefined) updateTurnStatus(turn, reason)
  }

  const processNode = (value: unknown): void => {
    if (!isRecord(value) || typeof value.kind !== 'string' || typeof value.id !== 'string') return
    switch (value.kind) {
      case 'user-message':
        emitUser(value)
        break
      case 'assistant-message':
        emitAssistant(value)
        break
      case 'tool':
        emitTool(value)
        break
      case 'workflow':
        emitWorkflow(value)
        break
      case 'team':
        emitTeam(value)
        break
      case 'turn-terminal':
        emitTurnTerminal(value)
        break
      default:
        break
    }
  }

  if (timelineCapacity > 0) {
    // Timing records can outlive their messages. Flush older boundaries before
    // the request, while keeping the request ahead of its own turn.
    let lookahead = 0
    for (const [index, node] of nodes.entries()) {
      if (isRecord(node) && node.kind === 'user-message' && pendingTurnIndex < pendingTurns.length) {
        lookahead = Math.max(index + 1, lookahead)
        while (lookahead < nodes.length) {
          const next = nodes[lookahead]
          const turn = !isRecord(next)
            ? undefined
            : nonNegativeInt(
                next.kind === 'tool' && isRecord(next.tool)
                  ? next.tool.turn
                  : next?.kind === 'assistant-message' || next?.kind === 'turn-terminal'
                    ? next.turn
                    : undefined,
              )
          if (turn !== undefined) {
            emitPendingTurnsBefore(turn)
            break
          }
          lookahead++
        }
      }
      processNode(node)
    }
    emitPendingTurnsBefore()
  } else if (nodes.length > 0 || pendingTurns.length > 0) {
    truncated = true
  }

  const timelineCandidates: Candidate[] = []
  if (timelineFilled < timelineCapacity) {
    for (let index = 0; index < timelineFilled; index += 1) {
      const candidate = timelineSlots[index]
      if (candidate !== undefined) timelineCandidates.push(candidate)
    }
  } else {
    for (let offset = 0; offset < timelineFilled; offset += 1) {
      const candidate = timelineSlots[(timelineNextSlot + offset) % timelineCapacity]
      if (candidate !== undefined) timelineCandidates.push(candidate)
    }
  }

  const orderedCandidates = [...contextCandidates, ...timelineCandidates]
  const allIds = new Set(orderedCandidates.map((candidate) => candidate.node.id))
  const edges: AgentFlowEdge[] = []
  const edgeKeys = new Set<string>()
  let edgeCount = 0

  const addEdge = (from: string, to: string, kind: AgentFlowEdgeKind): boolean => {
    if (from === to || !allIds.has(from) || !allIds.has(to)) return false
    if (edgeCount >= AGENT_FLOW_MAX_EDGES) {
      truncated = true
      return false
    }
    const key = `${from}\u0000${to}\u0000${kind}`
    if (edgeKeys.has(key)) return false
    edgeKeys.add(key)
    edges.push({ id: `${from}->${to}:${kind}`, from, to, kind })
    edgeCount += 1
    return true
  }

  const modelsByTurnStep = new Map<string, AgentFlowNode[]>()
  for (const candidate of orderedCandidates) {
    if (candidate.node.kind !== 'model' || candidate.turn === undefined || candidate.step === undefined)
      continue
    const key = `${candidate.turn}:${candidate.step}`
    const models = modelsByTurnStep.get(key) ?? []
    models.push(candidate.node)
    modelsByTurnStep.set(key, models)
  }
  const modelByTurnStep = new Map<string, string>()
  for (const [key, models] of modelsByTurnStep) {
    const only = models.length === 1 ? models[0] : undefined
    if (only !== undefined) modelByTurnStep.set(key, only.id)
  }

  const toolNodes: ToolTimelineNode[] = []
  const toolFlowIdByRawId = new Map<string, string>()
  const ptcChildFlowIds = new Set<string>()
  for (const candidate of orderedCandidates) {
    if (candidate.node.kind !== 'tool' || candidate.toolNode === undefined) continue
    toolNodes.push(candidate.toolNode)
    if (!toolFlowIdByRawId.has(candidate.toolNode.id))
      toolFlowIdByRawId.set(candidate.toolNode.id, candidate.node.id)
    if (candidate.toolNode.tool.parentCallId !== undefined) ptcChildFlowIds.add(candidate.node.id)
  }

  const subagentParentByNode = new Map<string, string>()
  const addSubagentParentEdge = (childId: string, parentId: string): void => {
    let cursor: string | undefined = parentId
    const visited = new Set<string>()
    while (cursor !== undefined) {
      if (cursor === childId || visited.has(cursor)) return
      visited.add(cursor)
      cursor = subagentParentByNode.get(cursor)
    }
    if (addEdge(parentId, childId, 'agent-subagent')) subagentParentByNode.set(childId, parentId)
  }

  for (const candidate of orderedCandidates) {
    const node = candidate.node
    switch (node.kind) {
      case 'turn':
        if (currentAgentId !== undefined) addEdge(currentAgentId, node.id, 'agent-turn')
        break
      case 'user':
        if (currentAgentId !== undefined) addEdge(currentAgentId, node.id, 'agent-user')
        break
      case 'model':
        if (candidate.turn !== undefined) {
          const turnId = `turn:${candidate.turn}`
          if (allIds.has(turnId)) addEdge(turnId, node.id, 'turn-model')
        }
        break
      case 'tool':
        if (!ptcChildFlowIds.has(node.id) && candidate.turn !== undefined) {
          const turnId = `turn:${candidate.turn}`
          const modelId =
            candidate.step === undefined
              ? undefined
              : modelByTurnStep.get(`${candidate.turn}:${candidate.step}`)
          if (modelId !== undefined && allIds.has(modelId)) addEdge(modelId, node.id, 'model-tool')
          else if (allIds.has(turnId)) addEdge(turnId, node.id, 'turn-tool')
        }
        break
      case 'workflow':
        if (currentAgentId !== undefined) addEdge(currentAgentId, node.id, 'agent-workflow')
        break
      case 'workflow-member':
        if (candidate.workflowRootId !== undefined && allIds.has(candidate.workflowRootId))
          addEdge(candidate.workflowRootId, node.id, 'workflow-member')
        if (candidate.memberChildId !== undefined && allIds.has(candidate.memberChildId))
          addEdge(node.id, candidate.memberChildId, 'member-child')
        break
      case 'subagent': {
        if (candidate.subagentParentId === undefined) break
        const subagentParentId = `subagent:${candidate.subagentParentId}`
        const agentParentId = `agent:${candidate.subagentParentId}`
        const parentId = allIds.has(subagentParentId)
          ? subagentParentId
          : allIds.has(agentParentId)
            ? agentParentId
            : undefined
        if (parentId !== undefined) addSubagentParentEdge(node.id, parentId)
        break
      }
      case 'agent':
        if (candidate.parentAgentFlowId !== undefined && allIds.has(candidate.parentAgentFlowId))
          addEdge(candidate.parentAgentFlowId, node.id, 'parent-session')
        break
      case 'team':
        if (currentAgentId !== undefined) addEdge(currentAgentId, node.id, 'agent-team')
        break
      case 'team-member':
        if (candidate.teamRootId !== undefined && allIds.has(candidate.teamRootId))
          addEdge(candidate.teamRootId, node.id, 'team-member')
        break
      case 'team-task': {
        if (candidate.teamRootId !== undefined && allIds.has(candidate.teamRootId))
          addEdge(candidate.teamRootId, node.id, 'team-task')
        if (candidate.teamScope !== undefined && candidate.taskOwnerMemberId !== undefined) {
          const ownerId = `team-member:${candidate.teamScope}:${candidate.taskOwnerMemberId}`
          if (allIds.has(ownerId)) addEdge(ownerId, node.id, 'task-owner')
        }
        break
      }
      case 'team-message': {
        if (candidate.teamRootId !== undefined && allIds.has(candidate.teamRootId))
          addEdge(candidate.teamRootId, node.id, 'team-message')
        if (candidate.teamScope !== undefined && candidate.messageTargetMemberId !== undefined) {
          const targetId = `team-member:${candidate.teamScope}:${candidate.messageTargetMemberId}`
          if (allIds.has(targetId)) addEdge(node.id, targetId, 'message-target')
        }
        break
      }
    }
  }

  if (toolNodes.length > 0) {
    const treeRoots = projectToolCallTree(toolNodes)
    const stack: ToolCallTreeNode[] = [...treeRoots].reverse()
    while (stack.length > 0) {
      const entry = stack.pop()
      if (entry === undefined) continue
      const parentFlowId = toolFlowIdByRawId.get(entry.node.id)
      for (let index = entry.children.length - 1; index >= 0; index -= 1) {
        const child = entry.children[index]
        if (child === undefined) continue
        stack.push(child)
        if (parentFlowId === undefined) continue
        const childFlowId = toolFlowIdByRawId.get(child.node.id)
        if (childFlowId !== undefined) addEdge(parentFlowId, childFlowId, 'tool-subcall')
      }
    }
  }

  const toolParentByChild = new Map<string, string>()
  for (const edge of edges) {
    if (edge.kind === 'tool-subcall') toolParentByChild.set(edge.to, edge.from)
  }
  const candidateById = new Map(orderedCandidates.map((candidate) => [candidate.node.id, candidate]))
  for (const candidate of orderedCandidates) {
    if (candidate.node.kind !== 'tool') continue
    const stepModel = toolStepModel(candidate.node, toolParentByChild, candidateById, modelsByTurnStep)
    if (stepModel !== undefined) updateTimelineNode(candidate.node.id, (node) => ({ ...node, stepModel }))
  }

  const agents: AgentFlowAgent[] = agentOrder.flatMap((id) => {
    const agent = agentById.get(id)
    if (agent === undefined) return []
    const depth = agentDepth(agent.id, rootAgentId, agentById)
    return [
      {
        id: agent.id,
        ...(agent.parentId === undefined ? {} : { parentId: agent.parentId }),
        ...(agent.name === undefined ? {} : { name: agent.name }),
        ...(agent.label === undefined ? {} : { label: agent.label }),
        ...(agent.preset === undefined ? {} : { preset: agent.preset }),
        ...(agent.status === undefined ? {} : { status: agent.status }),
        depth,
        ...(agent.sourceId === undefined ? {} : { sourceId: agent.sourceId }),
      },
    ]
  })

  return {
    nodes: orderedCandidates.map((candidate) => candidate.node),
    edges,
    agents,
    truncated,
  }
}

function agentDepth(
  id: string,
  rootId: string,
  agents: ReadonlyMap<string, { readonly id: string; readonly parentId?: string }>,
): number {
  if (id === rootId) return 0
  const visited = new Set<string>()
  let depth = 0
  let current = id
  while (current !== rootId) {
    if (visited.has(current)) return depth
    visited.add(current)
    const parentId = agents.get(current)?.parentId
    if (parentId === undefined) return depth + 1
    depth += 1
    if (!agents.has(parentId)) return depth
    current = parentId
  }
  return depth
}

function toolStepModel(
  toolNode: AgentFlowNode,
  toolParentByChild: ReadonlyMap<string, string>,
  candidateById: ReadonlyMap<string, Candidate>,
  modelsByTurnStep: ReadonlyMap<string, readonly AgentFlowNode[]>,
): string | undefined {
  let turn = toolNode.turn
  let step = toolNode.step
  let currentId = toolNode.id
  const visited = new Set<string>()
  while (turn === undefined || step === undefined) {
    if (visited.has(currentId)) return undefined
    visited.add(currentId)
    const parentId = toolParentByChild.get(currentId)
    if (parentId === undefined) return undefined
    const parent = candidateById.get(parentId)?.node
    if (parent === undefined || parent.kind !== 'tool') return undefined
    turn = parent.turn
    step = parent.step
    currentId = parentId
  }
  const models = modelsByTurnStep.get(`${turn}:${step}`) ?? []
  if (models.length !== 1) return undefined
  return models[0]?.modelLabel
}

function readTurnTimings(value: unknown): Map<number, TurnTiming> {
  const result = new Map<number, TurnTiming>()
  if (!isRecord(value)) return result
  for (const [key, raw] of Object.entries(value)) {
    if (!/^(?:0|[1-9]\d*)$/u.test(key)) continue
    const turn = Number(key)
    if (!Number.isSafeInteger(turn) || turn < 0) continue
    if (!isRecord(raw)) continue
    const startedAt = epochMs(raw.startedAt)
    const endedAt = epochMs(raw.endedAt)
    const endReason = safeTurnReason(raw.endReason)
    result.set(turn, {
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(endReason === undefined ? {} : { endReason }),
    })
  }
  return result
}

function turnStatus(
  turn: number,
  timing: TurnTiming | undefined,
  activeTurn: number | undefined,
  closedTurns: ReadonlySet<number>,
): AgentFlowStatus {
  if (timing?.endReason !== undefined) return timing.endReason
  if (activeTurn === turn) return 'running'
  if (closedTurns.has(turn)) return 'unknown'
  return 'unknown'
}

function readMemberTimings(
  value: unknown,
): Map<number, { readonly startedAt?: number; readonly endedAt?: number }> {
  const result = new Map<number, { readonly startedAt?: number; readonly endedAt?: number }>()
  if (!Array.isArray(value)) return result
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const seq = nonNegativeInt(raw.seq)
    if (seq === undefined || result.has(seq)) continue
    const startedAt = epochMs(raw.startedAt)
    const endedAt = epochMs(raw.endedAt)
    result.set(seq, {
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(endedAt === undefined ? {} : { endedAt }),
    })
  }
  return result
}

function readWorkflowMembers(stages: unknown): readonly {
  readonly seq: number
  readonly label: unknown
  readonly childId: unknown
  readonly status: unknown
}[] {
  if (!Array.isArray(stages)) return []
  const members: { seq: number; label: unknown; childId: unknown; status: unknown }[] = []
  const seen = new Set<number>()
  for (const stage of stages) {
    if (!isRecord(stage) || !Array.isArray(stage.members)) continue
    for (const member of stage.members) {
      if (!isRecord(member)) continue
      const seq = nonNegativeInt(member.seq)
      if (seq === undefined || seen.has(seq)) continue
      seen.add(seq)
      members.push({ seq, label: member.label, childId: member.childId, status: member.status })
    }
  }
  return members
}

function safeTurnReason(value: unknown): TurnEndReasonKind | undefined {
  return value === 'completed' ||
    value === 'aborted' ||
    value === 'blocked' ||
    value === 'error' ||
    value === 'max-tokens' ||
    value === 'interrupted' ||
    value === 'unknown'
    ? value
    : undefined
}

function workflowStatus(value: unknown): AgentFlowStatus {
  return value === 'running' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'interrupted'
    ? value
    : 'unknown'
}

function workflowMemberStatus(value: unknown): AgentFlowStatus {
  return value === 'running' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'interrupted'
    ? value
    : 'unknown'
}

function toolStatus(value: unknown): AgentFlowStatus {
  return value === 'queued' ||
    value === 'running' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled'
    ? value
    : 'unknown'
}

function teamMemberPhase(value: unknown): AgentFlowStatus {
  return value === 'provisioning' || value === 'active' || value === 'failed' ? value : 'unknown'
}

function teamTaskStatus(value: unknown): AgentFlowStatus {
  return value === 'pending' || value === 'in_progress' || value === 'completed' || value === 'deleted'
    ? value
    : 'unknown'
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function epochMs(value: unknown): number | undefined {
  return typeof value === 'number' && value <= 8_640_000_000_000_000 ? nonNegativeInt(value) : undefined
}

function isoTime(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Date.parse(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

function safeUsage(value: unknown): TokenUsage | undefined {
  if (!isRecord(value)) return undefined
  const inputTokens = nonNegativeInt(value.inputTokens)
  const outputTokens = nonNegativeInt(value.outputTokens)
  if (inputTokens === undefined || outputTokens === undefined) return undefined
  const totalTokens = nonNegativeInt(value.totalTokens)
  const cacheReadTokens = nonNegativeInt(value.cacheReadTokens)
  const cacheWriteTokens = nonNegativeInt(value.cacheWriteTokens)
  const reasoningTokens = nonNegativeInt(value.reasoningTokens)
  return {
    inputTokens,
    outputTokens,
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeIdentifier(value: unknown, maxLength = AGENT_FLOW_MAX_IDENTIFIER_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const sanitized = trimmed.slice(0, maxLength * 2).replace(/[^A-Za-z0-9_.:@-]+/gu, '_')
  if (sanitized === '') return undefined
  return sanitized.slice(0, maxLength)
}

function prefixedId(prefix: string, value: unknown): string | undefined {
  const id = safeIdentifier(value)
  return id === undefined ? undefined : `${prefix}:${id}`
}

function rawIdentifier(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > AGENT_FLOW_MAX_IDENTIFIER_LENGTH) return undefined
  return /^[A-Za-z0-9_.:@-]+$/u.test(trimmed) ? trimmed : undefined
}

// Mirror the shared redaction rules locally: timeline may depend only on domain.
// Labels come from structured fields, but workflow/member/subagent/team labels
// are model-authored enough to carry a path or credential-shaped text.
const QUOTED_ABSOLUTE_PATH_PATTERN =
  /"(?:[A-Za-z]:[\\/]|\\\\|\/|file:\/\/)[^"\r\n]*"|'(?:[A-Za-z]:[\\/]|\\\\|\/|file:\/\/)[^'\r\n]*'/giu
const FILE_URI_PATTERN = /\bfile:\/\/[^\s"'<>]+/giu
const ABSOLUTE_PATH_PATTERN =
  /(?<![A-Za-z0-9_.~%:/-])(?:[A-Za-z]:[\\/]|\\\\|\/)(?:[^\s\\/"'<>|:*?]+[\\/])*[^\s\\/"'<>|:*?]*/gu
const LABELLED_AUTH_SCHEME_PATTERN = /\b(authorization\s*[:=]\s*)(?:bearer|basic|token)\s+\S+/giu
const AUTH_SCHEME_PATTERN = /\b(bearer|basic)\s+\S+/giu
const QUERY_CREDENTIAL_PATTERN =
  /([?&](?:key|apikey|api_key|access_token|refresh_token|auth_token|token|secret|password|auth)=)[^&\s]+/giu
const SENSITIVE_TEXT_PATTERN =
  /\b((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|auth[_ -]?token|authorization|password|secret(?:[_ -]?key)?|private[_ -]?key|token|prompt|body|response)\b["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&]+)/giu

/** Bounded single-line label; removes control characters, absolute paths and credential-shaped text. */
export { sanitizeLabel as sanitizeAgentFlowLabel }

function sanitizeLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const sanitized = sanitizeLabelText(value.slice(0, AGENT_FLOW_MAX_INPUT_LABEL_LENGTH))
  if (sanitized === undefined) return undefined
  return sanitized.length > AGENT_FLOW_MAX_LABEL_LENGTH
    ? `${sanitized.slice(0, AGENT_FLOW_MAX_LABEL_LENGTH - 1)}…`
    : sanitized
}

interface SanitizedPayloadText {
  readonly text: string
  readonly truncated: boolean
}

/**
 * Preserve one selected payload field's real structured content with a larger
 * explicit limit and report whether anything was clipped. Line endings are
 * normalized to LF and control characters are replaced, but whitespace,
 * newlines, paths and credential-shaped text are preserved.
 */
function sanitizePayloadText(value: unknown, maximumLength: number): SanitizedPayloadText | undefined {
  if (typeof value !== 'string') return undefined
  const inspected = value.slice(0, AGENT_FLOW_MAX_PAYLOAD_INPUT_LENGTH)
  const inputClipped = value.length > inspected.length
  const normalized = inspected
    .replace(/\r\n?/gu, '\n')
    // eslint-disable-next-line no-control-regex -- payload sanitization strips NUL/C0/C1 controls while keeping newline and tab.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, ' ')
  if (normalized === '') return undefined
  if (normalized.length > maximumLength)
    return { text: `${normalized.slice(0, maximumLength - 1)}…`, truncated: true }
  if (inputClipped)
    return normalized.length >= maximumLength
      ? { text: `${normalized.slice(0, maximumLength - 1)}…`, truncated: true }
      : { text: `${normalized}…`, truncated: true }
  return { text: normalized, truncated: false }
}

/** Shared bounded single-line redaction for flow labels and payload fields. */
function sanitizeLabelText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value
    // eslint-disable-next-line no-control-regex -- label sanitisation deliberately removes C0/C1 controls.
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (cleaned === '') return undefined
  const redacted = cleaned
    .replace(QUOTED_ABSOLUTE_PATH_PATTERN, '[path]')
    .replace(FILE_URI_PATTERN, '[path]')
    .replace(ABSOLUTE_PATH_PATTERN, '[path]')
    .replace(/(https?:\/\/)([^/\s:@]+(?::[^/\s@]*)?@)/giu, '$1[redacted]@')
    .replace(LABELLED_AUTH_SCHEME_PATTERN, '$1[redacted]')
    .replace(AUTH_SCHEME_PATTERN, '$1 [redacted]')
    .replace(QUERY_CREDENTIAL_PATTERN, '$1[redacted]')
    .replace(SENSITIVE_TEXT_PATTERN, '$1[redacted]')
    .replace(/\s+/gu, ' ')
    .trim()
  if (redacted === '') return undefined
  return redacted
}
