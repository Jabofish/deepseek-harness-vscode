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
