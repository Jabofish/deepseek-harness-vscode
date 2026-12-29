import { describe, expect, it } from 'vitest'
import type { BackendEvent, SessionProjectionValues } from '@dsh-vscode/domain'
import { Alpha411VersionAdapter } from '../src/versions/alpha411/adapter.js'
import { Rc402VersionAdapter } from '../src/versions/rc402/adapter.js'
import { endpoint, transportOptions } from './support/contract-harness.js'

// dsh-v0.4.1-alpha.1 / c66d0951286d8351e85186dc50d660ae2703ba4c
// packages/core/agent-loop/src/inbox.ts (admittingProjectionDefinition, AdmittingWireState)
// packages/experimental/auto-review/src/types.ts (AutoReviewView)
// packages/api/session-controller/src/control.ts (SessionControlFrame)
const sessionId = 'fixture-session'
const admitting = {
  admitting: [
    {
      id: 'input',
      role: 'user',
      source: { kind: 'user', rpcId: 'pending' },
      content: [{ type: 'text', text: 'Private input' }],
    },
  ],
  settled: [{ id: 'previous', rpcId: 'earlier', outcome: 'committed', seq: 4 }],
}
const autoReview = {
  responses: [
    {
      kind: 'failed',
      message: 'assistant',
      seq: 5,
      time: 1005,
      calls: [{ callId: 'call', name: 'fixture' }],
      failure: { code: 'INVALID_VERDICT', message: 'Private failure' },
      attended: false,
    },
  ],
}
const inbox = { 'next-turn': [], 'next-step': [] }
const values = Object.freeze({ title: 'Visible', inbox, admitting, autoReview })
const visible = { title: 'Visible', inbox, todoList: null }

class ProjectionAdapter extends Alpha411VersionAdapter {
  public control(frame: unknown): BackendEvent[] {
    const frames = this.createTransportOptions(endpoint).normalizeControlFrame?.(frame)
    if (frames === undefined) throw new Error('Invalid control fixture')
    const normalize = this.createGlobalEventNormalizer()
    return frames.map((entry) => {
      const event = normalize(entry)
      if (event === undefined) throw new Error('Invalid projection envelope')
      return this.mapBackendEvent(event)
    })
  }

  public subscribed(): BackendEvent {
    return this.mapBackendEvent({
      type: 'session.subscribed',
      sessionId,
      lastSequence: 6,
      projection: { asOfSequence: 6, values },
    })
  }

  public read(): SessionProjectionValues {
    return this.mapProjectionValues(values)
  }
}

describe('0.4.1-alpha.1 private session projections', () => {
  const adapter = new ProjectionAdapter(transportOptions(globalThis.fetch))

  it('keeps the queue and projection cuts for every session on reconnect', () => {
    const projections = {
      [sessionId]: { asOfSeq: 6, values },
      other: { asOfSeq: 5, values: { autoReview } },
    }
    expect(adapter.control({ type: 'baseline', value: { projections } })).toEqual([
      { type: 'queue.updated', sessionId, asOfSequence: 6, items: [] },
      {
        type: 'session.projection.baseline',
        projections: {
          [sessionId]: { asOfSequence: 6, values: visible },
          other: { asOfSequence: 5, values: { todoList: null } },
        },
      },
    ])
  })

  it('suppresses only the private changes in a mixed batch without advancing the durable cursor', () => {
    const changes = [
      { key: 'admitting', val: admitting },
      { key: 'inbox', val: inbox },
      { key: 'autoReview', val: autoReview },
      { key: 'title', val: 'Updated' },
    ]
    expect(adapter.control({ type: 'projection', sessionId, seq: 7, changes })).toEqual([
      { type: 'session.system', sessionId },
      { type: 'queue.updated', sessionId, asOfSequence: 7, items: [] },
      { type: 'session.projection', sessionId, sequence: 7, key: 'inbox', value: inbox },
      { type: 'session.system', sessionId },
      { type: 'session.projection', sessionId, sequence: 7, key: 'title', value: 'Updated' },
    ])
  })

  it('applies the same boundary to follow snapshots and projection reads', () => {
    expect(adapter.subscribed()).toEqual({
      type: 'session.subscribed',
      sessionId,
      lastSequence: 6,
      projection: { asOfSequence: 6, values: visible },
    })
    expect(adapter.read()).toEqual(visible)
  })

  it('does not reinterpret unknown keys on 0.4.0-rc.2', () => {
    // dsh-v0.4.0-rc.2 / 29eacede0b60be1d4943f53ab40854d55a207ffd
    // Synthetic extension keys, not built-in projections on that version.
    class PreviousAdapter extends Rc402VersionAdapter {
      public read(): SessionProjectionValues {
        return this.mapProjectionValues({ admitting: 1, autoReview: 2, actionCards: {} })
      }
    }
    expect(new PreviousAdapter(transportOptions(globalThis.fetch)).read()).toEqual({
      admitting: 1,
      autoReview: 2,
      todoList: null,
    })
  })
})
