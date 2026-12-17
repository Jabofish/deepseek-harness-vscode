import type { MessageFeedbackItem, SessionSummary, WorkspaceSummary } from '@dsh-vscode/domain'
import type { WebviewRequest } from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from '../protocol-client.js'
import { isMessageFeedbackItem } from './feature-parsers.js'
import { requestId } from './ids.js'
import { EMPTY_SUBAGENT_CATALOG } from './initial-state.js'
import {
  deduplicateSessionSummaries,
  sameSessionSummaryList,
  sameStringList,
  sameWorkspaceSummaryList,
  strictListValues,
  stringList,
} from './list-equality.js'
import { isSessionSummary, isWorkspaceSummary } from './session-guards.js'
import type { StateSetter } from './types.js'
import { object } from './unknown-record.js'

export interface RefreshSessionLiveGuards {
  readonly getJobActivitySnapshot: () => number
  readonly getJobActivity: (
    sessionId: string,
  ) => { readonly revision: number; readonly running: boolean } | undefined
  readonly getStatusSnapshot: () => number
  readonly getStatusRevision: (sessionId: string) => number
}

export async function refreshSessions(
  client: ProtocolClient,
  setState: StateSetter,
  refreshCatalogs: (isCurrent: () => boolean) => Promise<void>,
  isCurrent: () => boolean = () => true,
  awaitCatalogs = true,
  liveGuards?: RefreshSessionLiveGuards,
): Promise<void> {
  const rowsAtRead = new Map<string, SessionSummary>()
  const jobWatermarkAtRead = liveGuards?.getJobActivitySnapshot() ?? 0
  const statusWatermarkAtRead = liveGuards?.getStatusSnapshot() ?? 0
  if (isCurrent())
    setState((current) => {
      for (const session of current.sessions) rowsAtRead.set(session.id, session)
      return current.sessionDirectoryStatus === 'ready'
        ? current
        : { ...current, sessionDirectoryStatus: 'loading' }
    })
  const criticalResults = Promise.allSettled([
    client.request<unknown>({
      type: 'session.list',
      requestId: requestId(),
      payload: { archived: false },
    }),
    client.request<unknown>({ type: 'workspace.list', requestId: requestId() }),
  ])
  // Advisory catalogs must not turn a successful workspace/session read into
  // a rejected startup, nor leave a detached background rejection unhandled.
  const catalogRefresh = refreshCatalogs(isCurrent).catch(() => undefined)
  const [sessionResult, workspaceResult] = await criticalResults
  const value = (result: PromiseSettledResult<unknown>): unknown =>
    result.status === 'fulfilled' ? result.value : undefined
  const sessionItems = object(value(sessionResult))?.items
  const workspacePayload = object(value(workspaceResult))
  const rawSessions = strictListValues(sessionItems, isSessionSummary)
  const rawWorkspaces =
    workspaceResult.status === 'fulfilled'
      ? strictListValues(value(workspaceResult), isWorkspaceSummary)
      : undefined
  const archivedFromHost =
    rawWorkspaces === undefined ? undefined : stringList(workspacePayload?.archivedSessionIds)
  if (!isCurrent()) return
  const sessionDirectoryStatus = rawSessions === undefined || rawWorkspaces === undefined ? 'error' : 'ready'
  setState((current) => {
    // The newest refresh carries the complete Host archive set. A restored
    // session must become visible even if another surface performed the write.
    const archivedSessionIds =
      archivedFromHost === undefined || sameStringList(current.archivedSessionIds, archivedFromHost)
        ? current.archivedSessionIds
        : archivedFromHost
    const archived = new Set(archivedSessionIds)
    const archivedSessions =
      archivedFromHost === undefined || current.archivedSessions.every(({ id }) => archived.has(id))
        ? current.archivedSessions
        : current.archivedSessions.filter(({ id }) => archived.has(id))
    const sessions =
      rawSessions === undefined
        ? undefined
        : deduplicateSessionSummaries(rawSessions.filter((session) => !archived.has(session.id)))
    const listedSessions =
      sessions ?? deduplicateSessionSummaries(current.sessions.filter((session) => !archived.has(session.id)))
    // A DSH workspace attach and its session.list projection can commit in
    // adjacent turns. Do not discard the active conversation merely because a
    // refresh observed that short window without its row. The authoritative
    // archive set is the only refresh result that is allowed to remove it.
    const activeSession =
      current.activeSessionId === undefined
        ? undefined
        : current.sessions.find((session) => session.id === current.activeSessionId)
    const liveRows = new Map(current.sessions.map((session) => [session.id, session]))
    const nextSessions = deduplicateSessionSummaries(
      activeSession !== undefined &&
        !archived.has(activeSession.id) &&
        !listedSessions.some((session) => session.id === activeSession.id)
        ? [...listedSessions, activeSession]
        : listedSessions,
    ).map((session) => {
      const live = liveRows.get(session.id)
      const before = rowsAtRead.get(session.id)
      let merged = session
      // A late advisory list cannot roll back a newer runtime/Turn event, nor
      // should an unrelated job/title event masquerade as a newer status event.
      const statusAdvanced =
        liveGuards !== undefined
          ? liveGuards.getStatusRevision(session.id) > statusWatermarkAtRead
          : live !== undefined && live !== before
      if (live !== undefined && statusAdvanced && live.status !== merged.status)
        merged = { ...merged, status: live.status }
      const liveJob = liveGuards?.getJobActivity(session.id)
      if (liveJob !== undefined && liveJob.revision > jobWatermarkAtRead) {
        if (liveJob.running) {
          if (merged.hasRunningJobs !== true) merged = { ...merged, hasRunningJobs: true }
        } else if (merged.hasRunningJobs !== undefined) {
          const { hasRunningJobs: _removed, ...rest } = merged
          void _removed
          merged = rest
        }
      } else if (
        liveGuards === undefined &&
        live !== undefined &&
        live !== before &&
        live.hasRunningJobs !== before?.hasRunningJobs &&
        live.hasRunningJobs !== merged.hasRunningJobs
      ) {
        if (live.hasRunningJobs === true) merged = { ...merged, hasRunningJobs: true }
        else {
          const { hasRunningJobs: _removed, ...rest } = merged
          void _removed
          merged = rest
        }
      }
      return merged
    })
    const stableSessions = sameSessionSummaryList(current.sessions, nextSessions)
      ? current.sessions
      : nextSessions
    const stableWorkspaces =
      rawWorkspaces === undefined
        ? current.workspaces
        : sameWorkspaceSummaryList(current.workspaces, rawWorkspaces)
          ? current.workspaces
          : rawWorkspaces
    const activeSessionIsArchived =
      current.activeSessionId !== undefined && archived.has(current.activeSessionId)
    const hasVisibilitySnapshot = rawSessions !== undefined || archivedFromHost !== undefined
    if (
      stableSessions === current.sessions &&
      current.sessionDirectoryStatus === sessionDirectoryStatus &&
      archivedSessionIds === current.archivedSessionIds &&
      archivedSessions === current.archivedSessions &&
      stableWorkspaces === current.workspaces &&
      !(hasVisibilitySnapshot && activeSessionIsArchived)
    )
      return current
    return {
      ...current,
      sessions: stableSessions,
      sessionDirectoryStatus,
      archivedSessionIds,
      archivedSessions,
      // A transient workspace.list failure must not turn a known temporary
      // workspace into an apparently successful empty snapshot. The host is
      // responsible for creating/restoring the no-folder workspace; retaining
      // the last good value keeps the UI stable until that retry succeeds.
      workspaces: stableWorkspaces,
      ...(hasVisibilitySnapshot && activeSessionIsArchived
        ? {
            activeSessionId: undefined,
            timeline: {
              sessionId: undefined,
              nodes: [],
              lastSequence: -1,
              nodeChangeStart: 0,
              eventCount: 0,
            },
            historyHasMore: false,
            historyBeforeSequence: undefined,
            historyLoading: false,
            projections: {},
            configuration: undefined,
            sessionModels: [],
            sessionModelFailures: [],
            sessionModelCurrent: undefined,
            sessionModelRoutable: undefined,
            sessionModelDirectoryLoading: false,
            sessionModelDirectoryError: undefined,
            permissionPresets: [],
            queue: [],
            goals: [],
            todos: [],
            jobs: [],
            jobFollow: undefined,
            feedback: {},
            feedbackUnavailable: false,
            subagents: EMPTY_SUBAGENT_CATALOG,
            activeSubagent: undefined,
            commands: [],
          }
        : {}),
    }
  })
  if (awaitCatalogs) await catalogRefresh
}

/**
 * Restore the last explicit session when possible. A fresh Webview can lose
 * its persisted id while the DSH session registry is already populated, so
 * fall back to the most recent active root session and then the most recent
 * non-blank root session instead of presenting a misleading "new session"
 * posture. The workspace membership list is also an intentional fallback:
 * during an attach, workspace.list can know a durable session before the
 * session.list projection includes its summary.
 */
export function selectStartupSessionId(
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
  archivedSessionIds: readonly string[],
  rememberedSessionId: string | undefined,
): string | undefined {
  if (rememberedSessionId !== undefined && sessions.some((session) => session.id === rememberedSessionId))
    return rememberedSessionId
  const archived = new Set(archivedSessionIds)
  const workspaceSessionIds = new Set(
    workspaces
      .flatMap((workspace) => workspace.sessionIds ?? [])
      .filter((sessionId) => !archived.has(sessionId)),
  )
  if (rememberedSessionId !== undefined && workspaceSessionIds.has(rememberedSessionId))
    return rememberedSessionId

  const rootSessions = sessions
    .filter((session) => session.origin !== 'subagent' && !archived.has(session.id))
    .sort((left, right) => sessionRecency(right) - sessionRecency(left))
  const nonBlankRootSessions = rootSessions.filter((session) => !session.blank)
  const selected =
    nonBlankRootSessions.find(
      (session) => session.status === 'running' || session.status === 'awaiting-input',
    ) ??
    nonBlankRootSessions[0] ??
    rootSessions[0]
  if (selected !== undefined) return selected.id

  // sessionIds is the only durable membership evidence available when the
  // summary projection is temporarily empty. Do not synthesize a SessionSummary;
  // session.open will fetch the authoritative detail from DSH.
  return workspaceSessionIds.values().next().value
}

export function findReusableBlankSession(
  sessions: readonly SessionSummary[],
  archivedSessionIds: readonly string[],
  workspace: WorkspaceSummary,
  presetId?: string,
): SessionSummary | undefined {
  const archived = new Set(archivedSessionIds)
  return sessions.find(
    (session) =>
      session.origin !== 'subagent' &&
      session.blank &&
      session.status === 'idle' &&
      (presetId === undefined || session.agentPreset === undefined || session.agentPreset === presetId) &&
      !archived.has(session.id) &&
      (workspace.sessionIds?.includes(session.id) === true || session.workspaceId === workspace.id),
  )
}

export function sessionRecency(session: SessionSummary): number {
  const timestamp = Date.parse(session.updatedAt)
  return Number.isFinite(timestamp) ? timestamp : 0
}

export async function safeList<T>(
  client: ProtocolClient,
  request: WebviewRequest,
  guard: (value: unknown) => value is T,
): Promise<readonly T[] | undefined> {
  try {
    const result = await client.request<unknown>(request)
    return strictListValues(result, guard)
  } catch {
    return undefined
  }
}

export interface FeedbackListResult {
  readonly items: readonly MessageFeedbackItem[] | undefined
  readonly unavailable: boolean | undefined
}

export async function safeFeedbackList(
  client: ProtocolClient,
  sessionId: string,
): Promise<FeedbackListResult> {
  try {
    const result = await client.request<unknown>({
      type: 'feedback.list',
      requestId: requestId(),
      payload: { sessionId },
    })
    const items = strictListValues(result, isMessageFeedbackItem)
    return items === undefined ? { items: undefined, unavailable: undefined } : { items, unavailable: false }
  } catch (error) {
    return {
      items: undefined,
      unavailable: isFeedbackCapabilityUnavailable(error) ? true : undefined,
    }
  }
}

export function isFeedbackCapabilityUnavailable(error: unknown): boolean {
  return object(error)?.code === 'CAPABILITY_UNAVAILABLE'
}
