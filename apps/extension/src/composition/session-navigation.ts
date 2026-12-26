import * as vscode from 'vscode'
import {
  AppError,
  matchesQuestionResolution,
  resolveSessionTreeActivity,
  type DshBackend,
  type SessionStatus,
  type SessionWaitingKind,
} from '@dsh-vscode/domain'
import type { WebviewRequest } from '@dsh-vscode/webview-protocol'
import { webviewRequestSchema } from '@dsh-vscode/webview-protocol'
import { randomUUID } from 'node:crypto'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'
import { listScopedSessions, readScopedDirectory, type DirectoryDependencies } from './session-directory.js'
import { SIDEBAR_SURFACE_ID, VIEW_ID } from '../constants.js'
import type { DshWebviewViewProvider } from '../view/dsh-webview-view-provider.js'

export interface SessionDirectoryView {
  readonly workspaces: readonly { readonly id: string; readonly name: string }[]
  readonly sessions: readonly {
    readonly id: string
    readonly workspaceId: string
    readonly title: string
    readonly blank: boolean
    readonly status?: SessionStatus
    readonly waiting?: SessionWaitingKind
  }[]
}

type NavigationDependencies = DirectoryDependencies &
  Pick<
    RequestGatewayDependencies,
    'requireCurrentWorkspaceSession' | 'requireSessionNavigation' | 'postEventTo' | 'postEvent'
  > & {
    /** Keep an open editor tab's label in step with a session title change. */
    readonly retitleEditorTab?: (sessionId: string, title: string) => void
    readonly cancelPendingSelections?: (sessionIds?: ReadonlySet<string>, phase?: 'connecting') => void
  }

/** `surfaces`: the set of displayed sessions changed without a new active selection. */
export type SessionNavigationChange = 'selection' | 'directory' | 'connection' | 'workspace' | 'surfaces'

export interface SessionNavigation {
  readonly activeSessionId: string | undefined
  readonly connected: boolean
  invalidate(this: void, reason?: 'workspace'): void
  select(this: void, sessionId: string, surfaceId: string): void
  selectionForSurface(this: void, surfaceId: string): string | undefined
  releaseSurface(this: void, surfaceId: string): void
  onDidChange(this: void, listener: (change: SessionNavigationChange) => void): vscode.Disposable
  read(this: void, signal: AbortSignal): Promise<SessionDirectoryView>
  readTitle(this: void, sessionId: string, signal: AbortSignal): Promise<string>
  openInEditor(this: void, sessionId: string, signal: AbortSignal, title?: string): Promise<void>
  openInSidebar(
    this: void,
    sessionId: string,
    signal: AbortSignal,
    sourceCurrent?: () => boolean,
  ): Promise<void>
  rename(this: void, sessionId: string, title: string, signal: AbortSignal): Promise<void>
  archive(this: void, sessionId: string, signal: AbortSignal): Promise<void>
  acceptEvent(this: void, name: string, payload?: unknown): void
}

interface DirectoryFacts {
  readonly title: string
  readonly status: string
  readonly updatedAt: string
  titleSeenAt?: number
  statusSeenAt?: number
}

/** Navigation over the existing Host routes; never owns history or another DSH stream. */
export function createSessionNavigation(
  deps: NavigationDependencies,
  provider: Pick<DshWebviewViewProvider, 'waitUntilReady'>,
  request: (request: WebviewRequest, signal: AbortSignal) => Promise<unknown>,
  openInEditor: (
    id: string,
    column: vscode.ViewColumn | undefined,
    signal: AbortSignal,
    title?: string,
  ) => Promise<void>,
): SessionNavigation {
  const listeners = new Set<(change: SessionNavigationChange) => void>()
  // Keep only Host-accepted selections, in recency order. A transcript's
  // pending target is not yet authorised to receive editor tools.
  const selections = new Map<string, string>()
  let activeSessionId: string | undefined
  let sidebarOpen: { readonly sessionId: string; readonly controller: AbortController } | undefined
  const released = (): void => {
    const previous = activeSessionId
    activeSessionId = [...selections.values()].at(-1)
    const change = previous === activeSessionId ? 'surfaces' : 'selection'
    for (const listener of listeners) listener(change)
  }
  const retireSessions = (ids: ReadonlySet<string>): void => {
    if (ids.size === 0) return
    if (sidebarOpen !== undefined && ids.has(sidebarOpen.sessionId)) sidebarOpen.controller.abort()
    deps.cancelPendingSelections?.(ids)
    const count = selections.size
    for (const [surfaceId, sessionId] of selections) {
      if (ids.has(sessionId)) selections.delete(surfaceId)
    }
    if (count !== selections.size) released()
  }
  const clearSelections = (phase?: 'connecting'): void => {
    selections.clear()
    activeSessionId = undefined
    deps.cancelPendingSelections?.(undefined, phase)
  }
  let observedKind: unknown
  let observedBackend: DshBackend | undefined
  let activityRefreshTimer: ReturnType<typeof setTimeout> | undefined
  const clearActivityRefresh = (): void => {
    if (activityRefreshTimer !== undefined) clearTimeout(activityRefreshTimer)
    activityRefreshTimer = undefined
  }
  /** Last title applied per session, so same-value re-emissions are no-ops. */
  const titleState = new Map<string, string>()
  /** Highest title sequence applied per session; stale re-emissions lose. */
  const titleSequence = new Map<string, number>()
  /** Last observed status/job-activity per session to avoid redundant refreshes. */
  const statusState = new Map<string, string>()
  const jobActivityState = new Map<string, boolean>()
  // The last scoped directory already contains these facts. Follow baselines
  // often repeat them when an editor tab becomes active.
  let directorySessions = new Map<string, DirectoryFacts>()
  let directoryReadGeneration = 0
  const pendingPermissions = new Map<string, { readonly id: string; readonly sessionId: string }>()
  const pendingQuestions = new Map<
    string,
    {
      readonly id: string
      readonly sessionId: string
      readonly rpcId?: string
      readonly callId?: string
      readonly intent?: { readonly kind: string }
    }
  >()
  const clearLiveActivityState = (): void => {
    clearActivityRefresh()
    statusState.clear()
    jobActivityState.clear()
    pendingPermissions.clear()
    pendingQuestions.clear()
  }
  let directoryBaseline: string | undefined
  const invalidate = (reason?: 'workspace'): void => {
    // Any full re-read supersedes a pending activity-only refresh.
    clearActivityRefresh()
    directoryReadGeneration += 1
    if (reason === 'workspace') {
      sidebarOpen?.controller.abort()
      clearSelections()
      directorySessions.clear()
      directoryBaseline = undefined
    }
    for (const listener of listeners) listener(reason ?? 'directory')
  }
  // One fixed window bounds refresh latency even during a continuous stream.
  const scheduleActivity = (sessionId?: string): void => {
    if (listeners.size === 0 || activityRefreshTimer !== undefined) return
    if (sessionId !== undefined && !directorySessions.has(sessionId)) return
    activityRefreshTimer = setTimeout(invalidate, ACTIVITY_REFRESH_MS)
  }
  const connected = (expected?: DshBackend): boolean => {
    if (observedKind !== undefined && observedKind !== 'connected') return false
    try {
      const backend = deps.backendService.requireBackend()
      if (expected !== undefined && backend !== expected) return false
      return observedKind === undefined
        ? observedBackend === undefined || observedBackend === backend
        : observedBackend !== undefined && observedBackend === backend
    } catch {
      return false
    }
  }
  const requireConnected = (): void => {
    if (!vscode.workspace.isTrusted)
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: 'Trust this workspace to open sessions.',
        retryable: false,
      })
    if (!connected())
      throw new AppError({ code: 'BACKEND_UNREACHABLE', message: 'Connect to DSH first.', retryable: true })
  }
  return {
    invalidate,
    get connected(): boolean {
      return connected()
    },
    get activeSessionId(): string | undefined {
      return activeSessionId
    },
    select: (sessionId, surfaceId): void => {
      const previous = activeSessionId
      const replaced = selections.get(surfaceId)
      selections.delete(surfaceId)
      selections.set(surfaceId, sessionId)
      activeSessionId = sessionId
      if (previous === sessionId && replaced === sessionId) return
      for (const listener of listeners) listener(previous === sessionId ? 'surfaces' : 'selection')
    },
    selectionForSurface: (surfaceId) => selections.get(surfaceId),
    releaseSurface: (surfaceId): void => {
      if (selections.delete(surfaceId)) released()
    },
    onDidChange: (listener: (change: SessionNavigationChange) => void): vscode.Disposable => {
      listeners.add(listener)
      return {
        dispose: () => {
          listeners.delete(listener)
          if (listeners.size === 0) clearActivityRefresh()
        },
      }
    },
    read: async (signal: AbortSignal): Promise<SessionDirectoryView> => {
      signal.throwIfAborted()
      requireConnected()
      const backend = deps.backendService.requireBackend()
      const generation = ++directoryReadGeneration
      const { workspaces, page } = await readScopedDirectory(deps, {}, signal)
      signal.throwIfAborted()
      requireConnected()
      if (deps.backendService.requireBackend() !== backend)
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'The backend changed during session discovery.',
          retryable: true,
        })
      if (generation === directoryReadGeneration) {
        // The first directory may arrive before the initial connection
        // snapshot. Bind it to its backend so a hidden view cannot reuse it
        // after a backend switch before that snapshot arrives.
        if (observedKind === undefined) observedBackend = backend
        const previousRows = directorySessions
        directorySessions = new Map()
        for (const { id, title, status, updatedAt } of page.items) {
          directorySessions.set(id, { title, status, updatedAt })
          // Replayed facts normally cost nothing. If this read contradicts a
          // fact received since it started, queue one coalesced refresh.
          const prior = previousRows.get(id)
          if (
            (prior?.titleSeenAt === generation && prior.title !== title) ||
            (prior?.statusSeenAt === generation && prior.status !== status)
          )
            scheduleActivity(id)
          // A newer directory may contain a change without a corresponding
          // live event. An older event value must not suppress a later change
          // back to that value.
          if (titleState.get(id) !== title) titleState.delete(id)
          if (statusState.get(id) !== status) statusState.delete(id)
        }
      }
      const activities = resolveSessionTreeActivity(page.items, {
        permissions: [...pendingPermissions.values()],
        questions: [...pendingQuestions.values()],
      })
      return {
        workspaces: workspaces.map(({ id, name }) => ({ id, name })),
        sessions: page.items
          .filter(({ origin }) => origin !== 'subagent')
          .map(({ id, workspaceId, title, blank, status }) => {
            const activity = activities.get(id)
            return {
              id,
              workspaceId,
              title,
              blank,
              status: activity?.status ?? status,
              ...(activity?.waiting === undefined ? {} : { waiting: activity.waiting }),
            }
          }),
      }
    },
    readTitle: async (sessionId: string, signal: AbortSignal): Promise<string> => {
      signal.throwIfAborted()
      requireConnected()
      const page = await listScopedSessions(deps, {}, signal)
      const session = page.items.find((item) => item.id === sessionId)
      // An editor can also host a child or a session that has not reached the
      // directory yet. Its session detail still goes through the ownership check.
      if (session !== undefined) return session.title
      const detail = await deps.requireCurrentWorkspaceSession(sessionId, signal, { refresh: 'detail' })
      const titleEvent = detail.history?.findLast(({ event }) => event.type === 'session.title')
      if (
        titleEvent?.event.type === 'session.title' &&
        titleEvent.sequence > (detail.projection?.asOfSequence ?? -1)
      )
        return titleEvent.event.title
      return detail.title
    },
    openInEditor: (sessionId, signal, title) => openInEditor(sessionId, undefined, signal, title),
    openInSidebar: async (sessionId, signal, sourceCurrent): Promise<void> => {
      signal.throwIfAborted()
      requireConnected()
      const backend = deps.backendService.requireBackend()
      sidebarOpen?.controller.abort()
      const operation = { sessionId, controller: new AbortController() }
      sidebarOpen = operation
      const read = AbortSignal.any([signal, operation.controller.signal])
      const isCurrent = (): boolean =>
        sidebarOpen === operation && !read.aborted && connected(backend) && sourceCurrent?.() !== false
      const assertCurrent = (): void => {
        if (!isCurrent())
          throw new AppError({
            code: 'REQUEST_CANCELLED',
            message: 'The sidebar navigation changed.',
            retryable: false,
          })
      }
      try {
        await (deps.requireSessionNavigation ?? deps.requireCurrentWorkspaceSession)(sessionId, read)
        assertCurrent()
        await vscode.commands.executeCommand(`${VIEW_ID}.focus`)
        assertCurrent()
        const ready = await provider.waitUntilReady(undefined, read)
        assertCurrent()
        if (!ready)
          throw new AppError({
            code: 'FEATURE_DISABLED',
            message: 'The chat view is not ready.',
            retryable: true,
          })
        const delivered = await deps.postEventTo(
          SIDEBAR_SURFACE_ID,
          'ui.surface.openInSidebar',
          { sessionId },
          isCurrent,
        )
        assertCurrent()
        if (!delivered)
          throw new AppError({
            code: 'FEATURE_DISABLED',
            message: 'The chat could not be opened.',
            retryable: true,
          })
      } catch (error) {
        assertCurrent()
        throw error
      } finally {
        // A failed control post can be retried later. A completed navigation
        // must never switch the sidebar after reporting failure to the caller.
        if (sidebarOpen === operation) sidebarOpen = undefined
      }
    },
    rename: async (sessionId: string, title: string, signal: AbortSignal): Promise<void> => {
      await request(
        webviewRequestSchema.parse({
          requestId: randomUUID(),
          type: 'session.rename',
          payload: { sessionId, title },
        }),
        signal,
      )
    },
    archive: async (sessionId: string, signal: AbortSignal): Promise<void> => {
      await request(
        webviewRequestSchema.parse({
          requestId: randomUUID(),
          type: 'session.archive',
          payload: { sessionId, archived: true },
        }),
        signal,
      )
      // Re-read authoritative archive state in every Webview, without clearing
      // captured editor context as a workspace-change notification would do.
      try {
        signal.throwIfAborted()
        const workspaces = await deps.listCurrentWorkspaces(signal)
        signal.throwIfAborted()
        const sessionIds = await deps.listCurrentArchivedSessionIds(workspaces, signal)
        signal.throwIfAborted()
        await deps.postEvent('archived.sessions.changed', { sessionIds })
      } catch {
        signal.throwIfAborted()
        throw new AppError({
          code: 'BACKEND_UNREACHABLE',
          message:
            'The session was archived, but its list could not be refreshed. Refresh sessions to retry.',
          retryable: true,
        })
      }
    },
    acceptEvent: (name: string, payload?: unknown): void => {
      if (name === 'connection.lost') {
        sidebarOpen?.controller.abort()
        clearSelections()
        observedKind = 'disconnected'
        observedBackend = undefined
        // A reconnect re-baselines through snapshots; allow them to seed again,
        // and the durable sequence space may reset on a restarted host.
        titleSequence.clear()
        titleState.clear()
        clearLiveActivityState()
        directorySessions.clear()
        directoryReadGeneration += 1
        directoryBaseline = undefined
        for (const listener of listeners) listener('connection')
        return
      }
      if (
        name === 'connection.snapshot' &&
        typeof payload === 'object' &&
        payload !== null &&
        'kind' in payload
      ) {
        let backend: DshBackend | undefined
        if (payload.kind === 'connected') {
          try {
            // Between coordinator.connect and Host attach the previous backend
            // can still be readable. It is not the one announced by this snapshot.
            const attached = deps.backendService.requireBackend()
            if (
              !('connectionGeneration' in payload) ||
              payload.connectionGeneration === attached.connection.connectionGeneration
            )
              backend = attached
          } catch {
            /* Attach has not completed yet. */
          }
        }
        if (observedKind !== payload.kind || observedBackend !== backend) {
          sidebarOpen?.controller.abort()
          if (backend === undefined || (observedBackend !== undefined && observedBackend !== backend)) {
            // A drop may itself initiate the first connection. The coordinator
            // can also report connected before BackendService has attached.
            const starting =
              observedBackend === undefined &&
              (payload.kind === 'discovering' ||
                payload.kind === 'locating-runtime' ||
                payload.kind === 'starting' ||
                payload.kind === 'connecting' ||
                payload.kind === 'connected')
            clearSelections(starting ? 'connecting' : undefined)
          }
          if (observedBackend !== backend) {
            titleSequence.clear()
            titleState.clear()
            clearLiveActivityState()
            directorySessions.clear()
            directoryReadGeneration += 1
            directoryBaseline = undefined
          }
          observedKind = payload.kind
          observedBackend = backend
          for (const listener of listeners) listener('connection')
        }
        return
      }
      const event = objectRecord(payload)
      if (name === 'session.status') {
        const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : undefined
        const status = typeof event?.status === 'string' ? event.status : undefined
        const previous = sessionId === undefined ? undefined : statusState.get(sessionId)
        if (sessionId !== undefined && status !== undefined) {
          const row = directorySessions.get(sessionId)
          if (row?.status === status) row.statusSeenAt = directoryReadGeneration
          if (previous === status) return
          setBoundedEntry(statusState, sessionId, status, MAX_TRACKED_SESSION_STATE)
          // A return to the old directory value can race a pending read of the
          // intermediate value. Queue a new read for that transition too.
          if (previous !== undefined || row?.status !== status) scheduleActivity(sessionId)
        }
        return
      }
      if (name === 'session.jobs.activity') {
        const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : undefined
        const running = typeof event?.running === 'boolean' ? event.running : undefined
        if (sessionId !== undefined && running !== undefined && jobActivityState.get(sessionId) !== running) {
          setBoundedEntry(jobActivityState, sessionId, running, MAX_TRACKED_SESSION_STATE)
          scheduleActivity(sessionId)
        }
        return
      }
      if (name === 'permission.requested') {
        const request = objectRecord(event?.request)
        const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : undefined
        const id = typeof request?.id === 'string' ? request.id : undefined
        if (sessionId !== undefined && id !== undefined) {
          const key = `${sessionId}:${id}`
          if (!pendingPermissions.has(key)) {
            if (pendingPermissions.size >= MAX_PENDING_INTERACTIONS) {
              const oldest = pendingPermissions.keys().next().value
              if (oldest !== undefined) pendingPermissions.delete(oldest)
            }
            pendingPermissions.set(key, { id, sessionId })
            scheduleActivity(sessionId)
          }
        }
        return
      }
      if (name === 'permission.resolved') {
        const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : undefined
        const requestId = typeof event?.requestId === 'string' ? event.requestId : undefined
        if (sessionId !== undefined && requestId !== undefined) {
          if (pendingPermissions.delete(`${sessionId}:${requestId}`)) scheduleActivity(sessionId)
        }
        return
      }
      if (name === 'question.requested') {
        const question = objectRecord(event?.question)
        const sessionId = typeof question?.sessionId === 'string' ? question.sessionId : undefined
        const id = typeof question?.id === 'string' ? question.id : undefined
        if (sessionId !== undefined && id !== undefined) {
          const rpcId = typeof question?.rpcId === 'string' ? question.rpcId : undefined
          const callId = typeof question?.callId === 'string' ? question.callId : undefined
          const intentRecord = objectRecord(question?.intent)
          const intent = typeof intentRecord?.kind === 'string' ? { kind: intentRecord.kind } : undefined
          const key = `${sessionId}:${callId ?? rpcId ?? id}`
          const previous = pendingQuestions.get(key)
          if (previous === undefined || previous.intent?.kind !== intent?.kind) {
            if (previous === undefined && pendingQuestions.size >= MAX_PENDING_INTERACTIONS) {
              const oldest = pendingQuestions.keys().next().value
              if (oldest !== undefined) pendingQuestions.delete(oldest)
            }
            pendingQuestions.set(key, {
              id,
              sessionId,
              ...(rpcId === undefined ? {} : { rpcId }),
              ...(callId === undefined ? {} : { callId }),
              ...(intent === undefined ? {} : { intent }),
            })
            scheduleActivity(sessionId)
          }
        }
        return
      }
      if (name === 'question.resolved') {
        const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : undefined
        if (sessionId !== undefined) {
          const questionId = typeof event?.questionId === 'string' ? event.questionId : undefined
          const questionRpcId = typeof event?.questionRpcId === 'string' ? event.questionRpcId : undefined
          const settledCallId = typeof event?.settledCallId === 'string' ? event.settledCallId : undefined
          let changed = false
          for (const [key, pending] of pendingQuestions)
            if (
              matchesQuestionResolution(pending, {
                type: 'question.resolved',
                sessionId,
                ...(questionId === undefined ? {} : { questionId }),
                ...(questionRpcId === undefined ? {} : { questionRpcId }),
                ...(settledCallId === undefined ? {} : { settledCallId }),
              }) ||
              (pending.sessionId === sessionId &&
                settledCallId !== undefined &&
                pending.callId === settledCallId)
            ) {
              pendingQuestions.delete(key)
              changed = true
            }
          if (changed) scheduleActivity(sessionId)
        }
        return
      }
      if (name === 'archived.sessions.changed') {
        const archivedIds = Array.isArray(event?.sessionIds)
          ? new Set(event.sessionIds.filter((id): id is string => typeof id === 'string'))
          : undefined
        if (archivedIds !== undefined) {
          retireSessions(archivedIds)
          for (const archivedId of archivedIds) {
            statusState.delete(archivedId)
            jobActivityState.delete(archivedId)
          }
          for (const [key, pending] of pendingPermissions)
            if (archivedIds.has(pending.sessionId)) pendingPermissions.delete(key)
          for (const [key, pending] of pendingQuestions)
            if (archivedIds.has(pending.sessionId)) pendingQuestions.delete(key)
        }
      }
      if (name === 'session.removed') {
        const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : undefined
        if (sessionId !== undefined) {
          retireSessions(new Set([sessionId]))
          directorySessions.delete(sessionId)
          titleState.delete(sessionId)
          titleSequence.delete(sessionId)
          statusState.delete(sessionId)
          jobActivityState.delete(sessionId)
          for (const [key, pending] of pendingPermissions)
            if (pending.sessionId === sessionId) pendingPermissions.delete(key)
          for (const [key, pending] of pendingQuestions)
            if (pending.sessionId === sessionId) pendingQuestions.delete(key)
        }
      }
      const titleChanged = syncSessionTitles(
        name,
        payload,
        deps.retitleEditorTab,
        titleState,
        titleSequence,
        directorySessions,
        directoryReadGeneration,
      )
      const projectionKey = objectRecord(payload)?.key
      if (name === 'session.projection.baseline') {
        const signature = JSON.stringify(
          Object.entries(objectRecord(objectRecord(payload)?.projections) ?? {})
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([id, projection]) => [
              id,
              objectRecord(objectRecord(projection)?.values)?.sessionListMetadata,
            ]),
        )
        const changed = signature !== directoryBaseline
        directoryBaseline = signature
        if (titleChanged || changed) invalidate()
        return
      }
      if (name === 'session.activity') {
        if (listeners.size === 0) return
        const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : undefined
        const updatedAt = typeof event?.updatedAt === 'number' ? event.updatedAt : undefined
        const previous = sessionId === undefined ? undefined : directorySessions.get(sessionId)?.updatedAt
        // The adapter projects activity timestamps monotonically into the
        // summary. Replayed activity at or before this cut cannot reorder it.
        if (
          previous !== undefined &&
          updatedAt !== undefined &&
          Number.isSafeInteger(updatedAt) &&
          updatedAt >= 0 &&
          Date.parse(previous) >= updatedAt
        )
          return
        scheduleActivity(sessionId)
        return
      }
      // Title-carrying events only refresh the directory when the title actually
      // changed; a re-emitted baseline or a same-value title projection must not
      // re-read the whole session list (this was the UI-jitter amplification).
      if (
        name === 'session.title' ||
        name === 'session.subscribed' ||
        (name === 'session.projection' && projectionKey === 'title')
      ) {
        if (titleChanged) invalidate()
        return
      }
      if (
        DIRECTORY_EVENTS.has(name) ||
        (name === 'session.projection' && projectionKey === 'sessionListMetadata')
      )
        invalidate()
    },
  }
}

/**
 * Use the upstream title view directly, including reconnect and follow baselines.
 * Live events and snapshot baselines are latest-wins by durable sequence, so a re-baseline that replays
 * an older fallback title after a newer provider title does not flip the tab.
 * Returns whether any title actually changed, so the caller can skip a directory
 * refresh for same-value re-emissions.
 */
function syncSessionTitles(
  name: string,
  payload: unknown,
  retitle: NavigationDependencies['retitleEditorTab'],
  titleState: Map<string, string>,
  titleSequence: Map<string, number>,
  directory: ReadonlyMap<string, DirectoryFacts>,
  generation: number,
): boolean {
  if (
    name !== 'session.title' &&
    name !== 'session.projection' &&
    name !== 'session.projection.baseline' &&
    name !== 'session.subscribed'
  )
    return false
  const event = objectRecord(payload)
  if (event === undefined) return false
  let changed = false
  const applyLive = (sessionId: unknown, title: unknown, sequence: number | undefined): void => {
    if (typeof sessionId !== 'string' || sessionId.trim() === '' || typeof title !== 'string') return
    if (!applyNewerTitle(sessionId, sequence, titleSequence)) return
    const row = directory.get(sessionId)
    if (row?.title === title) row.titleSeenAt = generation
    const previous = titleState.get(sessionId)
    if (previous !== title) {
      titleState.set(sessionId, title)
      retitle?.(sessionId, title)
      if (previous !== undefined || row?.title !== title) changed = true
    }
  }
  const applySeed = (sessionId: unknown, title: unknown, sequence: number | undefined): void => {
    // An unsequenced snapshot cannot supersede known sequenced state.
    if (typeof sessionId === 'string' && sequence === undefined && titleSequence.has(sessionId)) return
    applyLive(sessionId, title, sequence)
  }
  if (name === 'session.title') applyLive(event.sessionId, event.title, safeSequence(event.sequence))
  else if (name === 'session.projection' && event.key === 'title')
    applyLive(event.sessionId, event.value, safeSequence(event.sequence))
  else if (name === 'session.subscribed')
    applySeed(
      event.sessionId,
      objectRecord(objectRecord(event.projection)?.values)?.title,
      safeSequence(objectRecord(event.projection)?.asOfSequence),
    )
  else if (name === 'session.projection.baseline') {
    for (const [sessionId, projection] of Object.entries(objectRecord(event.projections) ?? {}))
      applySeed(
        sessionId,
        objectRecord(objectRecord(projection)?.values)?.title,
        safeSequence(objectRecord(projection)?.asOfSequence),
      )
  }
  return changed
}

/**
 * Accept a title only when its durable sequence is at least as recent as the
 * last one applied. Unsequenced titles (older wires / host notices) skip the
 * sequence guard and rely on the value dedupe above.
 */
function applyNewerTitle(
  sessionId: string,
  sequence: number | undefined,
  titleSequence: Map<string, number>,
): boolean {
  if (sequence === undefined) return true
  const previous = titleSequence.get(sessionId)
  if (previous !== undefined && sequence < previous) return false
  titleSequence.set(sessionId, sequence)
  return true
}

function safeSequence(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function objectRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined
}

function setBoundedEntry<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  else if (map.size >= limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

const DIRECTORY_EVENTS = new Set([
  'ui.resync',
  'session.projection.baseline',
  'workspace.changed',
  'workspace.removed',
  'workspace.order.changed',
  'archived.sessions.changed',
  'session.added',
  'session.removed',
  'session.title',
])

/** Streaming emits activity events per step; see the trailing window in acceptEvent. */
const ACTIVITY_REFRESH_MS = 1_000
const MAX_PENDING_INTERACTIONS = 256
const MAX_TRACKED_SESSION_STATE = 1_024
