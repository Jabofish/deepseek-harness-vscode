import { describe, expect, it, vi } from 'vitest'
import type { BackendEvent, SessionHistoryEvent, SessionHistoryPage } from '@dsh-vscode/domain'
import { TranscriptWindowService } from './transcript-window.js'
import { sanitizePublicValue } from './public-value.js'

const sessionId = 'paged-session'
const row = (sequence: number, event: BackendEvent): SessionHistoryEvent => ({
  sequence,
  time: '2026-12-23T00:00:00.000Z',
  event,
})

describe('Turn timing pagination', () => {
  it.each([false, true])(
    'recovers a split tool start without replacing its result (child: %s)',
    async (child) => {
      const tool = { id: 'call', name: 'read', category: 'read', title: 'Read', metadata: {} } as const
      const startedAt = '2026-12-23T00:00:00.000Z'
      const completedAt = '2026-12-23T00:00:01.250Z'
      const service = new TranscriptWindowService({
        read: () =>
          Promise.resolve({
            events: [
              row(10, { type: 'tool.updated', sessionId, tool: { ...tool, status: 'running', startedAt } }),
            ],
            hasMore: false,
          }),
        publicValue: (value) => sanitizePublicValue(value),
        post: () => Promise.resolve(true),
      })
      try {
        const result = { ...tool, status: 'completed', completedAt, outputSummary: 'result' } as const
        const current = service.installPage(
          sessionId,
          {
            events: [row(90, { type: 'tool.updated', sessionId, tool: result })],
            hasMore: true,
            beforeSequence: 50,
          },
          service.begin(sessionId, child),
        )
        const expanded = await service.navigate(
          sessionId,
          'older',
          current.revision,
          new AbortController().signal,
        )
        expect(expanded.nodes).toMatchObject([{ kind: 'tool', tool: { ...result, startedAt } }])
        expect(current.nodes[0]).not.toHaveProperty('tool.startedAt')
      } finally {
        service.dispose()
      }
    },
  )

  it('preserves turn.started when its timing record is split across transcript pages', async () => {
    const read = vi
      .fn<
        (
          sessionId: string,
          before: number | undefined,
          signal: AbortSignal,
          child: boolean,
        ) => Promise<SessionHistoryPage>
      >()
      .mockResolvedValue({
        events: [row(10, { type: 'turn.started', sessionId, turn: 1, time: 1_000, sequence: 10 })],
        hasMore: false,
      })
    const service = new TranscriptWindowService({
      read,
      publicValue: (value) => sanitizePublicValue(value),
      post: () => Promise.resolve(true),
    })
    try {
      const current = service.installPage(
        sessionId,
        {
          events: [
            row(90, {
              type: 'turn.ended',
              sessionId,
              turn: 1,
              reason: 'completed',
              time: 2_000,
              sequence: 90,
            }),
          ],
          hasMore: true,
          beforeSequence: 50,
        },
        service.begin(sessionId),
      )
      expect(current.turnTimings?.['1']).toEqual({ endedAt: 2_000, endReason: 'completed' })

      const expanded = await service.navigate(
        sessionId,
        'older',
        current.revision,
        new AbortController().signal,
      )

      expect(read).toHaveBeenCalledOnce()
      expect(expanded.turnTimings?.['1']).toEqual({
        startedAt: 1_000,
        endedAt: 2_000,
        endReason: 'completed',
      })
    } finally {
      service.dispose()
    }
  })
})
