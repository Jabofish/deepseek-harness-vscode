import {
  AppError,
  type BackendEvent,
  type DshBackend,
  type SessionDetail,
  type SubagentHistoryPage,
} from '@dsh-vscode/domain'
import type { AdvancedAgentUseCases } from '@dsh-vscode/application'
import {
  buildAgentFlow,
  reduceTimelineBatch,
  type AgentFlowProjection,
  type SequencedBackendEvent,
  type TimelineState,
} from '@dsh-vscode/timeline'
import type { FeatureRequest } from '@dsh-vscode/webview-protocol'

type FlowFeatureRequest = Extract<FeatureRequest, { readonly type: 'flow.read' }>

export const AGENT_FLOW_CHILD_HISTORY_PAGE_SIZE = 50

export interface FlowFeatureDependencies {
  readonly advancedUseCases: Pick<AdvancedAgentUseCases, 'listSubagentHistory'>
  readonly requireBackend: () => DshBackend
  readonly requireCurrentWorkspaceSession: (sessionId: string, signal: AbortSignal) => Promise<SessionDetail>
}

export async function handleFlowFeatureRequest(
  request: FlowFeatureRequest,
  signal: AbortSignal,
  dependencies: FlowFeatureDependencies,
): Promise<unknown> {
  if (signal.aborted) throw cancelled()
  const childId = request.payload.sessionId
  const backend = dependencies.requireBackend()
  if (backend.subagents.parentOf?.(childId) === undefined) {
    throw new AppError({
      code: 'PERMISSION_DENIED',
      message:
        'This child agent is not in the loaded subagent catalogue. Refresh the parent conversation before opening its flow.',
      retryable: true,
    })
  }
  let detail: SessionDetail
  try {
    detail = await dependencies.requireCurrentWorkspaceSession(childId, signal)
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
    )
      throw cancelled()
    throw error
  }
  if (signal.aborted || dependencies.requireBackend() !== backend) throw cancelled()
  let page: SubagentHistoryPage
  try {
    page = await dependencies.advancedUseCases.listSubagentHistory(
      childId,
      { pageSize: AGENT_FLOW_CHILD_HISTORY_PAGE_SIZE },
      signal,
    )
  } catch (error) {
    if (
      signal.aborted ||
      (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
    )
      throw cancelled()
    throw error
  }
  if (signal.aborted || dependencies.requireBackend() !== backend) throw cancelled()
  return {
    kind: 'agent.flow' as const,
    projection: projectSubagentFlowPage(childId, detail, page),
  }
}

/** Reduce one bounded child history page without installing it into any surface. */
export function projectSubagentFlowPage(
  childId: string,
  detail: Pick<SessionDetail, 'title' | 'agentPreset' | 'parentSessionId'>,
  page: SubagentHistoryPage,
): AgentFlowProjection {
  const rawEvents: unknown = page.events
  if (!Array.isArray(rawEvents)) throw malformedPage()
  const events: SequencedBackendEvent[] = []
  for (const rawEntry of rawEvents as readonly unknown[]) {
    if (!isRecord(rawEntry)) throw malformedPage()
    const sequence = rawEntry.sequence
    const event = rawEntry.event
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0) throw malformedPage()
    if (typeof event !== 'object' || event === null) throw malformedPage()
    events.push({ sequence, event: event as BackendEvent })
  }
  events.sort((left, right) => left.sequence - right.sequence)
  const initial: TimelineState = { sessionId: childId, nodes: [], lastSequence: -1 }
  const timeline = reduceTimelineBatch(initial, events)
  const projection = buildAgentFlow({
    nodes: timeline.nodes,
    sessionId: childId,
    ownerAgentId: childId,
    activeTurn: timeline.activeTurn,
    closedTurns: timeline.closedTurns,
    turnTimings: timeline.turnTimings,
    sessionTitle: detail.title,
    sessionPresetName: detail.agentPreset,
    parentSessionId: detail.parentSessionId,
  })
  return page.hasMore && !projection.truncated ? { ...projection, truncated: true } : projection
}

function cancelled(): AppError {
  return new AppError({
    code: 'REQUEST_CANCELLED',
    message: 'The child agent flow read was cancelled.',
    retryable: false,
  })
}

function malformedPage(): AppError {
  return new AppError({
    code: 'PROTOCOL_ERROR',
    message: 'The child agent history page is malformed.',
    retryable: false,
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
