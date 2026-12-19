import { describe, expect, it, vi } from 'vitest'

import type { DshTransport } from '../src/contracts.js'
import { Rc6SessionRepository } from '../src/repositories/session-repository.js'
import type { SessionHistoryTiming } from '../src/repositories/session-repository.js'

function historyTransport(passiveReads: boolean): DshTransport {
  return {
    sessionPassiveReads: passiveReads,
    request: <TResponse>(method: string) => {
      if (method !== 'session.history') throw new Error(`unexpected RPC ${method}`)
      return Promise.resolve({
        result: {
          ok: true,
          value: {
            events: [
              {
                event: {
                  type: 'request/header',
                  seq: 1,
                  time: 1_000,
                  data: { header: { config: { provider: 'fixture', model: 'fixture-model' } } },
                },
              },
            ],
            hasMore: false,
          },
        },
      } as TResponse)
    },
    remoteRequest: () => Promise.reject(new Error('unexpected Remote request')),
    openEventStream: async function* () {},
    close: () => Promise.resolve(),
  }
}

describe('Rc6SessionRepository session.open timing', () => {
  it.each([false, true])(
    'reports rpc, decode, compaction and re-baseline only for open (passive %s)',
    async (passiveReads) => {
      const timings: SessionHistoryTiming[] = []
      const onSessionOpen = vi.fn()
      const repository = new Rc6SessionRepository(historyTransport(passiveReads), undefined, undefined, {
        onSessionOpen,
        onReadTiming: (timing) => timings.push(timing),
      })

      await expect(repository.get('session-1')).resolves.toMatchObject({ id: 'session-1' })
      expect(timings).toEqual([])

      await expect(repository.open('session-1')).resolves.toMatchObject({ id: 'session-1' })
      expect(onSessionOpen).toHaveBeenCalledExactlyOnceWith('session-1')
      expect(timings.map((timing) => timing.phase)).toEqual([
        'session-open.history-rpc',
        'session-open.history-decode',
        'session-open.history-compact',
        'session-open.rebaseline',
      ])
      for (const timing of timings) {
        expect(Number.isInteger(timing.durationMs)).toBe(true)
        expect(timing.durationMs).toBeGreaterThanOrEqual(0)
      }
    },
  )

  it('completes the open when the timing callback throws', async () => {
    const repository = new Rc6SessionRepository(historyTransport(false), undefined, undefined, {
      onSessionOpen: () => undefined,
      onReadTiming: () => {
        throw new Error('timing failed')
      },
    })

    await expect(repository.open('session-1')).resolves.toMatchObject({ id: 'session-1' })
  })

  it('omits the re-baseline timing when the caller defers the follow stream', async () => {
    const timings: SessionHistoryTiming[] = []
    const onSessionOpen = vi.fn()
    const repository = new Rc6SessionRepository(historyTransport(false), undefined, undefined, {
      onSessionOpen,
      onReadTiming: (timing) => timings.push(timing),
    })

    await expect(repository.open('session-1', undefined, { deferFollow: true })).resolves.toMatchObject({
      id: 'session-1',
    })
    expect(onSessionOpen).not.toHaveBeenCalled()
    expect(timings.map((timing) => timing.phase)).toEqual([
      'session-open.history-rpc',
      'session-open.history-decode',
      'session-open.history-compact',
    ])
  })
})
