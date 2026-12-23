import {
  AppError,
  type SessionListQuery,
  type SessionPage,
  type SessionSummary,
  type WorkspaceSummary,
} from '@dsh-vscode/domain'
import type { SessionWatchController } from '../backend/session-watch-coordinator.js'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'
import { canonicalWorkspacePath } from './workspace-state.js'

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
): Promise<SessionPage> {
  return (await readScopedDirectory(deps, query, signal)).page
}

// Capture the scope before either workspaces or sessions start loading.
export async function readScopedDirectory(
  deps: DirectoryDependencies,
  query: SessionListQuery,
  signal: AbortSignal,
): Promise<{ readonly workspaces: readonly WorkspaceSummary[]; readonly page: SessionPage }> {
  signal.throwIfAborted()
  const folders = deps.currentWorkspaceFolders()
  const rootsKey = (values: typeof folders): string =>
    JSON.stringify(values.map((folder) => folder.uri.fsPath).sort())
  const scopeRoots = rootsKey(folders)
  const backend = deps.backendService.requireBackend()
  const assertDirectoryScope = (): void => {
    signal.throwIfAborted()
    if (
      deps.backendService.requireBackend() !== backend ||
      rootsKey(deps.currentWorkspaceFolders()) !== scopeRoots
    )
      throw new AppError({
        code: 'REQUEST_CANCELLED',
        message: 'The workspace changed during session discovery.',
        retryable: true,
      })
  }
  const workspaces = await deps.listCurrentWorkspaces(signal, 'directory')
  assertDirectoryScope()
  const workspaceIds = new Set(workspaces.map((workspace) => workspace.id))
  const sessionIds = new Set(workspaces.flatMap((workspace) => workspace.sessionIds ?? []))
  const workspaceId = query.workspaceId
  const archived = query.archived ?? false
  if (workspaceId !== undefined && !workspaceIds.has(workspaceId)) return { workspaces, page: { items: [] } }
  const [archive, page] = await Promise.all([
    deps.listCurrentArchivedSessionIds(workspaces, signal),
    deps.sessionUseCases.list({ ...query, archived }, signal),
  ])
  assertDirectoryScope()
  const archivedIds = new Set(archive)
  const byId = new Map<string, SessionSummary>()
  for (const session of page.items) byId.set(session.id, session)

  // Sessions missing a workspace id often share a cwd. Resolve symlinks
  // only once per spelling during this synchronous pass, never across reads.
  const paths = new Map<string, string>()
  const canonical = (value: string): string => {
    const cached = paths.get(value)
    if (cached !== undefined) return cached
    const resolved = canonicalWorkspacePath(value)
    paths.set(value, resolved)
    return resolved
  }
  let roots: Set<string> | undefined
  const directlyOwned = (session: SessionSummary): boolean => {
    const belongs =
      (workspaceId === undefined
        ? workspaceIds.has(session.workspaceId)
        : session.workspaceId === workspaceId) || sessionIds.has(session.id)
    const cwd = session.cwd
    if (belongs) return true
    if (cwd === undefined || folders.length === 0) return false
    roots ??= new Set(folders.map((folder) => canonical(folder.uri.fsPath)))
    return roots.has(canonical(cwd))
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

  const scopedPage = {
    ...page,
    items: page.items
      .filter((session) => owned(session) && archivedIds.has(session.id) === archived)
      .map((session) =>
        deps.sessionWatch?.hasRunningJobs(session.id) === true
          ? { ...session, hasRunningJobs: true }
          : session,
      ),
  }
  return { workspaces, page: scopedPage }
}
