import { describe, expect, it } from 'vitest'
import type { BackendEvent } from '@dsh-vscode/domain'
import { Rc301VersionAdapter } from '../src/versions/rc301/adapter.js'
import { Alpha301VersionAdapter } from '../src/versions/alpha301/adapter.js'
import {
  alpha301BlockingApprovalRememberFrame,
  alpha301RewindSnapshot,
  alpha301SessionList,
} from './fixtures/alpha301-contract.js'
import { rc301PresetList } from './fixtures/rc301-contract.js'
import {
  bodyText,
  candidate,
  endpoint,
  failureResponse,
  transportOptions,
  wrappedResponse,
} from './support/contract-harness.js'
import { FakeWebSocket } from './support/fake-web-socket.js'

class Rc301TestSocket extends FakeWebSocket {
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
          value: { type: 'ready', clientId: 'rc301-client', host: { home: '/fixture/home' } },
        })
        this.message({
          type: 'item',
          streamId: frame.streamId,
          value: {
            type: 'waterfall',
            event: 'user-questions/request',
            eventId: 'q-rc301-remember',
            agentId: 'rewind-fixture',
            request: { questions: alpha301BlockingApprovalRememberFrame.questions },
          },
        })
      })
    }
  }
}

describe('0.3.0-rc.1 exact contract (rc301)', () => {
  it('admits only 0.3.0-rc.1, rejects adjacent releases, and inherits alpha301 presets, V4 rewind, and remember approvals', async () => {
    const adapter = new Rc301VersionAdapter({
      ...transportOptions((_input, init) => {
        const request = JSON.parse(bodyText(init)) as { method: string }
        if (request.method === 'session/list')
          return Promise.resolve(wrappedResponse(init, alpha301SessionList))
        if (request.method === 'session/snapshot')
          return Promise.resolve(wrappedResponse(init, alpha301RewindSnapshot))
        if (request.method === 'agentPresets/list')
          return Promise.resolve(wrappedResponse(init, rc301PresetList))
        throw new Error(`Unexpected RPC ${request.method}`)
      }),
      webSocket: Rc301TestSocket,
    })
    const alpha301 = new Alpha301VersionAdapter(transportOptions(globalThis.fetch))

    const capabilities = await adapter.probe(candidate('0.3.0-rc.1'))
    expect(capabilities).toMatchObject({
      adapterId: 'dsh-0.3.0-rc.1',
      protocolVersion: 'rc301',
      dshVersion: '0.3.0-rc.1',
      compatibilityMode: 'exact',
    })
    expect(await adapter.probe(candidate('0.3.0-alpha.1'))).toBeUndefined()
    expect(await adapter.probe(candidate('0.3.0-rc.2'))).toBeUndefined()
    expect(await adapter.probeCompatibility()).toBeUndefined()
    expect(await alpha301.probe(candidate('0.3.0-rc.1'))).toBeUndefined()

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
      await new Promise((resolve) => setTimeout(resolve, 25))
      const requested = received.find((event) => event.type === 'question.requested')
      expect(requested).toMatchObject({
        type: 'question.requested',
        question: {
          allowFreeText: false,
          multiSelect: false,
        },
      })
      unsubscribe()
    } finally {
      await backend.close()
    }
  })

  it('surfaces RPC errors from agentPresets/list without fabricating presets', async () => {
    const adapter = new Rc301VersionAdapter({
      ...transportOptions((_input, init) => {
        const request = JSON.parse(bodyText(init)) as { method: string }
        if (request.method === 'session/list') return Promise.resolve(wrappedResponse(init, { items: [] }))
        if (request.method === 'agentPresets/list')
          return Promise.resolve(failureResponse(init, 'gateway/internal', 'Preset store failed'))
        throw new Error(`Unexpected RPC ${request.method}`)
      }),
      webSocket: Rc301TestSocket,
    })
    const capabilities = await adapter.probe(candidate('0.3.0-rc.1'))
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
