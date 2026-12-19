import * as vscode from 'vscode'
import path from 'node:path'
import {
  AppError,
  type DshBackend,
  type SessionDetail,
  type WorkspaceSummary,
  type QuestionRequestIdentity,
} from '@dsh-vscode/domain'
import type { BackendService, WorkspaceUseCases } from '@dsh-vscode/application'
import type { TemporaryWorkspaceManager } from '../backend/temporary-workspace.js'
import { registerWorkspaceFolders } from '../backend/register-workspace-folders.js'
import { ownsCurrentWorkspaceSession } from '../view/session-ownership.js'
import { sameWorkspacePath } from './workspace-state.js'
import { sessionBelongsToWorkspaces } from './workspace-guards.js'
import { sessionOpenFailure } from './session-payload.js'
import {
  elapsedTimingMs,
  safeTimingReporter,
  timingNow,
  type SessionOpenTimingPhase,
  type SessionOpenTimingReporter,
} from './session-open-timing.js'

/**
 * Workspace scope and session ownership for every Webview route. The guards are
 * one entry so a route cannot reach a backend resource the current VS Code
 * workspace does not own, and so the validated session detail is shared by the
 * advisory reads an open fans out into.
 */
export interface SessionScopeDependencies {
  readonly backendService: BackendService
  readonly workspaceUseCases: WorkspaceUseCases
  readonly temporaryWorkspaceManager: TemporaryWorkspaceManager
  readonly currentWorkspaceFolders: () => readonly vscode.WorkspaceFolder[]
  readonly currentWorkspaceFolder: () => vscode.WorkspaceFolder | undefined
  /** Advisory per-phase timings, emitted only for an explicit session open. */
  readonly reportTiming?: SessionOpenTimingReporter
}

interface SharedSessionLoad {
  readonly promise: Promise<SessionDetail>
  readonly controller: AbortController
  callers: number
  settled: boolean
}

interface SessionReadOptions {
  readonly refresh?: 'open' | 'detail'
  readonly allowArchived?: boolean
  readonly controlOnly?: boolean
  /** Return authoritative history before re-baselining the live follow stream. */
  readonly deferFollow?: boolean
  /** Per-open retry cache for workspace and archive discovery. */
  readonly openRetry?: SessionOpenRetrySnapshot
}

/**
 * Reuses the workspace and archive discovery from the first read of one
 * explicit open across its pending-overflow retries. It stays local to the
 * open request and is bound to the backend and workspace roots that produced
 * it, so it can never authorize a read after a connection or root change.
 */
export interface SessionOpenRetrySnapshot {
  backend?: DshBackend
  roots?: string
  generation?: number
  sessionId?: string
  workspaces?: readonly WorkspaceSummary[]
  archived?: boolean
  /** Backend and deferral decision of the authoritative open read. */
  follow?: { readonly backend: DshBackend; readonly deferred: boolean }
}

/** Fork ownership must never open history: opening an old Session may migrate it. */
export async function requireCatalogOwnedSession(
  backend: DshBackend,
  sessionId: string,
  workspaces: readonly WorkspaceSummary[],
  folders: readonly vscode.WorkspaceFolder[],
  signal: AbortSignal,
): Promise<void> {
  const archived = await backend.workspaces.listArchivedSessionIds(signal)
  if (archived.includes(sessionId))
    throw new AppError({
      code: 'PERMISSION_DENIED',
      message: 'The requested session is archived.',
      retryable: false,
    })
  const catalog = await backend.sessions.list(undefined, signal)
  const visited = new Set<string>()
  let candidate: string | undefined = sessionId
  while (candidate !== undefined && !visited.has(candidate)) {
    visited.add(candidate)
    const summary = catalog.items.find((item) => item.id === candidate)
    if (summary !== undefined && sessionBelongsToWorkspaces(summary, workspaces, folders)) return
    candidate = backend.subagents.parentOf?.(candidate)
  }
  throw new AppError({
    code: 'PERMISSION_DENIED',
    message: 'The requested session is not part of the current VS Code workspace.',
    retryable: false,
  })
}

export interface SessionScope {
  listCurrentWorkspaces(this: void, signal?: AbortSignal): Promise<readonly WorkspaceSummary[]>
  listCurrentArchivedSessionIds(
    this: void,
    workspaces: readonly WorkspaceSummary[],
    signal?: AbortSignal,
  ): Promise<readonly string[]>
  ensureCurrentWorkspace(
    this: void,
    requestedWorkspaceId: string | undefined,
    signal?: AbortSignal,
  ): Promise<WorkspaceSummary>
  invalidateCurrentWorkspaceSessionDetails(this: void): void
  requireCurrentWorkspaceSession(
    this: void,
    sessionId: string,
    signal: AbortSignal,
    options?: SessionReadOptions,
  ): Promise<SessionDetail>
  requireCurrentWorkspaceId(this: void, workspaceId: string, signal: AbortSignal): Promise<void>
  requireOwnedQueuedInput(this: void, inputId: string, signal: AbortSignal): Promise<void>
  requireOwnedGoal(this: void, goalId: string, signal: AbortSignal): Promise<void>
  requireOwnedPermission(this: void, requestId: string, signal: AbortSignal): Promise<void>
  requireOwnedQuestion(
    this: void,
    questionId: string,
    signal: AbortSignal,
    identity?: QuestionRequestIdentity,
  ): Promise<void>
}

export function createSessionScope(deps: SessionScopeDependencies): SessionScope {
  const { backendService, workspaceUseCases, temporaryWorkspaceManager } = deps
  const currentWorkspaceFolders = deps.currentWorkspaceFolders
  const currentWorkspaceFolder = deps.currentWorkspaceFolder
  const reportTiming = safeTimingReporter(deps.reportTiming)

  const resolveCurrentWorkspaces = async (
    paths: readonly string[],
    workspaces: readonly WorkspaceSummary[],
    signal?: AbortSignal,
  ): Promise<readonly WorkspaceSummary[]> => {
    if (paths.length === 0) return [await temporaryWorkspaceManager.resolve(workspaces, signal)]
    return registerWorkspaceFolders(
      paths,
      workspaces,
      (input, requestSignal) => workspaceUseCases.create(input, requestSignal),
      sameWorkspacePath,
      vscode.workspace.isTrusted,
      signal,
    )
  }
  const listCurrentWorkspaces = async (signal?: AbortSignal): Promise<readonly WorkspaceSummary[]> => {
    const paths = currentWorkspaceFolders().map((folder) => folder.uri.fsPath)
    return resolveCurrentWorkspaces(paths, await workspaceUseCases.list(signal), signal)
  }
  // Opening one session fans out into several advisory reads (queue, goals,
  // jobs, feedback, subagents, commands, and model settings). They all need
  // the same workspace ownership check, but each request used to repeat the
  // full workspace/archive/session-history chain. Keep one validated detail
  // per current backend generation and share in-flight reads across those
  // requests. `session.open` can opt into a fresh read below.
  const currentWorkspaceSessionDetails = new Map<
    string,
    { readonly generation: number; readonly detail: SessionDetail }
  >()
  const currentWorkspaceSessionLoads = new Map<string, SharedSessionLoad>()
  // Stop may reuse proven ownership across advisory directory invalidations.
  // Authority is still bound to the exact backend and VS Code workspace roots.
  const controlSessions = new Map<string, { backend: DshBackend; roots: string; detail: SessionDetail }>()
  const controlRoots = (): string =>
    JSON.stringify([
      ...currentWorkspaceFolders()
        .map((folder) => folder.uri.fsPath)
        .sort(),
      temporaryWorkspaceManager.current?.path,
      temporaryWorkspaceManager.reference?.path,
    ])
  let currentWorkspaceSessionGeneration = 0
  const invalidateCurrentWorkspaceSessionDetails = (): void => {
    currentWorkspaceSessionGeneration += 1
    currentWorkspaceSessionDetails.clear()
    currentWorkspaceSessionLoads.clear()
  }
  const listCurrentArchivedSessionIds = async (
    workspaces: readonly WorkspaceSummary[],
    signal?: AbortSignal,
  ): Promise<readonly string[]> => {
    if (workspaces.length === 0 && currentWorkspaceFolders().length === 0) return []
    const backend = backendService.requireBackend()
    // rc.6 defines this as a registry-global snapshot. Returning it directly
    // avoids a second session.list race while a workspace attach/archive is
    // being committed; the session list itself is still scoped below.
    return backend.workspaces.listArchivedSessionIds(signal)
  }
  const ensureCurrentWorkspace = async (
    requestedWorkspaceId: string | undefined,
    signal?: AbortSignal,
  ): Promise<WorkspaceSummary> => {
    const current = await listCurrentWorkspaces(signal)
    const requested = current.find((workspace) => workspace.id === requestedWorkspaceId)
    if (requested !== undefined) return requested
    const existing = current[0]
    if (existing !== undefined) return existing

    const folder = currentWorkspaceFolder()
    if (folder !== undefined) {
      return workspaceUseCases.create(
        {
          name: path.basename(path.normalize(folder.uri.fsPath)) || 'Workspace',
          path: folder.uri.fsPath,
        },
        signal,
      )
    }

    return temporaryWorkspaceManager.ensure(signal)
  }
  /**
   * A catalog-resolved child session has no workspace membership of its own —
   * `session/list` drops a child without a cwd — so its ownership comes from
   * the durable parent the subagent catalog published. Without this walk every
   * child-scoped route the Webview legitimately opened from that catalog
   * (subagent history/send/interrupt, goal/job/queue/feedback) would be
   * refused as a foreign session.
   */
  const ownsSession = async (
    sessionId: string,
    detail: SessionDetail,
    workspaces: readonly WorkspaceSummary[],
    signal: AbortSignal,
  ): Promise<boolean> => {
    const subagents = backendService.requireBackend().subagents
    try {
      return await ownsCurrentWorkspaceSession({
        sessionId,
        detail,
        belongs: (session) => sessionBelongsToWorkspaces(session, workspaces, currentWorkspaceFolders()),
        parentOf: (childSessionId) => subagents.parentOf?.(childSessionId),
        readSession: (parentId) => backendService.requireBackend().sessions.get(parentId, signal),
      })
    } catch (error) {
      throw sessionOpenFailure('parent session ownership check', error)
    }
  }
  /**
   * `allowArchived` serves only the two recovery routes that must reach a
   * session the active surface refuses — restoring one, or deleting one for
   * good. Such a read stays out of the active-session cache so a recovered row
   * can never be handed to an ordinary route from there.
   */
  const requireCurrentWorkspaceSession = async (
    sessionId: string,
    signal: AbortSignal,
    options: SessionReadOptions = {},
  ): Promise<SessionDetail> => {
    signal.throwIfAborted()
    if (options.controlOnly === true) {
      const known = controlSessions.get(sessionId)
      if (known?.backend === backendService.requireBackend() && known.roots === controlRoots())
        return known.detail
      controlSessions.delete(sessionId)
      currentWorkspaceSessionDetails.delete(sessionId)
    }
    const canReuse = options.refresh === undefined && options.allowArchived !== true
    const canShare = options.refresh !== 'detail' && options.allowArchived !== true
    if (canReuse) {
      const cached = currentWorkspaceSessionDetails.get(sessionId)
      if (cached?.generation === currentWorkspaceSessionGeneration) return cached.detail
    }
    const pending = currentWorkspaceSessionLoads.get(sessionId)
    // An explicit session.open owns a fresh stream baseline. Do not let an
    // older advisory ownership read bypass that re-baselining hook. Recovery
    // reads (allowArchived) share neither direction of the dedup: adopting an
    // ordinary load would fail a restore or delete with the archived refusal,
    // and letting an ordinary route adopt a recovery load would hand it an
    // archived session the route's own contract must refuse.
    if (pending !== undefined && !pending.controller.signal.aborted && canReuse)
      return joinSessionLoad(pending, signal)

    const generation = currentWorkspaceSessionGeneration
    const authorityBackend = backendService.requireBackend()
    const authorityRoots = controlRoots()
    const reusedOpen =
      options.refresh === 'open' &&
      options.openRetry?.backend === authorityBackend &&
      options.openRetry.roots === authorityRoots &&
      options.openRetry.generation === generation &&
      options.openRetry.sessionId === sessionId &&
      options.openRetry.workspaces !== undefined &&
      options.openRetry.archived !== undefined
        ? options.openRetry
        : undefined
    const controller = new AbortController()
    const loadSignal = controller.signal
    const load = (async (): Promise<SessionDetail> => {
      const reportOpenPhase = (phase: SessionOpenTimingPhase, startedAt: number): void => {
        if (options.refresh !== 'open') return
        reportTiming({
          phase,
          durationMs: elapsedTimingMs(startedAt),
          requestType: 'session.open',
        })
      }
      let workspaces: readonly WorkspaceSummary[]
      let archiveSnapshot: ReadonlySet<string> | undefined
      const discoveryStartedAt = timingNow()
      try {
        if (reusedOpen !== undefined) {
          workspaces = reusedOpen.workspaces!
        } else {
          const paths = currentWorkspaceFolders().map((folder) => folder.uri.fsPath)
          const snapshot =
            options.refresh === 'open' && options.allowArchived !== true && paths.length > 0
              ? await authorityBackend.workspaces.listWithArchiveState?.(loadSignal)
              : undefined
          loadSignal.throwIfAborted()
          if (
            snapshot === undefined ||
            backendService.requireBackend() !== authorityBackend ||
            controlRoots() !== authorityRoots
          ) {
            workspaces = await listCurrentWorkspaces(loadSignal)
          } else {
            const registered = snapshot.items.filter(
              (workspace) =>
                workspace.path !== undefined &&
                paths.some((folder) => sameWorkspacePath(folder, workspace.path!)),
            )
            if (
              paths.every((folder) =>
                registered.some((workspace) => sameWorkspacePath(folder, workspace.path!)),
              )
            ) {
              workspaces = registered
              archiveSnapshot = snapshot.archivedSessionIds
            } else {
              // Registration can change the registry. Recheck archives afterwards
              // in that case, as the separate discovery path does.
              workspaces = await resolveCurrentWorkspaces(paths, snapshot.items, loadSignal)
            }
          }
        }
      } catch (error) {
        throw sessionOpenFailure('workspace discovery', error)
      } finally {
        reportOpenPhase('session-open.workspace-discovery', discoveryStartedAt)
      }

      let archived: boolean
      const archiveStartedAt = timingNow()
      try {
        archived =
          reusedOpen !== undefined
            ? reusedOpen.archived!
            : (archiveSnapshot?.has(sessionId) ??
              (await backendService.requireBackend().workspaces.listArchivedSessionIds(loadSignal)).includes(
                sessionId,
              ))
      } catch (error) {
        throw sessionOpenFailure('archive state lookup', error)
      } finally {
        reportOpenPhase('session-open.archive-lookup', archiveStartedAt)
      }
      if (archived && options.allowArchived !== true)
        throw sessionOpenFailure(
          'archive state lookup',
          new AppError({
            code: 'PERMISSION_DENIED',
            message: 'The requested session is archived.',
            retryable: false,
          }),
        )
      if (
        reusedOpen === undefined &&
        options.refresh === 'open' &&
        options.openRetry !== undefined &&
        backendService.requireBackend() === authorityBackend &&
        controlRoots() === authorityRoots
      ) {
        options.openRetry.backend = authorityBackend
        options.openRetry.roots = authorityRoots
        options.openRetry.generation = generation
        options.openRetry.sessionId = sessionId
        options.openRetry.workspaces = workspaces
        options.openRetry.archived = archived
      }

      let detail: SessionDetail
      const sessionReadStartedAt = timingNow()
      try {
        const readBackend = backendService.requireBackend()
        const sessions = readBackend.sessions
        const useOpen = options.refresh === 'open' && sessions.open !== undefined
        const deferFollow =
          useOpen && options.deferFollow === true && readBackend.events?.refreshSession !== undefined
        detail =
          useOpen && sessions.open !== undefined
            ? await sessions.open(sessionId, loadSignal, deferFollow ? { deferFollow: true } : undefined)
            : await sessions.get(sessionId, loadSignal)
        if (options.refresh === 'open' && options.openRetry !== undefined)
          options.openRetry.follow = { backend: readBackend, deferred: deferFollow }
      } catch (error) {
        throw sessionOpenFailure('session summary and history read', error)
      } finally {
        reportOpenPhase('session-open.session-read', sessionReadStartedAt)
      }
      const ownershipStartedAt = timingNow()
      let owned: boolean
      try {
        owned = await ownsSession(sessionId, detail, workspaces, loadSignal)
      } finally {
        reportOpenPhase('session-open.ownership-check', ownershipStartedAt)
      }
      if (!owned)
        throw sessionOpenFailure(
          'current workspace ownership check',
          new AppError({
            code: 'PERMISSION_DENIED',
            message: 'The requested session is not part of the current VS Code workspace.',
            retryable: false,
          }),
        )
      loadSignal.throwIfAborted()
      if (generation === currentWorkspaceSessionGeneration && canShare) {
        // Ownership/advisory reads need metadata, never a retained transcript body.
        const { history: _history, ...metadata } = detail
        void _history
        currentWorkspaceSessionDetails.delete(sessionId)
        const metadataChars = JSON.stringify(metadata).length
        if (metadataChars <= 256 * 1024)
          currentWorkspaceSessionDetails.set(sessionId, { generation, detail: metadata })
        if (
          metadataChars <= 256 * 1024 &&
          backendService.requireBackend() === authorityBackend &&
          controlRoots() === authorityRoots
        ) {
          controlSessions.delete(sessionId)
          controlSessions.set(sessionId, {
            backend: authorityBackend,
            roots: authorityRoots,
            detail: metadata,
          })
          while (controlSessions.size > 64) controlSessions.delete(controlSessions.keys().next().value!)
        }
        while (currentWorkspaceSessionDetails.size > 16)
          currentWorkspaceSessionDetails.delete(currentWorkspaceSessionDetails.keys().next().value!)
      }
      return detail
    })()
    // Archive recovery and fresh detail reads stay outside the shared cache
    // and in-flight map. Explicit opens still publish a reusable baseline.
    const shared: SharedSessionLoad = { promise: load, controller, callers: 0, settled: false }
    if (canShare) currentWorkspaceSessionLoads.set(sessionId, shared)
    const finish = (): void => {
      shared.settled = true
      if (currentWorkspaceSessionLoads.get(sessionId) === shared)
        currentWorkspaceSessionLoads.delete(sessionId)
    }
    void load.then(finish, finish)
    return joinSessionLoad(shared, signal)
  }
  const requireCurrentWorkspaceId = async (workspaceId: string, signal: AbortSignal): Promise<void> => {
    const workspaces = await listCurrentWorkspaces(signal)
    if (workspaces.some((workspace) => workspace.id === workspaceId)) return
    throw new AppError({
      code: 'PERMISSION_DENIED',
      message: 'The requested workspace is not part of the current VS Code workspace.',
      retryable: false,
    })
  }
  const requireOwnedQueuedInput = async (inputId: string, signal: AbortSignal): Promise<void> => {
    const owner = backendService.requireBackend().sessions.sessionForQueuedInput?.(inputId)
    if (owner === undefined) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: 'The queued DSH input is not owned by the current workspace.',
        retryable: false,
      })
    }
    await requireCurrentWorkspaceSession(owner, signal)
  }
  const requireOwnedGoal = async (goalId: string, signal: AbortSignal): Promise<void> => {
    const owner = backendService.requireBackend().goals.sessionForGoal?.(goalId)
    if (owner === undefined) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: 'The requested goal is not owned by the current workspace.',
        retryable: false,
      })
    }
    await requireCurrentWorkspaceSession(owner, signal)
  }
  const requireOwnedPermission = async (requestId: string, signal: AbortSignal): Promise<void> => {
    const owner = backendService.requireBackend().interactions.sessionForPermission?.(requestId)
    if (owner === undefined) {
      throw new AppError({
        code: 'STALE_INTERACTION',
        message: 'This permission request is no longer available. Refresh the conversation and retry.',
        retryable: false,
      })
    }
    await requireCurrentWorkspaceSession(owner, signal)
  }
  const requireOwnedQuestion = async (
    questionId: string,
    signal: AbortSignal,
    identity?: QuestionRequestIdentity,
  ): Promise<void> => {
    const owner = backendService.requireBackend().interactions.sessionForQuestion?.(questionId, identity)
    if (owner === undefined) {
      throw new AppError({
        code: 'STALE_INTERACTION',
        message: 'This question is no longer available. Refresh the conversation and retry.',
        retryable: false,
      })
    }
    await requireCurrentWorkspaceSession(owner, signal)
  }

  return {
    listCurrentWorkspaces,
    listCurrentArchivedSessionIds,
    ensureCurrentWorkspace,
    invalidateCurrentWorkspaceSessionDetails,
    requireCurrentWorkspaceSession,
    requireCurrentWorkspaceId,
    requireOwnedQueuedInput,
    requireOwnedGoal,
    requireOwnedPermission,
    requireOwnedQuestion,
  }
}

function joinSessionLoad(load: SharedSessionLoad, signal: AbortSignal): Promise<SessionDetail> {
  load.callers += 1
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (complete: () => void): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      load.callers -= 1
      complete()
    }
    const onAbort = (): void => {
      finish(() =>
        reject(
          new AppError({
            code: 'REQUEST_CANCELLED',
            message: 'The session ownership read was cancelled.',
            retryable: false,
          }),
        ),
      )
      // Retire the underlying read only when no live caller needs it. Each
      // advisory route owns its response cancellation independently.
      if (load.callers === 0 && !load.settled) load.controller.abort(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    void load.promise.then(
      (detail) => finish(() => resolve(detail)),
      (error: unknown) =>
        finish(() =>
          reject(error instanceof Error ? error : new Error('The session read failed.', { cause: error })),
        ),
    )
  })
}
