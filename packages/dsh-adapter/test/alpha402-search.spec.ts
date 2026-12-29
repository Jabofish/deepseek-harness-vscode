import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Rc6SessionRepository } from '../src/repositories/session-repository.js'
import { Rc6WorkspaceRepository } from '../src/repositories/workspace-repository.js'
import { Alpha401VersionAdapter } from '../src/versions/alpha401/adapter.js'
import { Alpha402VersionAdapter } from '../src/versions/alpha402/adapter.js'
import { Alpha403VersionAdapter } from '../src/versions/alpha403/adapter.js'
import { Rc401VersionAdapter } from '../src/versions/rc401/adapter.js'
import { Rc402VersionAdapter } from '../src/versions/rc402/adapter.js'
import { Alpha411VersionAdapter } from '../src/versions/alpha411/adapter.js'
import { callRpc } from '../src/versions/rc6/rpc.js'
import { firstHit, secondHit, done, disabled, incomplete, searchRequest } from './fixtures/alpha402-search.js'
import { bodyText, endpoint, transportOptions, wrappedResponse } from './support/contract-harness.js'
import { FakeWebSocket } from './support/fake-web-socket.js'
import type { DshTransport } from '../src/contracts.js'

let transport: DshTransport
const fetch = vi.fn<typeof globalThis.fetch>()

function connect(
  Adapter: typeof Alpha401VersionAdapter = Alpha402VersionAdapter,
  attempts = 1,
): DshTransport {
  return new Adapter({
    ...transportOptions(fetch),
    retryPolicy: { maximumAttempts: attempts, baseDelayMs: 1, maximumDelayMs: 1 },
    authCookie: () => 'fixture=yes',
    webSocket: FakeWebSocket,
  }).createTransport(endpoint)
}

beforeEach(() => {
  vi.useFakeTimers()
  fetch.mockReset()
  FakeWebSocket.instances.length = 0
})

afterEach(async () => {
  await transport.close()
  FakeWebSocket.instances.length = 0
  vi.useRealTimers()
})

function search(signal?: AbortSignal, params: unknown = searchRequest): Promise<unknown> {
  return callRpc(transport, 'session.search', params, signal)
}

async function opened(index = 0): Promise<{
  socket: FakeWebSocket
  frame: { streamId: string; payload: unknown }
  streamId: string
  item: (value: unknown) => void
  end: () => void
  cancel: string
}> {
  await vi.advanceTimersByTimeAsync(0)
  const socket = FakeWebSocket.instances.at(-1)!
  if (socket.readyState === 0) socket.open()
  await vi.advanceTimersByTimeAsync(0)
  const frame = JSON.parse(socket.sent[index]!) as { streamId: string; payload: unknown }
  const { streamId } = frame
  return {
    socket,
    frame,
    streamId,
    item: (value: unknown) => socket.message({ type: 'item', streamId, value }),
    end: () => socket.message({ type: 'end', streamId }),
    cancel: JSON.stringify({ type: 'cancel', streamId }),
  }
}

const matches = (...items: unknown[]): { type: 'matches'; items: unknown[] } => ({ type: 'matches', items })

describe('session.search across the searchStream boundary', () => {
  it.each([
    Alpha402VersionAdapter,
    Alpha403VersionAdapter,
    Rc401VersionAdapter,
    Rc402VersionAdapter,
    Alpha411VersionAdapter,
  ])('%s projects authorized batches in order through the authenticated mux', async (Adapter) => {
    transport = connect(Adapter)
    const result = search()
    const { socket, frame, streamId, item, end } = await opened()
    expect(socket.url).toBe('ws://127.0.0.1:4567/api/remote.mux')
    expect(socket.options).toMatchObject({ headers: { Cookie: 'fixture=yes' } })
    expect(frame).toEqual({
      type: 'open',
      streamId,
      endpoint: 'session/searchStream',
      payload: { args: { request: searchRequest } },
    })
    item(matches(secondHit))
    item(matches(firstHit))
    item(done)
    end()
    await expect(result).resolves.toEqual({
      items: [secondHit, firstHit].map(({ sessionId, snippet }) => ({ sessionId, snippet })),
      hasMore: false,
    })
    expect(socket.sent).toHaveLength(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the adjacent alpha.1 unary request and response intact', async () => {
    transport = connect(Alpha401VersionAdapter)
    const value = { items: [{ sessionId: 'session-a', snippet: 'test' }], hasMore: true }
    fetch.mockImplementationOnce((_, init) => Promise.resolve(wrappedResponse(init, value)))
    await expect(search()).resolves.toEqual(value)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toEqual(new URL('/api/session/search', endpoint.baseUrl))
    expect(JSON.parse(bodyText(init))).toMatchObject({ payload: { args: { request: searchRequest } } })
    expect(FakeWebSocket.instances).toHaveLength(0)
  })
})

describe('streamed result bounds', () => {
  it.each([
    { terminal: done, hasMore: false },
    { terminal: { ...done, hasMore: true }, hasMore: true },
    { terminal: incomplete, hasMore: true },
    { terminal: { ...incomplete, progress: { state: 'failed' } }, hasMore: true },
  ])(
    'distinguishes an empty authorized page from incomplete coverage: $terminal',
    async ({ terminal, hasMore }) => {
      transport = connect()
      const result = search()
      const { item, socket, cancel } = await opened()
      item(terminal)
      await expect(result).resolves.toEqual({ items: [], hasMore })
      expect(socket.sent.slice(1)).toEqual([cancel])
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('reports an unmounted index as unavailable to the existing name-only fallback', async () => {
    transport = connect()
    const result = search()
    const { item } = await opened()
    item(disabled)
    await expect(result).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE', retryable: false })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('session search admission and projection', () => {
  it('intersects hits with the authorized workspace and archive snapshot; never creates a row from a hit', async () => {
    transport = connect()
    const workspaces = new Rc6WorkspaceRepository(transport)
    vi.spyOn(workspaces, 'listWithArchiveState').mockResolvedValue({
      items: [],
      archivedSessionIds: new Set(['session-a', 'session-c']),
    })
    const sessions = new Rc6SessionRepository(transport, workspaces)
    const items = ['session-a', 'session-b', 'session-c'].map((sessionId) => ({
      sessionId,
      updatedAt: 1,
      running: false,
      blank: false,
      workspaceId: sessionId === 'session-c' ? 'other' : 'project',
    }))
    fetch.mockImplementation((_, init) => Promise.resolve(wrappedResponse(init, { items })))
    const query = { archived: true, workspaceId: 'project' }
    await expect(sessions.list({ ...query, search: '  ' })).resolves.toMatchObject({
      items: [{ id: 'session-a' }],
    })
    expect(FakeWebSocket.instances).toHaveLength(0)
    const page = sessions.list({ ...query, search: ' test ' })
    const { frame, item } = await opened()
    expect(frame).toMatchObject({ payload: { args: { request: { query: 'test', archived: 'only' } } } })
    item(
      matches(
        firstHit,
        secondHit,
        { ...firstHit, sessionId: 'session-c' },
        { ...firstHit, sessionId: 'unknown' },
      ),
    )
    item(incomplete)
    await expect(page).resolves.toMatchObject({ items: [{ id: 'session-a' }], searchHasMore: true })
    expect(JSON.stringify(await page)).not.toContain(firstHit.snippet)
    expect(fetch).toHaveBeenCalledTimes(2)
    for (const [url] of fetch.mock.calls) expect(url).toEqual(new URL('/api/session/list', endpoint.baseUrl))
  })

  it('bounds query and page separately and clips excerpts by code point after validating full UTF-16 highlights', async () => {
    transport = connect()
    const query = '🔎'.repeat(250)
    const result = search(undefined, { query, expanded: true, seen: ['hidden'], continuation: true })
    const { frame, item } = await opened()
    expect(frame.payload).toEqual({ args: { request: { query } } })
    const ids = Array.from({ length: 20 }, (_, n) => 'row-' + String(n))
    const snippet = '🔎'.repeat(4096)
    item(
      matches(
        ...ids.map((sessionId) => ({
          ...firstHit,
          sessionId,
          snippet,
          highlights: [{ start: 8190, end: 8192 }],
        })),
      ),
    )
    item({ ...done, hasMore: true })
    await expect(result).resolves.toEqual({
      items: ids.map((sessionId) => ({ sessionId, snippet: '🔎'.repeat(240) })),
      hasMore: true,
    })
  })

  it.each([' ', undefined, 2, 'a\0b', '🔎'.repeat(250) + 'x'])(
    'rejects invalid query %# before opening a stream',
    async (query) => {
      transport = connect()
      await expect(search(undefined, { query })).rejects.toMatchObject({ code: 'INVALID_CONFIGURATION' })
      expect(FakeWebSocket.instances).toHaveLength(0)
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it.each([
    { name: 'non-object', frame: null },
    { name: 'legacy value', frame: { items: [], hasMore: false } },
    { name: 'unknown frame', frame: { type: 'other' } },
    { name: 'empty batch', frame: matches() },
    { name: 'missing hits', frame: { type: 'matches' } },
    { name: 'blank identity', frame: matches({ ...firstHit, sessionId: ' ' }) },
    { name: 'repeated identity', frame: matches(firstHit) },
    { name: 'legacy row', frame: matches({ sessionId: 'x', snippet: 'test' }) },
    { name: 'unknown field', frame: matches({ ...secondHit, field: 'other' }) },
    { name: 'oversized snippet', frame: matches({ ...secondHit, snippet: 'x'.repeat(4097) }) },
    {
      name: 'overlapping offsets',
      frame: matches({
        ...secondHit,
        highlights: [
          { start: 0, end: 2 },
          { start: 1, end: 3 },
        ],
      }),
    },
    { name: 'out-of-bounds offsets', frame: matches({ ...secondHit, highlights: [{ start: 0, end: 12 }] }) },
    {
      name: 'over 20 across batches',
      frame: matches(...Array.from({ length: 20 }, (_, n) => ({ ...secondHit, sessionId: String(n) }))),
    },
    { name: 'missing complete', frame: { ...done, complete: undefined } },
    { name: 'invalid available', frame: { ...done, available: 'yes' } },
    { name: 'invalid hasMore', frame: { ...done, hasMore: 1 } },
    { name: 'invalid progress', frame: { ...incomplete, progress: {} } },
    { name: 'disabled after matches', frame: disabled },
  ])('rejects $name without publishing the partial page', async ({ frame }) => {
    transport = connect()
    const result = search()
    const { item, socket, cancel } = await opened()
    item(matches(firstHit))
    item(frame)
    await expect(result).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
    expect(socket.sent.slice(1)).toEqual([cancel])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('session search lifecycle', () => {
  it.each([
    ['remote-access/denied', 'PERMISSION_DENIED'],
    ['gateway/bad-request', 'INVALID_CONFIGURATION'],
    ['gateway/internal', 'INTERNAL_ERROR'],
    ['gateway/cancelled', 'REQUEST_CANCELLED'],
    ['gateway/unknown', 'PROTOCOL_ERROR'],
  ])('does not replay %s, leak details or fall back to HTTP', async (code, expected) => {
    transport = connect(Alpha402VersionAdapter, 2)
    const result = search()
    const { item, socket, streamId } = await opened()
    item(matches(firstHit))
    socket.message({
      type: 'error',
      streamId,
      error: { code, message: 'search refused', details: { query: 'sensitive query' } },
    })
    await expect(result).rejects.toMatchObject({ code: expected })
    await expect(result).rejects.not.toThrow('sensitive query')
    expect(socket.sent).toHaveLength(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refuses a truncated stream and recovers on the shared socket', async () => {
    transport = connect()
    const result = search()
    const { item, end } = await opened()
    item(matches(firstHit))
    end()
    await expect(result).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
    const next = search()
    const sibling = await opened(1)
    sibling.item(done)
    await expect(next).resolves.toEqual({ items: [], hasMore: false })
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not open a socket after prior cancellation', async () => {
    transport = connect()
    await expect(search(AbortSignal.abort())).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(FakeWebSocket.instances).toHaveLength(0)
  })

  it('releases an abandoned handshake and its timer before the next search', async () => {
    transport = connect()
    const controller = new AbortController()
    const pending = search(controller.signal)
    const socket = FakeWebSocket.instances[0]!
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(socket.sent).toHaveLength(0)
    expect(socket.closeCalls).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    const retry = search()
    const next = await opened()
    expect(next.socket).not.toBe(socket)
    next.item(done)
    await expect(retry).resolves.toEqual({ items: [], hasMore: false })
  })

  it('does not interrupt a shared handshake when only the search is cancelled', async () => {
    transport = connect()
    const controller = new AbortController()
    const pending = search(controller.signal)
    const sibling = callRpc(transport, 'workspace.list', {})
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    const { socket, frame, item } = await opened()
    expect(frame).toMatchObject({ endpoint: 'workspace/follow' })
    item({
      type: 'baseline',
      value: { items: [], environments: [], pinnedSessionIds: [], archivedSessionIds: [] },
    })
    await expect(sibling).resolves.toMatchObject({ items: [] })
    expect(socket.closeCalls).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels only its own pending read and ignores late items while another search finishes', async () => {
    transport = connect()
    const abort = new AbortController()
    const old = search(abort.signal)
    const first = await opened()
    const current = search()
    const second = await opened(1)
    first.item(matches(firstHit))
    await vi.advanceTimersByTimeAsync(0)
    abort.abort()
    await expect(old).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    first.item(done)
    second.item(matches(secondHit))
    second.item(done)
    second.end()
    await expect(current).resolves.toEqual({
      items: [{ sessionId: secondHit.sessionId, snippet: secondHit.snippet }],
      hasMore: false,
    })
    expect(first.socket.sent.slice(2)).toEqual([first.cancel])
    expect(first.socket.closeCalls).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([false, true])('bounds the whole read even after a batch: %s', async (sendBatch) => {
    transport = connect()
    const result = search()
    const { item, socket, cancel } = await opened()
    const rejection = expect(result).rejects.toMatchObject({
      code: 'BACKEND_UNREACHABLE',
      context: { timedOut: true },
    })
    await vi.advanceTimersByTimeAsync(990)
    if (sendBatch) item(matches(firstHit))
    await vi.advanceTimersByTimeAsync(10)
    await rejection
    expect(socket.sent.slice(1)).toEqual([cancel])
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['disconnect', 'dispose'])('releases pending search on %s', async (cause) => {
    transport = connect()
    const result = search()
    const { socket } = await opened()
    const rejection = expect(result).rejects.toMatchObject({ code: 'BACKEND_UNREACHABLE' })
    if (cause === 'dispose') await transport.close()
    else socket.close()
    await rejection
    expect(socket.closeCalls).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
