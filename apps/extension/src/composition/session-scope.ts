import * as vscode from 'vscode'
import path from 'node:path'
import {
  AppError,
  type DshBackend,
  type SessionDetail,
  type SessionSummary,
  type WorkspaceSummary,
  type QuestionRequestIdentity,
} from '@dsh-vscode/domain'
import type { BackendService, WorkspaceUseCases } from '@dsh-vscode/application'
import type { TemporaryWorkspaceManager } from '../backend/temporary-workspace.js'
import { registerWorkspaceFolders } from '../backend/register-workspace-folders.js'
import { ownsCurrentWorkspaceSession } from '../view/session-ownership.js'
import { canonicalWorkspacePath, sameWorkspacePath } from './workspace-state.js'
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

interface SharedSessionLoad<T = SessionDetail> {
  readonly promise: Promise<T>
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
  snapshot?: {
    backend: DshBackend
    generation: number
    roots: string
    sessionId: string
    items: readonly WorkspaceSummary[]
    archivedSessionIds: ReadonlySet<string>
  }
  /** Backend and deferral decision of the authoritative open read. */
  follow?: { readonly backend: DshBackend; readonly deferred: boolean }
}

/** These changes can reorder or extend a directory without revoking ownership. */
export type NonRevokingSessionChange = 'session.added' | 'workspace.order.changed'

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
  listCurrentWorkspaces(
    this: void,
    signal?: AbortSignal,
    purpose?: 'directory',
  ): Promise<readonly WorkspaceSummary[]>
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
  invalidateCurrentWorkspaceSessionDetails(this: void, reason?: NonRevokingSessionChange): void
  requireCurrentWorkspaceSession(
    this: void,
    sessionId: string,
    signal: AbortSignal,
    options?: SessionReadOptions,
  ): Promise<SessionDetail>
  requireSessionNavigation(this: void, sessionId: string, signal: AbortSignal): Promise<void>
  requireCurrentWorkspaceId(this: void, workspaceId: string, signal: AbortSignal): Promise<void>
  requireOwnedQueuedInput(this: void, inputId: string, signal: AbortSignal): Promise<void>
  requireOwnedGoal(this: void, goalId: string, signal: AbortSignal, sessionId?: string): Promise<string>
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
    assertCurrentScope?: () => void,
  ): Promise<readonly WorkspaceSummary[]> => {
    if (paths.length === 0) return [await temporaryWorkspaceManager.resolve(workspaces, signal)]
    return registerWorkspaceFolders(
      paths,
      workspaces,
      (input, requestSignal) => {
        assertCurrentScope?.()
        return workspaceUseCases.create(input, requestSignal)
      },
      canonicalWorkspacePath,
      vscode.workspace.isTrusted,
      signal,
    )
  }
  type DirectoryRead = SharedSessionLoad<readonly WorkspaceSummary[]> & {
    readonly backend: DshBackend
    readonly generation: number
    readonly roots: string
    readonly trusted: boolean
  }
  let directoryRead: DirectoryRead | undefined
  const archiveForDirectory = new WeakMap<
    readonly WorkspaceSummary[],
    { read: DirectoryRead; ids: readonly string[] }
  >()
  const isSameDirectoryScope = (read: DirectoryRead): boolean =>
    read.backend === backendService.requireBackend() &&
    read.roots === controlRoots() &&
    read.trusted === vscode.workspace.isTrusted
  const isCurrentDirectory = (read: DirectoryRead): boolean =>
    !read.controller.signal.aborted &&
    read.generation === currentWorkspaceSessionGeneration &&
    isSameDirectoryScope(read)
  const directoryChanged = (): never => {
    throw new AppError({
      code: 'REQUEST_CANCELLED',
      message: 'The workspace changed during directory discovery.',
      retryable: true,
    })
  }
  const assertDirectoryScope = (read: DirectoryRead): void => {
    read.controller.signal.throwIfAborted()
    if (!isSameDirectoryScope(read)) directoryChanged()
  }
  const listCurrentWorkspaces = async (
    signal?: AbortSignal,
    purpose?: 'directory',
  ): Promise<readonly WorkspaceSummary[]> => {
    signal?.throwIfAborted()
    const paths = currentWorkspaceFolders().map((folder) => folder.uri.fsPath)
    // Only the two roster routes and native tree share work. Navigation,
    // authority checks and writes still request their own fresh snapshot.
    if (purpose !== 'directory' || !signal || !paths.length)
      return resolveCurrentWorkspaces(paths, await workspaceUseCases.list(signal), signal)
    if (directoryRead && isCurrentDirectory(directoryRead)) return joinSessionLoad(directoryRead, signal)
    const backend = backendService.requireBackend()
    if (!backend.workspaces.listWithArchiveState)
      return resolveCurrentWorkspaces(paths, await workspaceUseCases.list(signal), signal)
    const controller = new AbortController()
    const read: DirectoryRead = {
      backend,
      roots: controlRoots(),
      generation: currentWorkspaceSessionGeneration,
      trusted: vscode.workspace.isTrusted,
      controller,
      callers: 0,
      settled: false,
      promise: backend.workspaces
        .listWithArchiveState(controller.signal)
        .then(async (snapshot) => {
          controller.signal.throwIfAborted()
          if (!isCurrentDirectory(read)) directoryChanged()
          const registered = await resolveCurrentWorkspaces(paths, snapshot.items, controller.signal, () =>
            assertDirectoryScope(read),
          )
          assertDirectoryScope(read)
          // Registering a missing root can itself emit a workspace change.
          // Accept its result without retrying, but never reuse the old archive hint.
          if (
            read.generation !== currentWorkspaceSessionGeneration &&
            registered.every((item) => snapshot.items.includes(item))
          )
            directoryChanged()
          // Creating a missing root can change archives. In that case retain
          // the separate post-registration archive lookup.
          if (isCurrentDirectory(read) && registered.every((item) => snapshot.items.includes(item)))
            archiveForDirectory.set(registered, { read, ids: [...snapshot.archivedSessionIds] })
          return registered
        })
        .finally(() => {
          read.settled = true
          if (directoryRead === read) directoryRead = undefined
        }),
    }
    directoryRead = read
    return joinSessionLoad(read, signal)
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
  // An addition can invalidate the directory and cached metadata, but
  // cannot revoke membership or archive an existing session. Follow startup
  // repeats additions while an authoritative workspace read is in flight.
  let workspaceAuthorityGeneration = 0
  const invalidateCurrentWorkspaceSessionDetails = (reason?: NonRevokingSessionChange): void => {
    if (reason === undefined) {
      workspaceAuthorityGeneration += 1
      // Archive, removal, workspace changes and disconnect can revoke an
      // earlier proof. Additions and ordering notifications preserve it.
      controlSessions.clear()
    }
    currentWorkspaceSessionGeneration += 1
    currentWorkspaceSessionDetails.clear()
    currentWorkspaceSessionLoads.clear()
  }
  const listCurrentArchivedSessionIds = async (
    workspaces: readonly WorkspaceSummary[],
    signal?: AbortSignal,
  ): Promise<readonly string[]> => {
    signal?.throwIfAborted()
    const snapshot = archiveForDirectory.get(workspaces)
    if (snapshot && isCurrentDirectory(snapshot.read)) return snapshot.ids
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
    detail: Pick<SessionDetail, 'id' | 'workspaceId' | 'cwd'>,
    workspaces: readonly WorkspaceSummary[],
    signal: AbortSignal,
    freshSummaries?: ReadonlyMap<string, SessionSummary>,
    freshRegistry?: readonly WorkspaceSummary[],
  ): Promise<boolean> => {
    const subagents = backendService.requireBackend().subagents
    let childId = sessionId
    try {
      return await ownsCurrentWorkspaceSession({
        sessionId,
        detail,
        belongs: (session) => {
          // A missing catalog row cannot establish ownership from a stale
          // session detail. Its parent can still establish it below.
          if (freshSummaries !== undefined && !freshSummaries.has(session.id)) return false
          const folders = currentWorkspaceFolders()
          if (folders.length === 0) return sessionBelongsToWorkspaces(session, workspaces, folders)
          // A link can change while history or a parent is being read. Validate
          // candidate workspace paths when ownership is decided.
          let roots: Set<string> | undefined
          const isCurrent = (workspace: WorkspaceSummary): boolean => {
            if (workspace.path === undefined) return false
            roots ??= new Set(folders.map((folder) => canonicalWorkspacePath(folder.uri.fsPath)))
            return roots.has(canonicalWorkspacePath(workspace.path))
          }
          if (freshSummaries !== undefined) {
            // A fresh registry assignment takes precedence over an older cwd.
            const registry = freshRegistry ?? workspaces
            const assigned = registry.filter((workspace) => workspace.sessionIds?.includes(session.id))
            if (assigned.length > 0) return assigned.some(isCurrent)
            const declared = registry.find((workspace) => workspace.id === session.workspaceId)
            if (declared !== undefined) return isCurrent(declared)
          } else {
            if (workspaces.some((workspace) => workspace.id === session.workspaceId && isCurrent(workspace)))
              return true
            if (
              workspaces.some(
                (workspace) => workspace.sessionIds?.includes(session.id) === true && isCurrent(workspace),
              )
            )
              return true
          }
          return sessionBelongsToWorkspaces(session, [], folders)
        },
        parentOf: (childSessionId) => subagents.parentOf?.(childSessionId),
        readSession: async (parentId) => {
          if (freshSummaries === undefined)
            return backendService.requireBackend().sessions.get(parentId, signal)
          // A child may be absent from session.list. Revalidate the catalog
          // edge before relying on a fresh parent summary.
          const catalog = await subagents.list(parentId, signal)
          if (
            !catalog.entries.some(
              (entry) => entry.kind === 'child' && entry.id === childId && entry.parentSessionId === parentId,
            )
          )
            throw new AppError({
              code: 'PERMISSION_DENIED',
              message: 'The requested session is not in the parent catalog.',
              retryable: false,
            })
          childId = parentId
          return freshSummaries.get(parentId) ?? { id: parentId, workspaceId: '' }
        },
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
    let authorityGeneration = workspaceAuthorityGeneration
    const authorityBackend = backendService.requireBackend()
    const authorityRoots = controlRoots()
    const authorityTrusted = vscode.workspace.isTrusted
    const controller = new AbortController()
    const loadSignal = controller.signal
    const assertSessionScope = (): void => {
      loadSignal.throwIfAborted()
      if (
        backendService.requireBackend() !== authorityBackend ||
        controlRoots() !== authorityRoots ||
        vscode.workspace.isTrusted !== authorityTrusted
      )
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'The workspace changed during session discovery.',
          retryable: true,
        })
    }
    const assertAuthorityGeneration = (): void => {
      if (authorityGeneration !== workspaceAuthorityGeneration)
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'Session ownership changed during discovery.',
          retryable: true,
        })
    }
    const readFreshSummaries = async (): Promise<ReadonlyMap<string, SessionSummary>> => {
      try {
        const catalog = await authorityBackend.sessions.list(undefined, loadSignal)
        assertSessionScope()
        assertAuthorityGeneration()
        return new Map(catalog.items.map((summary) => [summary.id, summary]))
      } catch (error) {
        throw sessionOpenFailure('session ownership refresh', error)
      }
    }
    const load = (async (): Promise<SessionDetail> => {
      const initialAuthorityGeneration = authorityGeneration
      let freshSummaries: ReadonlyMap<string, SessionSummary> | undefined
      let registryItems: readonly WorkspaceSummary[] | undefined
      const reportOpenPhase = (phase: SessionOpenTimingPhase, startedAt: number): void => {
        if (options.refresh !== 'open') return
        reportTiming({
          phase,
          durationMs: elapsedTimingMs(startedAt),
          requestType: 'session.open',
        })
      }
      let start = timingNow()
      let workspaces: readonly WorkspaceSummary[]
      let archiveSnapshot: ReadonlySet<string> | undefined
      try {
        const paths = currentWorkspaceFolders().map((folder) => folder.uri.fsPath)
        const retry =
          options.refresh === 'open' && options.allowArchived !== true ? options.openRetry : undefined
        const previous = retry?.snapshot
        const snapshot =
          paths.length > 0 && authorityBackend.workspaces.listWithArchiveState !== undefined
            ? previous?.backend === authorityBackend &&
              previous.roots === authorityRoots &&
              previous.generation === generation &&
              previous.sessionId === sessionId
              ? previous
              : await authorityBackend.workspaces.listWithArchiveState(loadSignal)
            : undefined
        assertSessionScope()
        if (snapshot === undefined || authorityGeneration !== workspaceAuthorityGeneration) {
          // A change during discovery can invalidate the combined archive cut.
          // Use the original fresh workspace and archive reads in that case.
          authorityGeneration = workspaceAuthorityGeneration
          const items = await workspaceUseCases.list(loadSignal)
          assertSessionScope()
          registryItems = items
          workspaces = await resolveCurrentWorkspaces(paths, items, loadSignal, assertSessionScope)
        } else {
          // Identical spellings already identify the same path. Resolve links
          // only for unmatched roots, within this synchronous comparison.
          const unmatched = new Set(paths)
          for (const workspace of snapshot.items) {
            if (workspace.path !== undefined) unmatched.delete(workspace.path)
            if (unmatched.size === 0) break
          }
          if (unmatched.size > 0) {
            const unresolved = new Set([...unmatched].map(canonicalWorkspacePath))
            for (const workspace of snapshot.items) {
              if (workspace.path !== undefined) unresolved.delete(canonicalWorkspacePath(workspace.path))
              if (unresolved.size === 0) break
            }
            if (unresolved.size === 0) unmatched.clear()
          }
          if (unmatched.size === 0) {
            // Ownership is checked after history is read. Keep the registry
            // snapshot and resolve only matching IDs against the current roots.
            workspaces = snapshot.items
            archiveSnapshot = snapshot.archivedSessionIds
            if (
              retry !== undefined &&
              previous !== snapshot &&
              currentWorkspaceSessionGeneration === generation
            )
              retry.snapshot = {
                backend: authorityBackend,
                generation,
                roots: authorityRoots,
                sessionId,
                items: snapshot.items,
                archivedSessionIds: archiveSnapshot,
              }
          } else {
            // Registration can change the registry. Recheck archives afterwards
            // in that case, as the separate discovery path does.
            workspaces = await resolveCurrentWorkspaces(paths, snapshot.items, loadSignal, assertSessionScope)
          }
        }
        assertSessionScope()
        if (authorityGeneration !== workspaceAuthorityGeneration) {
          // Registration can itself publish a workspace change. Take a fresh
          // cut after that write before reading history or accepting ownership.
          authorityGeneration = workspaceAuthorityGeneration
          const items = await workspaceUseCases.list(loadSignal)
          assertSessionScope()
          registryItems = items
          workspaces = await resolveCurrentWorkspaces(paths, items, loadSignal, assertSessionScope)
          archiveSnapshot = undefined
          assertAuthorityGeneration()
        }
      } catch (error) {
        throw sessionOpenFailure('workspace discovery', error)
      } finally {
        reportOpenPhase('session-open.workspace-discovery', start)
      }
      start = timingNow()

      let archived: boolean
      try {
        archived =
          archiveSnapshot?.has(sessionId) ??
          (await backendService.requireBackend().workspaces.listArchivedSessionIds(loadSignal)).includes(
            sessionId,
          )
      } catch (error) {
        throw sessionOpenFailure('archive state lookup', error)
      } finally {
        reportOpenPhase('session-open.archive-lookup', start)
      }
      assertSessionScope()
      assertAuthorityGeneration()
      start = timingNow()
      if (archived && options.allowArchived !== true)
        throw sessionOpenFailure(
          'archive state lookup',
          new AppError({
            code: 'PERMISSION_DENIED',
            message: 'The requested session is archived.',
            retryable: false,
          }),
        )

      if (initialAuthorityGeneration !== authorityGeneration) {
        // A change during discovery also invalidates the adapter's list hint.
        // Refresh it before the history read so a stale workspace ID cannot
        // authorize the session. Normal opens do not need this extra list.
        freshSummaries = await readFreshSummaries()
      }

      let detail: SessionDetail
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
        reportOpenPhase('session-open.session-read', start)
      }
      assertSessionScope()
      if (authorityGeneration !== workspaceAuthorityGeneration) {
        if (freshSummaries !== undefined) assertAuthorityGeneration()
        // A notification may be unrelated to this session. Recheck its
        // current catalog ownership and archive state once. sessions.get can
        // reuse a stale list hint, so the new list supplies the ownership.
        authorityGeneration = workspaceAuthorityGeneration
        const snapshot = await authorityBackend.workspaces.listWithArchiveState?.(loadSignal)
        assertSessionScope()
        const items = snapshot?.items ?? (await workspaceUseCases.list(loadSignal))
        assertSessionScope()
        const current = await resolveCurrentWorkspaces(
          currentWorkspaceFolders().map((folder) => folder.uri.fsPath),
          items,
          loadSignal,
          assertSessionScope,
        )
        workspaces = current
        registryItems = items
        // Registration can itself change the registry after the snapshot.
        const archivedNow =
          snapshot !== undefined && current.every((workspace) => snapshot.items.includes(workspace))
            ? snapshot.archivedSessionIds.has(sessionId)
            : (await authorityBackend.workspaces.listArchivedSessionIds(loadSignal)).includes(sessionId)
        assertSessionScope()
        assertAuthorityGeneration()
        if (archivedNow && options.allowArchived !== true)
          throw sessionOpenFailure(
            'archive state lookup',
            new AppError({
              code: 'PERMISSION_DENIED',
              message: 'The requested session is archived.',
              retryable: false,
            }),
          )
        try {
          freshSummaries = await readFreshSummaries()
          // A child can be absent from session.list. Only a catalog-attested
          // parent can authorize that case during the ownership check.
          if (freshSummaries.has(sessionId) || authorityBackend.subagents.parentOf?.(sessionId) !== undefined)
            detail = await authorityBackend.sessions.get(sessionId, loadSignal)
          assertSessionScope()
          assertAuthorityGeneration()
        } catch (error) {
          throw sessionOpenFailure('session ownership refresh', error)
        }
      }
      assertAuthorityGeneration()
      start = timingNow()
      let freshRegistry: readonly WorkspaceSummary[] | undefined
      if (freshSummaries !== undefined && registryItems !== undefined) {
        const known = new Set(registryItems.map((item) => item.id))
        freshRegistry = [...registryItems, ...workspaces.filter((workspace) => !known.has(workspace.id))]
      }
      const ownership = freshSummaries?.get(sessionId) ?? detail
      const owned = await ownsSession(
        sessionId,
        ownership,
        workspaces,
        loadSignal,
        freshSummaries,
        freshRegistry,
      )
      reportOpenPhase('session-open.ownership-check', start)
      if (!owned)
        throw sessionOpenFailure(
          'current workspace ownership check',
          new AppError({
            code: 'PERMISSION_DENIED',
            message: 'The requested session is not part of the current VS Code workspace.',
            retryable: false,
          }),
        )
      assertSessionScope()
      assertAuthorityGeneration()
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
  // Navigation needs only proof of membership. The destination still opens a
  // fresh history window and revalidates ownership before returning any data.
  const requireSessionNavigation = async (sessionId: string, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
    const backend = backendService.requireBackend()
    const folders = currentWorkspaceFolders()
    const roots = controlRoots()
    const authority = workspaceAuthorityGeneration
    const trusted = vscode.workspace.isTrusted
    if (folders.length > 0 && backend.workspaces.listWithArchiveState !== undefined) {
      const snapshot = await backend.workspaces.listWithArchiveState(signal)
      signal.throwIfAborted()
      if (
        backendService.requireBackend() !== backend ||
        roots !== controlRoots() ||
        authority !== workspaceAuthorityGeneration ||
        trusted !== vscode.workspace.isTrusted
      )
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'The workspace changed during navigation.',
          retryable: true,
        })
      if (snapshot.archivedSessionIds.has(sessionId))
        throw new AppError({
          code: 'PERMISSION_DENIED',
          message: 'The requested session is archived.',
          retryable: false,
        })
      if (
        snapshot.items.some(
          (workspace) =>
            workspace.path !== undefined &&
            workspace.sessionIds?.includes(sessionId) === true &&
            folders.some((folder) => sameWorkspacePath(folder.uri.fsPath, workspace.path!)),
        )
      )
        return
    }
    // Older runtimes, temporary workspaces and catalog-only children still
    // need the normal detail/parent-chain check.
    await requireCurrentWorkspaceSession(sessionId, signal, { refresh: 'detail' })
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
  const requireOwnedGoal = async (
    goalId: string,
    signal: AbortSignal,
    sessionId?: string,
  ): Promise<string> => {
    const owner = backendService.requireBackend().goals.sessionForGoal?.(goalId, sessionId)
    if (owner === undefined || (sessionId !== undefined && owner !== sessionId)) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: 'The requested goal is not owned by the current workspace.',
        retryable: false,
      })
    }
    await requireCurrentWorkspaceSession(owner, signal)
    return owner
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
    requireSessionNavigation,
    requireCurrentWorkspaceId,
    requireOwnedQueuedInput,
    requireOwnedGoal,
    requireOwnedPermission,
    requireOwnedQuestion,
  }
}

function joinSessionLoad<T>(load: SharedSessionLoad<T>, signal: AbortSignal): Promise<T> {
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
