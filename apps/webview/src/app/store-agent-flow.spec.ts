import { describe, expect, it, vi } from 'vitest'
import type { FeatureRequest, HostMessage } from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from './protocol-client.js'
import {
  createHostBackedAppStore as createAppStore,
  type FixtureRequest as WebviewRequest,
} from '../test/host-window-store.js'
import { createFeatureActions } from './store/feature-actions.js'
import { createInitialState } from './store/initial-state.js'
import type { AppState } from './store/types.js'

const projection = {
  nodes: [],
  edges: [],
  agents: [{ id: 'agent:child-1', label: 'Child task' }],
  truncated: false,
}

const minimalProjection = {
  nodes: [
    {
      id: 'turn:1',
      agentId: 'agent:child-1',
      kind: 'turn',
      role: 'agent',
      status: 'completed',
    },
  ],
  edges: [],
  agents: [{ id: 'agent:child-1', label: 'Child task', preset: 'admin', depth: 0 }],
  truncated: false,
}

const messagePayload = {
  kind: 'message',
  role: 'assistant',
  markdown: 'Answer text',
  reasoning: 'Reasoning text',
  truncated: false,
}

const toolPayload = {
  kind: 'tool',
  input: 'input summary',
  output: 'output summary',
  error: 'error summary',
  truncated: true,
}

class FakeClient {
  public readonly requests: (WebviewRequest | FeatureRequest)[] = []
  public readonly signals: (AbortSignal | undefined)[] = []
  public featureError: Error | undefined
  public deferred: { readonly promise: Promise<unknown>; resolve(value: unknown): void } | undefined

  public constructor(private readonly answer: (request: FeatureRequest | WebviewRequest) => unknown) {}

  public request<T>(request: WebviewRequest, signal?: AbortSignal): Promise<T> {
    this.requests.push(request)
    this.signals.push(signal)
    return Promise.resolve(this.answer(request) as T)
  }

  public featureRequest<T>(request: FeatureRequest, signal?: AbortSignal): Promise<T> {
    this.requests.push(request)
    this.signals.push(signal)
    if (this.featureError !== undefined) return Promise.reject(this.featureError)
    const result = this.deferred === undefined ? Promise.resolve(this.answer(request)) : this.deferred.promise
    if (signal === undefined) return result as Promise<T>
    if (signal.aborted) return Promise.reject(abortError())
    return new Promise<T>((resolve, reject) => {
      const abort = (): void => reject(abortError())
      signal.addEventListener('abort', abort, { once: true })
      result.then(
        (value) => {
          signal.removeEventListener('abort', abort)
          resolve(value as T)
        },
        (reason: unknown) => {
          signal.removeEventListener('abort', abort)
          reject(reason instanceof Error ? reason : new Error(String(reason)))
        },
      )
    })
  }

  public subscribe(_listener: (message: HostMessage) => void): () => void {
    return () => undefined
  }

  public dispose(): void {
    this.requests.length = 0
  }
}

function answer(request: FeatureRequest | WebviewRequest): unknown {
  if (request.type === 'flow.read') return { kind: 'agent.flow', projection: minimalProjection }
  if (request.type === 'flow.payload')
    return {
      kind: 'flow.payload',
      payload: request.payload.sourceId === 'tool-1' ? toolPayload : messagePayload,
    }
  if (request.type === 'subagent.list') return { entries: [], parentAvailable: true }
  if (request.type === 'session.list') return { items: [] }
  if (request.type === 'workspace.list') return []
  if (request.type === 'preset.list') return { presets: [] }
  return undefined
}

describe('store agent flow read', () => {
  it('requests flow.read for a child session and parses the sanitised projection', async () => {
    const client = new FakeClient(answer)
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      const result = await store.readAgentFlow('child-1')
      expect(result).toEqual(minimalProjection)
      expect(client.requests).toContainEqual(
        expect.objectContaining({ type: 'flow.read', payload: { sessionId: 'child-1' } }),
      )
    } finally {
      store.dispose()
    }
  })

  it('passes cancellation to the client, propagates host errors and rejects malformed payloads', async () => {
    const client = new FakeClient(answer)
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      const controller = new AbortController()
      client.deferred = { promise: new Promise(() => undefined), resolve: () => undefined }
      const pending = store.readAgentFlow('child-1', controller.signal)
      await Promise.resolve()
      expect(client.signals.at(-1)).toBe(controller.signal)
      const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      controller.abort()
      await rejected
    } finally {
      store.dispose()
    }

    const failing = new FakeClient(answer)
    failing.featureError = new Error('Offline')
    const failingStore = createAppStore(failing as unknown as ProtocolClient)
    try {
      await expect(failingStore.readAgentFlow('child-1')).rejects.toThrow('Offline')
    } finally {
      failingStore.dispose()
    }

    const malformed = createAppStore(
      new FakeClient(() => ({ kind: 'agent.flow', projection: undefined })) as unknown as ProtocolClient,
    )
    try {
      await expect(malformed.readAgentFlow('child-1')).resolves.toBeUndefined()
    } finally {
      malformed.dispose()
    }
  })

  it('discards a response after the conversation generation or session changes', async () => {
    let state: AppState = {
      ...createInitialState({}),
      activeSessionId: 'parent',
      connectionEpoch: 1,
    }
    let resolve!: (value: unknown) => void
    const pending = new Promise<unknown>((done) => {
      resolve = done
    })
    const featureRequest = vi.fn(() => pending)
    const features = createFeatureActions({
      client: { featureRequest } as unknown as ProtocolClient,
      getState: () => state,
      setState: (update) => {
        state = typeof update === 'function' ? update(state) : update
      },
      sessionWorkspaceFolderId: () => 'folder-1',
    })
    const sessionSwitch = features.methods.readAgentFlow('child-1')
    state = { ...state, activeSessionId: 'other' }
    resolve({ kind: 'agent.flow', projection })
    await expect(sessionSwitch).resolves.toBeUndefined()

    const epochSwitch = features.methods.readAgentFlow('child-1')
    state = { ...state, connectionEpoch: 2 }
    resolve({ kind: 'agent.flow', projection })
    await expect(epochSwitch).resolves.toBeUndefined()
  })

  it('reuses the subagent.list route with an optional signal for nested catalogue discovery', async () => {
    const client = new FakeClient(answer)
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      const controller = new AbortController()
      const catalog = await store.loadSubagentChildren('child-1', controller.signal)
      expect(catalog).toEqual({ entries: [], parentAvailable: true })
      expect(client.requests).toContainEqual(
        expect.objectContaining({ type: 'subagent.list', payload: { sessionId: 'child-1' } }),
      )
      expect(client.signals.at(-1)).toBe(controller.signal)
      expect(store.getState().subagents.entries).toEqual([])
    } finally {
      store.dispose()
    }
  })

  it('requests flow.payload for a selected child node and parses bounded message and tool payloads', async () => {
    const client = new FakeClient(answer)
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      expect(await store.readAgentFlowPayload('child-1', 'assistant-1')).toEqual(messagePayload)
      expect(client.requests).toContainEqual(
        expect.objectContaining({
          type: 'flow.payload',
          payload: { sessionId: 'child-1', sourceId: 'assistant-1' },
        }),
      )
      expect(await store.readAgentFlowPayload('child-1', 'tool-1')).toEqual(toolPayload)
    } finally {
      store.dispose()
    }
  })

  it('passes cancellation, propagates host errors and rejects malformed or unavailable payloads', async () => {
    const client = new FakeClient(answer)
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      const controller = new AbortController()
      client.deferred = { promise: new Promise(() => undefined), resolve: () => undefined }
      const pending = store.readAgentFlowPayload('child-1', 'user-1', controller.signal)
      await Promise.resolve()
      expect(client.signals.at(-1)).toBe(controller.signal)
      const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      controller.abort()
      await rejected
    } finally {
      store.dispose()
    }

    const failing = new FakeClient(answer)
    failing.featureError = new Error('Offline')
    const failingStore = createAppStore(failing as unknown as ProtocolClient)
    try {
      await expect(failingStore.readAgentFlowPayload('child-1', 'user-1')).rejects.toThrow('Offline')
    } finally {
      failingStore.dispose()
    }

    for (const payload of [
      undefined,
      { kind: 'message', role: 'assistant', markdown: 'x' },
      { kind: 'tool', input: 'x', truncated: false, extra: true },
    ]) {
      const malformed = createAppStore(
        new FakeClient(() => ({ kind: 'flow.payload', payload })) as unknown as ProtocolClient,
      )
      try {
        await expect(malformed.readAgentFlowPayload('child-1', 'source-1')).resolves.toBeUndefined()
      } finally {
        malformed.dispose()
      }
    }

    let state: AppState = { ...createInitialState({}), activeSessionId: 'parent', connectionEpoch: 1 }
    const unavailable = createFeatureActions({
      client: {} as unknown as ProtocolClient,
      getState: () => state,
      setState: (update) => {
        state = typeof update === 'function' ? update(state) : update
      },
      sessionWorkspaceFolderId: () => 'folder-1',
    })
    await expect(unavailable.methods.readAgentFlowPayload('child-1', 'source-1')).resolves.toBeUndefined()
  })

  it('discards a flow.payload response after the conversation generation or session changes', async () => {
    let state: AppState = {
      ...createInitialState({}),
      activeSessionId: 'parent',
      connectionEpoch: 1,
    }
    let resolve!: (value: unknown) => void
    const pending = new Promise<unknown>((done) => {
      resolve = done
    })
    const featureRequest = vi.fn(() => pending)
    const features = createFeatureActions({
      client: { featureRequest } as unknown as ProtocolClient,
      getState: () => state,
      setState: (update) => {
        state = typeof update === 'function' ? update(state) : update
      },
      sessionWorkspaceFolderId: () => 'folder-1',
    })
    const sessionSwitch = features.methods.readAgentFlowPayload('child-1', 'user-1')
    state = { ...state, activeSessionId: 'other' }
    resolve({ kind: 'flow.payload', payload: messagePayload })
    await expect(sessionSwitch).resolves.toBeUndefined()

    const epochSwitch = features.methods.readAgentFlowPayload('child-1', 'user-1')
    state = { ...state, connectionEpoch: 2 }
    resolve({ kind: 'flow.payload', payload: toolPayload })
    await expect(epochSwitch).resolves.toBeUndefined()
  })
})

function abortError(): Error {
  const error = new Error('Cancelled')
  error.name = 'AbortError'
  return error
}
