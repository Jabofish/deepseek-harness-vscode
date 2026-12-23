import { realpathSync } from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { WorkspaceFolder } from 'vscode'
import type { SessionSummary } from '@dsh-vscode/domain'
import { listScopedSessions, type DirectoryDependencies } from './session-directory.js'

it('resolves each distinct fallback path once per directory and refreshes it on the next read', async () => {
  const root = process.cwd()
  const other = path.join(root, 'apps')
  const items = Array.from({ length: 1000 }, (_, i): SessionSummary => ({
    id: 'session-' + i,
    workspaceId: 'unmapped',
    title: 'fixture',
    blank: false,
    status: 'idle',
    createdAt: '',
    updatedAt: '',
    cwd: i % 2 === 0 ? root : other,
  }))
  let folder = root
  const deps: DirectoryDependencies = {
    currentWorkspaceFolders: () => [{ uri: { fsPath: folder } } as WorkspaceFolder],
    listCurrentWorkspaces: () => Promise.resolve([]),
    listCurrentArchivedSessionIds: () => Promise.resolve([]),
    backendService: { requireBackend: vi.fn() },
    sessionUseCases: { list: () => Promise.resolve({ items }) },
  }
  const signal = new AbortController().signal
  const resolve = vi.spyOn(realpathSync, 'native')
  try {
    const first = await listScopedSessions(deps, {}, signal)
    expect(first.items).toEqual(items.filter((s) => s.cwd === root))
    expect(resolve.mock.calls.length).toBeLessThanOrEqual(2)
    resolve.mockClear()
    folder = other
    const next = await listScopedSessions(deps, {}, signal)
    expect(resolve.mock.calls.length).toBe(2)
    expect(next.items).toEqual(items.filter((s) => s.cwd === other))
  } finally {
    resolve.mockRestore()
  }
})

it.each(['workspace', 'backend'] as const)(
  'rejects a directory read after the %s changes',
  async (change) => {
    let folder = '/project'
    let backend = {}
    let release!: (page: { items: SessionSummary[] }) => void
    let started!: () => void
    const reading = new Promise<void>((resolve) => {
      started = resolve
    })
    const deps: DirectoryDependencies = {
      currentWorkspaceFolders: () => [{ uri: { fsPath: folder } } as WorkspaceFolder],
      listCurrentWorkspaces: () =>
        Promise.resolve([{ id: 'ws', name: 'project', path: '/project' } as never]),
      listCurrentArchivedSessionIds: () => Promise.resolve([]),
      backendService: { requireBackend: () => backend as never },
      sessionUseCases: {
        list: () =>
          new Promise((resolve) => {
            release = resolve
            started()
          }),
      },
    }
    const pending = listScopedSessions(deps, {}, new AbortController().signal)
    await reading
    if (change === 'workspace') folder = '/elsewhere'
    else backend = {}
    release({
      items: [
        {
          id: 's1',
          workspaceId: 'ws',
          title: 'private',
          blank: false,
          status: 'idle',
          createdAt: '',
          updatedAt: '',
        },
      ],
    })
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
  },
)
