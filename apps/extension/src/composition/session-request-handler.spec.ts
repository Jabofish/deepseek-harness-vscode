import { describe, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({ workspace: { isTrusted: true } }))

import { createSessionRequestHandler } from './session-request-handler.js'
import type { SessionOpenTimingRecord } from './session-open-timing.js'

function fixture(
  options: { readonly retries?: number; readonly reporter?: (timing: SessionOpenTimingRecord) => void } = {},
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
} {
  const timings: SessionOpenTimingRecord[] = []
  let remainingRetries = options.retries ?? 0
  const transcript = {
    begin: vi.fn(() => 1),
    needsRefresh: vi.fn(() => remainingRetries-- > 0),
    restart: vi.fn(),
    install: vi.fn(() => ({ nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], hasMore: false })),
    cancel: vi.fn(),
  }
  const requireCurrentWorkspaceSession = vi.fn(() => Promise.resolve({ id: 's' }))
  const handler = createSessionRequestHandler({
    transcript,
    requireCurrentWorkspaceSession,
    workspaceFolderIdForSession: () => undefined,
    publicValue: (value: unknown) => value,
    reportOpenTiming: (timing: SessionOpenTimingRecord) => {
      timings.push(timing)
      options.reporter?.(timing)
    },
  } as never)
  return { handler, timings, transcript, requireCurrentWorkspaceSession }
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
})
