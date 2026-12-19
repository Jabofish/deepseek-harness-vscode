import type { SessionListQuery, SessionPage, SessionSummary, WorkspaceSummary } from '@dsh-vscode/domain'
import type { SessionWatchController } from '../backend/session-watch-coordinator.js'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'
import { sameWorkspacePath } from './workspace-state.js'

export type DirectoryDependencies = Pick<
  RequestGatewayDependencies,
  'currentWorkspaceFolders' | 'listCurrentWorkspaces' | 'listCurrentArchivedSessionIds'
> & {
  readonly backendService: Pick<RequestGatewayDependencies['backendService'], 'requireBackend'>
  readonly sessionUseCases: Pick<RequestGatewayDependencies['sessionUseCases'], 'list'>
  readonly sessionWatch?: Pick<SessionWatchController, 'hasRunningJobs'>
}

/** Both session lists use the same DSH summaries and workspace/archive boundary. */
export async function listScopedSessions(
  deps: DirectoryDependencies,
  query: SessionListQuery,
  signal: AbortSignal,
  currentWorkspaces?: readonly WorkspaceSummary[],
): Promise<SessionPage> {
  signal.throwIfAborted()
  const folders = deps.currentWorkspaceFolders()
  const workspaces = currentWorkspaces ?? (await deps.listCurrentWorkspaces(signal))
  signal.throwIfAborted()
  const workspaceIds = new Set(workspaces.map((workspace) => workspace.id))
  const sessionIds = new Set(workspaces.flatMap((workspace) => workspace.sessionIds ?? []))
  const workspaceId = query.workspaceId
  const archived = query.archived ?? false
  if (workspaceId !== undefined && !workspaceIds.has(workspaceId)) return { items: [] }
  const [archive, page] = await Promise.all([
    deps.listCurrentArchivedSessionIds(workspaces, signal),
    deps.sessionUseCases.list({ ...query, archived }, signal),
  ])
  signal.throwIfAborted()
  const archivedIds = new Set(archive)
  const byId = new Map<string, SessionSummary>()
  for (const session of page.items) byId.set(session.id, session)

  const directlyOwned = (session: SessionSummary): boolean => {
    const belongs =
      (workspaceId === undefined
        ? workspaceIds.has(session.workspaceId)
        : session.workspaceId === workspaceId) || sessionIds.has(session.id)
    const cwd = session.cwd
    return (
      belongs || (cwd !== undefined && folders.some((folder) => sameWorkspacePath(cwd, folder.uri.fsPath)))
    )
  }

  // Cache both accepted and rejected paths for this page only. Use row identity
  // so duplicate IDs cannot borrow a different row's verified parent link.
  const ownership = new Map<SessionSummary, boolean>()
  const owned = (session: SessionSummary): boolean => {
    const known = ownership.get(session)
    if (known !== undefined) return known
    const path = new Set<SessionSummary>()
    let current = session
    let accepted = false
    while (!path.has(current)) {
      const cached = ownership.get(current)
      if (cached !== undefined) {
        accepted = cached
        break
      }
      path.add(current)
      if (directlyOwned(current)) {
        accepted = true
        break
      }
      if (current.origin !== 'subagent' || current.parentSessionId === undefined) break
      const parentId = current.parentSessionId
      if (parentId === current.id || (!archived && archivedIds.has(parentId))) break
      const parent = byId.get(parentId)
      if (
        parent === undefined ||
        deps.backendService.requireBackend().subagents.parentOf?.(current.id) !== parentId
      )
        break
      current = parent
    }
    for (const row of path) ownership.set(row, accepted)
    return accepted
  }

  return {
    ...page,
    items: page.items
      .filter((session) => owned(session) && archivedIds.has(session.id) === archived)
      .map((session) =>
        deps.sessionWatch?.hasRunningJobs(session.id) === true
          ? { ...session, hasRunningJobs: true }
          : session,
      ),
  }
}
