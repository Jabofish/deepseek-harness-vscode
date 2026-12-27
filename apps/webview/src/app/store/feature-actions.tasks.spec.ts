import { describe, expect, it, vi } from 'vitest'
import type { TaskSummary } from '@dsh-vscode/domain'
import {
  featureHostEventSchema,
  type FeatureHostEvent,
  type FeatureRequest,
} from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from '../protocol-client.js'
import { createInitialState } from './initial-state.js'
import { createFeatureActions } from './feature-actions.js'
import type { AppState } from './types.js'

function deferred(): {
  promise: Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: Error) => void
} {
  let resolve!: (value: unknown) => void
  let reject!: (error: Error) => void
  const promise = new Promise<unknown>((done, failed) => {
    resolve = done
    reject = failed
  })
  return { promise, resolve, reject }
}

function harness(initialTasks: readonly TaskSummary[] = []): {
  features: ReturnType<typeof createFeatureActions>
  requests: ReturnType<typeof deferred>[]
  featureRequest: ReturnType<
    typeof vi.fn<(request: FeatureRequest, signal?: AbortSignal) => Promise<unknown>>
  >
  invalidated: (sessionId?: string) => FeatureHostEvent
  getState: () => AppState
  switchSession: (id: string) => void
} {
  let state: AppState = { ...createInitialState({}), activeSessionId: 'session-1', tasks: initialTasks }
  const requests: ReturnType<typeof deferred>[] = []
  const featureRequest = vi.fn<(request: FeatureRequest, signal?: AbortSignal) => Promise<unknown>>(() => {
    const request = deferred()
    requests.push(request)
    return request.promise
  })
  const features = createFeatureActions({
    client: { featureRequest } as unknown as ProtocolClient,
    getState: () => state,
    setState: (update) => {
      state = typeof update === 'function' ? update(state) : update
    },
    sessionWorkspaceFolderId: () => 'folder-1',
  })
  const invalidated = (sessionId = 'session-1'): FeatureHostEvent =>
    featureHostEventSchema.parse({
      type: 'feature.event',
      name: 'tasks.invalidated',
      sessionId,
      identity: {
        backendInstanceId: 'backend-1',
        connectionGeneration: 1,
        stream: 'local',
        localSeq: 1,
        sessionId,
      },
    })
  return {
    features,
    requests,
    featureRequest,
    invalidated,
    getState: () => state,
    switchSession: (id: string) => {
      state = { ...state, activeSessionId: id }
      features.retireForSessionSwitch()
    },
  }
}

const snapshot = {
  kind: 'tasks',
  scope: 'current-session',
  source: 'current-session',
  items: [],
  complete: true,
  omittedSessions: 0,
}

const running: TaskSummary = {
  taskId: 'session:session-1',
  sourceId: 'session-1',
  sessionId: 'session-1',
  workspaceFolderId: 'folder-1',
  kind: 'session',
  title: 'Current',
  status: 'running',
  needsUserAction: false,
  startedAt: 0,
  updatedAt: 1,
  childCount: 0,
  canOpen: true,
  canAnswer: false,
  canSessionCancel: true,
  ownerKind: 'unknown',
  taskRevision: 3,
}
const stopped: TaskSummary = { ...running, status: 'cancelled', canSessionCancel: false, taskRevision: 4 }

describe('task control receipts', () => {
  it('applies a stop to the submitted row without replacing unrelated rows', async () => {
    const other = { ...running, taskId: 'session:other' }
    const h = harness([running, other])
    const pending = h.features.methods.stopTask(running.taskId, running.taskRevision)
    h.requests[0]!.resolve({ ...snapshot, items: [stopped] })
    await expect(pending).resolves.toEqual(stopped)
    expect(h.getState().tasks[0]).toEqual(stopped)
    expect(h.getState().tasks[1]).toBe(other)
  })

  it('does not merge a stop or follow its old view after switching away and back', async () => {
    const h = harness([running])
    const pending = h.features.methods.stopTask(running.taskId, running.taskRevision)
    h.switchSession('session-2')
    h.switchSession('session-1')
    h.requests[0]!.resolve({ ...snapshot, items: [stopped] })
    await expect(pending).resolves.toBeUndefined()
    expect(h.getState().tasks[0]).toBe(running)
  })

  it('does not replace a new run of the same task when the old stop arrives', async () => {
    const h = harness([running])
    const pending = h.features.methods.stopTask(running.taskId, running.taskRevision)
    const refresh = h.features.methods.refreshTasks()
    h.requests[1]!.resolve({ ...snapshot, items: [{ ...running, taskRevision: 5 }] })
    await refresh
    const current = h.getState().tasks
    expect(current[0]?.taskRevision).toBe(5)
    h.requests[0]!.resolve({ ...snapshot, items: [stopped] })
    await pending
    expect(h.getState().tasks).toBe(current)
  })

  it('does not resurrect a settled question when its answer is acknowledged last', async () => {
    const question: TaskSummary = {
      ...running,
      kind: 'interaction',
      taskId: 'interaction:delivery:4',
      sourceId: 'q',
      interactionId: 'q',
      actionKind: 'question',
      canAnswer: true,
      canSessionCancel: false,
      needsUserAction: true,
      status: 'needs-input',
    }
    const h = harness([question])
    const pending = h.features.methods.answerTask(question.taskId, 'q', 'yes')
    const refresh = h.features.methods.refreshTasks()
    h.requests[1]!.resolve(snapshot)
    await refresh
    h.requests[0]!.resolve({
      ...snapshot,
      items: [
        {
          ...question,
          interactionId: undefined,
          status: 'completed',
          taskRevision: 4,
          actionKind: 'none',
          canAnswer: false,
          needsUserAction: false,
        },
      ],
    })
    await pending
    expect(h.getState().tasks).toEqual([])
  })
})

describe('task invalidation reads', () => {
  it('releases all loading flags when an open retires the reads but leaves the old view in place', async () => {
    const h = harness()
    h.features.refreshSessionScopedStates('session-1')
    h.features.refreshEditorContextForOpen('folder-1')
    await vi.waitFor(() => expect(h.requests).toHaveLength(5))
    const flags = (loading: boolean): Partial<AppState> => ({
      activeSessionId: 'session-1',
      changesLoading: loading,
      tasksLoading: loading,
      checkpointsLoading: loading,
      promptTemplatesLoading: loading,
      editorContextLoading: loading,
    })
    expect(h.getState()).toMatchObject(flags(true))
    h.features.retireForSessionSwitch()
    expect(h.getState()).toMatchObject(flags(false))
    const retry = h.features.methods.refreshTasks()
    const last = h.requests.at(-1)!
    for (const pending of h.requests.slice(0, -1)) pending.resolve({})
    await Promise.all(h.requests.slice(0, -1).map((request) => request.promise))
    expect(h.getState()).toMatchObject({ ...flags(false), tasksLoading: true })
    last.resolve(snapshot)
    await retry
    expect(h.getState()).toMatchObject(flags(false))
  })

  it('cancels the retired read even when opening a replacement session fails', async () => {
    const h = harness()
    const reading = h.features.methods.refreshTasks('session-1')
    const signal = h.featureRequest.mock.lastCall?.[1]
    h.features.applyFeatureEvent(h.invalidated())
    expect(signal?.aborted).toBe(false)
    h.features.retireForSessionSwitch()
    expect(signal?.aborted).toBe(true)
    expect(h.getState().tasksLoading).toBe(false)
    h.requests[0]!.reject(new DOMException('Cancelled', 'AbortError'))
    await expect(reading).resolves.toBeUndefined()
    expect(h.featureRequest).toHaveBeenCalledTimes(1)
  })

  it('cancels only the replaced task query, keeping the new query and task control alive', async () => {
    const h = harness([running])
    const old = h.features.methods.refreshTasks()
    const stopping = h.features.methods.stopTask(running.taskId, running.taskRevision)
    const current = h.features.methods.refreshTasks('session-1', true, 'workspace')
    expect(h.featureRequest.mock.calls[0]?.[1]?.aborted).toBe(true)
    expect(h.featureRequest.mock.calls[1]?.[1]).toBeUndefined()
    expect(h.featureRequest.mock.calls[2]?.[1]?.aborted).toBe(false)
    h.requests[0]!.resolve({ ...snapshot, omittedSessions: 9 })
    await old
    expect(h.getState()).toMatchObject({ tasksLoading: true, tasksOmittedSessions: 0 })
    h.requests[1]!.resolve({ ...snapshot, items: [stopped] })
    await expect(stopping).resolves.toEqual(stopped)
    h.requests[2]!.resolve({ ...snapshot, scope: 'workspace', source: 'workspace-composed' })
    await current
    expect(h.getState()).toMatchObject({ tasksLoading: false, taskScope: 'workspace' })
  })

  it('reconciles invalidations against the requested scope and filter while a switch is in flight', async () => {
    const h = harness()
    const changed = h.features.methods.refreshTasks('session-1', true, 'workspace')
    expect(h.features.applyFeatureEvent(h.invalidated('background-session'))).toBe(true)
    for (let i = 0; i < 20; i++) h.features.applyFeatureEvent(h.invalidated())
    expect(h.featureRequest).toHaveBeenCalledTimes(1)
    const workspace = { ...snapshot, scope: 'workspace', source: 'workspace-composed', complete: false }
    h.requests[0]!.resolve(workspace)
    await vi.waitFor(() => expect(h.featureRequest).toHaveBeenCalledTimes(2))
    expect(h.featureRequest.mock.lastCall?.[0]).toMatchObject({
      type: 'tasks.list',
      payload: { scope: 'workspace', includeCompleted: true },
    })
    h.requests[1]!.resolve({ ...workspace, omittedSessions: 3 })
    await changed
    expect(h.getState()).toMatchObject({
      taskScope: 'workspace',
      taskIncludeCompleted: true,
      tasksOmittedSessions: 3,
      tasksLoading: false,
    })

    const current = h.features.methods.refreshTasks('session-1', false, 'current-session')
    expect(h.features.applyFeatureEvent(h.invalidated('background-session'))).toBe(false)
    expect(h.featureRequest).toHaveBeenCalledTimes(3)
    h.requests[2]!.resolve(snapshot)
    await current
    expect(h.getState()).toMatchObject({ taskScope: 'current-session', taskIncludeCompleted: false })
  })

  it('never lets a background refresh undo a filter change on the same session', async () => {
    const h = harness()
    const changed = h.features.methods.refreshTasks('session-1', true)
    h.features.applyFeatureEvent(h.invalidated())
    expect(h.featureRequest).toHaveBeenCalledTimes(1)
    h.requests[0]!.resolve(snapshot)
    await vi.waitFor(() => expect(h.featureRequest).toHaveBeenCalledTimes(2))
    h.requests[1]!.resolve({ ...snapshot, items: [stopped] })
    await changed
    expect(h.getState().taskIncludeCompleted).toBe(true)
    expect(h.getState().tasks).toEqual([stopped])
  })

  it('retires a dirty old-session read and does not publish its snapshot after switching', async () => {
    const h = harness()
    const old = h.features.methods.refreshTasks('session-1')
    h.features.applyFeatureEvent(h.invalidated())
    h.switchSession('session-2')
    const current = h.features.methods.refreshTasks('session-2')
    h.requests[0]!.resolve({ ...snapshot, complete: false, omittedSessions: 9 })
    await old
    expect(h.getState().tasksOmittedSessions).toBe(0)
    h.requests[1]!.resolve(snapshot)
    await current
    expect(h.getState().tasksLoading).toBe(false)
  })

  it('releases a failed read for retry and keeps workspace reads bound to the active folder', async () => {
    const h = harness()
    const failed = h.features.methods.refreshTasks('session-1')
    h.requests[0]!.reject(new Error('offline'))
    await expect(failed).rejects.toThrow('offline')
    const retry = h.features.methods.refreshTasks(undefined, false, 'workspace')
    expect(h.featureRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'tasks.list',
        payload: { scope: 'workspace', workspaceFolderId: 'folder-1', includeCompleted: false, limit: 200 },
      }),
      expect.any(AbortSignal),
    )
    h.requests[1]!.resolve({ ...snapshot, scope: 'workspace', source: 'workspace-composed' })
    await retry
    expect(h.getState().taskScope).toBe('workspace')
    h.features.applyFeatureEvent(h.invalidated('background-session'))
    h.requests[2]!.resolve({ ...snapshot, scope: 'workspace', source: 'workspace-composed' })
    await vi.waitFor(() => expect(h.getState().tasksLoading).toBe(false))
  })

  it('keeps the chosen include-completed filter for event-driven refreshes', async () => {
    const h = harness()
    const chosen = h.features.methods.refreshTasks('session-1', true, 'current-session')
    h.requests[0]!.resolve(snapshot)
    await chosen
    expect(h.getState().taskIncludeCompleted).toBe(true)

    h.features.applyFeatureEvent(h.invalidated())
    await vi.waitFor(() => expect(h.featureRequest).toHaveBeenCalledTimes(2))
    const lastCall = h.featureRequest.mock.lastCall as unknown as readonly [
      { readonly payload: { readonly includeCompleted?: boolean } },
    ]
    expect(lastCall[0].payload.includeCompleted).toBe(true)
    h.requests[1]!.resolve(snapshot)
    await vi.waitFor(() => expect(h.getState().tasksLoading).toBe(false))
  })
})
