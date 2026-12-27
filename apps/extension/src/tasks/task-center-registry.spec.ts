import { describe, expect, it, vi } from 'vitest'
import { TaskUseCases } from '@dsh-vscode/application'
import type {
  AsyncEventSource,
  BackendEvent,
  DshBackend,
  SessionSummary,
  TaskSummary,
} from '@dsh-vscode/domain'

import { TaskCenterRegistry } from './task-center-registry.js'
import { handleTaskFeatureRequest } from './task-feature-handler.js'

interface TestEventSource extends AsyncEventSource<BackendEvent> {
  emit(event: BackendEvent): void
}

interface TestBackend extends DshBackend {
  readonly events: TestEventSource
}

function backend(
  overrides: {
    readonly observedSummary?: (id: string) => SessionSummary | undefined
    readonly session?: SessionSummary
    readonly cancel?: ReturnType<typeof vi.fn>
    readonly interrupt?: ReturnType<typeof vi.fn>
    readonly subagentMode?: 'one-shot' | 'continuable'
    readonly sessions?: readonly SessionSummary[]
  } = {},
): TestBackend {
  const session =
    overrides.session ??
    ({
      id: 'session-1',
      workspaceId: 'dsh-workspace-1',
      title: 'Main session',
      blank: false,
      status: 'running',
      createdAt: '2026-08-29T00:00:00.000Z',
      updatedAt: '2026-08-29T00:01:00.000Z',
    } satisfies SessionSummary)
  const listeners = new Set<(event: BackendEvent) => void>()
  const events: TestEventSource = {
    subscribe(listener: (event: BackendEvent) => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close: () => Promise.resolve(),
    emit(event: BackendEvent): void {
      for (const listener of listeners) listener(event)
    },
  }
  const cancel = overrides.cancel ?? vi.fn().mockResolvedValue(undefined)
  const interrupt = overrides.interrupt ?? vi.fn().mockResolvedValue(undefined)
  const sessionItems = overrides.sessions ?? [session]
  const sessionById = new Map(sessionItems.map((item) => [item.id, item]))
  const getSession = vi.fn().mockImplementation((sessionId: string) => {
    const found = sessionById.get(sessionId)
    return Promise.resolve(found ?? session)
  })
  return {
    connection: {
      endpoint: { host: '127.0.0.1', port: 3080, baseUrl: 'http://127.0.0.1:3080' },
      ownership: 'external',
      capabilities: { protocolVersion: 'rc.6', dshVersion: '0.1.0-rc.6', features: new Set<string>() },
      backendInstanceId: 'backend-1',
      connectionGeneration: 1,
    },
    sessions: {
      list: vi.fn().mockResolvedValue({ items: sessionItems }),
      get: getSession,
      observedSummary: overrides.observedSummary,
      cancel,
    },
    jobs: {
      list: vi
        .fn()
        .mockResolvedValue([
          { id: 'job-1', kind: 'shell', label: 'npm test', status: 'running', startedAt: 1 },
        ]),
    },
    goals: { list: vi.fn().mockResolvedValue([{ id: 'goal-1', title: 'Ship it', status: 'in-progress' }]) },
    subagents: {
      list: vi.fn().mockResolvedValue({
        parentAvailable: true,
        entries: [
          {
            kind: 'child',
            id: 'child-1',
            label: 'Review child',
            activity: 'running',
            parentSessionId: 'session-1',
            mode: overrides.subagentMode ?? 'continuable',
            hasChildren: false,
          },
        ],
      }),
      interrupt,
    },
    interactions: {
      respondToPermission: vi.fn().mockResolvedValue(undefined),
      respondToQuestion: vi.fn().mockResolvedValue(undefined),
    },
    workspaces: {
      listArchivedSessionIds: vi.fn().mockResolvedValue([]),
    },
    events,
  } as unknown as TestBackend
}

describe('TaskCenterRegistry', () => {
  it('keeps task lists, actions and invalidations scoped to their live surface', async () => {
    const [first] = (await backend().sessions.list()).items
    const second = { ...first!, id: 'session-2' }
    const cancel = vi.fn().mockResolvedValue(undefined)
    const current = backend({ sessions: [first!, second], cancel })
    const registry = new TaskCenterRegistry({ resolveSessionWorkspaceFolderId: () => 'folder-1' })
    registry.attach(current, () => 'folder-1')
    try {
      const sidebar = registry.forSurface('sidebar')
      const editor = registry.forSurface('editor')
      sidebar.setTaskSessionId(first!.id)
      editor.setTaskSessionId(second.id)
      const [a, b] = await Promise.all([sidebar.repository.list(), editor.repository.list()])
      const own = a.find((row) => row.kind === 'session')!
      const other = b.find((row) => row.kind === 'session')!
      expect(own.sessionId).toBe(first!.id)
      expect(other.sessionId).toBe(second.id)
      expect(await sidebar.repository.get(own.taskId)).toBe(own)
      expect(await editor.repository.get(other.taskId)).toBe(other)
      expect(registry.surfacesForSession(first!.id)).toEqual(['sidebar'])
      await expect(sidebar.repository.get(other.taskId)).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      await expect(sidebar.repository.stop(other.taskId, other.taskRevision)).rejects.toMatchObject({
        code: 'TASK_NOT_OWNED',
      })
      expect(cancel).not.toHaveBeenCalled()

      editor.setTaskListScope('workspace')
      const rows = await editor.repository.list({ scope: 'workspace' })
      const shared = rows.find((row) => row.taskId === own.taskId)!
      expect(registry.surfacesForSession(first!.id)).toEqual(['sidebar', 'editor'])
      await expect(editor.repository.stop(own.taskId, own.taskRevision)).rejects.toMatchObject({
        code: 'TASK_STATE_STALE',
      })
      expect(cancel).not.toHaveBeenCalled()
      await sidebar.repository.stop(own.taskId, own.taskRevision)
      await expect(editor.repository.stop(shared.taskId, shared.taskRevision)).rejects.toMatchObject({
        code: 'TASK_STATE_STALE',
      })
      expect(cancel).toHaveBeenCalledOnce()
      registry.releaseSurface('editor')
      expect(registry.surfacesForSession(first!.id)).toEqual(['sidebar'])
      await expect(editor.repository.get(other.taskId)).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      await expect(registry.forSurface('editor').repository.get(other.taskId)).rejects.toMatchObject({
        code: 'TASK_NOT_OWNED',
      })
      expect((await sidebar.repository.get(own.taskId)).status).toBe('cancelled')
    } finally {
      registry.dispose()
    }
  })

  it('does not retire a replacement run in a sibling tab when a stop arrives late', async () => {
    let release!: () => void
    const cancel = vi.fn(
      () =>
        new Promise<void>((done) => {
          release = done
        }),
    )
    const current = backend({ cancel })
    const registry = new TaskCenterRegistry()
    registry.attach(current, () => 'folder-1')
    const sidebar = registry.forSurface('sidebar')
    const editor = registry.forSurface('editor')
    const sessionId = 'session-1'
    sidebar.setTaskSessionId(sessionId)
    editor.setTaskSessionId(sessionId)
    try {
      const [a, b] = await Promise.all([sidebar.repository.list(), editor.repository.list()])
      const own = a.find((row) => row.kind === 'session')!
      const sibling = b.find((row) => row.kind === 'session')!
      const pending = sidebar.repository.stop(own.taskId, own.taskRevision)
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
      await expect(editor.repository.stop(sibling.taskId, sibling.taskRevision)).rejects.toMatchObject({
        code: 'TASK_STATE_STALE',
      })
      current.events.emit({ type: 'turn.started', sessionId, turn: 2 })
      const replacement = (await editor.repository.list()).find((row) => row.kind === 'session')!
      release()
      await pending
      expect(replacement.taskRevision).not.toBe(sibling.taskRevision)
      expect(await editor.repository.get(sibling.taskId)).toBe(replacement)
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      release?.()
      registry.dispose()
    }
  })

  it('discards a list that settles after its tab is reloaded with the same id', async () => {
    const current = backend()
    const registry = new TaskCenterRegistry()
    registry.attach(current, () => 'folder-1')
    const old = registry.forSurface('editor')
    old.setTaskSessionId('session-1')
    const list = old.repository.list()
    registry.releaseSurface('editor')
    const fresh = registry.forSurface('editor')
    fresh.setTaskSessionId('session-1')
    try {
      await expect(list).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      await expect(fresh.repository.get('session:session-1')).rejects.toMatchObject({
        code: 'TASK_NOT_OWNED',
      })
      const row = (await fresh.repository.list()).find((t) => t.kind === 'session')!
      expect(await fresh.repository.get(row.taskId)).toBe(row)
      await expect(old.repository.get(row.taskId)).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
    } finally {
      registry.dispose()
    }
  })

  it('revokes the old list and stop when its surface changes transcripts mid-check', async () => {
    const [first] = (await backend().sessions.list()).items
    const cancel = vi.fn().mockResolvedValue(undefined)
    const current = backend({ sessions: [first!, { ...first!, id: 'second' }], cancel })
    const registry = new TaskCenterRegistry({ resolveSessionWorkspaceFolderId: () => 'folder-1' })
    registry.attach(current, () => 'folder-1')
    let selection = first!.id
    const surface = (): ReturnType<TaskCenterRegistry['forSurface']> =>
      registry.forSurface('sidebar', () => selection)
    try {
      const original = surface()
      original.setTaskSessionId(selection)
      const row = (await original.repository.list({ sessionId: selection })).find(
        (task) => task.kind === 'session',
      )!
      expect(await original.repository.get(row.taskId)).toBe(row)
      const stop = original.repository.stop(row.taskId, row.taskRevision)
      selection = 'second'
      await expect(stop).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      expect(cancel).not.toHaveBeenCalled()
      expect(registry.surfacesForSession(first!.id)).toEqual([])
      await expect(original.repository.get(row.taskId)).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      await expect(surface().repository.list({ sessionId: first!.id })).rejects.toMatchObject({
        code: 'TASK_NOT_OWNED',
      })
      const workspace = surface()
      workspace.setTaskListScope('workspace')
      const listed = (await workspace.repository.list({ scope: 'workspace' })).find(
        (task) => task.taskId === row.taskId,
      )!
      await workspace.repository.stop(listed.taskId, listed.taskRevision)
      expect(cancel).toHaveBeenCalledOnce()
      expect(cancel).toHaveBeenCalledWith(first!.id, undefined)
    } finally {
      registry.dispose()
    }
  })

  it('does not reclaim task focus when a cancelled session lookup completes', async () => {
    const current = backend()
    const controller = new AbortController()
    const focus = vi.fn()
    const scope = vi.fn()
    const reading = handleTaskFeatureRequest(
      { type: 'tasks.list', requestId: 'old', payload: { sessionId: 'session-1' } },
      controller.signal,
      {
        taskUseCases: new TaskUseCases(new TaskCenterRegistry()),
        assertCurrent: () => undefined,
        requireCurrentWorkspaceSession: (id) => current.sessions.get(id),
        featureWorkspaceFolderId: () => 'folder',
        isOpenWorkspaceFolderId: () => true,
        hasWorkspaceFolders: () => true,
        getTaskSessionId: () => 'session-2',
        setTaskSessionId: focus,
        setTaskListScope: scope,
      },
    )
    controller.abort()
    await expect(reading).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(focus).not.toHaveBeenCalled()
    expect(scope).not.toHaveBeenCalled()
  })

  it('uses live task metadata without reopening history, and falls back on eviction', async () => {
    const registry = new TaskCenterRegistry()
    const observed = vi.fn<(id: string) => SessionSummary | undefined>()
    const current = backend({ observedSummary: observed })
    const read = vi.spyOn(current.sessions, 'get')
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')
    const [summary] = (await current.sessions.list()).items
    observed.mockReturnValue({ ...summary!, title: 'Live title' })
    expect(await registry.list()).toContainEqual(
      expect.objectContaining({ kind: 'session', title: 'Live title' }),
    )
    expect(read).not.toHaveBeenCalled()
    observed.mockReturnValue(undefined)
    await registry.list()
    expect(read).toHaveBeenCalledOnce()
  })

  it('uses status changes received while the task lists are loading', async () => {
    const registry = new TaskCenterRegistry()
    const observed = vi.fn<(id: string) => SessionSummary | undefined>()
    const current = backend({ observedSummary: observed })
    const read = vi.spyOn(current.sessions, 'get')
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')
    const [summary] = (await current.sessions.list()).items
    observed.mockReturnValue(summary)
    const listing = registry.list({ includeCompleted: true })
    observed.mockReturnValue({ ...summary!, status: 'completed' })
    current.events.emit({ type: 'session.status', sessionId: 'session-1', status: 'completed' })
    expect((await listing).find((task) => task.kind === 'session')?.status).toBe('completed')
    expect(read).not.toHaveBeenCalled()
  })

  it('builds a current-session-only projection from existing repositories', async () => {
    const registry = new TaskCenterRegistry({ now: () => 2_000 })
    registry.attach(backend(), () => 'folder-1')
    registry.setCurrentSession('session-1')

    const tasks = await registry.list({ sessionId: 'session-1' })

    expect(tasks.map((task) => task.kind)).toEqual(
      expect.arrayContaining(['subagent', 'session', 'goal', 'job']),
    )
    expect(tasks).toHaveLength(4)
    expect(tasks.every((task) => task.workspaceFolderId === 'folder-1')).toBe(true)
  })

  it('shares one fallback time across current-session rows without replacing source times', async () => {
    const [summary] = (await backend().sessions.list()).items
    const session = { ...summary!, createdAt: '' }
    const current = backend({ session })
    let time = 2_000
    const registry = new TaskCenterRegistry({ now: () => time++ })
    registry.attach(current, () => 'folder-1')
    try {
      current.events.emit({
        type: 'question.requested',
        question: { id: 'q', sessionId: session.id, prompt: 'Continue?', allowFreeText: true },
      })
      const rows = await registry.list({ sessionId: session.id })
      expect(rows.map(({ kind, updatedAt }) => [kind, updatedAt])).toEqual([
        ['session', Date.parse(session.updatedAt)],
        ['goal', 2_000],
        ['interaction', 2_000],
        ['subagent', 2_000],
        ['job', 1],
      ])
      expect(rows[0]?.startedAt).toBe(2_000)
    } finally {
      registry.dispose()
    }
  })

  it('keeps readable workspace tasks bounded when one task metadata read fails', async () => {
    const background: SessionSummary = {
      id: 'session-2',
      workspaceId: 'dsh-workspace-1',
      title: 'Unavailable session',
      blank: false,
      status: 'running',
      createdAt: '2026-08-29T00:02:00.000Z',
      updatedAt: '2026-08-29T00:03:00.000Z',
    }
    const current = backend({ sessions: [background] })
    vi.spyOn(current.jobs, 'list').mockRejectedValue(new Error('Cannot read background tasks'))
    const registry = new TaskCenterRegistry({
      resolveSessionWorkspaceFolderId: () => 'folder-1',
      workspaceFolderIds: () => ['folder-1'],
      isWorkspaceFolderOpen: () => true,
    })
    registry.attach(current, () => 'folder-1')

    const snapshot = await registry.listSnapshot({ scope: 'workspace' })

    expect(snapshot.items).toEqual([])
    expect(snapshot.omittedSessions).toBe(1)
    expect(snapshot.complete).toBe(false)
  })

  it('stops workspace fan-out when the backend changes during a batch', async () => {
    const [summary] = (await backend().sessions.list()).items
    const sessions = Array.from({ length: 9 }, (_, i) => ({ ...summary!, id: 'old-' + i }))
    const old = backend({ sessions })
    const replacement = backend()
    const registry = new TaskCenterRegistry({
      resolveSessionWorkspaceFolderId: () => 'folder-1',
      workspaceFolderIds: () => ['folder-1'],
    })
    const jobs = vi.spyOn(replacement.jobs, 'list')
    const goals = vi.spyOn(replacement.goals, 'list')
    const children = vi.spyOn(replacement.subagents, 'list')
    const oldJobs = vi.spyOn(old.jobs, 'list').mockImplementationOnce(async () => {
      await Promise.resolve()
      registry.attach(replacement, () => 'folder-1')
      return []
    })
    registry.attach(old, () => 'folder-1')
    await expect(registry.listSnapshot({ scope: 'workspace' })).rejects.toMatchObject({
      code: 'CAPABILITY_UNAVAILABLE',
    })
    expect(oldJobs).toHaveBeenCalledTimes(4)
    expect(jobs).not.toHaveBeenCalled()
    expect(goals).not.toHaveBeenCalled()
    expect(children).not.toHaveBeenCalled()
    expect(
      (await registry.listSnapshot({ scope: 'workspace' })).items.some(
        (task) => task.sessionId === 'session-1',
      ),
    ).toBe(true)
    registry.dispose()
  })

  it('does not restore obsolete stop controls or moved sessions after a slow workspace scan', async () => {
    const [summary] = (await backend().sessions.list()).items
    const sessions = Array.from({ length: 5 }, (_, i) => ({ ...summary!, id: 'row-' + i, cwd: '/own' }))
    const observed = new Map<string, SessionSummary>(sessions.map((item) => [item.id, item]))
    const cancel = vi.fn()
    const current = backend({ sessions, cancel, observedSummary: (id) => observed.get(id) })
    const read = vi.spyOn(current.sessions, 'get')
    const registry = new TaskCenterRegistry({
      resolveSessionWorkspaceFolderId: (item) => (item.cwd === '/own' ? 'folder-1' : undefined),
      workspaceFolderIds: () => ['folder-1'],
    })
    registry.attach(current, () => 'folder-1')
    const page = registry.forSurface('sidebar', () => 'row-0')
    vi.spyOn(current.jobs, 'list').mockImplementation((id) => {
      if (id === 'row-4') {
        observed.set('row-0', { ...sessions[0]!, status: 'idle' })
        current.events.emit({ type: 'session.status', sessionId: 'row-0', status: 'idle' })
        observed.set('row-1', { ...sessions[1]!, cwd: '/elsewhere' })
        observed.delete('row-2')
        current.events.emit({ type: 'session.removed', sessionId: 'row-2' })
      }
      return Promise.resolve([])
    })
    try {
      const snapshot = await page.repository.listSnapshot!({ scope: 'workspace', includeCompleted: true })
      const first = snapshot.items.find((item) => item.taskId === 'session:row-0')!
      expect(first).toMatchObject({ status: 'idle', canSessionCancel: false })
      await expect(page.repository.stop(first.taskId, first.taskRevision)).rejects.toMatchObject({
        code: 'TASK_NOT_OWNED',
      })
      expect(cancel).not.toHaveBeenCalled()
      expect(snapshot.items.some((item) => item.sessionId === 'row-1' || item.sessionId === 'row-2')).toBe(
        false,
      )
      expect(snapshot.omittedSessions).toBe(2)
      expect(snapshot.items.some((item) => item.sessionId === 'row-4')).toBe(true)
      expect(read).not.toHaveBeenCalled()
    } finally {
      registry.dispose()
    }
  })

  it('publishes the current pending interactions after the last workspace batch', async () => {
    const [summary] = (await backend().sessions.list()).items
    const sessions = Array.from({ length: 5 }, (_, i) => ({ ...summary!, id: 'row-' + i }))
    const current = backend({ sessions })
    const registry = new TaskCenterRegistry({
      resolveSessionWorkspaceFolderId: () => 'folder-1',
      workspaceFolderIds: () => ['folder-1'],
    })
    registry.attach(current, () => 'folder-1')
    const sessionId = 'row-0'
    const ask = (id: string): void =>
      current.events.emit({
        type: 'question.requested',
        question: { id, sessionId, rpcId: id, prompt: 'Fixture', allowFreeText: true },
      })
    ask('before')
    vi.spyOn(current.jobs, 'list').mockImplementation((id) => {
      if (id === 'row-4') {
        current.events.emit({ type: 'question.resolved', sessionId, questionRpcId: 'before' })
        ask('after')
      }
      return Promise.resolve([])
    })
    const snapshot = await registry.listSnapshot({ scope: 'workspace' })
    const pending = snapshot.items.filter((t) => t.kind === 'interaction')
    expect(pending.map((t) => t.interactionId)).toEqual(['after'])
    expect(await registry.get(pending[0]!.taskId)).toBe(pending[0])
    registry.dispose()
  })

  it('keeps inherited goals addressable in both the source session and its fork', async () => {
    const [source] = (await backend().sessions.list()).items
    const current = backend({ sessions: [source!, { ...source!, id: 'fork' }] })
    const registry = new TaskCenterRegistry({ resolveSessionWorkspaceFolderId: () => 'folder-1' })
    registry.attach(current, () => 'folder-1')
    try {
      const rows = (await registry.list({ scope: 'workspace' })).filter((task) => task.kind === 'goal')
      expect(rows.map((row) => row.sourceId)).toEqual(['goal-1', 'goal-1'])
      expect(new Set(rows.map((row) => row.taskId)).size).toBe(2)
      for (const row of rows) expect(await registry.get(row.taskId)).toBe(row)
    } finally {
      registry.dispose()
    }
  })

  it('only grants workspace lookup for rows on the published page', async () => {
    const [summary] = (await backend().sessions.list()).items
    const current = backend({ sessions: [summary!, { ...summary!, id: 'second' }] })
    let time = Date.parse(summary!.updatedAt) + 1
    const now = vi.fn(() => time)
    const registry = new TaskCenterRegistry({ now, resolveSessionWorkspaceFolderId: () => 'folder-1' })
    registry.attach(current, () => 'folder-1')
    try {
      const [shown] = await registry.list({ scope: 'workspace', limit: 1 })
      expect(shown?.taskId).toBe('goal:second:goal-1')
      expect(await registry.get(shown!.taskId)).toBe(shown)
      const hidden = shown!.sessionId === summary!.id ? 'second' : summary!.id
      await expect(registry.get('session:' + hidden)).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      // The first scan fits in one millisecond; the next crosses a tick on every read.
      now.mockImplementation(() => ++time)
      const [next] = await registry.list({ scope: 'workspace', limit: 1, cursor: '1' })
      expect(await registry.get(next!.taskId)).toBe(next)
      await expect(registry.get(shown!.taskId)).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      expect(next?.taskId).toBe('goal:session-1:goal-1')
    } finally {
      registry.dispose()
    }
  })

  it('does not replace newer workspace actions with a late current-session listing', async () => {
    const [summary] = (await backend().sessions.list()).items
    const current = backend({ sessions: [summary!, { ...summary!, id: 'second' }] })
    let finish!: () => void
    const paused = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.spyOn(current.jobs, 'list').mockImplementationOnce(async () => {
      await paused
      return []
    })
    const registry = new TaskCenterRegistry({ resolveSessionWorkspaceFolderId: () => 'folder-1' })
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession(summary!.id)
    try {
      const old = registry.list()
      const rows = await registry.list({ scope: 'workspace' })
      const other = rows.find((t) => t.taskId === 'session:second')!
      expect(await registry.get(other.taskId)).toBe(other)
      finish()
      await old
      expect(await registry.get(other.taskId)).toBe(other)
      await expect(registry.get('session:missing')).rejects.toMatchObject({ code: 'TASK_NOT_OWNED' })
      expect(await registry.get(other.taskId)).toBe(other)
    } finally {
      finish()
      registry.dispose()
    }
  })

  it('uses a revision compare-and-set and only cancels a DSH session', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined)
    const registry = new TaskCenterRegistry({ now: () => 3_000 })
    registry.attach(backend({ cancel }), () => 'folder-1')
    registry.setCurrentSession('session-1')
    const task = (await registry.list({ sessionId: 'session-1' })).find((item) => item.kind === 'session')
    if (task === undefined) throw new Error('session task was not projected')
    await expect(registry.stop('session:session-1', task.taskRevision + 1)).rejects.toMatchObject({
      code: 'TASK_STATE_STALE',
    })
    const stopped = await registry.stop('session:session-1', task.taskRevision)
    expect(cancel).toHaveBeenCalledWith('session-1', undefined)
    expect(stopped.status).toBe('cancelled')
  })

  it.each(['session', 'subagent'] as const)(
    'never forwards a pending %s stop to a different attachment',
    async (kind) => {
      const old = backend()
      const cancel = vi.fn().mockResolvedValue(undefined)
      const interrupt = vi.fn().mockResolvedValue(undefined)
      const next = backend({ cancel, interrupt })
      const registry = new TaskCenterRegistry()
      const sessionId = 'session-1'
      registry.attach(old, () => 'folder-1')
      registry.setCurrentSession(sessionId)
      const task = (await registry.list({ sessionId })).find((t) => t.kind === kind)!
      const stop = registry.stop(task.taskId, task.taskRevision)
      registry.attach(next, () => 'folder-1')
      registry.setCurrentSession(sessionId)
      await expect(stop).rejects.toMatchObject({ code: 'TASK_STATE_STALE' })
      const replacement = (await registry.list({ sessionId })).find((t) => t.kind === kind)!
      expect(replacement.taskRevision).not.toBe(task.taskRevision)
      await expect(registry.stop(task.taskId, task.taskRevision)).rejects.toMatchObject({
        code: 'TASK_STATE_STALE',
      })
      expect(cancel).not.toHaveBeenCalled()
      expect(interrupt).not.toHaveBeenCalled()
      await registry.stop(replacement.taskId, replacement.taskRevision)
      expect(kind === 'session' ? cancel : interrupt).toHaveBeenCalledOnce()
      registry.dispose()
    },
  )

  it('does not publish a previous attachment’s successful stop over a replacement row', async () => {
    let finish!: () => void
    const cancel = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const registry = new TaskCenterRegistry()
    const sessionId = 'session-1'
    registry.attach(backend({ cancel }), () => 'folder-1')
    registry.setCurrentSession(sessionId)
    const task = (await registry.list({ sessionId })).find((t) => t.kind === 'session')!
    const stop = registry.stop(task.taskId, task.taskRevision)
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    registry.attach(backend(), () => 'folder-1')
    registry.setCurrentSession(sessionId)
    const replacement = (await registry.list({ sessionId })).find((t) => t.kind === 'session')!
    finish()
    await expect(stop).resolves.toMatchObject({ status: 'cancelled' })
    expect(await registry.get(task.taskId)).toBe(replacement)
    registry.dispose()
  })

  it('allows one stop per running revision and permits an explicit retry after failure', async () => {
    let release!: () => void
    const cancel = vi
      .fn()
      .mockRejectedValueOnce(new Error('Fixture failure'))
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve
          }),
      )
      .mockResolvedValue(undefined)
    const registry = new TaskCenterRegistry()
    const sessionId = 'session-1'
    registry.attach(backend({ cancel }), () => 'folder-1')
    registry.setCurrentSession(sessionId)
    const session = async (): Promise<TaskSummary> =>
      (await registry.list({ sessionId })).find((t) => t.kind === 'session')!
    const task = await session()
    expect((await session()).taskRevision).toBe(task.taskRevision)
    const stop = (): Promise<TaskSummary> => registry.stop(task.taskId, task.taskRevision)
    await expect(stop()).rejects.toThrow('Fixture failure')
    const pending = stop()
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(2))
    const duplicate = stop().then(
      () => 'sent',
      (error: unknown) => error,
    )
    release()
    await pending
    expect(await duplicate).toMatchObject({ code: 'TASK_STATE_STALE' })
    expect(cancel).toHaveBeenCalledTimes(2)
    const fresh = await session()
    expect(fresh.taskRevision).toBeGreaterThan(task.taskRevision)
    await expect(stop()).rejects.toMatchObject({ code: 'TASK_STATE_STALE' })
    await registry.stop(fresh.taskId, fresh.taskRevision)
    expect(cancel).toHaveBeenCalledTimes(3)
    registry.dispose()
  })

  it.each(['status', 'turn', 'reconnect', 'removal'] as const)(
    'rejects the previous run after %s even when the new row looks identical',
    async (boundary) => {
      const cancel = vi.fn().mockResolvedValue(undefined)
      const current = backend({ cancel })
      const registry = new TaskCenterRegistry()
      const sessionId = 'session-1'
      registry.attach(current, () => 'folder-1')
      registry.setCurrentSession(sessionId)
      const session = async (): Promise<TaskSummary> =>
        (await registry.list({ sessionId })).find((row) => row.kind === 'session')!
      try {
        const original = await session()
        current.events.emit({ type: 'turn.started', sessionId, turn: 1, replayed: true })
        current.events.emit({ type: 'turn.started', sessionId: 'other', turn: 1 })
        current.events.emit({ type: 'session.status', sessionId, status: 'running' })
        expect((await session()).taskRevision).toBe(original.taskRevision)
        if (boundary === 'status') {
          current.events.emit({ type: 'session.status', sessionId, status: 'idle' })
          current.events.emit({ type: 'session.status', sessionId, status: 'running' })
        } else if (boundary === 'turn') {
          current.events.emit({ type: 'turn.started', sessionId, turn: 2 })
        } else if (boundary === 'reconnect') {
          current.events.emit({ type: 'connection.lost', reason: 'fixture' })
          current.events.emit({ type: 'connection.restored' })
        } else current.events.emit({ type: 'session.removed', sessionId })
        const replacement = await session()
        await expect(registry.stop(original.taskId, original.taskRevision)).rejects.toMatchObject({
          code: 'TASK_STATE_STALE',
        })
        expect(cancel).not.toHaveBeenCalled()
        await registry.stop(replacement.taskId, replacement.taskRevision)
        expect(cancel).toHaveBeenCalledOnce()
      } finally {
        registry.dispose()
      }
    },
  )

  it('retires a child stop at its own turn boundary, without retiring the parent', async () => {
    const interrupt = vi.fn().mockResolvedValue(undefined)
    const current = backend({ interrupt })
    const registry = new TaskCenterRegistry()
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')
    const tasks = await registry.list()
    const parent = tasks.find((row) => row.kind === 'session')!
    const child = tasks.find((row) => row.kind === 'subagent')!
    current.events.emit({ type: 'turn.started', sessionId: child.sourceId, turn: 2 })
    await expect(registry.stop(child.taskId, child.taskRevision)).rejects.toMatchObject({
      code: 'TASK_STATE_STALE',
    })
    expect(interrupt).not.toHaveBeenCalled()
    expect((await registry.get(parent.taskId)).taskRevision).toBe(parent.taskRevision)
    registry.dispose()
  })

  it('uses the subagent interrupt port for continuable children and not the parent session cancel', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined)
    const interrupt = vi.fn().mockResolvedValue(undefined)
    const current = backend({ cancel, interrupt })
    const registry = new TaskCenterRegistry({ now: () => 3_500 })
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')

    const child = (await registry.list({ sessionId: 'session-1' })).find((task) => task.kind === 'subagent')
    if (child === undefined) throw new Error('subagent task was not projected')
    await registry.stop(child.taskId, child.taskRevision)

    expect(interrupt).toHaveBeenCalledWith('child-1', undefined)
    expect(cancel).not.toHaveBeenCalled()
  })

  it('does not expose a stop action for one-shot children', async () => {
    const current = backend({ subagentMode: 'one-shot' })
    const registry = new TaskCenterRegistry()
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')

    const child = (await registry.list({ sessionId: 'session-1' })).find((task) => task.kind === 'subagent')
    if (child === undefined) throw new Error('one-shot subagent task was not projected')
    expect(child.canSessionCancel).toBe(false)
    await expect(registry.stop(child.taskId, child.taskRevision)).rejects.toMatchObject({
      code: 'TASK_NOT_OWNED',
    })
  })

  it('turns a structured question event into an answerable task and removes it after answer', async () => {
    const current = backend()
    const registry = new TaskCenterRegistry({ now: () => 4_000 })
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')
    current.events.emit({
      type: 'question.requested',
      question: { id: 'q-1', sessionId: 'session-1', prompt: 'Continue?', allowFreeText: true },
    })
    const pending = (await registry.list({ sessionId: 'session-1' })).find(
      (task) => task.interactionId === 'q-1',
    )
    expect(pending?.canAnswer).toBe(true)
    await registry.answer('interaction:question:q-1', 'q-1', 'yes')
    expect(
      (await registry.list({ sessionId: 'session-1' })).some((task) => task.interactionId === 'q-1'),
    ).toBe(false)
  })

  it('checks workspace trust after the final task lookup before submitting an answer', async () => {
    let trusted = true
    const current = backend()
    const respond = vi.spyOn(current.interactions, 'respondToQuestion')
    const registry = new TaskCenterRegistry({ workspaceTrusted: () => trusted })
    const sessionId = 'session-1'
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession(sessionId)
    try {
      current.events.emit({
        type: 'question.requested',
        question: { id: 'q', sessionId, rpcId: 'r', prompt: 'Fixture', allowFreeText: true },
      })
      const task = (await registry.list({ sessionId })).find((row) => row.kind === 'interaction')!
      const answering = registry.answer(task.taskId, 'q', 'yes')
      trusted = false
      await expect(answering).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
      expect(respond).not.toHaveBeenCalled()
      expect(registry.pendingInteractionCount).toBe(1)
      trusted = true
      await registry.answer(task.taskId, 'q', 'yes')
      expect(respond).toHaveBeenCalledOnce()
    } finally {
      registry.dispose()
    }
  })

  it('keeps same-labelled questions separate and responds to the selected RPC only', async () => {
    const current = backend()
    const respond = vi.spyOn(current.interactions, 'respondToQuestion')
    const registry = new TaskCenterRegistry()
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')
    const sessionId = 'session-1'
    const ask = (rpcId: string): void =>
      current.events.emit({
        type: 'question.requested',
        question: { id: 'q', sessionId, rpcId, prompt: 'Continue?', allowFreeText: true },
      })
    const rows = async (): Promise<readonly TaskSummary[]> =>
      (await registry.list({ sessionId })).filter((t) => t.kind === 'interaction')
    try {
      ask('first')
      const [first] = await rows()
      ask('second')
      const pending = await rows()
      expect(registry.pendingInteractionCount).toBe(2)
      expect(new Set(pending.map((t) => t.taskId)).size).toBe(2)
      await registry.answer(first!.taskId, 'q', 'yes')
      expect(respond).toHaveBeenCalledExactlyOnceWith('q', 'yes', undefined, {
        sessionId,
        rpcId: 'first',
      })
      current.events.emit({ type: 'question.resolved', sessionId, questionId: 'q', questionRpcId: 'first' })
      const [second] = await rows()
      expect(registry.pendingInteractionCount).toBe(1)
      expect(second?.taskId).not.toBe(first!.taskId)
      current.events.emit({ type: 'question.resolved', sessionId, questionRpcId: 'second' })
      expect(registry.pendingInteractionCount).toBe(0)
      expect(await rows()).toEqual([])
    } finally {
      registry.dispose()
    }
  })

  it('retires the previous delivery on disconnect without reusing its action after reconnect', async () => {
    const current = backend()
    const respond = vi.spyOn(current.interactions, 'respondToPermission')
    const registry = new TaskCenterRegistry()
    registry.attach(current, () => 'folder-1')
    const sessionId = 'session-1'
    registry.setCurrentSession(sessionId)
    const pending = (): void =>
      current.events.emit({
        type: 'permission.requested',
        request: {
          id: 'approval',
          rpcId: 'same-event',
          sessionId,
          title: 'Operation',
          description: 'Test',
          risk: 'unknown',
          options: [{ id: 'deny', label: 'Deny', kind: 'deny' }],
        },
      })
    const list = async (): Promise<TaskSummary | undefined> =>
      (await registry.list({ sessionId })).find((item) => item.kind === 'interaction')
    try {
      pending()
      const old = await list()
      current.events.emit({ type: 'connection.lost', reason: 'Disconnected' })
      expect(registry.pendingInteractionCount).toBe(0)
      current.events.emit({ type: 'connection.restored' })
      pending()
      const fresh = await list()
      expect(fresh?.taskId).not.toBe(old!.taskId)
      await expect(registry.answer(old!.taskId, 'approval', 'deny')).rejects.toMatchObject({
        code: 'TASK_NOT_OWNED',
      })
      expect(respond).not.toHaveBeenCalled()
      await registry.answer(fresh!.taskId, 'approval', 'deny')
      expect(respond).toHaveBeenCalledExactlyOnceWith('approval', 'deny', undefined)
    } finally {
      registry.dispose()
    }
  })

  it('announces how many approvals and questions are waiting', async () => {
    const current = backend()
    const registry = new TaskCenterRegistry({ now: () => 4_000 })
    const counts: number[] = []
    registry.onPendingInteractionsChanged((count) => counts.push(count))
    registry.attach(current, () => 'folder-1')
    registry.setCurrentSession('session-1')
    current.events.emit({
      type: 'question.requested',
      question: { id: 'q-1', sessionId: 'session-1', prompt: 'Continue?', allowFreeText: true },
    })
    current.events.emit({
      type: 'question.requested',
      question: { id: 'q-2', sessionId: 'session-1', prompt: 'Again?', allowFreeText: true },
    })
    expect(registry.pendingInteractionCount).toBe(2)
    await vi.waitFor(() => expect(counts).toEqual([2]))
    await registry.answer('interaction:question:q-1', 'q-1', 'yes')
    await vi.waitFor(() => expect(counts).toEqual([2, 1]))
    registry.detach()
    await vi.waitFor(() => expect(counts).toEqual([2, 1, 0]))
  })

  it('counts only waiting requests from sessions in this window', async () => {
    const own = {
      id: 'own',
      workspaceId: 'dsh-workspace-1',
      title: 'Own',
      blank: false,
      status: 'awaiting-input',
      createdAt: '2026-08-29T00:00:00.000Z',
      updatedAt: '2026-08-29T00:01:00.000Z',
      cwd: '/workspace/own',
    } satisfies SessionSummary
    const foreign = { ...own, id: 'foreign', title: 'Other window', cwd: '/elsewhere' }
    const current = backend({ sessions: [own, foreign] })
    const folders = ['folder-1']
    const registry = new TaskCenterRegistry({
      now: () => 4_000,
      workspaceFolderIds: () => folders,
      resolveSessionWorkspaceFolderId: (session) =>
        session.cwd === '/workspace/own' ? 'folder-1' : session.cwd === '/elsewhere' ? 'folder-2' : undefined,
    })
    const counts: number[] = []
    registry.onPendingInteractionsChanged((count) => counts.push(count))
    registry.attach(current, () => 'folder-1')
    current.events.emit({
      type: 'question.requested',
      question: { id: 'q-own', sessionId: 'own', prompt: 'Yours?', allowFreeText: true },
    })
    current.events.emit({
      type: 'question.requested',
      question: { id: 'q-foreign', sessionId: 'foreign', prompt: 'Theirs?', allowFreeText: true },
    })
    await vi.waitFor(() => expect(counts).toEqual([1]))
    expect(registry.pendingInteractionCount).toBe(2)

    // The other window's folder is added to this one.
    folders.push('folder-2')
    registry.workspaceFoldersChanged()
    await vi.waitFor(() => expect(counts).toEqual([1, 2]))
  })

  it('does not enumerate folders for streamed tokens while the pending badge is unchanged', async () => {
    const current = backend()
    const get = vi.spyOn(current.sessions, 'get')
    const folders = vi.fn(() => ['workspace'])
    const counts: number[] = []
    const registry = new TaskCenterRegistry({
      workspaceFolderIds: folders,
      resolveSessionWorkspaceFolderId: () => 'workspace',
    })
    registry.onPendingInteractionsChanged((count) => counts.push(count))
    registry.attach(current, () => 'workspace')
    const sessionId = 'session-1'
    try {
      for (const id of ['first', 'second'])
        current.events.emit({
          type: 'question.requested',
          question: { id, sessionId, rpcId: id, prompt: 'Fixture?', allowFreeText: true },
        })
      await vi.waitFor(() => expect(counts).toEqual([2]))
      folders.mockClear()
      for (let index = 0; index < 256; index++) {
        current.events.emit({ type: 'message.delta', sessionId, messageId: 'm', delta: 'one' })
        current.events.emit({ type: 'reasoning.delta', sessionId, messageId: 'm', delta: 'two' })
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(folders).not.toHaveBeenCalled()
      expect(get).toHaveBeenCalledOnce()
      current.events.emit({ type: 'question.resolved', sessionId, questionRpcId: 'first' })
      await vi.waitFor(() => expect(counts).toEqual([2, 1]))
    } finally {
      registry.dispose()
    }
  })

  it('uses an observed working directory for badge ownership without fetching conversation history', async () => {
    const current = backend({
      observedSummary: (id) => ({
        id,
        workspaceId: 'workspace',
        status: 'idle',
        blank: false,
        title: 'Fixture',
        cwd: '/project',
        createdAt: '2026-08-29T00:00:00.000Z',
        updatedAt: '2026-08-29T00:00:00.000Z',
      }),
    })
    const get = vi.spyOn(current.sessions, 'get')
    const badge = vi.fn()
    const registry = new TaskCenterRegistry({
      workspaceFolderIds: () => ['local'],
      resolveSessionWorkspaceFolderId: (summary) => (summary.cwd === '/project' ? 'local' : undefined),
    })
    registry.onPendingInteractionsChanged(badge)
    registry.attach(current, () => 'local')
    try {
      current.events.emit({
        type: 'question.requested',
        question: { sessionId: 'session-1', id: 'q', prompt: 'Fixture', allowFreeText: true },
      })
      await vi.waitFor(() => expect(badge).toHaveBeenCalledExactlyOnceWith(1))
      expect(get).not.toHaveBeenCalled()
    } finally {
      registry.dispose()
    }
  })

  it('does not reuse the badge ownership of a retired session id', async () => {
    const current = backend()
    const get = vi.spyOn(current.sessions, 'get')
    let folder = 'local'
    const counts: number[] = []
    const registry = new TaskCenterRegistry({
      workspaceFolderIds: () => ['local'],
      resolveSessionWorkspaceFolderId: () => folder,
    })
    const sessionId = 'session-1'
    registry.onPendingInteractionsChanged((count) => counts.push(count))
    registry.attach(current, () => 'local')
    const pending = (): void =>
      current.events.emit({
        type: 'question.requested',
        question: { sessionId, id: 'q', rpcId: 'r', prompt: 'Fixture', allowFreeText: true },
      })
    try {
      pending()
      await vi.waitFor(() => expect(counts).toEqual([1]))
      current.events.emit({ type: 'session.removed', sessionId })
      await vi.waitFor(() => expect(counts).toEqual([1, 0]))
      folder = 'outside'
      current.events.emit({ type: 'session.added', sessionId })
      pending()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(counts).toEqual([1, 0])
      expect(get).toHaveBeenCalledTimes(2)
    } finally {
      registry.dispose()
    }
  })

  it('does not reread a session whose ownership lookup failed on every event', async () => {
    const base = backend()
    const getSession = vi.fn().mockRejectedValue(new Error('unreadable'))
    const current: TestBackend = { ...base, sessions: { ...base.sessions, get: getSession } }
    let now = 10_000
    const registry = new TaskCenterRegistry({
      now: () => now,
      workspaceFolderIds: () => ['folder-1'],
      resolveSessionWorkspaceFolderId: () => 'folder-1',
    })
    registry.attach(current, () => 'folder-1')
    current.events.emit({
      type: 'question.requested',
      question: { id: 'q-1', sessionId: 'session-1', prompt: 'Yours?', allowFreeText: true },
    })
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    for (let index = 0; index < 5; index++)
      current.events.emit({ type: 'session.status', sessionId: 'session-1', status: 'running' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(getSession).toHaveBeenCalledTimes(1)

    now += 30_000
    getSession.mockResolvedValue({
      id: 'session-1',
      workspaceId: 'dsh-workspace-1',
      title: 'Main session',
      blank: false,
      status: 'running',
      createdAt: '2026-08-29T00:00:00.000Z',
      updatedAt: '2026-08-29T00:01:00.000Z',
    } satisfies SessionSummary)
    const counts: number[] = []
    registry.onPendingInteractionsChanged((count) => counts.push(count))
    current.events.emit({ type: 'session.status', sessionId: 'session-1', status: 'running' })
    await vi.waitFor(() => expect(counts).toEqual([1]))
    expect(getSession).toHaveBeenCalledTimes(2)
  })
})
