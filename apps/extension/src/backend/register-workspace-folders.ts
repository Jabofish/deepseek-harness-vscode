import path from 'node:path'
import type { WorkspaceCreateInput, WorkspaceSummary } from '@dsh-vscode/domain'

/** Register every missing root, while preserving the host's existing order. */
export async function registerWorkspaceFolders(
  folders: readonly string[],
  workspaces: readonly WorkspaceSummary[],
  create: (input: WorkspaceCreateInput, signal?: AbortSignal) => Promise<WorkspaceSummary>,
  canonicalPath: (value: string) => string,
  trusted: boolean,
  signal?: AbortSignal,
): Promise<readonly WorkspaceSummary[]> {
  signal?.throwIfAborted()
  if (folders.length === 0) return []
  // Resolving aliases can require synchronous filesystem access. Index the
  // roots once rather than resolving both paths for every possible pair.
  const paths = new Map<string, string>()
  const key = (value: string): string => {
    const cached = paths.get(value)
    if (cached !== undefined) return cached
    const result = canonicalPath(value)
    paths.set(value, result)
    return result
  }
  const roots = new Set(folders.map(key))
  const registered = workspaces.filter(
    (workspace) => workspace.path !== undefined && roots.has(key(workspace.path)),
  )
  if (!trusted) return registered
  let known: Set<string> | undefined
  for (const folder of folders) {
    signal?.throwIfAborted()
    known ??= new Set(registered.flatMap((item) => (item.path === undefined ? [] : [key(item.path)])))
    if (known.has(key(folder))) continue
    try {
      registered.push(
        await create({ name: path.basename(path.normalize(folder)) || 'Workspace', path: folder }, signal),
      )
    } catch {
      signal?.throwIfAborted()
      // A failed registration must not hide other roots. The session filters
      // can still match this folder by cwd, and the next refresh retries it.
    } finally {
      // A link could have changed while create was pending, even on failure.
      paths.clear()
      known = undefined
    }
  }
  return registered
}
