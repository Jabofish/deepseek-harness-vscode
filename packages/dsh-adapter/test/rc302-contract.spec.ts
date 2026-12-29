import { describe, expect, it, vi } from 'vitest'
import type { BackendEvent } from '@dsh-vscode/domain'
import { Rc303VersionAdapter } from '../src/versions/rc303/adapter.js'
import { Rc304VersionAdapter } from '../src/versions/rc304/adapter.js'
import { Rc305VersionAdapter } from '../src/versions/rc305/adapter.js'
import { Alpha401VersionAdapter } from '../src/versions/alpha401/adapter.js'
import { Alpha402VersionAdapter } from '../src/versions/alpha402/adapter.js'
import { Alpha403VersionAdapter } from '../src/versions/alpha403/adapter.js'
import { Rc401VersionAdapter } from '../src/versions/rc401/adapter.js'
import { Rc402VersionAdapter } from '../src/versions/rc402/adapter.js'
import { Alpha411VersionAdapter } from '../src/versions/alpha411/adapter.js'
import { Rc302VersionAdapter } from '../src/versions/rc302/adapter.js'
import {
  alpha301BlockingApprovalRememberFrame,
  alpha301RewindSnapshot,
  alpha301SessionList,
} from './fixtures/alpha301-contract.js'
import {
  blockingTimeout,
  rc302PresetList,
  rc302PassivePage,
  rc302PassiveProjection,
} from './fixtures/rc302-contract.js'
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
          value: {
            type: 'baseline',
            value: { items: [], environments: [], archivedSessionIds: [], pinnedSessionIds: [] },
          },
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
  [Rc305VersionAdapter, '0.3.0-rc.5', 'rc305'],
  [Alpha401VersionAdapter, '0.4.0-alpha.1', 'alpha401'],
  [Alpha402VersionAdapter, '0.4.0-alpha.2', 'alpha402'],
  [Alpha403VersionAdapter, '0.4.0-alpha.3', 'alpha403'],
  [Rc401VersionAdapter, '0.4.0-rc.1', 'rc401'],
  [Rc402VersionAdapter, '0.4.0-rc.2', 'rc402'],
  [Alpha411VersionAdapter, '0.4.1-alpha.1', 'alpha411'],
] as const)('%s exact contract', (Adapter, version, protocol) => {
  const historyRemote = version.startsWith('0.4.') ? 'session/events' : 'session/page'
  it('reads change rows, older pages and saved selections without a follow snapshot', async () => {
    const calls: unknown[] = []
    const adapter = new Adapter(
      transportOptions((_input, init) => {
        const body = JSON.parse(bodyText(init)) as {
          method: string
          payload: { args: { request?: unknown } }
        }
        calls.push([body.method, body.payload.args.request])
        switch (body.method) {
          case historyRemote:
            return Promise.resolve(wrappedResponse(init, rc302PassivePage))
          case 'session/projections':
            return Promise.resolve(wrappedResponse(init, rc302PassiveProjection))
          case 'models/catalog':
            return Promise.resolve(
              wrappedResponse(init, {
                default: { provider: 'fixture', model: 'first' },
                routableProviders: ['fixture'],
                groups: [],
                failures: [],
              }),
            )
          default:
            throw new Error('unexpected request')
        }
      }),
    )
    const transport = adapter.createTransport(endpoint)
    const sessionId = 'fixture'
    const address = { kind: 'session', sessionId }
    try {
      for (const params of [{ rowsOnly: true }, { beforeSeq: 7 }]) {
        await expect(
          transport.request('session.history', { sessionId, maxMessages: 50, ...params }),
        ).resolves.toMatchObject({ result: { ok: true, value: { events: [], hasMore: false } } })
      }
      await expect(transport.request('session.models', { sessionId })).resolves.toMatchObject({
        result: { ok: true, value: { current: { provider: 'fixture', model: 'second' } } },
      })
      expect(calls).toEqual([
        [historyRemote, { address, maxMessages: 50 }],
        [historyRemote, { address, maxMessages: 50, beforeSeq: 7 }],
        ['models/catalog', undefined],
        ['session/projections', { sessionId }],
      ])
    } finally {
      await transport.close()
    }
  })

  it('pages the child log at its follow cursor using the version-specific endpoint', async () => {
    const calls: unknown[] = []
    const transport = new Adapter({
      ...transportOptions((_input, init) => {
        const body = JSON.parse(bodyText(init)) as { method: string; payload: { args: { request: unknown } } }
        calls.push([body.method, body.payload.args.request])
        return Promise.resolve(
          wrappedResponse(init, { ...rc302PassivePage, cursor: alpha301RewindSnapshot.cursor }),
        )
      }),
      webSocket: Rc302TestSocket,
    }).createTransport(endpoint)
    const child = { parentSessionId: 'root-fixture', childSessionId: 'rewind-fixture', mode: 'continuable' }
    try {
      await expect(
        transport.request('subagent.history', { ...child, maxMessages: 50 }),
      ).resolves.toMatchObject({
        result: { ok: true, value: { events: [{ event: { seq: 0 } }, { event: { seq: 1 } }] } },
      })
      expect(calls).toEqual([])
      await expect(
        transport.request('subagent.history', { ...child, beforeSeq: 1, maxMessages: 50 }),
      ).resolves.toMatchObject({ result: { ok: true, value: { events: [], hasMore: false } } })
      expect(calls).toEqual([
        [
          historyRemote,
          {
            address: { kind: 'subagent', ...child },
            throughSeq: alpha301RewindSnapshot.cursor,
            beforeSeq: 1,
            maxMessages: 50,
          },
        ],
      ])
    } finally {
      await transport.close()
    }
  })

  it('rejects malformed passive page cursors', async () => {
    const transport = new Adapter(
      transportOptions((_input, init) =>
        Promise.resolve(wrappedResponse(init, { ...rc302PassivePage, cursor: -2 })),
      ),
    ).createTransport(endpoint)
    try {
      await expect(
        transport.request('session.history', { sessionId: 'fixture', beforeSeq: 7 }),
      ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
    } finally {
      await transport.close()
    }
  })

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
