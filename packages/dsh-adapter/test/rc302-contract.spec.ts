import { describe, expect, it, vi } from 'vitest'
import type { BackendEvent } from '@dsh-vscode/domain'
import { Rc303VersionAdapter } from '../src/versions/rc303/adapter.js'
import { Rc304VersionAdapter } from '../src/versions/rc304/adapter.js'
import { Rc302VersionAdapter } from '../src/versions/rc302/adapter.js'
import {
  alpha301BlockingApprovalRememberFrame,
  alpha301RewindSnapshot,
  alpha301SessionList,
} from './fixtures/alpha301-contract.js'
import { blockingTimeout, rc302PresetList } from './fixtures/rc302-contract.js'
import {
  bodyText,
  candidate,
  endpoint,
  failureResponse,
  transportOptions,
  wrappedResponse,
} from './support/contract-harness.js'
import { FakeWebSocket } from './support/fake-web-socket.js'

class Rc302TestSocket extends FakeWebSocket {
  protected readonly timeout: typeof blockingTimeout | undefined = undefined
  public constructor(...args: ConstructorParameters<typeof FakeWebSocket>) {
    super(...args)
    queueMicrotask(() => this.open())
  }

  public override send(data: string): void {
    super.send(data)
    const frame = JSON.parse(data) as { type: string; streamId: string; endpoint: string }
    if (frame.type !== 'open') return
    if (frame.endpoint === 'workspace/follow') {
      queueMicrotask(() =>
        this.message({
          type: 'item',
          streamId: frame.streamId,
          value: { type: 'baseline', value: { items: [], archivedSessionIds: [], pinnedSessionIds: [] } },
        }),
      )
    }
    if (frame.endpoint === 'session/follow') {
      queueMicrotask(() =>
        this.message({
          type: 'item',
          streamId: frame.streamId,
          value: alpha301RewindSnapshot,
        }),
      )
    }
    if (frame.endpoint === '$events') {
      queueMicrotask(() => {
        this.message({
          type: 'item',
          streamId: frame.streamId,
          value: { type: 'ready', clientId: 'rc302-client', host: { home: '/fixture/home' } },
        })
        this.message({
          type: 'item',
          streamId: frame.streamId,
          value: {
            type: 'waterfall',
            event: 'user-questions/request',
            eventId: 'q-rc302-remember',
            agentId: 'rewind-fixture',
            request: {
              questions: alpha301BlockingApprovalRememberFrame.questions,
              ...(this.timeout && { timeout: this.timeout }),
            },
          },
        })
        if (this.timeout)
          this.message({
            type: 'item',
            streamId: frame.streamId,
            value: { type: 'cancel', eventId: 'q-rc302-remember' },
          })
      })
    }
  }
}

class DeadlineSocket extends Rc302TestSocket {
  protected override readonly timeout = blockingTimeout
}

describe.each([
  [Rc302VersionAdapter, '0.3.0-rc.2', 'rc302'],
  [Rc303VersionAdapter, '0.3.0-rc.3', 'rc303'],
  [Rc304VersionAdapter, '0.3.0-rc.4', 'rc304'],
] as const)('%s exact contract', (Adapter, version, protocol) => {
  it('inherits rc301 presets, V4 rewind, and remember approvals', async () => {
    const adapter = new Adapter({
      ...transportOptions((_input, init) => {
        const request = JSON.parse(bodyText(init)) as { method: string }
        if (request.method === 'session/list')
          return Promise.resolve(wrappedResponse(init, alpha301SessionList))
        if (request.method === 'session/snapshot')
          return Promise.resolve(wrappedResponse(init, alpha301RewindSnapshot))
        if (request.method === 'agentPresets/list')
          return Promise.resolve(wrappedResponse(init, rc302PresetList))
        throw new Error(`Unexpected RPC ${request.method}`)
      }),
      webSocket: protocol === 'rc302' ? Rc302TestSocket : DeadlineSocket,
    })

    const capabilities = await adapter.probe(candidate(version))
    expect(capabilities).toMatchObject({
      adapterId: `dsh-${version}`,
      protocolVersion: protocol,
      dshVersion: version,
      compatibilityMode: 'exact',
    })
    expect(await adapter.probeCompatibility()).toBeUndefined()

    const backend = await adapter.createBackend({
      endpoint,
      ownership: 'external',
      capabilities: capabilities!,
    })
    try {
      const roster = await backend.presets.list()
      expect(roster.presets.find((preset) => preset.id === 'chat')).toEqual({
        id: 'chat',
        trust: 'system',
        isDefault: false,
      })

      const sessions = await backend.sessions.list()
      expect(sessions.items.map((session) => session.id)).toEqual([
        'root-fixture',
        'rewind-fixture',
        'subagent-fixture',
      ])

      const history = await backend.sessions.history('rewind-fixture')
      const mappedEvents = history.events.map((entry) => entry.event)
      expect(mappedEvents).toContainEqual(
        expect.objectContaining({
          type: 'session.projection',
          key: 'workingDirectory',
          value: '/fixture/workspace/subdir',
        }),
      )
      expect(mappedEvents).toContainEqual(
        expect.objectContaining({
          type: 'message.user',
          source: 'latest-reminder',
        }),
      )
      expect(JSON.stringify(mappedEvents)).not.toContain('fixture-host')

      const received: BackendEvent[] = []
      const unsubscribe = backend.events.subscribe((event) => {
        received.push(event)
      })
      await vi.waitFor(() => {
        expect(received.some((event) => event.type === 'question.requested')).toBe(true)
        if (protocol !== 'rc302')
          expect(received).toContainEqual(
            expect.objectContaining({
              type: 'question.resolved',
              questionRpcId: 'q-rc302-remember',
              outcome: 'cancelled',
            }),
          )
      })
      const requested = received.find((event) => event.type === 'question.requested')
      expect(requested).toMatchObject({
        type: 'question.requested',
        question: {
          allowFreeText: false,
          multiSelect: false,
        },
      })
      expect(JSON.stringify(requested)).not.toContain(blockingTimeout.id)
      unsubscribe()
    } finally {
      await backend.close()
    }
  })

  it('surfaces RPC errors from agentPresets/list without fabricating presets', async () => {
    const adapter = new Adapter({
      ...transportOptions((_input, init) => {
        const request = JSON.parse(bodyText(init)) as { method: string }
        if (request.method === 'session/list') return Promise.resolve(wrappedResponse(init, { items: [] }))
        if (request.method === 'agentPresets/list')
          return Promise.resolve(failureResponse(init, 'gateway/internal', 'Preset store failed'))
        throw new Error(`Unexpected RPC ${request.method}`)
      }),
      webSocket: protocol === 'rc302' ? Rc302TestSocket : DeadlineSocket,
    })
    const capabilities = await adapter.probe(candidate(version))
    const backend = await adapter.createBackend({
      endpoint,
      ownership: 'external',
      capabilities: capabilities!,
    })
    try {
      await expect(backend.presets.list()).rejects.toMatchObject({
        code: 'INTERNAL_ERROR',
      })
    } finally {
      await backend.close()
    }
  })
})
