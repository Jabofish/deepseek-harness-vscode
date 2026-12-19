import { describe, expect, it, vi, type Mock } from 'vitest'
import { AppError } from '@dsh-vscode/domain'
import type {
  AsyncEventSource,
  BackendEvent,
  ChangeObservation,
  DshBackend,
  FeatureEventIdentity,
  SessionHistoryEvent,
  SessionHistoryPage,
  SessionHistoryQueryOptions,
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
  function pagedFixture(
    total: number,
    options: { sparse?: boolean; heavy?: boolean; capped?: boolean; interval?: number } = {},
  ): {
    tracker: ChangeSetTracker
    live: DshBackend
    history: Mock<
      (
        sessionId: string,
        before: number | undefined,
        signal?: AbortSignal,
        query?: SessionHistoryQueryOptions,
      ) => Promise<SessionHistoryPage>
    >
    summary: Mock<WorkspaceChangeSource['summary']>
    get: Mock
    refresh: (signal?: AbortSignal) => Promise<boolean>
    sizes: () => number[]
    append: () => void
  } {
    let head = total
    const factor = options.sparse === true ? 2 : 1
    const largeDiff = 'x'.repeat(20_000)
    const heavyTool = diffTool('completed', 'result', {
      presentation: {
        phase: 'result',
        card: 'diff',
        title: 'Edit file',
        diffs: [{ path: 'src/main.ts', oldText: largeDiff, newText: largeDiff }],
      },
    })
    const history = vi.fn(
      (
        _sessionId: string,
        before: number | undefined,
        _signal?: AbortSignal,
        query?: SessionHistoryQueryOptions,
      ): Promise<SessionHistoryPage> => {
        const requested = query?.pageSize ?? 50
        const size = options.capped === true ? Math.min(requested, 50) : requested
        const end = before === undefined ? head : Math.ceil(before / factor) - 1
        const start = Math.max(1, end - size + 1)
        const events: SessionHistoryEvent[] = []
        for (let ordinal = start; ordinal <= end; ordinal += 1) {
          const sequence = ordinal * factor
          events.push({
            sequence,
            time: '2026-12-07T00:00:00.000Z',
            event:
              options.heavy === true
                ? { type: 'tool.updated', sessionId: 'session-1', tool: heavyTool }
                : ordinal % (options.interval ?? 17) === 0
                  ? {
                      type: 'unknown',
                      name: 'workspace/changes',
                      sessionId: 'session-1',
                      sequence,
                      payload: {},
                    }
                  : {
                      type: 'message.completed',
                      sessionId: 'session-1',
                      messageId: String(ordinal),
                      markdown: 'ok',
                    },
          })
        }
        return Promise.resolve({
          events,
          hasMore: start > 1,
          beforeSequence: start * factor,
          coveredSequenceRanges:
            factor === 1
              ? [{ from: start, to: end }]
              : events.map(({ sequence }) => ({ from: sequence, to: sequence })),
        } satisfies SessionHistoryPage)
      },
    )
    const summary = vi.fn<WorkspaceChangeSource['summary']>((_sessionId, sequence) =>
      Promise.resolve({
        turn: sequence,
        total: 1,
        files: [{ path: `file-${sequence}`, additions: 1, deletions: 0, diffAvailable: true }],
      }),
    )
    const get = vi.fn((): Promise<{ cwd: undefined }> => Promise.resolve({ cwd: undefined }))
    const live = {
      ...backend(eventSource(), 1),
      sessions: { get, history },
      workspaceChanges: { summary },
    } as unknown as DshBackend
    const tracker = new ChangeSetTracker()
    tracker.attach(live, () => 'workspace-1')
    const refresh = (signal?: AbortSignal): Promise<boolean> =>
      tracker.refreshAuthoritative(live, 'session-1', 'workspace-1', signal, {})
    const sizes = (): number[] => history.mock.calls.map((call) => call[3]?.pageSize ?? 50)
    return {
      tracker,
      live,
      history,
      summary,
      get,
      refresh,
      sizes,
      append: (): void => {
        head += 1
      },
    }
  }

  it.each([false, true])('preserves standard window order with changes, sparse=%s', async (sparse) => {
    const total = 1257
    const { tracker, live, history, summary, get, refresh, sizes } = pagedFixture(total, { sparse })
    const expected: number[] = []
    for (let end = total; end > 0; end -= 50) {
      for (let ordinal = Math.max(1, end - 49); ordinal <= end; ordinal += 1) {
        if (ordinal % 17 === 0) expected.push(ordinal * (sparse ? 2 : 1))
      }
    }
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(sizes().every((size) => size === 50)).toBe(true)
      expect(history).toHaveBeenCalledTimes(26)
      expect(summary.mock.calls.map((call) => call[1])).toEqual(expected)
      expect((await tracker.list()).map((change) => change.relativePath).sort()).toEqual(
        expected.map((sequence) => `file-${sequence}`).sort(),
      )

      history.mockClear()
      summary.mockClear()
      await expect(refresh()).resolves.toBe(true)
      expect(sizes()).toEqual([50])
      expect(summary).not.toHaveBeenCalled()

      history.mockClear()
      await expect(tracker.refreshAuthoritative(live, 'session-1', 'workspace-1')).resolves.toBe(true)
      expect(get).toHaveBeenCalledTimes(1)
      expect(summary.mock.calls.map((call) => call[1])).toEqual(expected)
    } finally {
      tracker.dispose()
    }
  })

  it('rechecks the original window when an enlarged page contains changes', async () => {
    const { tracker, history, summary, refresh, sizes } = pagedFixture(1257, { interval: 1100 })
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(sizes().slice(0, 5)).toEqual([50, 50, 100, 50, 50])
      expect(history.mock.calls[2]![1]).toBe(history.mock.calls[3]![1])
      expect(
        sizes()
          .slice(3)
          .every((size) => size === 50),
      ).toBe(true)
      expect(summary.mock.calls.map((call) => call[1])).toEqual([1100])
    } finally {
      tracker.dispose()
    }
  })

  it.each([false, true])('sizes message-aligned pages with surrounding events, dense=%s', async (dense) => {
    const { tracker, history, summary, refresh, sizes } = pagedFixture(0, { interval: 0 })
    const records: SessionHistoryEvent[] = []
    const markdown = 'x'.repeat(dense ? 110_000 : 240)
    const push = (event: BackendEvent): void => {
      records.push({ sequence: records.length + 1, time: '2026-12-07T00:00:00.000Z', event })
    }
    for (let turn = 1; turn <= 1200; turn += 1) {
      push({ type: 'turn.started', sessionId: 'session-1', turn })
      push({ type: 'message.user', sessionId: 'session-1', messageId: `u-${turn}`, markdown: 'task' })
      push({ type: 'step.started', sessionId: 'session-1', turn, step: 1 })
      push({ type: 'session.configuration', sessionId: 'session-1', patch: {} })
      push({ type: 'message.completed', sessionId: 'session-1', messageId: `a-${turn}`, markdown })
      push({ type: 'step.ended', sessionId: 'session-1', turn, step: 1 })
      push({ type: 'turn.ended', sessionId: 'session-1', turn, reason: 'completed' })
    }
    history.mockImplementation((_id, before, _signal, query) => {
      const end = before === undefined ? records.length : before - 1
      const limit = query?.pageSize ?? 50
      let count = 0
      let start = 0
      for (let index = end - 1; index >= 0; index -= 1) {
        const event = records[index]!.event
        if (event.type === 'message.user' || event.type === 'message.completed') count += 1
        if (count === limit) {
          start = index
          break
        }
      }
      return Promise.resolve({
        events: records.slice(start, end),
        hasMore: start > 0,
        beforeSequence: start + 1,
        coveredSequenceRanges: [{ from: start + 1, to: end }],
      })
    })
    try {
      await expect(refresh()).resolves.toBe(true)
      if (dense) {
        expect(sizes()).toEqual(Array.from({ length: 49 }, () => 50))
      } else {
        expect(sizes().slice(0, 6)).toEqual([50, 50, 100, 200, 400, 500])
        expect(history.mock.calls.length).toBeLessThan(10)
      }
      expect(summary).not.toHaveBeenCalled()
    } finally {
      tracker.dispose()
    }
  })

  it('keeps standard pages for large nested tool diffs', async () => {
    const { tracker, refresh, sizes } = pagedFixture(650, { heavy: true })
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(sizes()).toEqual(Array.from({ length: 13 }, () => 50))
    } finally {
      tracker.dispose()
    }
  })

  it('stops growing when an older host caps the requested window', async () => {
    const { tracker, refresh, sizes } = pagedFixture(650, { capped: true, interval: 0 })
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(sizes()).toEqual([50, 50, 100, ...Array.from({ length: 11 }, () => 50)])
    } finally {
      tracker.dispose()
    }
  })

  it.each(['rejected', 'shortened'])(
    'recovers the oldest announcement when the last enlarged window is %s',
    async (failure) => {
      const { tracker, history, summary, refresh, sizes } = pagedFixture(5000, { interval: 0 })
      const normal = history.getMockImplementation()!
      history.mockImplementation(async (...args) => {
        if (args[1] === 201 && args[3]?.pageSize === 200) {
          if (failure === 'shortened') return normal(args[0], args[1], args[2], { ...args[3], pageSize: 199 })
          throw new AppError({ code: 'CONTEXT_LIMIT', message: 'Window too large', retryable: false })
        }
        const page = await normal(...args)
        return {
          ...page,
          events: page.events.map((row): SessionHistoryEvent =>
            row.sequence === 1
              ? {
                  ...row,
                  event: { type: 'unknown', name: 'workspace/changes', sessionId: 'session-1', payload: {} },
                }
              : row,
          ),
        }
      })
      try {
        await expect(refresh()).resolves.toBe(true)
        expect(summary.mock.calls.map((call) => call[1])).toEqual([1])
        expect(sizes().slice(-5)).toEqual([200, 50, 50, 50, 50])
      } finally {
        tracker.dispose()
      }
    },
  )

  it('falls back once at the same cursor for a rejected enlarged window', async () => {
    const { tracker, history, refresh, sizes } = pagedFixture(650, { interval: 0 })
    const normal = history.getMockImplementation()!
    history.mockImplementation((...args) => {
      if ((args[3]?.pageSize ?? 50) > 50)
        return Promise.reject(
          new AppError({ code: 'INVALID_CONFIGURATION', message: 'Unsupported page size', retryable: false }),
        )
      return normal(...args)
    })
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(sizes()).toEqual([50, 50, 100, ...Array.from({ length: 11 }, () => 50)])
      expect(history.mock.calls[2]![1]).toBe(history.mock.calls[3]![1])
    } finally {
      tracker.dispose()
    }
  })

  it('does not retry an enlarged page after cancellation or permission denial', async () => {
    for (const cancelled of [false, true]) {
      const { tracker, history, refresh, sizes } = pagedFixture(650, { interval: 0 })
      const control = new AbortController()
      const normal = history.getMockImplementation()!
      history.mockImplementation((...args) => {
        if ((args[3]?.pageSize ?? 50) > 50) {
          if (cancelled) control.abort()
          return Promise.reject(
            new AppError({ code: 'PERMISSION_DENIED', message: 'Denied', retryable: false }),
          )
        }
        return normal(...args)
      })
      try {
        await expect(refresh(control.signal)).rejects.toMatchObject({
          code: cancelled ? 'REQUEST_CANCELLED' : 'PERMISSION_DENIED',
        })
        expect(sizes()).toEqual([50, 50, 100])
      } finally {
        tracker.dispose()
      }
    }
  })

  it('keeps the original total history budget for large light histories', async () => {
    const { tracker, history, summary, refresh, sizes } = pagedFixture(6001, { interval: 0 })
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(sizes().reduce((sum, size) => sum + size, 0)).toBe(5000)
      expect(history.mock.calls.length).toBeLessThanOrEqual(100)
      expect(summary.mock.calls.every((call) => call[1] > 1001)).toBe(true)
      history.mockClear()
      summary.mockClear()
      await expect(refresh()).resolves.toBe(true)
      expect(sizes()).toEqual([50])
      expect(summary).not.toHaveBeenCalled()
    } finally {
      tracker.dispose()
    }
  })

  it('reuses a truncated projection until the durable head changes', async () => {
    const { tracker, history, summary, refresh, sizes, append } = pagedFixture(1200, { interval: 2 })
    try {
      await expect(refresh()).resolves.toBe(true)
      expect(summary).toHaveBeenCalledTimes(600)
      const rows = await tracker.list()
      expect(rows).toHaveLength(200)
      history.mockClear()
      summary.mockClear()
      await expect(refresh()).resolves.toBe(true)
      expect(sizes()).toEqual([50])
      expect(summary).not.toHaveBeenCalled()
      expect(await tracker.list()).toEqual(rows)
      history.mockClear()
      append()
      await expect(refresh()).resolves.toBe(true)
      expect(history.mock.calls.length).toBeGreaterThan(1)
      expect(summary).toHaveBeenCalled()
    } finally {
      tracker.dispose()
    }
  })

  it('does not cache a scan invalidated by another session while awaiting a summary', async () => {
    const { tracker, live, history, summary, refresh } = pagedFixture(1200, { interval: 2 })
    const normal = summary.getMockImplementation()!
    let release!: () => void
    let notify!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      notify = resolve
    })
    summary.mockImplementationOnce(async (...args) => {
      notify()
      await gate
      return normal(...args)
    })
    try {
      const pending = refresh()
      await entered
      await expect(
        tracker.refreshAuthoritative(live, 'session-2', 'workspace-2', undefined, {}),
      ).resolves.toBe(true)
      release()
      await expect(pending).resolves.toBe(true)
      history.mockClear()
      await expect(refresh()).resolves.toBe(true)
      expect(history.mock.calls.length).toBeGreaterThan(1)
    } finally {
      release()
      tracker.dispose()
    }
  })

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
