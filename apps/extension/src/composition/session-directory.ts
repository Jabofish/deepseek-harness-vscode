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

  const ownedByAncestor = (session: SessionSummary): boolean => {
    if (session.origin !== 'subagent' || session.parentSessionId === undefined) return false
    const visited = new Set<string>([session.id])
    const catalog = deps.backendService.requireBackend().subagents
    let child = session
    while (child.parentSessionId !== undefined && !visited.has(child.parentSessionId)) {
      const parentId = child.parentSessionId
      // A summary describes a relationship. Only the backend catalog can attest it.
      if (catalog.parentOf?.(child.id) !== parentId) return false
      visited.add(parentId)
      const parent = byId.get(parentId)
      if (parent === undefined) return false
      if (!archived && archivedIds.has(parent.id)) return false
      if (directlyOwned(parent)) return true
      if (parent.origin !== 'subagent') return false
      child = parent
    }
    return false
  }

  return {
    ...page,
    items: page.items
      .filter(
        (session) =>
          (directlyOwned(session) || ownedByAncestor(session)) && archivedIds.has(session.id) === archived,
      )
      .map((session) =>
        deps.sessionWatch?.hasRunningJobs(session.id) === true
          ? { ...session, hasRunningJobs: true }
          : session,
      ),
  }
}
