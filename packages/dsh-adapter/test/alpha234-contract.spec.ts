import { describe, expect, it } from 'vitest'

import { Alpha233VersionAdapter } from '../src/versions/alpha233/adapter.js'
import { Alpha234VersionAdapter } from '../src/versions/alpha234/adapter.js'
import { callRpc, unwrapOptionalRpcResultValue } from '../src/versions/rc6/rpc.js'
import { alpha234Catalog } from './fixtures/alpha234-contract.js'
import { alpha233SideSnapshot } from './fixtures/alpha233-contract.js'
import {
  bodyText,
  endpoint,
  failureResponse,
  transportOptions,
  wrappedResponse,
} from './support/contract-harness.js'
import { FakeWebSocket } from './support/fake-web-socket.js'

describe('published DSH 0.2.3-alpha.4 Host Remotes', () => {
  it.each([
    { Adapter: Alpha233VersionAdapter, catalog: 'session/modelCatalog', open: 'session/openWorkspacePath' },
    { Adapter: Alpha234VersionAdapter, catalog: 'models/catalog', open: 'desktopFiles/open' },
  ])('uses the exact catalog and desktop file namespace for $catalog', async ({ Adapter, catalog, open }) => {
    const requests: unknown[] = []
    const transport = new Adapter(
      transportOptions((_input, init) => {
        const request = JSON.parse(bodyText(init)) as { method: string; payload: unknown }
        requests.push([request.method, request.payload])
        return Promise.resolve(
          wrappedResponse(init, request.method === catalog ? alpha234Catalog : { opened: true }),
        )
      }),
    ).createTransport(endpoint)
    try {
      await expect(callRpc(transport, 'llm.models', {})).resolves.toEqual(alpha234Catalog)
      await expect(callRpc(transport, 'host.openPath', { path: '/fixture/file.txt' })).resolves.toEqual({
        opened: true,
      })
      expect(requests).toEqual([
        [catalog, { args: {} }],
        [open, { args: { request: { path: '/fixture/file.txt' } } }],
      ])
    } finally {
      await transport.close()
    }
  })

  it('combines the new catalog with the session’s durable model selection', async () => {
    class SessionSocket extends FakeWebSocket {
      public constructor(...args: ConstructorParameters<typeof FakeWebSocket>) {
        super(...args)
        queueMicrotask(() => this.open())
      }

      public override send(data: string): void {
        super.send(data)
        const frame = JSON.parse(data) as { type: string; streamId: string; endpoint: string }
        if (frame.type !== 'open') return
        expect(frame.endpoint).toBe('session/follow')
        const next = { provider: 'offline-provider', model: 'last-model', reasoningEffort: 'low' }
        queueMicrotask(() =>
          this.message({
            type: 'item',
            streamId: frame.streamId,
            value: {
              ...alpha233SideSnapshot,
              projections: { asOfSeq: -1, values: { modelSelection: { lastUsed: null, next } } },
            },
          }),
        )
      }
    }
    const options = transportOptions((_input, init) => {
      expect(JSON.parse(bodyText(init))).toMatchObject({ method: 'models/catalog', payload: { args: {} } })
      return Promise.resolve(wrappedResponse(init, alpha234Catalog))
    })
    const transport = new Alpha234VersionAdapter({ ...options, webSocket: SessionSocket }).createTransport(
      endpoint,
    )
    try {
      await expect(callRpc(transport, 'session.models', { sessionId: 'side-fixture' })).resolves.toEqual({
        current: { provider: 'offline-provider', model: 'last-model', reasoningEffort: 'low' },
        routable: false,
        groups: alpha234Catalog.groups,
        failures: alpha234Catalog.failures,
      })
    } finally {
      await transport.close()
    }
  })

  it('keeps the business error when default-model initialization is refused', async () => {
    const requests: string[] = []
    const options = transportOptions((_input, init) => {
      const request = JSON.parse(bodyText(init)) as { method: string; payload: unknown }
      requests.push(request.method)
      expect(request.payload).toEqual({ args: {} })
      return Promise.resolve(
        failureResponse(init, 'models/provider-models-unavailable', 'Unavailable', {
          provider: 'fixture-provider',
        }),
      )
    })
    const transport = new Alpha234VersionAdapter(options).createTransport(endpoint)
    try {
      const initialize = async (): Promise<unknown> =>
        unwrapOptionalRpcResultValue(
          await transport.remoteRequest('session/initializeDefaultModel', {}),
          'session/initializeDefaultModel',
        )
      await expect(initialize()).rejects.toMatchObject({
        code: 'CAPABILITY_UNAVAILABLE',
        context: {
          rpcCode: 'account-provider-models-unavailable',
          wireCode: 'models/provider-models-unavailable',
        },
      })
      expect(requests).toEqual(['models/initializeDefaultModel'])
    } finally {
      await transport.close()
    }
  })
  it('does not replay a default-model write after losing the response', async () => {
    const requests: string[] = []
    const options = transportOptions((_input, init) => {
      const request = JSON.parse(bodyText(init)) as { method: string }
      requests.push(request.method)
      return Promise.reject(new TypeError('fetch failed'))
    })
    const transport = new Alpha234VersionAdapter({
      ...options,
      retryPolicy: { ...options.retryPolicy, maximumAttempts: 2 },
    }).createTransport(endpoint)
    try {
      await expect(transport.remoteRequest('session/initializeDefaultModel', {})).rejects.toBeDefined()
      expect(requests).toEqual(['models/initializeDefaultModel'])
    } finally {
      await transport.close()
    }
  })
})
