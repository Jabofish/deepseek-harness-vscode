import type { WorkspaceFolder } from 'vscode'
import { describe, expect, it, vi, type Mock, type Mocked } from 'vitest'
import type { DshBackend, SessionSummary } from '@dsh-vscode/domain'
import { ControlDelivery } from '../view/control-delivery.js'
import { listScopedSessions } from './session-directory.js'
import { createSessionNavigation, type SessionNavigation } from './session-navigation.js'

const state = vi.hoisted(() => ({ trusted: true, execute: vi.fn().mockResolvedValue(undefined) }))
vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return state.trusted
    },
  },
  commands: { executeCommand: state.execute },
}))

interface Fixture {
  readonly navigation: SessionNavigation
  readonly deps: Mocked<Parameters<typeof createSessionNavigation>[0]>
  readonly request: Mock<Parameters<typeof createSessionNavigation>[2]>
  readonly open: Mock<Parameters<typeof createSessionNavigation>[3]>
  readonly ready: Mock<() => Promise<boolean>>
  readonly retitleEditorTab: Mock<(sessionId: string, title: string) => void>
  readonly editorTitles: Map<string, string>
  readonly signal: AbortSignal
}

function fixture(): Fixture {
  state.trusted = true
  state.execute.mockClear()
  const summary = (id: string, workspaceId: string): SessionSummary => ({
    id,
    workspaceId,
    title: 'Chat',
    blank: false,
    status: 'idle',
    createdAt: '2026-10-18',
    updatedAt: '2026-10-18',
    cwd: '/private/project',
  })
  type Deps = Parameters<typeof createSessionNavigation>[0]
  const deps = {
    backendService: {
      requireBackend: vi.fn<Deps['backendService']['requireBackend']>().mockReturnValue({} as DshBackend),
    },
    sessionUseCases: {
      list: vi.fn<Deps['sessionUseCases']['list']>().mockResolvedValue({
        items: [
          summary('s1', 'w1'),
          summary('archived', 'w1'),
          summary('foreign', 'w2'),
          { ...summary('child', 'w1'), origin: 'subagent' },
        ],
      }),
    },
    currentWorkspaceFolders: vi.fn<Deps['currentWorkspaceFolders']>().mockReturnValue([]),
    listCurrentWorkspaces: vi.fn<Deps['listCurrentWorkspaces']>().mockResolvedValue([
      {
        id: 'w1',
        name: 'Project',
        path: '/private/project',
        sessionCount: 2,
        createdAt: '',
        updatedAt: '',
      },
    ]),
    listCurrentArchivedSessionIds: vi
      .fn<Deps['listCurrentArchivedSessionIds']>()
      .mockResolvedValue(['archived']),
    requireCurrentWorkspaceSession: vi.fn<Deps['requireCurrentWorkspaceSession']>(),
    postEventTo: vi.fn<Deps['postEventTo']>().mockResolvedValue(true),
    postEvent: vi.fn<Deps['postEvent']>().mockResolvedValue(true),
  } satisfies Deps
  const request = vi.fn<Parameters<typeof createSessionNavigation>[2]>().mockResolvedValue(undefined)
  const open = vi.fn<Parameters<typeof createSessionNavigation>[3]>().mockResolvedValue(undefined)
  const ready = vi.fn().mockResolvedValue(true)
  const editorTitles = new Map<string, string>()
  const retitleEditorTab = vi.fn((sessionId: string, title: string): void => {
    editorTitles.set(sessionId, title)
  })
  const depsWithRetitle = { ...deps, retitleEditorTab } satisfies Deps
  const navigation = createSessionNavigation(depsWithRetitle, { waitUntilReady: ready }, request, open)
  return {
    deps,
    request,
    open,
    ready,
    retitleEditorTab,
    editorTitles,
    navigation,
    signal: new AbortController().signal,
  }
}

describe('shared Host session navigation', () => {
  it('does not refresh the directory when reopened tabs repeat scoped title and status facts', async () => {
    const { navigation, deps, retitleEditorTab, signal } = fixture()
    const first = (await deps.sessionUseCases.list({}, signal)).items[0]!
    const sessions = Array.from({ length: 12 }, (_, index) => ({
      ...first,
      id: `s${index}`,
      title: `Chat ${index}`,
    }))
    vi.mocked(deps.sessionUseCases.list).mockResolvedValue({ items: sessions })
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    vi.useFakeTimers()
    try {
      await navigation.read(signal)
      for (const session of sessions) {
        navigation.acceptEvent('session.subscribed', {
          sessionId: session.id,
          projection: { asOfSequence: 10, values: { title: session.title } },
        })
        navigation.acceptEvent('session.status', { sessionId: session.id, status: session.status })
      }
      expect(changes).toEqual([])
      expect(retitleEditorTab).toHaveBeenCalledTimes(12)
      navigation.acceptEvent('session.subscribed', {
        sessionId: 's0',
        projection: { asOfSequence: 11, values: { title: 'Renamed' } },
      })
      navigation.acceptEvent('session.status', { sessionId: 's1', status: 'running' })
      vi.advanceTimersByTime(1000)
      expect(changes).toEqual(['directory', 'directory'])
    } finally {
      subscription.dispose()
      vi.useRealTimers()
    }
  })

  it('does not seed directory facts from a read superseded by an invalidation', async () => {
    const { navigation, deps, signal } = fixture()
    const page = await deps.sessionUseCases.list({}, signal)
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    vi.mocked(deps.sessionUseCases.list).mockImplementationOnce(async () => {
      entered()
      await gate
      return page
    })
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    const pending = navigation.read(signal)
    await started
    navigation.invalidate()
    release()
    await pending
    navigation.acceptEvent('session.subscribed', {
      sessionId: 's1',
      projection: { asOfSequence: 10, values: { title: 'Chat' } },
    })
    expect(changes).toEqual(['directory', 'directory'])
    subscription.dispose()
  })

  it('refreshes when title and status return to an earlier value after a newer directory read', async () => {
    const { navigation, deps, signal } = fixture()
    const page = await deps.sessionUseCases.list({}, signal)
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    vi.useFakeTimers()
    try {
      await navigation.read(signal)
      navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Chat', sequence: 10 })
      navigation.acceptEvent('session.status', { sessionId: 's1', status: 'idle' })
      vi.mocked(deps.sessionUseCases.list).mockResolvedValue({
        items: page.items.map((session) =>
          session.id === 's1' ? { ...session, title: 'New title', status: 'running' } : session,
        ),
      })
      await navigation.read(signal)
      navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Chat', sequence: 11 })
      navigation.acceptEvent('session.status', { sessionId: 's1', status: 'idle' })
      vi.advanceTimersByTime(1000)
      expect(changes).toEqual(['directory', 'directory'])
    } finally {
      subscription.dispose()
      vi.useRealTimers()
    }
  })

  it('queues another read when a change returns to the old value during discovery', async () => {
    const { navigation, deps, signal } = fixture()
    const page = await deps.sessionUseCases.list({}, signal)
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    vi.useFakeTimers()
    try {
      await navigation.read(signal)
      navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Chat', sequence: 10 })
      navigation.acceptEvent('session.status', { sessionId: 's1', status: 'idle' })
      navigation.acceptEvent('session.title', { sessionId: 's1', title: 'New title', sequence: 11 })
      navigation.acceptEvent('session.status', { sessionId: 's1', status: 'running' })
      let release!: () => void
      let entered!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      vi.mocked(deps.sessionUseCases.list).mockImplementationOnce(async () => {
        entered()
        await gate
        return {
          items: page.items.map((session) =>
            session.id === 's1' ? { ...session, title: 'New title', status: 'running' } : session,
          ),
        }
      })
      const pending = navigation.read(signal)
      await started
      navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Chat', sequence: 12 })
      navigation.acceptEvent('session.status', { sessionId: 's1', status: 'idle' })
      release()
      await pending
      vi.advanceTimersByTime(1000)
      expect(changes).toEqual(['directory', 'directory', 'directory'])
    } finally {
      subscription.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['trust', 'backend'] as const)(
    'rejects a directory read when %s changes during discovery',
    async (change) => {
      const { navigation, deps, signal } = fixture()
      const page = await deps.sessionUseCases.list({}, signal)
      let release!: () => void
      let entered!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      vi.mocked(deps.sessionUseCases.list).mockImplementationOnce(async () => {
        entered()
        await gate
        return page
      })
      const pending = navigation.read(signal)
      await started
      if (change === 'trust') state.trusted = false
      else vi.mocked(deps.backendService.requireBackend).mockReturnValue({} as DshBackend)
      release()
      try {
        await expect(pending).rejects.toThrow()
      } finally {
        state.trusted = true
      }
    },
  )

  it.each(['title', 'status', 'unchanged'] as const)(
    'refreshes only when a directory read contradicts a concurrent event (%s)',
    async (field) => {
      const { navigation, deps, signal } = fixture()
      const page = await deps.sessionUseCases.list({}, signal)
      const changes: string[] = []
      const subscription = navigation.onDidChange((change) => changes.push(change))
      vi.useFakeTimers()
      try {
        await navigation.read(signal)
        vi.mocked(deps.sessionUseCases.list).mockImplementationOnce(() => {
          if (field === 'unchanged') {
            navigation.acceptEvent('session.subscribed', {
              sessionId: 's1',
              projection: { asOfSequence: 12, values: { title: 'Chat' } },
            })
            navigation.acceptEvent('session.status', { sessionId: 's1', status: 'idle' })
            return Promise.resolve(page)
          }
          if (field === 'title')
            navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Chat', sequence: 12 })
          else navigation.acceptEvent('session.status', { sessionId: 's1', status: 'idle' })
          return Promise.resolve({
            items: page.items.map((row) =>
              row.id === 's1' ? { ...row, title: 'Intermediate', status: 'running' as const } : row,
            ),
          })
        })
        await navigation.read(signal)
        vi.advanceTimersByTime(1000)
        expect(changes).toEqual(field === 'unchanged' ? [] : ['directory'])
      } finally {
        subscription.dispose()
        vi.useRealTimers()
      }
    },
  )

  it('cancels the native directory if roots change while workspaces are loading', async () => {
    const { navigation, deps, signal } = fixture()
    const pending = navigation.read(signal)
    deps.currentWorkspaceFolders.mockReturnValue([{ uri: { fsPath: '/elsewhere' } } as WorkspaceFolder])
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(deps.sessionUseCases.list).not.toHaveBeenCalled()
  })

  it('does not treat a directory from the initial backend as current after a switch', async () => {
    const { navigation, deps, signal } = fixture()
    await navigation.read(signal)
    expect(navigation.connected).toBe(true)
    vi.mocked(deps.backendService.requireBackend).mockReturnValue({} as DshBackend)
    expect(navigation.connected).toBe(false)
    navigation.acceptEvent('connection.snapshot', { kind: 'connected' })
    expect(navigation.connected).toBe(true)
    await expect(navigation.read(signal)).resolves.toBeDefined()
  })

  it('retires a selection across backend changes and announces a fresh selection of the same id', () => {
    const { navigation, deps } = fixture()
    navigation.acceptEvent('connection.snapshot', { kind: 'connected' })
    navigation.select('same', 'sidebar')
    navigation.acceptEvent('connection.snapshot', { kind: 'connected' })
    expect(navigation.activeSessionId).toBe('same')
    vi.mocked(deps.backendService.requireBackend).mockReturnValue({} as DshBackend)
    navigation.acceptEvent('connection.snapshot', { kind: 'connected' })
    expect(navigation.activeSessionId).toBeUndefined()
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    navigation.select('same', 'sidebar')
    expect(changes).toEqual(['selection'])
    navigation.acceptEvent('connection.lost')
    expect(navigation.activeSessionId).toBeUndefined()
    subscription.dispose()
  })

  it.each([
    ['workspace.changed', 'directory'],
    ['workspace.removed', 'directory'],
    ['archived.sessions.changed', 'directory'],
    ['session.removed', 'directory'],
    ['connection.lost', 'connection'],
  ])('invalidates the native directory on %s', async (event, expected) => {
    const { navigation, signal } = fixture()
    await navigation.read(signal)
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    navigation.acceptEvent(event, { sessionIds: ['s1'], sessionId: 's1' })
    expect(changes).toEqual([expected])
    subscription.dispose()
  })

  it('ignores replayed activity already included in the directory and coalesces newer activity', async () => {
    const { navigation, deps, signal } = fixture()
    const session = (await deps.sessionUseCases.list({}, signal)).items[0]!
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    vi.useFakeTimers()
    try {
      await navigation.read(signal)
      const time = Date.parse(session.updatedAt)
      navigation.acceptEvent('session.activity', { sessionId: session.id, updatedAt: time - 1 })
      navigation.acceptEvent('session.activity', { sessionId: session.id, updatedAt: time })
      vi.advanceTimersByTime(1000)
      expect(changes).toEqual([])
      navigation.acceptEvent('session.activity', { sessionId: session.id, updatedAt: time + 1 })
      navigation.acceptEvent('session.activity', { sessionId: session.id, updatedAt: time + 2 })
      vi.advanceTimersByTime(1000)
      expect(changes).toEqual(['directory'])
    } finally {
      subscription.dispose()
      vi.useRealTimers()
    }
  })

  it('reuses the scoped directory and projects only lightweight rows without paths, history or children', async () => {
    const { navigation, deps, signal } = fixture()
    expect(await navigation.read(signal)).toEqual({
      workspaces: [{ id: 'w1', name: 'Project' }],
      sessions: [{ id: 's1', workspaceId: 'w1', title: 'Chat', blank: false, status: 'idle' }],
    })
    expect(deps.sessionUseCases.list).toHaveBeenCalledWith({ archived: false }, signal)
    state.trusted = false
    await expect(navigation.read(signal)).rejects.toThrow('Trust')
  })

  it('opens the sidebar only after ownership, focus and readiness, and keeps editor opening on its existing route', async () => {
    const { navigation, deps, open, ready, signal } = fixture()
    await navigation.openInSidebar('s1', signal)
    expect(deps.requireCurrentWorkspaceSession).toHaveBeenCalledWith('s1', expect.any(AbortSignal))
    expect(deps.postEventTo).toHaveBeenCalledWith(
      'sidebar',
      'ui.surface.openInSidebar',
      { sessionId: 's1' },
      expect.any(Function),
    )
    await navigation.openInEditor('s1', signal, 'Chat')
    expect(open).toHaveBeenCalledWith('s1', undefined, signal, 'Chat')
    ready.mockResolvedValue(false)
    await expect(navigation.openInSidebar('s1', signal)).rejects.toThrow('not ready')
    expect(deps.postEventTo).toHaveBeenCalledOnce()
    deps.requireCurrentWorkspaceSession.mockRejectedValue(new Error('foreign session'))
    await expect(navigation.openInSidebar('foreign', signal)).rejects.toThrow('foreign')
    expect(deps.postEventTo).toHaveBeenCalledOnce()
  })

  it('retires pending sidebar navigation on a VS Code folder change but keeps ordinary updates live', async () => {
    const { navigation, deps, ready, signal } = fixture()
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    ready.mockImplementationOnce(() => {
      navigation.acceptEvent('workspace.changed', { workspaceId: 'w1' })
      return Promise.resolve(true)
    })
    await navigation.openInSidebar('current', signal)
    ready.mockImplementationOnce(() => {
      navigation.invalidate('workspace')
      return Promise.resolve(true)
    })
    await expect(navigation.openInSidebar('obsolete', signal)).rejects.toMatchObject({
      code: 'REQUEST_CANCELLED',
    })
    expect(changes).toEqual(['directory', 'workspace'])
    expect(deps.postEventTo).toHaveBeenCalledOnce()
    expect(signal.aborted).toBe(false)
    subscription.dispose()
  })

  it('does not replay a failed sidebar open when control delivery recovers', async () => {
    const { navigation, deps, signal } = fixture()
    vi.useFakeTimers()
    let sequence = 0
    const delivered: unknown[] = []
    let available = false
    const delivery = new ControlDelivery(
      (id, message) => {
        if (available) {
          delivered.push(message.payload)
          delivery.acknowledge(id, message.sequence)
        }
        return Promise.resolve(available)
      },
      () => ++sequence,
      () => true,
    )
    deps.postEventTo.mockImplementation((id, name, payload, isCurrent) =>
      delivery.enqueue(id, { type: 'event', name, sequence: 0, payload }, undefined, isCurrent),
    )
    try {
      await expect(navigation.openInSidebar('failed', signal)).rejects.toThrow('could not be opened')
      available = true
      await vi.advanceTimersByTimeAsync(100)
      expect(delivered).toEqual([])
      await navigation.openInSidebar('current', signal)
      expect(delivered).toEqual([{ sessionId: 'current' }])
    } finally {
      delivery.dispose()
      vi.useRealTimers()
    }
  })

  it('reads the full title from the scoped directory, and checks ownership for uncatalogued sessions', async () => {
    const { navigation, deps, signal } = fixture()
    const title = 'Project plan with a long title '.repeat(8).trim()
    const current = await deps.sessionUseCases.list({}, signal)
    vi.mocked(deps.sessionUseCases.list).mockResolvedValue({
      items: current.items.map((item) => (item.id === 's1' ? { ...item, title } : item)),
    })
    await expect(navigation.readTitle('s1', signal)).resolves.toBe(title)
    expect(deps.requireCurrentWorkspaceSession).not.toHaveBeenCalled()

    const summary = current.items.find((item) => item.id === 's1')!
    deps.requireCurrentWorkspaceSession.mockResolvedValueOnce({
      ...summary,
      id: 'uncatalogued',
      title: 'Uncatalogued session',
      configuration: {
        preset: '',
        permissionPreset: '',
        toolMode: 'native',
        planMode: false,
        model: { providerId: '', modelId: '' },
      },
    })
    const detail = await navigation.readTitle('uncatalogued', signal)
    expect(detail).toBe('Uncatalogued session')
    expect(deps.requireCurrentWorkspaceSession).toHaveBeenCalledWith('uncatalogued', signal, {
      refresh: 'detail',
    })
    deps.requireCurrentWorkspaceSession.mockRejectedValueOnce(new Error('foreign session'))
    await expect(navigation.readTitle('foreign', signal)).rejects.toThrow('foreign session')
    expect(deps.requireCurrentWorkspaceSession).toHaveBeenCalledWith('foreign', signal, { refresh: 'detail' })
  })

  it('uses a durable title event newer than the detail projection for uncatalogued sessions', async () => {
    const { navigation, deps, signal } = fixture()
    const title = 'Renamed ' + 'full title '.repeat(20).trim()
    deps.requireCurrentWorkspaceSession.mockResolvedValue({
      id: 'uncatalogued',
      workspaceId: 'w1',
      title: 'Old title',
      blank: false,
      status: 'idle',
      createdAt: '2026-11-19T00:00:00.000Z',
      updatedAt: '2026-11-19T00:00:00.000Z',
      configuration: {
        preset: '',
        permissionPreset: '',
        toolMode: 'native',
        planMode: false,
        model: { providerId: '', modelId: '' },
      },
      projection: { asOfSequence: 6, values: { title: 'Old title' } },
      history: [
        {
          sequence: 7,
          time: '2026-11-19T00:00:00.000Z',
          event: { type: 'session.title', sessionId: 'uncatalogued', title },
        },
      ],
    })
    await expect(navigation.readTitle('uncatalogued', signal)).resolves.toBe(title)
  })

  it.each([
    ['session.projection', { sessionId: 's1', key: 'title', value: 'Projected title' }],
    [
      'session.projection.baseline',
      { projections: { s1: { asOfSequence: 12, values: { title: 'Projected title' } } } },
    ],
    [
      'session.subscribed',
      { sessionId: 's1', projection: { asOfSequence: 12, values: { title: 'Projected title' } } },
    ],
  ])('retitles from the authoritative title in %s', (name, payload) => {
    const { navigation, editorTitles } = fixture()
    navigation.acceptEvent(name, payload)
    expect(editorTitles.get('s1')).toBe('Projected title')
  })

  it('applies latest-wins by sequence so a replayed fallback title cannot flip the tab', () => {
    const { navigation, editorTitles } = fixture()
    navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Fallback title', sequence: 5 })
    expect(editorTitles.get('s1')).toBe('Fallback title')
    navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Provider title', sequence: 6 })
    expect(editorTitles.get('s1')).toBe('Provider title')
    navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Fallback title', sequence: 5 })
    expect(editorTitles.get('s1')).toBe('Provider title')
    navigation.acceptEvent('session.title', { sessionId: 's1', title: 'Provider title', sequence: 6 })
    expect(editorTitles.get('s1')).toBe('Provider title')
  })

  it('discards archive state returned after the native command was cancelled', async () => {
    const { navigation, deps } = fixture()
    const controller = new AbortController()
    deps.listCurrentArchivedSessionIds.mockImplementationOnce(() => {
      controller.abort()
      return Promise.resolve(['s1'])
    })
    await expect(navigation.archive('s1', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(deps.postEvent).not.toHaveBeenCalled()
  })

  it('uses validated existing mutation routes and refreshes archives without clearing editor context', async () => {
    const { navigation, request, deps, signal } = fixture()
    await navigation.rename('s1', 'Renamed', signal)
    await navigation.archive('s1', signal)
    expect(
      request.mock.calls.map(([request]) => [
        request.type,
        'payload' in request ? request.payload : undefined,
      ]),
    ).toEqual([
      ['session.rename', { sessionId: 's1', title: 'Renamed' }],
      ['session.archive', { sessionId: 's1', archived: true }],
    ])
    expect(deps.postEvent).toHaveBeenCalledExactlyOnceWith('archived.sessions.changed', {
      sessionIds: ['archived'],
    })
    request.mockRejectedValueOnce(new Error('denied'))
    await expect(navigation.archive('s1', signal)).rejects.toThrow('denied')
    expect(deps.postEvent).toHaveBeenCalledOnce()
    deps.listCurrentArchivedSessionIds.mockRejectedValueOnce(new Error('lost'))
    await expect(navigation.archive('s1', signal)).rejects.toThrow('was archived')
  })

  it('checks each catalog edge once per page and forgets ownership on the next read', async () => {
    const { deps, signal } = fixture()
    const root = (await deps.sessionUseCases.list({}, signal)).items[0]!
    const chain = Array.from({ length: 256 }, (_, i): SessionSummary => ({
      ...root,
      id: String(i),
      origin: 'subagent',
      workspaceId: '',
      cwd: '/other',
      parentSessionId: i === 0 ? root.id : String(i - 1),
    }))
    const parents = new Map(chain.map((row) => [row.id, row.parentSessionId]))
    const parentOf = vi.fn((id: string) => parents.get(id))
    vi.mocked(deps.backendService.requireBackend).mockReturnValue({
      subagents: { parentOf },
    } as unknown as DshBackend)
    const items = [...chain.reverse(), root]
    vi.mocked(deps.sessionUseCases.list).mockResolvedValue({ items })
    expect((await listScopedSessions(deps, {}, signal)).items).toEqual(items)
    expect(parentOf).toHaveBeenCalledTimes(chain.length)
    parents.delete('0')
    parentOf.mockClear()
    expect((await listScopedSessions(deps, {}, signal)).items).toEqual([root])
    expect(parentOf).toHaveBeenCalledTimes(chain.length)
  })

  it('requires catalog evidence for every inherited workspace link in the session directory', async () => {
    const { deps, signal } = fixture()
    const root = (await deps.sessionUseCases.list({}, signal)).items[0]!
    const child = (id: string, parentSessionId: string): SessionSummary => ({
      ...root,
      id,
      workspaceId: 'w2',
      cwd: '/other',
      origin: 'subagent',
      parentSessionId,
    })
    const parents = new Map([
      ['nested', 'foreign'],
      ['mismatch', 'another-root'],
    ])
    vi.mocked(deps.backendService.requireBackend).mockReturnValue({
      subagents: { parentOf: (id: string) => parents.get(id) },
    } as DshBackend)
    vi.mocked(deps.sessionUseCases.list).mockResolvedValue({
      items: [root, child('foreign', root.id), child('nested', 'foreign'), child('mismatch', root.id)],
    })
    expect((await listScopedSessions(deps, {}, signal)).items).toEqual([root])
  })

  it('batches scoped activity and cancels trailing notifications on reset or disposal', async () => {
    vi.useFakeTimers()
    const { navigation, signal } = fixture()
    const changed = vi.fn()
    const sub = navigation.onDidChange(changed)
    try {
      await navigation.read(signal)
      navigation.acceptEvent('session.status', { sessionId: 'foreign', status: 'running' })
      vi.advanceTimersByTime(1000)
      expect(changed).not.toHaveBeenCalled()
      const sessionId = 's1'
      navigation.acceptEvent('session.status', { sessionId, status: 'running' })
      vi.advanceTimersByTime(900)
      navigation.acceptEvent('session.jobs.activity', { sessionId, running: true })
      navigation.acceptEvent('permission.requested', { request: { sessionId, id: 'p' } })
      navigation.acceptEvent('permission.resolved', { sessionId, requestId: 'p' })
      navigation.acceptEvent('question.requested', { question: { sessionId, id: 'q' } })
      navigation.acceptEvent('question.resolved', { sessionId, questionId: 'q' })
      navigation.acceptEvent('session.activity', { sessionId })
      expect(changed).not.toHaveBeenCalled()
      vi.advanceTimersByTime(100)
      expect(changed.mock.calls).toEqual([['directory']])
      navigation.acceptEvent('session.status', { sessionId, status: 'idle' })
      navigation.invalidate()
      vi.advanceTimersByTime(1000)
      expect(changed).toHaveBeenCalledTimes(2)
      navigation.acceptEvent('session.jobs.activity', { sessionId, running: false })
      navigation.acceptEvent('connection.lost')
      vi.advanceTimersByTime(1000)
      expect(changed).toHaveBeenCalledTimes(3)
      navigation.acceptEvent('session.activity', {})
      sub.dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      sub.dispose()
      vi.useRealTimers()
    }
  })

  it('rolls up descendant subagent activity across worktrees, running jobs, and pending interactions', async () => {
    const { deps, request, open, ready, retitleEditorTab, signal } = fixture()
    const runningJobs = new Set<string>(['sub-worktree'])
    vi.mocked(deps.backendService.requireBackend).mockReturnValue({
      subagents: { parentOf: (id: string) => (id === 'sub-worktree' ? 's1' : undefined) },
    } as DshBackend)
    const navigation = createSessionNavigation(
      {
        ...deps,
        retitleEditorTab,
        sessionWatch: { hasRunningJobs: (sessionId) => runningJobs.has(sessionId) },
      },
      { waitUntilReady: ready },
      request,
      open,
    )
    const changes: string[] = []
    const subscription = navigation.onDidChange((change) => changes.push(change))
    const base = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
      id,
      workspaceId: 'w1',
      title: id,
      blank: false,
      status: 'idle',
      createdAt: '2026-10-18',
      updatedAt: '2026-10-18',
      cwd: '/private/project',
      ...overrides,
    })
    vi.mocked(deps.sessionUseCases.list).mockResolvedValue({
      items: [
        base('s1', { status: 'idle' }),
        base('sub-worktree', {
          workspaceId: '',
          cwd: '/private/project/.worktrees/task-1',
          origin: 'subagent',
          parentSessionId: 's1',
          status: 'running',
        }),
        base('foreign-root', { workspaceId: 'w2', cwd: '/other', status: 'running' }),
        base('foreign-sub', {
          workspaceId: '',
          cwd: '/other/sub',
          origin: 'subagent',
          parentSessionId: 'foreign-root',
          status: 'running',
        }),
      ],
    })

    expect(await navigation.read(signal)).toEqual({
      workspaces: [{ id: 'w1', name: 'Project' }],
      sessions: [{ id: 's1', workspaceId: 'w1', title: 's1', blank: false, status: 'running' }],
    })

    // The directory already contains the status, and repeated job notifications
    // produce only the one refresh needed for the new job state.
    navigation.acceptEvent('session.status', { sessionId: 'sub-worktree', status: 'running' })
    navigation.acceptEvent('session.status', { sessionId: 'sub-worktree', status: 'running' })
    navigation.acceptEvent('session.jobs.activity', { sessionId: 'sub-worktree', running: true })
    navigation.acceptEvent('session.jobs.activity', { sessionId: 'sub-worktree', running: true })
    expect(changes).toEqual([])

    // Pending approval on a descendant subagent surfaces waiting state on the root row.
    navigation.acceptEvent('permission.requested', {
      request: { id: 'perm-1', sessionId: 'sub-worktree' },
    })
    expect(await navigation.read(signal)).toEqual({
      workspaces: [{ id: 'w1', name: 'Project' }],
      sessions: [
        {
          id: 's1',
          workspaceId: 'w1',
          title: 's1',
          blank: false,
          status: 'running',
          waiting: 'approval',
        },
      ],
    })
    navigation.acceptEvent('permission.resolved', { sessionId: 'sub-worktree', requestId: 'perm-1' })
    expect((await navigation.read(signal)).sessions[0]?.waiting).toBeUndefined()
    subscription.dispose()
  })
})
