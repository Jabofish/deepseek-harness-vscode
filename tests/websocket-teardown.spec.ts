import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { setImmediate } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { EndpointNetwork } from '../apps/extension/src/backend/endpoint-network.js'
import {
  LoopbackApiClient,
  type LoopbackApiClientOptions,
} from '../packages/dsh-adapter/src/loopback-api-client.js'
import {
  AlphaRemoteMux,
  type AlphaWebSocketConstructor,
} from '../packages/dsh-adapter/src/versions/alpha/remote-mux.js'
import { streamingMux } from '../packages/dsh-adapter/test/support/streaming-mux.js'

function options(
  port: number,
  network: EndpointNetwork,
): LoopbackApiClientOptions & {
  webSocket: ReturnType<EndpointNetwork['webSocketConstructor']>
  sockets: Pick<WebSocket, 'readyState'>[]
} {
  const sockets: Pick<WebSocket, 'readyState'>[] = []
  return {
    endpoint: { host: '127.0.0.1', port, baseUrl: `http://127.0.0.1:${port}` },
    requestTimeoutMs: 1_000,
    retryPolicy: { maximumAttempts: 1, baseDelayMs: 1, maximumDelayMs: 1 },
    fetch: network.fetch,
    sockets,
    webSocket: new Proxy(network.webSocketConstructor(), {
      construct(target, args: ConstructorParameters<AlphaWebSocketConstructor>) {
        const socket = new target(...args)
        sockets.push(socket)
        return socket
      },
    }),
  }
}

describe('real WebSocket teardown', () => {
  it('reports a Remote mux failure between socket open and the first logical open', async () => {
    const server = await streamingMux()
    const network = new EndpointNetwork()
    const config = options(server.port, network)
    const transport = new AlphaRemoteMux(config)
    try {
      await network.prepare(config.endpoint, false, new AbortController().signal)
      const first = transport.open('session/follow', {}).next()
      const socket = config.sockets[0]
      if (!(socket instanceof EventEmitter)) throw new Error('Expected the Node WebSocket transport')
      // A bad frame in the upgrade head can fail ws before the awaiting reader resumes.
      const cause = new Error('Invalid WebSocket frame')
      socket.once('open', () => socket.emit('error', cause))
      await expect(first).rejects.toMatchObject({ code: 'BACKEND_UNREACHABLE', retryable: true, cause })
      expect(server.opens()).toBe(0)
    } finally {
      await transport.close()
      await network.dispose()
      await server.close()
    }
  })

  it.each(['abort', 'close'])('detaches a paused Host event reader on %s', async (operation) => {
    const server = await streamingMux()
    const network = new EndpointNetwork()
    const config = options(server.port, network)
    const transport = new LoopbackApiClient(config)
    const controller = new AbortController()
    const reader = transport.openEventStream(controller.signal)[Symbol.asyncIterator]()
    try {
      await network.prepare(config.endpoint, false, new AbortController().signal)
      const first = reader.next()
      const socket = config.sockets[0]
      if (!(socket instanceof EventEmitter)) throw new Error('Expected the Node WebSocket transport')
      await once(socket, 'open')
      const frame = { type: 'server-request', rpcId: 'mux-push', method: 'mux', payload: { type: 'future' } }
      socket.emit('message', JSON.stringify(frame), false)
      await expect(first).resolves.toMatchObject({ done: false })

      const closed = once(socket, 'close')
      if (operation === 'abort') controller.abort()
      else await transport.close()
      await closed
      for (const type of ['open', 'error', 'message', 'close']) expect(socket.listenerCount(type)).toBe(0)
      await expect(reader.next()).resolves.toMatchObject({ done: true })
    } finally {
      await transport.close()
      await reader.return?.()
      await network.dispose()
      await server.close()
    }
  })

  it('still reports a refused upgrade to the active event reader', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(503, { connection: 'close' })
      response.end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const network = new EndpointNetwork()
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No loopback address')
      const transport = new LoopbackApiClient(options(address.port, network))
      try {
        await expect(transport.openEventStream()[Symbol.asyncIterator]().next()).rejects.toMatchObject({
          code: 'BACKEND_UNREACHABLE',
          retryable: true,
        })
      } finally {
        await transport.close()
      }
    } finally {
      await network.dispose()
      server.close()
      await once(server, 'close')
    }
  })

  it.each(['Host events', 'Remote mux'])(
    'closes %s during the handshake without an uncaught error',
    async (channel) => {
      const server = await streamingMux()
      const network = new EndpointNetwork()
      const config = options(server.port, network)
      const { sockets } = config
      const transport = channel === 'Host events' ? new LoopbackApiClient(config) : new AlphaRemoteMux(config)
      try {
        await network.prepare(config.endpoint, false, new AbortController().signal)
        const settled =
          transport instanceof LoopbackApiClient
            ? expect(transport.openEventStream()[Symbol.asyncIterator]().next()).resolves.toMatchObject({
                done: true,
              })
            : expect(transport.open('session/follow', {}).next()).rejects.toMatchObject({
                code: 'BACKEND_UNREACHABLE',
                retryable: false,
              })
        expect(sockets).toHaveLength(1)
        const socket = sockets[0]!
        expect(socket.readyState).toBe(WebSocket.CONNECTING)
        await transport.close()
        await settled
        // ws schedules the failed handshake on nextTick after the adapter has detached.
        await setImmediate()
        expect(socket.readyState).toBe(WebSocket.CLOSED)
        if (!(socket instanceof EventEmitter)) throw new Error('Expected the Node WebSocket transport')
        for (const type of ['open', 'error', 'message', 'close']) expect(socket.listenerCount(type)).toBe(0)
        expect(server.opens()).toBe(0)
      } finally {
        await transport.close()
        await network.dispose()
        await server.close()
      }
    },
  )
})
