import { describe, expect, it, vi, type Mock } from 'vitest'
import type {
  AsyncEventSource,
  BackendEvent,
  ChangeObservation,
  DshBackend,
  FeatureEventIdentity,
  SessionHistoryEvent,
  SessionHistoryPage,
  ToolCallView,
  WorkspaceChangeSource,
} from '@dsh-vscode/domain'
import { rc6Mapper } from '@dsh-vscode/dsh-adapter/versions/rc6/mapper'

import { ChangeSetTracker } from './change-set-tracker.js'

const identity = (serverSeq: number): FeatureEventIdentity => ({
  backendInstanceId: 'backend-1',
  connectionGeneration: 4,
  stream: 'mux',
  sessionId: 'session-1',
  serverSeq,
})

function observation(tool: ToolCallView, serverSeq: number): ChangeObservation {
  return {
    sessionId: 'session-1',
    workspaceFolderId: 'workspace-1',
    identity: { ...identity(serverSeq), toolCallId: tool.id },
    tool,
    observedAt: 1_000 + serverSeq,
  }
}

function diffTool(
  status: ToolCallView['status'],
  phase: 'call' | 'result',
  overrides: Partial<ToolCallView> = {},
): ToolCallView {
  return {
    id: 'tool-1',
    name: 'edit',
    category: 'edit',
    title: 'Edit file',
    status,
    metadata: {},
    presentation: {
      phase,
      card: 'diff',
      title: 'Edit file',
      diffs: [{ path: 'src/main.ts', oldText: 'old', newText: 'new' }],
    },
    ...overrides,
  }
}

/** The shape a real host sends: `meta.diffs[].path` is drive-absolute. */
function absoluteDiffTool(): ToolCallView {
  return diffTool('completed', 'result', {
    id: 'absolute-tool',
    presentation: {
      phase: 'result',
      card: 'diff',
      title: 'Edit D:\\ws\\src\\main.ts',
      diffs: [{ path: 'D:\\ws\\src\\main.ts', oldText: 'old', newText: 'new' }],
    },
  })
}

interface TestEventSource extends AsyncEventSource<BackendEvent> {
  emit(event: BackendEvent): void
}

function eventSource(): TestEventSource {
  const listeners = new Set<(event: BackendEvent) => void>()
  return {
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
}

function backend(events: TestEventSource, generation: number): DshBackend {
  return {
    connection: {
      endpoint: { host: '127.0.0.1', port: 3080, baseUrl: 'http://127.0.0.1:3080' },
      ownership: 'external',
      capabilities: { protocolVersion: 'rc6', dshVersion: '0.1.0-rc.6', features: new Set<string>() },
      backendInstanceId: 'backend-1',
      connectionGeneration: generation,
    },
    events,
  } as unknown as DshBackend
}

describe('ChangeSetTracker', () => {
  it('reports a removal-only edit, mapped from the DSH wire shape, as deleted', async () => {
    // The pinned DSH `edit` result carries `newText: ''` for a hunk that only
    // removes lines. The chain that has to keep it is mapper -> tracker: if
    // any layer filters an empty text out, the file disappears from the review
    // instead of being reported as deleted.
    const event = rc6Mapper.event('tool/result', {
      sessionId: 'session-1',
      data: {
        callId: 'call-removal',
        name: 'edit',
        status: 'completed',
        view: {
          for: 'result',
          view: {
            card: 'diff',
            title: 'Edit src/main.ts',
            diffs: [{ path: 'src/main.ts', oldText: 'const removed = 1', newText: '' }],
          },
        },
      },
    })
    if (event.type !== 'tool.updated') throw new Error(`Expected tool.updated, got ${event.type}`)

    const tracker = new ChangeSetTracker({ now: () => 1_000 })
    await tracker.observeNow(observation(event.tool, 1))
    const changes = await tracker.list({ sessionId: 'session-1' })

    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({
      relativePath: 'src/main.ts',
      status: 'deleted',
      evidence: 'structuredToolSuccess',
      additions: 0,
      deletions: 1,
      diffAvailable: true,
      diffs: [{ oldText: 'const removed = 1', newText: '' }],
    })
  })

  it('aggregates structured proposals and promotes only a hash-matched success', async () => {
    const updates: string[] = []
    const proposedHash = 'a'.repeat(64)
    const tracker = new ChangeSetTracker({
      now: () => 1_000,
      observeChangePath: () => Promise.resolve({ kind: 'hash', hash: proposedHash }),
      onChange: (change) => updates.push(`${change.applicationState}:${change.evidence}`),
    })

    await tracker.observeNow(observation(diffTool('running', 'call'), 1))
    let changes = await tracker.list({ sessionId: 'session-1' })
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({
      status: 'modified',
      evidence: 'structuredProposal',
      applicationState: 'proposed',
      additions: 1,
      deletions: 1,
      diffAvailable: true,
    })

    await tracker.observeNow(
      observation(diffTool('completed', 'result', { metadata: { proposalNewHash: proposedHash } }), 2),
    )
    changes = await tracker.list()
    expect(changes[0]).toMatchObject({
      evidence: 'structuredToolSuccess',
      applicationState: 'appliedObserved',
      observedHash: proposedHash,
    })
    expect(updates).toEqual([
      'proposed:structuredProposal',
      'proposed:structuredToolSuccess',
      'appliedObserved:structuredToolSuccess',
    ])
  })

  it('keeps every hunk of a multi-hunk edit instead of only the last one', async () => {
    // The host computes one diff per applied hunk (`computeHunkDiffs`, three
    // context lines each), so a scattered `replace_all` arrives as a list. The
    // review keyed candidates by path and kept the last entry, losing every
    // earlier hunk from the diff text and the line totals — and because a
    // trailing pure-insertion hunk states `oldText: null`, it also relabelled a
    // modification of an existing file as an addition of a new one.
    const resultEvent = rc6Mapper.event('tool/result', {
      sessionId: 'session-1',
      data: {
        callId: 'call-scattered',
        name: 'edit',
        status: 'completed',
        message: { content: [{ type: 'text', text: 'Edited src/main.ts' }] },
        meta: {
          diffs: [
            {
              path: 'src/main.ts',
              oldText: 'a\nb\nc\nold\nd\ne\nf',
              newText: 'a\nb\nc\nnew\nd\ne\nf',
            },
            { path: 'src/main.ts', oldText: null, newText: 'inserted' },
          ],
        },
      },
    })
    if (resultEvent.type !== 'tool.updated') throw new Error(`Expected tool.updated, got ${resultEvent.type}`)

    const tracker = new ChangeSetTracker({ now: () => 1_000 })
    await tracker.observeNow(observation(resultEvent.tool, 1))
    const [change] = await tracker.list({ sessionId: 'session-1' })

    expect(change).toMatchObject({
      relativePath: 'src/main.ts',
      status: 'modified',
      evidence: 'structuredToolSuccess',
      additions: 8,
      deletions: 7,
      diffAvailable: true,
    })
    expect(change?.diffs).toEqual([
      { oldText: 'a\nb\nc\nold\nd\ne\nf', newText: 'a\nb\nc\nnew\nd\ne\nf' },
      { oldText: null, newText: 'inserted' },
    ])

    const detail = await tracker.get(change!.changeId)
    expect(detail.redactedDiff?.split('\n')).toEqual([
      '- a',
      '- b',
      '- c',
      '- old',
      '- d',
      '- e',
      '- f',
      '+ a',
      '+ b',
      '+ c',
      '+ new',
      '+ d',
      '+ e',
      '+ f',
      '⋯',
      '+ inserted',
    ])
  })

  it('keeps location-only mutation evidence and ignores malformed or non-mutation locations', async () => {
    const tracker = new ChangeSetTracker({ now: () => 1_000 })
    await tracker.observeNow(
      observation(
        {
          id: 'location-tool',
          name: 'edit',
          category: 'edit',
          title: 'Edit location',
          status: 'completed',
          locations: [
            { path: 'src/valid.ts', line: 4 },
            { path: '../escape.ts', line: 5 },
            { path: 'src\\foreign.ts', line: -1 },
          ],
          metadata: {},
        },
        5,
      ),
    )
    await tracker.observeNow(
      observation(
        {
          id: 'read-tool',
          name: 'read',
          category: 'read',
          title: 'Read location',
          status: 'completed',
          locations: [{ path: 'src/read.ts', line: 1 }],
          metadata: {},
        },
        6,
      ),
    )

    const changes = await tracker.list()
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({
      relativePath: 'src/valid.ts',
      status: 'unknown',
      evidence: 'structuredLocationOnly',
      applicationState: 'unknown',
      diffAvailable: false,
      locations: [{ path: 'src/valid.ts', line: 4 }],
    })
  })

  it('separates failed evidence, review state, detail bounds and list filters', async () => {
    const tracker = new ChangeSetTracker({ now: () => 2_000 })
    await tracker.observeNow(
      observation(
        diffTool('failed', 'result', {
          id: 'failed-tool',
          metadata: { interactionId: 'interaction-1' },
          locations: [{ path: 'src/failure.ts', line: 8 }],
          presentation: {
            phase: 'result',
            card: 'diff',
            title: 'Failed edit',
            diffs: [{ path: 'src/failure.ts', oldText: 'before', newText: 'after' }],
          },
        }),
        7,
      ),
    )
    const change = (await tracker.list({ status: 'modified' }))[0]
    expect(change).toBeDefined()
    const reviewed = await tracker.markReviewed(change!.changeId, 'viewed')
    expect(reviewed.reviewState).toBe('viewed')
    const detail = await tracker.get(change!.changeId)
    expect(detail.redactedDiff).toContain('- before')
    expect(detail.diffTruncated).toBe(false)
    expect((await tracker.list({ cursor: '1' })).length).toBe(0)
    expect((await tracker.list({ status: 'deleted' })).length).toBe(0)
  })

  it('filters structured events by the authoritative session workspace', async () => {
    const events = eventSource()
    const tracker = new ChangeSetTracker({
      resolveSessionWorkspaceFolderId: (_backend, sessionId) =>
        Promise.resolve(sessionId === 'session-1' ? 'workspace-1' : 'workspace-2'),
    })
    tracker.attach(backend(events, 1), () => 'workspace-1')
    events.emit({
      type: 'tool.updated',
      sessionId: 'session-1',
      sequence: 1,
      tool: diffTool('running', 'call'),
    })
    events.emit({
      type: 'tool.updated',
      sessionId: 'session-2',
      sequence: 2,
      tool: diffTool('running', 'call', { id: 'tool-2' }),
    })
    await vi.waitFor(async () => expect(await tracker.list()).toHaveLength(1))
    expect((await tracker.list())[0]?.sessionId).toBe('session-1')
  })

  it('drops a host path the workspace hook cannot fit and never stores it raw', async () => {
    const unfittable = new ChangeSetTracker({ now: () => 1_000, toWorkspaceRelativePath: () => undefined })
    await unfittable.observeNow(observation(absoluteDiffTool(), 12))
    expect(await unfittable.list()).toHaveLength(0)

    // A hook answering outside the canonical shape is a Host bug, not a licence
    // to store a path the renderer cannot resolve against its workspace.
    for (const answer of ['D:\\ws\\src\\main.ts', '../../escape.ts', '/etc/passwd', '']) {
      const leaking = new ChangeSetTracker({
        now: () => 1_000,
        toWorkspaceRelativePath: () => answer,
      })
      await leaking.observeNow(observation(absoluteDiffTool(), 13))
      expect(await leaking.list(), `hook answer ${answer}`).toHaveLength(0)
    }
  })

  it('fits a rename source so a host-absolute move stays a rename', async () => {
    const tracker = new ChangeSetTracker({
      now: () => 1_000,
      toWorkspaceRelativePath: (_workspaceFolderId, hostPath) =>
        hostPath.endsWith('new.ts') ? 'src/new.ts' : hostPath.endsWith('old.ts') ? 'src/old.ts' : undefined,
    })
    await tracker.observeNow(
      observation(
        diffTool('completed', 'result', {
          metadata: { previousRelativePath: 'D:\\ws\\src\\old.ts' },
          presentation: {
            phase: 'result',
            card: 'diff',
            title: 'Move src/old.ts to src/new.ts',
            diffs: [{ path: 'D:\\ws\\src\\new.ts', oldText: null, newText: 'moved' }],
          },
        }),
        16,
      ),
    )

    const [change] = await tracker.list()
    expect(change).toMatchObject({
      relativePath: 'src/new.ts',
      previousRelativePath: 'src/old.ts',
      status: 'renamed',
    })
  })
})

it('does not attribute an unowned session snapshot to the current workspace', async () => {
  const events = eventSource()
  const resolve = vi.fn(() => Promise.resolve(undefined))
  const summary = vi.fn()
  const live = {
    ...backend(events, 1),
    sessions: { get: vi.fn().mockResolvedValue({ id: 'other', cwd: '/outside' }) },
    workspaceChanges: { summary },
  } as unknown as DshBackend
  const tracker = new ChangeSetTracker({ resolveSessionWorkspaceFolderId: resolve })
  tracker.attach(live, () => 'workspace-1')
  events.emit({ type: 'unknown', name: 'workspace/changes', sessionId: 'other', sequence: 8, payload: {} })
  await vi.waitFor(() => expect(resolve).toHaveBeenCalled())
  expect(summary).not.toHaveBeenCalled()
  expect(await tracker.list()).toEqual([])
  tracker.dispose()
})

it('reports unavailable authoritative changes instead of a successful empty refresh', async () => {
  const tracker = new ChangeSetTracker()
  const live = backend(eventSource(), 1)
  tracker.attach(live, () => 'workspace-1')
  try {
    await expect(tracker.refreshAuthoritative(live, 'session-1', 'workspace-1')).resolves.toBe(false)
  } finally {
    tracker.dispose()
  }
})

describe('Changes history refresh', () => {
  function fixture(initialHead = 2): {
    live: DshBackend
    tracker: ChangeSetTracker
    get: Mock
    history: Mock<(sessionId: string, before: number | undefined) => Promise<SessionHistoryPage>>
    summary: Mock<WorkspaceChangeSource['summary']>
    next: () => void
    refresh: (signal?: AbortSignal) => Promise<boolean>
  } {
    const announcement = (sequence: number): SessionHistoryEvent => ({
      sequence,
      time: '2026-12-07T00:00:00.000Z',
      event: { type: 'unknown', name: 'workspace/changes', sessionId: 'session-1', sequence, payload: {} },
    })
    const page = (sequence: number, hasMore: boolean): SessionHistoryPage => ({
      events: [announcement(sequence)],
      hasMore,
      beforeSequence: sequence,
    })
    let head = initialHead
    const history = vi.fn((_sessionId: string, before: number | undefined) =>
      Promise.resolve(before === undefined ? page(head, true) : page(before - 1, before > 2)),
    )
    const get = vi.fn()
    const summary = vi.fn<WorkspaceChangeSource['summary']>((_sessionId, sequence) =>
      Promise.resolve({
        turn: sequence,
        total: 1,
        files: [{ path: 'file-' + sequence, additions: 1, deletions: 0, diffAvailable: true }],
      }),
    )
    const live = {
      ...backend(eventSource(), 1),
      sessions: { get, history },
      workspaceChanges: { summary },
    } as unknown as DshBackend
    const tracker = new ChangeSetTracker()
    tracker.attach(live, () => 'workspace-1')
    return {
      live,
      tracker,
      get,
      history,
      summary,
      next: () => {
        head += 1
      },
      refresh: (signal?: AbortSignal) =>
        tracker.refreshAuthoritative(live, 'session-1', 'workspace-1', signal, {}),
    }
  }

  it('recovers old changes once and reads newly appended announcements on reopen', async () => {
    const { tracker, refresh, history, summary, get, next } = fixture()
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(history.mock.calls.map((args) => args[1])).toEqual([undefined, 2])
      expect(summary.mock.calls.map((args) => args[1])).toEqual([2, 1])
      expect(get).not.toHaveBeenCalled()
      const first = await tracker.list()
      await tracker.markReviewed(first[0]!.changeId, 'viewed')

      history.mockClear()
      summary.mockClear()
      await expect(refresh()).resolves.toBe(true)
      expect(history.mock.calls.map((args) => args[1])).toEqual([undefined])
      expect(summary).not.toHaveBeenCalled()

      history.mockClear()
      next()
      next()
      await expect(refresh()).resolves.toBe(true)
      expect(history.mock.calls.map((args) => args[1])).toEqual([undefined, 4, 3])
      expect(summary.mock.calls.map((args) => args[1])).toEqual([4, 3])
      const changes = await tracker.list()
      expect(changes.map((change) => change.relativePath).sort()).toEqual([
        'file-1',
        'file-2',
        'file-3',
        'file-4',
      ])
      expect(changes.find((change) => change.changeId === first[0]!.changeId)?.reviewState).toBe('viewed')
    } finally {
      tracker.dispose()
    }
  })

  it('reuses an unchanged bounded window and rescans when the cut advances', async () => {
    const { tracker, refresh, history, summary, next } = fixture(150)
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(history).toHaveBeenCalledTimes(100)
      expect(summary).toHaveBeenCalledTimes(100)
      const rows = await tracker.list()

      history.mockClear()
      summary.mockClear()
      await expect(refresh()).resolves.toBe(true)
      expect(history).toHaveBeenCalledTimes(1)
      expect(summary).not.toHaveBeenCalled()
      expect(await tracker.list()).toEqual(rows)

      history.mockClear()
      next()
      await expect(refresh()).resolves.toBe(true)
      expect(history).toHaveBeenCalledTimes(100)
      expect(await tracker.list()).toContainEqual(expect.objectContaining({ relativePath: 'file-151' }))
    } finally {
      tracker.dispose()
    }
  })

  it('retries incomplete scans and discards previous coverage on reconnect', async () => {
    const { tracker, live, refresh, history, summary } = fixture()
    try {
      summary.mockRejectedValueOnce(new Error('summary temporarily unavailable'))
      await expect(refresh()).resolves.toBe(false)

      history.mockClear()
      const control = new AbortController()
      history.mockImplementationOnce(() => {
        control.abort()
        return Promise.resolve({ events: [], hasMore: false })
      })
      await expect(refresh(control.signal)).rejects.toBeDefined()

      history.mockClear()
      await expect(refresh()).resolves.toBe(true)
      expect(history.mock.calls.map((args) => args[1])).toEqual([undefined, 2])

      history.mockClear()
      tracker.attach(live, () => 'workspace-1')
      await expect(refresh()).resolves.toBe(true)
      expect(history.mock.calls.map((args) => args[1])).toEqual([undefined, 2])
    } finally {
      tracker.dispose()
    }
  })
})
