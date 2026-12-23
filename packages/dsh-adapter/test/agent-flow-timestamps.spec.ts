import { describe, expect, it } from 'vitest'

import { normalizeEnvelope } from '../src/stream-envelopes.js'
import { rc6Mapper } from '../src/versions/rc6/mapper.js'
import {
  AGENT_FLOW_HISTORY_FIXTURE,
  AGENT_FLOW_PTC_TOOL_TIMELESS_EVENTS,
  AGENT_FLOW_PTC_TOOL_TIMESTAMP_EVENTS,
  AGENT_FLOW_TIMELESS_EVENTS,
  AGENT_FLOW_TIMESTAMP_EVENTS,
} from './fixtures/agent-flow-timestamps.js'

describe('agent flow event timestamp mapping', () => {
  it('maps event time onto turn, workflow and Agent Team domain events', () => {
    for (const fixture of AGENT_FLOW_TIMESTAMP_EVENTS) {
      const mapped = rc6Mapper.event(fixture.name, fixture.value)
      expect(mapped.type, fixture.name).not.toBe('unknown')
      expect(mapped.type, fixture.name).not.toBe('session.system')
      expect((mapped as { readonly time?: number }).time, fixture.name).toBe(fixture.time)
    }
  })

  it('never fabricates a time when the event omits or malforms it', () => {
    for (const fixture of AGENT_FLOW_TIMELESS_EVENTS) {
      const mapped = rc6Mapper.event(fixture.name, fixture.value)
      expect(mapped.type, fixture.name).not.toBe('unknown')
      expect(Object.hasOwn(mapped, 'time'), fixture.name).toBe(false)
    }
  })

  it('maps PTC and legacy code dispatch event time onto tool start and completion times', () => {
    for (const fixture of AGENT_FLOW_PTC_TOOL_TIMESTAMP_EVENTS) {
      const mapped = rc6Mapper.event(fixture.name, fixture.value)
      expect(mapped.type, fixture.name).toBe('tool.updated')
      const tool = (mapped as { readonly tool?: Record<string, unknown> }).tool
      expect(tool?.[fixture.field], fixture.name).toBe(new Date(fixture.time).toISOString())
    }
  })

  it('never fabricates a PTC or code dispatch tool time when it is missing or malformed', () => {
    for (const fixture of AGENT_FLOW_PTC_TOOL_TIMELESS_EVENTS) {
      const mapped = rc6Mapper.event(fixture.name, fixture.value)
      expect(mapped.type, fixture.name).toBe('tool.updated')
      const tool = (mapped as { readonly tool?: Record<string, unknown> }).tool
      expect(Object.hasOwn(tool ?? {}, fixture.field), fixture.name).toBe(false)
    }
  })

  it('keeps the mapped time on history rows and through the live envelope path', () => {
    const history = rc6Mapper.history(AGENT_FLOW_HISTORY_FIXTURE, 'session-1')
    expect(
      history.events.map((entry) => ({
        sequence: entry.sequence,
        type: entry.event.type,
        time: (entry.event as { readonly time?: number }).time,
        rowTime: entry.time,
      })),
    ).toEqual([
      { sequence: 1, type: 'turn.started', time: 1_000, rowTime: '1970-01-01T00:00:01.000Z' },
      { sequence: 2, type: 'workflow.started', time: 3_000, rowTime: '1970-01-01T00:00:03.000Z' },
      { sequence: 3, type: 'team.updated', time: 4_000, rowTime: '1970-01-01T00:00:04.000Z' },
    ])

    // Legacy history rows may name the time field `timestamp`; the mapped
    // domain event still receives the parsed epoch milliseconds.
    const legacy = rc6Mapper.history(
      {
        events: [
          {
            event: {
              type: 'turn/start',
              seq: 1,
              timestamp: 5_000,
              data: { turn: 1 },
            },
          },
        ],
        hasMore: false,
      },
      'session-1',
    )
    expect(legacy.events[0]?.event).toMatchObject({ type: 'turn.started', time: 5_000 })

    expect(
      normalizeEnvelope({
        type: 'session/event',
        sessionId: 'session-1',
        event: { type: 'turn/start', seq: 7, time: 6_000, data: { turn: 1 } },
      }),
    ).toMatchObject({ type: 'turn.started', sequence: 7, time: 6_000 })
  })
})
