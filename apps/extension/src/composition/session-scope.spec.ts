import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DshBackend, SessionDetail, WorkspaceSummary, QuestionRequestIdentity } from '@dsh-vscode/domain'

import type * as SessionOwnership from '../view/session-ownership.js'
import type * as RegisterWorkspaceFolders from '../backend/register-workspace-folders.js'

vi.mock('vscode', () => ({
  workspace: { isTrusted: true },
}))

vi.mock('../view/session-ownership.js', async (load) => ({
  ...(await load<typeof SessionOwnership>()),
  ownsCurrentWorkspaceSession: vi.fn((): Promise<boolean> => Promise.resolve(true)),
}))

vi.mock(
  '../backend/register-workspace-folders.js',
  async (load): Promise<typeof RegisterWorkspaceFolders> => ({
    ...(await load<typeof RegisterWorkspaceFolders>()),
    registerWorkspaceFolders: vi.fn(
      (
        _paths: readonly string[],
        workspaces: readonly WorkspaceSummary[],
      ): Promise<readonly WorkspaceSummary[]> => Promise.resolve(workspaces),
    ),
  }),
)

import {
  createSessionScope,
  requireCatalogOwnedSession,
  type SessionOpenRetrySnapshot,
} from './session-scope.js'
import type { SessionOpenTimingRecord } from './session-open-timing.js'
import { registerWorkspaceFolders } from '../backend/register-workspace-folders.js'
import { ownsCurrentWorkspaceSession } from '../view/session-ownership.js'
import type { WorkspaceUseCases } from '@dsh-vscode/application'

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
  readonly createWorkspace?: WorkspaceUseCases['create']
  readonly folderPaths?: () => readonly string[]
  readonly get?: ReturnType<typeof vi.fn>
  readonly listSessions?: ReturnType<typeof vi.fn>
  readonly subagents?: Partial<DshBackend['subagents']>
  readonly open?: ReturnType<typeof vi.fn>
  readonly events?: DshBackend['events']
  readonly interactionOwner?: string
  readonly goalOwner?: (id: string, sessionId?: string) => string | undefined
  readonly questionOwner?: (id: string, identity?: QuestionRequestIdentity) => string | undefined
  readonly reportTiming?: (timing: SessionOpenTimingRecord) => void
}): {
  readonly scope: ReturnType<typeof createSessionScope>
  readonly get: ReturnType<typeof vi.fn>
  readonly legacyArchiveRead: ReturnType<typeof vi.fn>
  readonly listWorkspaces: ReturnType<typeof vi.fn>
  readonly replaceBackend: () => void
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
  let backend = {
    workspaces: {
      listArchivedSessionIds: legacyArchiveRead,
      listWithArchiveState: overrides.listWithArchiveState,
    },
    sessions: {
      get,
      open: overrides.open,
      list:
        overrides.listSessions ??
        vi.fn(() => Promise.resolve({ items: [{ id: 's1', workspaceId: 'ws-1' }] })),
    },
    goals: { sessionForGoal: overrides.goalOwner },
    interactions: {
      sessionForPermission: () => overrides.interactionOwner,
      sessionForQuestion: overrides.questionOwner ?? (() => overrides.interactionOwner),
    },
    ...(overrides.events === undefined ? {} : { events: overrides.events }),
    subagents: overrides.subagents ?? {},
  }
  const scope = createSessionScope({
    backendService: { requireBackend: () => backend } as never,
    workspaceUseCases: { list: listWorkspaces, create: overrides.createWorkspace } as never,
    temporaryWorkspaceManager: {} as never,
    currentWorkspaceFolders: () =>
      (overrides.folderPaths?.() ?? ['/project']).map((fsPath) => ({ uri: { fsPath } })) as never,
    currentWorkspaceFolder: () => ({ uri: { fsPath: '/project' } }) as never,
    ...(overrides.reportTiming === undefined ? {} : { reportTiming: overrides.reportTiming }),
  })
  return {
    scope,
    get,
    legacyArchiveRead,
    listWorkspaces,
    gate,
    release: () => resolveGate?.(),
    replaceBackend: () => {
      backend = { ...backend }
    },
  }
}

describe('navigation before the destination opens its own history', () => {
  it('uses a fresh registry proof without opening history and refuses a later archive', async () => {
    const items = [{ ...workspace, sessionIds: ['s1'] }]
    const listWithArchiveState = vi
      .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
      .mockResolvedValueOnce({ items, archivedSessionIds: new Set() })
      .mockResolvedValueOnce({ items, archivedSessionIds: new Set(['s1']) })
    const { scope, get, listWorkspaces, legacyArchiveRead } = scopeWith({ listWithArchiveState })
    const signal = new AbortController().signal
    await scope.requireSessionNavigation('s1', signal)
    await expect(scope.requireSessionNavigation('s1', signal)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(get).not.toHaveBeenCalled()
    expect(listWorkspaces).not.toHaveBeenCalled()
    expect(legacyArchiveRead).not.toHaveBeenCalled()
  })

  it('rejects a navigation proof invalidated while the registry was loading', async () => {
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({
        items: [{ ...workspace, sessionIds: ['s1'] }],
        archivedSessionIds: new Set<string>(),
      }),
    )
    const { scope } = scopeWith({ listWithArchiveState })
    const pending = scope.requireSessionNavigation('s1', new AbortController().signal)
    scope.invalidateCurrentWorkspaceSessionDetails()
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED', retryable: true })
  })

  it('falls back to the detail guard for membership outside the current root', async () => {
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({
        items: [{ ...workspace, path: '/elsewhere', sessionIds: ['s1'] }],
        archivedSessionIds: new Set<string>(),
      }),
    )
    const get = vi.fn().mockRejectedValue(new Error('cannot read session'))
    const { scope } = scopeWith({ listWithArchiveState, get, archivedSessionIds: [] })
    await expect(scope.requireSessionNavigation('s1', new AbortController().signal)).rejects.toThrow()
    expect(get).toHaveBeenCalledOnce()
  })

  it('stops a cancelled navigation even when the registry still replies', async () => {
    const controller = new AbortController()
    const listWithArchiveState = vi.fn(() => {
      controller.abort()
      return Promise.resolve({
        items: [{ ...workspace, sessionIds: ['s1'] }],
        archivedSessionIds: new Set<string>(),
      })
    })
    const { scope, get } = scopeWith({ listWithArchiveState })
    await expect(scope.requireSessionNavigation('s1', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(get).not.toHaveBeenCalled()
  })
})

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

  it.each(['invalidation', 'backend replacement'] as const)(
    'discards a directory snapshot after %s while the RPC was pending',
    async (change) => {
      let resolveSnapshot!: (snapshot: {
        readonly items: readonly WorkspaceSummary[]
        readonly archivedSessionIds: ReadonlySet<string>
      }) => void
      const listWithArchiveState = vi.fn(
        () =>
          new Promise<{ items: readonly WorkspaceSummary[]; archivedSessionIds: ReadonlySet<string> }>(
            (resolve) => {
              resolveSnapshot = resolve
            },
          ),
      )
      const { scope, replaceBackend } = scopeWith({ listWithArchiveState })
      vi.mocked(registerWorkspaceFolders).mockClear()
      const pending = scope.listCurrentWorkspaces(new AbortController().signal, 'directory')
      if (change === 'invalidation') scope.invalidateCurrentWorkspaceSessionDetails()
      else replaceBackend()
      resolveSnapshot({ items: [workspace], archivedSessionIds: new Set() })
      await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED', retryable: true })
      expect(registerWorkspaceFolders).not.toHaveBeenCalled()
      listWithArchiveState.mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set() })
      await expect(scope.listCurrentWorkspaces(new AbortController().signal, 'directory')).resolves.toEqual([
        workspace,
      ])
      expect(listWithArchiveState).toHaveBeenCalledTimes(2)
    },
  )

  it('returns a newly registered workspace when its own event invalidates the snapshot', async () => {
    const actual = await vi.importActual<typeof RegisterWorkspaceFolders>(
      '../backend/register-workspace-folders.js',
    )
    vi.mocked(registerWorkspaceFolders).mockImplementationOnce(actual.registerWorkspaceFolders)
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [], archivedSessionIds: new Set(['old']) }),
    )
    const createWorkspace = vi.fn(() => {
      scope.invalidateCurrentWorkspaceSessionDetails()
      return Promise.resolve(workspace)
    })
    const { scope, legacyArchiveRead } = scopeWith({ listWithArchiveState, createWorkspace })
    const signal = new AbortController().signal
    const rows = await scope.listCurrentWorkspaces(signal, 'directory')
    expect(rows).toEqual([workspace])
    expect(createWorkspace).toHaveBeenCalledTimes(1)
    expect(listWithArchiveState).toHaveBeenCalledTimes(1)
    await expect(scope.listCurrentArchivedSessionIds(rows, signal)).resolves.toEqual(['s1'])
    expect(legacyArchiveRead).toHaveBeenCalledTimes(1)
  })

  it('does not register further roots after the workspace changes during registration', async () => {
    const actual = await vi.importActual<typeof RegisterWorkspaceFolders>(
      '../backend/register-workspace-folders.js',
    )
    vi.mocked(registerWorkspaceFolders).mockImplementationOnce(actual.registerWorkspaceFolders)
    let paths = ['/project', '/other']
    const createWorkspace = vi.fn(() => {
      paths = ['/new']
      return Promise.resolve(workspace)
    })
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [], archivedSessionIds: new Set<string>() }),
    )
    const { scope } = scopeWith({ listWithArchiveState, createWorkspace, folderPaths: () => paths })
    await expect(
      scope.listCurrentWorkspaces(new AbortController().signal, 'directory'),
    ).rejects.toMatchObject({
      code: 'REQUEST_CANCELLED',
    })
    expect(createWorkspace).toHaveBeenCalledTimes(1)
  })

  it('shares only concurrent directory reads and retires archive hints after invalidation', async () => {
    const listWithArchiveState = vi
      .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
      .mockResolvedValue({ items: [workspace], archivedSessionIds: new Set(['older']) })
    const { scope, legacyArchiveRead } = scopeWith({ listWithArchiveState })
    const abandoned = new AbortController()
    const survivor = new AbortController()
    const first = scope.listCurrentWorkspaces(abandoned.signal, 'directory')
    const second = scope.listCurrentWorkspaces(survivor.signal, 'directory')
    abandoned.abort()
    await expect(first).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    const rows = await second
    expect(listWithArchiveState).toHaveBeenCalledTimes(1)
    expect(listWithArchiveState.mock.calls[0]?.[0]?.aborted).toBe(false)
    await expect(scope.listCurrentArchivedSessionIds(rows, survivor.signal)).resolves.toEqual(['older'])
    expect(legacyArchiveRead).not.toHaveBeenCalled()
    const fresh = await scope.listCurrentWorkspaces(survivor.signal, 'directory')
    expect(listWithArchiveState).toHaveBeenCalledTimes(2)
    scope.invalidateCurrentWorkspaceSessionDetails()
    await expect(scope.listCurrentArchivedSessionIds(fresh, survivor.signal)).resolves.toEqual(['s1'])
  })
  it('cancels directory RPCs after the last consumer leaves and allows a new read', async () => {
    const listWithArchiveState = vi
      .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
      .mockResolvedValue({ items: [workspace], archivedSessionIds: new Set() })
    const { scope } = scopeWith({ listWithArchiveState })
    const cancel = new AbortController()
    const abandoned = scope.listCurrentWorkspaces(cancel.signal, 'directory')
    cancel.abort()
    await expect(abandoned).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(listWithArchiveState.mock.calls[0]?.[0]?.aborted).toBe(true)
    await expect(scope.listCurrentWorkspaces(new AbortController().signal, 'directory')).resolves.toEqual([
      workspace,
    ])
    expect(listWithArchiveState).toHaveBeenCalledTimes(2)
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
      scope.requireCurrentWorkspaceSession('s1', signal, {
        refresh: 'open',
      }),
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

  it('keeps an in-flight open snapshot across added-session notifications without caching it', async () => {
    const listWithArchiveState = vi
      .fn()
      .mockResolvedValue({ items: [workspace], archivedSessionIds: new Set() })
    const { scope, listWorkspaces, legacyArchiveRead } = scopeWith({
      listWithArchiveState,
      archivedSessionIds: [],
    })
    const signal = new AbortController().signal
    const pending = scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'open' })
    scope.invalidateCurrentWorkspaceSessionDetails('session.added')
    scope.invalidateCurrentWorkspaceSessionDetails('session.added')
    await expect(pending).resolves.toMatchObject({ id: 's1' })
    expect(listWorkspaces).not.toHaveBeenCalled()
    expect(legacyArchiveRead).not.toHaveBeenCalled()
    listWithArchiveState.mockResolvedValue({ items: [workspace], archivedSessionIds: new Set(['s1']) })
    await expect(scope.requireCurrentWorkspaceSession('s1', signal)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(listWithArchiveState).toHaveBeenCalledTimes(2)
  })

  it('uses one fresh snapshot per advisory or recovery guard and still enforces archives', async () => {
    const listWithArchiveState = vi
      .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set() })
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set(['s1']) })
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set(['s1']) })
    const { scope, get, listWorkspaces, legacyArchiveRead } = scopeWith({ listWithArchiveState })
    const signal = new AbortController().signal

    await expect(scope.requireCurrentWorkspaceSession('s1', signal)).resolves.toMatchObject({ id: 's1' })
    await expect(
      scope.requireCurrentWorkspaceSession('s1', signal, { refresh: 'detail' }),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    await expect(
      scope.requireCurrentWorkspaceSession('s1', signal, { allowArchived: true }),
    ).resolves.toMatchObject({
      id: 's1',
    })
    expect(listWithArchiveState).toHaveBeenCalledTimes(3)
    expect(get).toHaveBeenCalledTimes(2)
    expect(listWorkspaces).not.toHaveBeenCalled()
    expect(legacyArchiveRead).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'uses the fresh fallback after a change during discovery, archived=%s',
    async (archived) => {
      let resolveSnapshot!: (value: {
        readonly items: readonly WorkspaceSummary[]
        readonly archivedSessionIds: ReadonlySet<string>
      }) => void
      const listWithArchiveState = vi.fn(
        () =>
          new Promise<{ items: readonly WorkspaceSummary[]; archivedSessionIds: ReadonlySet<string> }>(
            (resolve) => {
              resolveSnapshot = resolve
            },
          ),
      )
      const { scope, get, listWorkspaces, legacyArchiveRead } = scopeWith({
        listWithArchiveState,
        archivedSessionIds: archived ? ['s1'] : [],
      })
      const pending = scope.requireCurrentWorkspaceSession('s1', new AbortController().signal)
      scope.invalidateCurrentWorkspaceSessionDetails()
      resolveSnapshot({ items: [workspace], archivedSessionIds: new Set() })
      if (archived) {
        await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
        expect(get).not.toHaveBeenCalled()
      } else {
        await expect(pending).resolves.toMatchObject({ id: 's1' })
        expect(get).toHaveBeenCalledOnce()
      }
      expect(listWorkspaces).toHaveBeenCalledOnce()
      expect(legacyArchiveRead).toHaveBeenCalledOnce()
    },
  )

  it.each(['backend', 'roots'] as const)('rejects a session read after its %s changes', async (change) => {
    let release!: (detail: SessionDetail) => void
    let started!: () => void
    const reading = new Promise<void>((resolve) => {
      started = resolve
    })
    const get = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<SessionDetail>((resolve) => {
            release = resolve
            started()
          }),
      )
      .mockResolvedValue({ id: 's1', workspaceId: workspace.id })
    let root = '/project'
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [workspace], archivedSessionIds: new Set<string>() }),
    )
    const { scope, replaceBackend } = scopeWith({ listWithArchiveState, get, folderPaths: () => [root] })
    const pending = scope.requireCurrentWorkspaceSession('s1', new AbortController().signal)
    await reading
    if (change === 'backend') replaceBackend()
    else root = '/elsewhere'
    release({ id: 's1', workspaceId: workspace.id } as SessionDetail)
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
  })

  it.each(['unrelated workspace', 'archive', 'order'] as const)(
    'checks %s notifications during the history read',
    async (change) => {
      let release!: (detail: SessionDetail) => void
      let started!: () => void
      const reading = new Promise<void>((resolve) => {
        started = resolve
      })
      const get = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<SessionDetail>((resolve) => {
              release = resolve
              started()
            }),
        )
        .mockResolvedValue({ id: 's1', workspaceId: workspace.id })
      const listWithArchiveState = vi
        .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
        .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set() })
        .mockResolvedValue({
          items: [workspace],
          archivedSessionIds: new Set(change === 'archive' ? ['s1'] : []),
        })
      const { scope } = scopeWith({ listWithArchiveState, get })
      const pending = scope.requireCurrentWorkspaceSession('s1', new AbortController().signal)
      await reading
      if (change === 'order') scope.invalidateCurrentWorkspaceSessionDetails('workspace.order.changed')
      else scope.invalidateCurrentWorkspaceSessionDetails()
      release({ id: 's1', workspaceId: workspace.id } as SessionDetail)
      if (change === 'archive') await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
      else await expect(pending).resolves.toMatchObject({ id: 's1' })
      expect(listWithArchiveState).toHaveBeenCalledTimes(change === 'order' ? 1 : 2)
    },
  )

  it.each(['removed', 'moved', 'moved with old cwd'] as const)(
    'does not reuse old ownership when a session is %s during its history read',
    async (change) => {
      const actual = await vi.importActual<typeof SessionOwnership>('../view/session-ownership.js')
      vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
      let release!: (detail: SessionDetail) => void
      let started!: () => void
      const reading = new Promise<void>((resolve) => {
        started = resolve
      })
      const oldDetail = { id: 's1', workspaceId: workspace.id, cwd: '/project' } as SessionDetail
      const get = vi
        .fn()
        .mockImplementationOnce(() => {
          started()
          return new Promise<SessionDetail>((resolve) => {
            release = resolve
          })
        })
        .mockResolvedValue(oldDetail)
      const foreign = { ...workspace, id: 'ws-foreign', path: '/elsewhere', sessionIds: ['s1'] }
      const listSessions = vi.fn(() =>
        Promise.resolve({
          items:
            change === 'removed'
              ? []
              : [
                  {
                    id: 's1',
                    workspaceId: 'ws-foreign',
                    cwd: change === 'moved' ? '/elsewhere' : '/project',
                  },
                ],
        }),
      )
      const listWithArchiveState = vi
        .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
        .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set() })
        .mockResolvedValue({ items: [workspace, foreign], archivedSessionIds: new Set() })
      const { scope } = scopeWith({ get, listSessions, listWithArchiveState })
      const pending = scope.requireCurrentWorkspaceSession('s1', new AbortController().signal)
      await reading
      scope.invalidateCurrentWorkspaceSessionDetails()
      release(oldDetail)
      try {
        await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
      } finally {
        vi.mocked(ownsCurrentWorkspaceSession).mockReset()
      }
    },
  )

  it.each([true, false])(
    'revalidates a missing child through its parent catalog, present=%s',
    async (present) => {
      const actual = await vi.importActual<typeof SessionOwnership>('../view/session-ownership.js')
      vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
      let release!: (detail: SessionDetail) => void
      let started!: () => void
      const reading = new Promise<void>((resolve) => {
        started = resolve
      })
      const child = { id: 'child', workspaceId: '' } as SessionDetail
      const get = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<SessionDetail>((resolve) => {
              release = resolve
              started()
            }),
        )
        .mockResolvedValue(child)
      const list = vi.fn(() =>
        Promise.resolve({
          parentAvailable: true,
          entries: present ? [{ kind: 'child' as const, id: 'child', parentSessionId: 'parent' }] : [],
        }),
      )
      const listSessions = vi.fn(() =>
        Promise.resolve({ items: [{ id: 'parent', workspaceId: workspace.id }] }),
      )
      const listWithArchiveState = vi.fn(() =>
        Promise.resolve({ items: [workspace], archivedSessionIds: new Set<string>() }),
      )
      const { scope } = scopeWith({
        get,
        listSessions,
        listWithArchiveState,
        subagents: { parentOf: (id: string) => (id === 'child' ? 'parent' : undefined), list } as never,
      })
      const pending = scope.requireCurrentWorkspaceSession('child', new AbortController().signal)
      await reading
      scope.invalidateCurrentWorkspaceSessionDetails()
      release(child)
      try {
        if (present) await expect(pending).resolves.toMatchObject({ id: 'child' })
        else await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
        expect(list).toHaveBeenCalledWith('parent', expect.any(AbortSignal))
      } finally {
        vi.mocked(ownsCurrentWorkspaceSession).mockReset()
      }
    },
  )

  it('rejects a second authority change during the catalog refresh', async () => {
    let releaseHistory!: (detail: SessionDetail) => void
    let releaseList!: (page: { items: { id: string; workspaceId: string }[] }) => void
    let historyStarted!: () => void
    let listStarted!: () => void
    const historyReading = new Promise<void>((resolve) => {
      historyStarted = resolve
    })
    const listReading = new Promise<void>((resolve) => {
      listStarted = resolve
    })
    const get = vi.fn(
      () =>
        new Promise<SessionDetail>((resolve) => {
          releaseHistory = resolve
          historyStarted()
        }),
    )
    const listSessions = vi.fn(
      () =>
        new Promise<{ items: { id: string; workspaceId: string }[] }>((resolve) => {
          releaseList = resolve
          listStarted()
        }),
    )
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [workspace], archivedSessionIds: new Set<string>() }),
    )
    const { scope } = scopeWith({ get, listSessions, listWithArchiveState })
    const pending = scope.requireCurrentWorkspaceSession('s1', new AbortController().signal)
    await historyReading
    scope.invalidateCurrentWorkspaceSessionDetails()
    releaseHistory({ id: 's1', workspaceId: workspace.id } as SessionDetail)
    await listReading
    scope.invalidateCurrentWorkspaceSessionDetails()
    releaseList({ items: [{ id: 's1', workspaceId: workspace.id }] })
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(get).toHaveBeenCalledOnce()
  })

  it('opens the first registered workspace despite its own change notification', async () => {
    const actual = await vi.importActual<typeof RegisterWorkspaceFolders>(
      '../backend/register-workspace-folders.js',
    )
    vi.mocked(registerWorkspaceFolders).mockImplementationOnce(actual.registerWorkspaceFolders)
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [], archivedSessionIds: new Set<string>() }),
    )
    const createWorkspace = vi.fn(() => {
      scope.invalidateCurrentWorkspaceSessionDetails()
      return Promise.resolve(workspace)
    })
    const { scope, get, listWorkspaces, legacyArchiveRead } = scopeWith({
      listWithArchiveState,
      createWorkspace,
      archivedSessionIds: [],
    })
    await expect(
      scope.requireCurrentWorkspaceSession('s1', new AbortController().signal, { refresh: 'open' }),
    ).resolves.toMatchObject({ id: 's1' })
    expect(createWorkspace).toHaveBeenCalledOnce()
    expect(listWorkspaces).toHaveBeenCalledOnce()
    expect(legacyArchiveRead).toHaveBeenCalledOnce()
    expect(get).toHaveBeenCalledOnce()
  })

  it('does not trust an old detail after removal during workspace discovery', async () => {
    const actual = await vi.importActual<typeof SessionOwnership>('../view/session-ownership.js')
    vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
    let release!: (value: {
      items: readonly WorkspaceSummary[]
      archivedSessionIds: ReadonlySet<string>
    }) => void
    const listWithArchiveState = vi.fn(
      () =>
        new Promise<{ items: readonly WorkspaceSummary[]; archivedSessionIds: ReadonlySet<string> }>(
          (resolve) => {
            release = resolve
          },
        ),
    )
    const listSessions = vi.fn(() => Promise.resolve({ items: [] }))
    const get = vi.fn(() => Promise.resolve({ id: 's1', workspaceId: workspace.id, cwd: '/project' }))
    const { scope } = scopeWith({ listWithArchiveState, listSessions, get, archivedSessionIds: [] })
    const pending = scope.requireCurrentWorkspaceSession('s1', new AbortController().signal)
    scope.invalidateCurrentWorkspaceSessionDetails()
    release({ items: [workspace], archivedSessionIds: new Set() })
    try {
      await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
      expect(listSessions).toHaveBeenCalledOnce()
      expect(get).toHaveBeenCalledOnce()
    } finally {
      vi.mocked(ownsCurrentWorkspaceSession).mockReset()
    }
  })

  it('revokes cached cancellation authority after an archive or workspace change', async () => {
    const listWithArchiveState = vi
      .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set() })
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set(['s1']) })
    const { scope } = scopeWith({ listWithArchiveState })
    const signal = new AbortController().signal
    await scope.requireCurrentWorkspaceSession('s1', signal)
    scope.invalidateCurrentWorkspaceSessionDetails()
    await expect(
      scope.requireCurrentWorkspaceSession('s1', signal, { controlOnly: true }),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
  })

  it('revalidates linked workspace paths after reading history', async () => {
    const actual = await vi.importActual<typeof SessionOwnership>('../view/session-ownership.js')
    vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
    const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-session-scope-'))
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    const link = path.join(root, 'link')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    let release!: (detail: SessionDetail) => void
    let started!: () => void
    const reading = new Promise<void>((resolve) => {
      started = resolve
    })
    try {
      mkdirSync(first)
      mkdirSync(second)
      symlinkSync(first, link, linkType)
      const get = vi.fn(
        () =>
          new Promise<SessionDetail>((resolve) => {
            release = resolve
            started()
          }),
      )
      const linkedWorkspace = { ...workspace, path: first }
      const listWithArchiveState = vi.fn(() =>
        Promise.resolve({ items: [linkedWorkspace], archivedSessionIds: new Set<string>() }),
      )
      const { scope } = scopeWith({ listWithArchiveState, get, folderPaths: () => [link] })
      const pending = scope.requireCurrentWorkspaceSession('s1', new AbortController().signal)
      await reading
      rmSync(link, { recursive: true, force: true })
      symlinkSync(second, link, linkType)
      release({ id: 's1', workspaceId: linkedWorkspace.id } as SessionDetail)
      await expect(pending).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('matches every current root and excludes unrelated workspace IDs', async () => {
    const actual = await vi.importActual<typeof SessionOwnership>('../view/session-ownership.js')
    const other = { ...workspace, id: 'ws-2', path: '/other' }
    const foreign = { ...workspace, id: 'ws-3', path: '/foreign' }
    const listWithArchiveState = vi.fn(() =>
      Promise.resolve({ items: [workspace, other, foreign], archivedSessionIds: new Set<string>() }),
    )
    const get = vi
      .fn()
      .mockResolvedValueOnce({ id: 's1', workspaceId: other.id })
      .mockResolvedValueOnce({ id: 's2', workspaceId: foreign.id })
    const { scope } = scopeWith({ listWithArchiveState, get, folderPaths: () => ['/project', '/other'] })
    const signal = new AbortController().signal
    vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
    await expect(scope.requireCurrentWorkspaceSession('s1', signal)).resolves.toMatchObject({ id: 's1' })
    vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
    await expect(scope.requireCurrentWorkspaceSession('s2', signal)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
  })

  it('keeps sessions from every alias of a root, including membership by session ID', async () => {
    const actual = await vi.importActual<typeof SessionOwnership>('../view/session-ownership.js')
    const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-workspace-alias-'))
    const project = path.join(root, 'project')
    const alias = path.join(root, 'alias')
    try {
      mkdirSync(project)
      symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir')
      const primary = { ...workspace, path: project }
      const linked = { ...workspace, id: 'alias-id', path: alias, sessionIds: ['by-membership'] }
      const foreign = { ...workspace, id: 'foreign-id', path: path.join(root, 'foreign') }
      for (const items of [
        [primary, linked, foreign],
        [linked, foreign],
      ]) {
        const listWithArchiveState = vi.fn(() =>
          Promise.resolve({ items, archivedSessionIds: new Set<string>() }),
        )
        const get = vi.fn((id: string) =>
          Promise.resolve({ id, workspaceId: id === 'by-id' ? linked.id : foreign.id }),
        )
        const { scope } = scopeWith({ listWithArchiveState, get, folderPaths: () => [project] })
        const signal = new AbortController().signal
        for (const id of ['by-id', 'by-membership']) {
          vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
          await expect(scope.requireCurrentWorkspaceSession(id, signal)).resolves.toMatchObject({ id })
        }
        vi.mocked(ownsCurrentWorkspaceSession).mockImplementationOnce(actual.ownsCurrentWorkspaceSession)
        await expect(scope.requireCurrentWorkspaceSession('foreign', signal)).rejects.toMatchObject({
          code: 'PERMISSION_DENIED',
        })
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('shares only the workspace snapshot across overflow retries until scope invalidation', async () => {
    const open = vi.fn(() => Promise.resolve({ id: 's1' }))
    const listWithArchiveState = vi
      .fn<NonNullable<DshBackend['workspaces']['listWithArchiveState']>>()
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set() })
      .mockResolvedValueOnce({ items: [workspace], archivedSessionIds: new Set(['s1']) })
    const { scope } = scopeWith({ open, listWithArchiveState })
    const signal = new AbortController().signal
    const options = { refresh: 'open' as const, openRetry: {} }
    await scope.requireCurrentWorkspaceSession('s1', signal, options)
    await scope.requireCurrentWorkspaceSession('s1', signal, options)
    expect(open).toHaveBeenCalledTimes(2)
    expect(listWithArchiveState).toHaveBeenCalledTimes(1)
    scope.invalidateCurrentWorkspaceSessionDetails()
    await expect(scope.requireCurrentWorkspaceSession('s1', signal, options)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(open).toHaveBeenCalledTimes(2)
    expect(listWithArchiveState).toHaveBeenCalledTimes(2)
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
  it('requires an exact or unambiguous goal owner before reading the workspace session', async () => {
    const goalOwner = vi.fn((id: string, sessionId?: string) =>
      id === 'unique' || sessionId === 's1' ? 's1' : undefined,
    )
    const { scope, get } = scopeWith({ archivedSessionIds: [], goalOwner })
    const signal = new AbortController().signal
    await expect(scope.requireOwnedGoal('shared', signal)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    await expect(scope.requireOwnedGoal('unique', signal, 'fork')).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(get).not.toHaveBeenCalled()
    await expect(scope.requireOwnedGoal('shared', signal, 's1')).resolves.toBe('s1')
    expect(goalOwner).toHaveBeenLastCalledWith('shared', 's1')
    await expect(scope.requireOwnedGoal('unique', signal)).resolves.toBe('s1')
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

it('reuses proven control ownership across additions and ordering, but never across backends or workspace roots', async () => {
  const get = vi.fn((id: string) => Promise.resolve({ id, workspaceId: 'ws-1' } as SessionDetail))
  let backend = {
    sessions: { get },
    workspaces: { listArchivedSessionIds: () => Promise.resolve([]) },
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
  scope.invalidateCurrentWorkspaceSessionDetails('session.added')
  scope.invalidateCurrentWorkspaceSessionDetails('workspace.order.changed')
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
