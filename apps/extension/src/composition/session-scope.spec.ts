import { describe, expect, it, vi } from 'vitest'
import type { DshBackend, SessionDetail, WorkspaceSummary, QuestionRequestIdentity } from '@dsh-vscode/domain'

import type * as SessionOwnership from '../view/session-ownership.js'
import type * as RegisterWorkspaceFolders from '../backend/register-workspace-folders.js'

vi.mock('vscode', () => ({
  workspace: { isTrusted: true },
}))

vi.mock('../view/session-ownership.js', async (load) => ({
  ...(await load<typeof SessionOwnership>()),
  ownsCurrentWorkspaceSession: (): Promise<boolean> => Promise.resolve(true),
}))

vi.mock(
  '../backend/register-workspace-folders.js',
  async (load): Promise<typeof RegisterWorkspaceFolders> => ({
    ...(await load<typeof RegisterWorkspaceFolders>()),
    registerWorkspaceFolders: (
      _paths: readonly string[],
      workspaces: readonly WorkspaceSummary[],
    ): Promise<readonly WorkspaceSummary[]> => Promise.resolve(workspaces),
  }),
)

import {
  createSessionScope,
  requireCatalogOwnedSession,
  type SessionOpenRetrySnapshot,
} from './session-scope.js'
import type { SessionOpenTimingRecord } from './session-open-timing.js'

const workspace: WorkspaceSummary = { id: 'ws-1', name: 'project', path: '/project' } as WorkspaceSummary

describe('fork ownership without migration', () => {
  it('checks the catalog and durable parents without reading or opening history', async () => {
    const get = vi.fn()
    const open = vi.fn()
    const backend = {
      sessions: {
        get,
        open,
        list: vi.fn(() =>
          Promise.resolve({
            items: [
              { id: 'old', workspaceId: 'ws-1', formatStatus: 'migration-required' },
              { id: 'foreign', workspaceId: 'ws-2' },
            ],
          }),
        ),
      },
      workspaces: { listArchivedSessionIds: vi.fn(() => Promise.resolve(['archived'])) },
      subagents: { parentOf: (id: string) => (id === 'child' ? 'old' : undefined) },
    } as unknown as DshBackend
    const signal = new AbortController().signal
    await expect(requireCatalogOwnedSession(backend, 'old', [workspace], [], signal)).resolves.toBeUndefined()
    await expect(
      requireCatalogOwnedSession(backend, 'child', [workspace], [], signal),
    ).resolves.toBeUndefined()
    for (const id of ['foreign', 'missing', 'archived'])
      await expect(requireCatalogOwnedSession(backend, id, [workspace], [], signal)).rejects.toMatchObject({
        code: 'PERMISSION_DENIED',
      })
    expect(get).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })
})

function scopeWith(overrides: {
  readonly archivedSessionIds?: readonly string[]
  readonly listWithArchiveState?: DshBackend['workspaces']['listWithArchiveState']
  readonly get?: ReturnType<typeof vi.fn>
  readonly open?: ReturnType<typeof vi.fn>
  readonly events?: DshBackend['events']
  readonly interactionOwner?: string
  readonly questionOwner?: (id: string, identity?: QuestionRequestIdentity) => string | undefined
  readonly reportTiming?: (timing: SessionOpenTimingRecord) => void
}): {
  readonly scope: ReturnType<typeof createSessionScope>
  readonly get: ReturnType<typeof vi.fn>
  readonly legacyArchiveRead: ReturnType<typeof vi.fn>
  readonly listWorkspaces: ReturnType<typeof vi.fn>
  readonly gate: Promise<void>
  readonly release: () => void
} {
  const get =
    overrides.get ??
    vi.fn((_sessionId: string, _signal: AbortSignal) => Promise.resolve({ id: 's1' } as SessionDetail))
  let resolveGate: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    resolveGate = resolve
  })
  const legacyArchiveRead = vi.fn(() => Promise.resolve(overrides.archivedSessionIds ?? ['s1']))
  const listWorkspaces = vi.fn(() => Promise.resolve([workspace]))
  const backend = {
    workspaces: {
      listArchivedSessionIds: legacyArchiveRead,
      listWithArchiveState: overrides.listWithArchiveState,
    },
    sessions: { get, open: overrides.open },
    interactions: {
      sessionForPermission: () => overrides.interactionOwner,
      sessionForQuestion: overrides.questionOwner ?? (() => overrides.interactionOwner),
    },
    subagents: {},
    ...(overrides.events === undefined ? {} : { events: overrides.events }),
  }
  const scope = createSessionScope({
    backendService: { requireBackend: () => backend } as never,
    workspaceUseCases: { list: listWorkspaces } as never,
    temporaryWorkspaceManager: {} as never,
    currentWorkspaceFolders: () => [{ uri: { fsPath: '/project' } }] as never,
    currentWorkspaceFolder: () => ({ uri: { fsPath: '/project' } }) as never,
    ...(overrides.reportTiming === undefined ? {} : { reportTiming: overrides.reportTiming }),
  })
  return { scope, get, legacyArchiveRead, listWorkspaces, gate, release: () => resolveGate?.() }
}

describe('workspace snapshot on session open', () => {
  it('reports the open read sub-phases only for refresh open', async () => {
    const timings: SessionOpenTimingRecord[] = []
    const open = vi.fn(() => Promise.resolve({ id: 's1' }))
    const { scope } = scopeWith({
      archivedSessionIds: [],
      open,
      reportTiming: (timing) => timings.push(timing),
    })
    const signal = new AbortController().signal

    await expect(
      scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open' }),
    ).resolves.toMatchObject({ id: 's1' })
    expect(open).toHaveBeenCalledOnce()
    expect(timings.map((timing) => timing.phase)).toEqual([
      'session-open.workspace-discovery',
      'session-open.archive-lookup',
      'session-open.session-read',
      'session-open.ownership-check',
    ])
    for (const timing of timings) {
      expect(Number.isInteger(timing.durationMs)).toBe(true)
      expect(timing.durationMs).toBeGreaterThanOrEqual(0)
      expect(timing.requestType).toBe('session.open')
    }

    const quiet: SessionOpenTimingRecord[] = []
    const ordinary = scopeWith({
      archivedSessionIds: [],
      reportTiming: (timing) => quiet.push(timing),
    })
    await ordinary.scope.requireCurrentWorkspaceSession('s1', signal)
    await ordinary.scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'detail' })
    expect(quiet).toEqual([])
  })

  it('keeps an open read working when the timing reporter throws', async () => {
    const { scope } = scopeWith({
      archivedSessionIds: [],
      reportTiming: () => {
        throw new Error('timing failed')
      },
    })
    await expect(
      scope.requireCurrentWorkspaceSession('s1', new AbortController().signal, { refresh: 'open' }),
    ).resolves.toMatchObject({ id: 's1' })
  })

  it('uses one fresh snapshot per open and refuses an archived session before touching history', async () => {
    const open = vi.fn(() => Promise.resolve({ id: 's1' }))
    const listWithArchiveState = vi
      .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set() })
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set(['s1']) })
    const { scope, listWorkspaces, legacyArchiveRead } = scopeWith({ open, listWithArchiveState })
    const signal = new AbortController().signal

    await expect(
      scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open' }),
    ).resolves.toMatchObject({ id: 's1' })
    await expect(
      scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open' }),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      cause: { message: 'The requested session is archived.' },
    })
    expect(listWithArchiveState).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenCalledTimes(1)
    expect(listWorkspaces).not.toHaveBeenCalled()
    expect(legacyArchiveRead).not.toHaveBeenCalled()
  })

  it('rechecks archives when a workspace needs registration', async () => {
    const open = vi.fn()
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [], archivedSessionIds: new Set<string>() }),
    )
    const { scope, legacyArchiveRead } = scopeWith({ open, listWithArchiveState, archivedSessionIds: ['s1'] })

    await expect(
      scope.requireCurrentWorkspaceSession('s1', new AbortController().signal, { refresh: 'open' }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(legacyArchiveRead).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
  })

  it('reuses one workspace and archive snapshot across explicit open retries', async () => {
    const open = vi.fn(() => Promise.resolve({ id: 's1' }))
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({
        items: [workspace],
        archivedSessionIds: new Set<string>(),
      }),
    )
    const { scope, listWorkspaces, legacyArchiveRead } = scopeWith({ open, listWithArchiveState })
    const openRetry: SessionOpenRetrySnapshot = {}
    const signal = new AbortController().signal

    await scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open', openRetry })
    await scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open', openRetry })

    expect(open).toHaveBeenCalledTimes(2)
    expect(listWithArchiveState).toHaveBeenCalledTimes(1)
    expect(listWorkspaces).not.toHaveBeenCalled()
    expect(legacyArchiveRead).not.toHaveBeenCalled()
  })

  it('re-discovers after directory invalidation even with the same open snapshot', async () => {
    const open = vi.fn(() => Promise.resolve({ id: 's1' }))
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [workspace], archivedSessionIds: new Set<string>() }),
    )
    const { scope } = scopeWith({ open, listWithArchiveState })
    const openRetry: SessionOpenRetrySnapshot = {}
    const signal = new AbortController().signal

    await scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open', openRetry })
    scope.invalidateCurrentWorkspaceSessionDetails()
    await scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open', openRetry })

    expect(open).toHaveBeenCalledTimes(2)
    expect(listWithArchiveState).toHaveBeenCalledTimes(2)
  })

  it('accepts a deferred follow only when the backend can refresh it', async () => {
    const refreshSession = vi.fn(() => Promise.resolve())
    const signal = new AbortController().signal
    const withRefreshOpen = vi.fn((_sessionId: string, _signal?: AbortSignal, _options?: unknown) =>
      Promise.resolve({ id: 's1' }),
    )
    const deferred = scopeWith({
      archivedSessionIds: [],
      open: withRefreshOpen,
      events: { refreshSession } as never,
    })
    const openRetry: SessionOpenRetrySnapshot = {}
    await deferred.scope.requireCurrentWorkspaceSession('s1', signal, {
      refresh: 'open',
      deferFollow: true,
      openRetry,
    })
    expect(withRefreshOpen.mock.calls[0]?.[2]).toEqual({ deferFollow: true })
    expect(openRetry.follow?.deferred).toBe(true)
    const immediateOpen = vi.fn((_sessionId: string, _signal?: AbortSignal, _options?: unknown) =>
      Promise.resolve({ id: 's1' }),
    )
    const immediate = scopeWith({ archivedSessionIds: [], open: immediateOpen })
    const immediateRetry: SessionOpenRetrySnapshot = {}
    await immediate.scope.requireCurrentWorkspaceSession('s1', signal, {
      refresh: 'open',
      deferFollow: true,
      openRetry: immediateRetry,
    })
    expect(immediateOpen.mock.calls[0]?.[2]).toBeUndefined()
    expect(immediateRetry.follow?.deferred).toBe(false)
  })
})

describe('session scope pending-load reuse', () => {
  it('reads uncached session details without opening the session or disturbing the shared baseline', async () => {
    const get = vi.fn()
    const open = vi.fn()
    get.mockResolvedValueOnce({ id: 's1', title: 'Old title' })
    get.mockResolvedValueOnce({ id: 's1', title: 'New title' })
    const { scope } = scopeWith({ archivedSessionIds: [], get, open })
    const signal = new AbortController().signal
    await expect(scope.requireCurrentWorkspaceSession('s1', signal)).resolves.toMatchObject({
      title: 'Old title',
    })
    await expect(
      scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'detail' }),
    ).resolves.toMatchObject({ title: 'New title' })
    await expect(scope.requireCurrentWorkspaceSession('s1', signal)).resolves.toMatchObject({
      title: 'Old title',
    })
    expect(get).toHaveBeenCalledTimes(2)
    expect(open).not.toHaveBeenCalled()
  })
  it('resolves an exact question identity through the repository before applying workspace ownership', async () => {
    const questionOwner = vi.fn((id: string, identity?: QuestionRequestIdentity) =>
      id === 'same' && identity?.sessionId === 's1' && identity.rpcId === 'owned' ? 's1' : undefined,
    )
    const { scope, get } = scopeWith({ archivedSessionIds: [], questionOwner })
    const signal = new AbortController().signal
    await expect(
      scope.requireOwnedQuestion('same', signal, { sessionId: 's2', rpcId: 'owned' }),
    ).rejects.toMatchObject({ code: 'STALE_INTERACTION' })
    expect(get).not.toHaveBeenCalled()
    await scope.requireOwnedQuestion('same', signal, { sessionId: 's1', rpcId: 'owned' })
    expect(questionOwner).toHaveBeenLastCalledWith('same', { sessionId: 's1', rpcId: 'owned' })
  })
  it.each(['permission', 'question'] as const)(
    'reports an unknown %s as stale without claiming workspace denial',
    async (kind) => {
      const { scope, get } = scopeWith({})
      const guard = kind === 'permission' ? scope.requireOwnedPermission : scope.requireOwnedQuestion
      await expect(guard('unknown', new AbortController().signal)).rejects.toMatchObject({
        code: 'STALE_INTERACTION',
      })
      expect(get).not.toHaveBeenCalled()
    },
  )

  it('still applies normal session scope checks when the interaction owner is known', async () => {
    const { scope } = scopeWith({ interactionOwner: 's1' })
    await expect(
      scope.requireOwnedPermission('permission', new AbortController().signal),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  })

  it('never hands a pending recovery load to an ordinary route', async () => {
    // The two `allowArchived` routes are the only callers that may reach an
    // archived session. If an ordinary route adopts the in-flight recovery
    // read, the archived-session refusal is decided by whichever route
    // happened to start the load, not by the route's own contract.
    const { scope, gate, release } = scopeWith({})
    const signal = new AbortController().signal

    const recovery = scope.requireCurrentWorkspaceSession('s1', signal, { allowArchived: true })
    const ordinary = scope.requireCurrentWorkspaceSession('s1', signal)
    release()
    await gate

    await expect(recovery).resolves.toMatchObject({ id: 's1' })
    await expect(ordinary).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      cause: { message: 'The requested session is archived.' },
    })
  })

  it('does not inherit an ordinary load refusal on a recovery route', async () => {
    const { scope, gate, release } = scopeWith({})
    const signal = new AbortController().signal

    const ordinary = scope.requireCurrentWorkspaceSession('s1', signal)
    const recovery = scope.requireCurrentWorkspaceSession('s1', signal, { allowArchived: true })
    release()
    await gate

    await expect(ordinary).rejects.toMatchObject({
      cause: { message: 'The requested session is archived.' },
    })
    await expect(recovery).resolves.toMatchObject({ id: 's1' })
  })
})

it('reuses proven control ownership across directory changes, but never across backends or workspace roots', async () => {
  const get = vi.fn((id: string) => Promise.resolve({ id, workspaceId: 'ws-1' } as SessionDetail))
  let backend = {
    sessions: { get },
    workspaces: { listArchivedSessionIds: () => Promise.resolve([]) },
    subagents: {},
  }
  let root = '/project'
  const list = vi.fn(() => Promise.resolve([workspace]))
  const scope = createSessionScope({
    backendService: { requireBackend: () => backend } as never,
    workspaceUseCases: { list } as never,
    temporaryWorkspaceManager: {} as never,
    currentWorkspaceFolders: () => [{ uri: { fsPath: root } }] as never,
    currentWorkspaceFolder: () => ({ uri: { fsPath: root } }) as never,
  })
  const signal = new AbortController().signal
  await scope.requireCurrentWorkspaceSession('s1', signal)
  scope.invalidateCurrentWorkspaceSessionDetails()
  list.mockRejectedValue(new Error('slow advisory read'))
  await expect(
    scope.requireCurrentWorkspaceSession('s1', signal, { controlOnly: true }),
  ).resolves.toMatchObject({ id: 's1' })
  expect(list).toHaveBeenCalledOnce()
  await expect(
    scope.requireCurrentWorkspaceSession('unknown', signal, { controlOnly: true }),
  ).rejects.toThrow()
  root = '/different-project'
  await expect(scope.requireCurrentWorkspaceSession('s1', signal, { controlOnly: true })).rejects.toThrow()
  root = '/project'
  list.mockResolvedValue([workspace])
  await scope.requireCurrentWorkspaceSession('s1', signal)
  backend = { ...backend }
  list.mockRejectedValue(new Error('new backend must verify ownership'))
  await expect(scope.requireCurrentWorkspaceSession('s1', signal, { controlOnly: true })).rejects.toThrow()
  expect(get).toHaveBeenCalledTimes(2)
})
