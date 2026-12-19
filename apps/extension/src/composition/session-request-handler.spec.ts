import { describe, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({ workspace: { isTrusted: true } }))

import { createSessionRequestHandler } from './session-request-handler.js'
import type { SessionOpenTimingRecord } from './session-open-timing.js'
import { TranscriptWindowService } from '../view/transcript-window.js'

function fixture(
  options: {
    readonly retries?: number
    readonly reporter?: (timing: SessionOpenTimingRecord) => void
    readonly read?: () => Promise<{ readonly id: string }>
    readonly install?: () => unknown
    readonly refreshSession?: () => Promise<void>
  } = {},
): {
  readonly handler: ReturnType<typeof createSessionRequestHandler>
  readonly timings: SessionOpenTimingRecord[]
  readonly transcript: {
    readonly begin: ReturnType<typeof vi.fn>
    readonly needsRefresh: ReturnType<typeof vi.fn>
    readonly restart: ReturnType<typeof vi.fn>
    readonly install: ReturnType<typeof vi.fn>
    readonly cancel: ReturnType<typeof vi.fn>
  }
  readonly requireCurrentWorkspaceSession: ReturnType<typeof vi.fn>
  readonly refreshSession: ReturnType<typeof vi.fn>
} {
  const timings: SessionOpenTimingRecord[] = []
  let remainingRetries = options.retries ?? 0
  const transcript = {
    begin: vi.fn(() => 1),
    needsRefresh: vi.fn(() => remainingRetries-- > 0),
    restart: vi.fn(),
    install: vi.fn(
      options.install ?? (() => ({ nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], hasMore: false })),
    ),
    cancel: vi.fn(),
  }
  const requireCurrentWorkspaceSession = vi.fn(() =>
    options.read === undefined ? Promise.resolve({ id: 's' }) : options.read(),
  )
  const refreshSession = vi.fn(options.refreshSession ?? (() => Promise.resolve()))
  const handler = createSessionRequestHandler({
    transcript,
    requireCurrentWorkspaceSession,
    backendService: { requireBackend: () => ({ events: { refreshSession } }) },
    workspaceFolderIdForSession: () => undefined,
    publicValue: (value: unknown) => value,
    reportOpenTiming: (timing: SessionOpenTimingRecord) => {
      timings.push(timing)
      options.reporter?.(timing)
    },
  } as never)
  return { handler, timings, transcript, requireCurrentWorkspaceSession, refreshSession }
}

const openRequest = {
  type: 'session.open',
  requestId: 'open-1',
  payload: { sessionId: 's' },
} as never

describe('session.open handler timings', () => {
  it('reports total, scope-read, retry-loop count and transcript install count', async () => {
    const { handler, timings, requireCurrentWorkspaceSession, transcript } = fixture({ retries: 2 })

    await expect(handler(openRequest, new AbortController().signal, () => undefined)).resolves.toMatchObject({
      id: 's',
      history: [],
    })

    expect(requireCurrentWorkspaceSession).toHaveBeenCalledTimes(3)
    expect(transcript.install).toHaveBeenCalledOnce()
    expect(timings.filter((timing) => timing.phase === 'session-open.scope-read')).toHaveLength(3)
    expect(timings.find((timing) => timing.phase === 'session-open.retry-loop')).toMatchObject({
      count: 2,
    })
    expect(timings.find((timing) => timing.phase === 'session-open.transcript-install')).toMatchObject({
      count: 3,
    })
    expect(timings.find((timing) => timing.phase === 'session-open.rebaseline')).toBeDefined()
    expect(timings.find((timing) => timing.phase === 'session-open.total')).toBeDefined()
    for (const timing of timings) {
      expect(Number.isInteger(timing.durationMs)).toBe(true)
      expect(timing.durationMs).toBeGreaterThanOrEqual(0)
      expect(timing.requestType).toBe('session.open')
    }
  })

  it('never lets a failing timing reporter break or change the open result', async () => {
    const { handler } = fixture({
      reporter: () => {
        throw new Error('timing failed')
      },
    })

    await expect(handler(openRequest, new AbortController().signal, () => undefined)).resolves.toMatchObject({
      id: 's',
      history: [],
    })
  })

  it('defers the follow baseline until after install and reuses one open retry snapshot', async () => {
    const order: string[] = []
    const { handler, requireCurrentWorkspaceSession, refreshSession } = fixture({
      retries: 2,
      read: () => {
        order.push('read')
        return Promise.resolve({ id: 's' })
      },
      install: () => {
        order.push('install')
        return { nodes: [{ id: 'a' }], hasMore: false }
      },
      refreshSession: () => {
        order.push('rebaseline')
        return Promise.resolve()
      },
    })

    await handler(openRequest, new AbortController().signal, () => undefined)

    expect(order).toEqual(['read', 'read', 'read', 'install', 'rebaseline'])
    expect(requireCurrentWorkspaceSession).toHaveBeenCalledTimes(3)
    const snapshots = requireCurrentWorkspaceSession.mock.calls.map(
      (call) => (call[2] as { readonly openRetry?: object }).openRetry,
    )
    expect(snapshots.every((snapshot) => snapshot === snapshots[0])).toBe(true)
    for (const call of requireCurrentWorkspaceSession.mock.calls)
      expect(call[2]).toMatchObject({ refresh: 'open', deferFollow: true })
    expect(refreshSession).toHaveBeenCalledExactlyOnceWith('s')
  })

  it('installs an open once when a follow replay arrives during the history read', async () => {
    const refreshSession = vi.fn(() => Promise.resolve())
    const transcript = new TranscriptWindowService({
      read: () => Promise.resolve({ events: [], hasMore: false }),
      publicValue: (value) => value,
      post: () => Promise.resolve(true),
      refresh: () => refreshSession(),
    })
    const requireCurrentWorkspaceSession = vi.fn(() => {
      for (let seq = 1; seq <= 300; seq++)
        transcript.accept({
          type: 'turn.started',
          sessionId: 's',
          turn: 1,
          sequence: seq,
          replayed: true,
        })
      return Promise.resolve({ id: 's', history: [], historyHasMore: false })
    })
    const handler = createSessionRequestHandler({
      transcript,
      requireCurrentWorkspaceSession,
      backendService: { requireBackend: () => ({ events: { refreshSession } }) },
      workspaceFolderIdForSession: () => undefined,
      publicValue: (value: unknown) => value,
    } as never)

    await expect(handler(openRequest, new AbortController().signal, () => undefined)).resolves.toMatchObject({
      id: 's',
      history: [],
    })
    expect(requireCurrentWorkspaceSession).toHaveBeenCalledOnce()
    expect(refreshSession).toHaveBeenCalledOnce()
    transcript.dispose()
  })

  it('skips the follow rebaseline when the open selection was superseded', async () => {
    const { handler, refreshSession } = fixture()
    let checks = 0
    await handler(openRequest, new AbortController().signal, () => {
      checks += 1
      if (checks >= 3) throw new Error('superseded')
    })
    expect(checks).toBe(3)
    expect(refreshSession).not.toHaveBeenCalled()
  })

  it('keeps the installed window when the follow rebaseline fails', async () => {
    const { handler } = fixture({
      refreshSession: () => Promise.reject(new Error('follow stream failed')),
    })
    await expect(handler(openRequest, new AbortController().signal, () => undefined)).resolves.toMatchObject({
      id: 's',
      history: [],
    })
  })
})
