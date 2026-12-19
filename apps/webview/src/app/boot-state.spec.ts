// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostEvent, HostMessage, WebviewRequest } from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from './protocol-client.js'
import { createHostBackedAppStore as createAppStore } from '../test/host-window-store.js'
import { parseWebviewBootState, readWebviewBootState, WEBVIEW_BOOT_ELEMENT_ID } from './boot-state.js'
import { createInitialState } from './store/initial-state.js'

const session = {
  id: 's1',
  workspaceId: 'workspace-1',
  title: 'Session one',
  blank: false,
  status: 'idle',
  createdAt: '2026-09-16T00:00:00.000Z',
  updatedAt: '2026-09-16T00:00:00.000Z',
} as const

function sessionDetail(sessionId: string): unknown {
  return {
    ...session,
    id: sessionId,
    history: [],
    permissionPresets: ['workspace-write'],
    configuration: {
      preset: 'standard',
      toolMode: 'native',
      permissionPreset: 'workspace-write',
      planMode: false,
      model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
    },
  }
}

function bootResponse(request: WebviewRequest): unknown {
  switch (request.type) {
    case 'session.list':
      return { items: [session] }
    case 'workspace.list':
      return []
    case 'session.open':
      return sessionDetail(request.payload.sessionId)
    case 'subagent.list':
      return { entries: [], parentAvailable: true }
    case 'models.session.list':
      return {
        models: [],
        failures: [],
        current: { providerId: 'deepseek', modelId: 'deepseek-chat' },
        routable: true,
      }
    default:
      return undefined
  }
}

class BootClient {
  public readonly requests: WebviewRequest[] = []
  private readonly listeners = new Set<(message: HostMessage) => void>()
  private sequence = 0
  public openGate: Promise<void> | undefined

  public request<T>(request: WebviewRequest): Promise<T> {
    this.requests.push(request)
    if (request.type === 'app.ready') {
      this.emit('connection.snapshot', { kind: 'connected', dshVersion: '0.3.0' })
      this.emit('ui.surface.assigned', { kind: 'editor', sessionId: 's1' })
    }
    if (request.type === 'session.open' && this.openGate !== undefined)
      return this.openGate.then(() => bootResponse(request) as T)
    return Promise.resolve(bootResponse(request) as T)
  }

  public subscribe(listener: (message: HostMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  public dispose(): void {
    this.listeners.clear()
  }

  public emit(name: string, payload: unknown): void {
    this.sequence += 1
    const message: HostEvent = { type: 'event', name, sequence: this.sequence, payload }
    for (const listener of this.listeners) listener(message)
  }
}

function installBoot(value: unknown): void {
  const script = document.createElement('script')
  script.type = 'application/json'
  script.id = WEBVIEW_BOOT_ELEMENT_ID
  script.textContent = JSON.stringify(value)
  document.body.append(script)
}

describe('Webview boot state parsing', () => {
  afterEach(() => {
    document.body.replaceChildren()
    vi.useRealTimers()
  })

  it('validates the embedded payload and fails closed on malformed or unexpected data', () => {
    expect(
      parseWebviewBootState(
        JSON.stringify({
          surface: { kind: 'editor', sessionId: 's1' },
          connection: { kind: 'connected' },
        }),
      ),
    ).toEqual({
      surface: { kind: 'editor', sessionId: 's1' },
      connection: { kind: 'connected' },
    })
    expect(
      parseWebviewBootState(
        JSON.stringify({
          surface: { kind: 'editor', sessionId: 's1' },
          connection: { kind: 'connected', endpoint: 'http://127.0.0.1:3080' },
        }),
      ),
    ).toBeUndefined()
    expect(parseWebviewBootState('{')).toBeUndefined()
    expect(parseWebviewBootState(null)).toBeUndefined()
    expect(readWebviewBootState()).toBeUndefined()
  })

  it('seeds only the editor surface identity and safe connection summary', () => {
    const boot = {
      surface: { kind: 'editor' as const, sessionId: 's1', parentSessionId: 'p1' },
      connection: { kind: 'failed' as const, message: 'DSH did not start.', retryable: true },
    }
    const state = createInitialState({}, boot)
    expect(state.surface).toEqual(boot.surface)
    expect(state.backend).toEqual(boot.connection)
    expect(state.activeSessionId).toBeUndefined()
    expect(createInitialState({}).surface).toBeUndefined()
  })

  it('hydrates through the ordinary Host events without opening the session twice', async () => {
    installBoot({
      surface: { kind: 'editor', sessionId: 's1', parentSessionId: 'p1' },
      connection: { kind: 'connected' },
    })
    expect(readWebviewBootState()).toEqual({
      surface: { kind: 'editor', sessionId: 's1', parentSessionId: 'p1' },
      connection: { kind: 'connected' },
    })
    const client = new BootClient()
    let resolveOpen!: () => void
    client.openGate = new Promise<void>((resolve) => {
      resolveOpen = resolve
    })
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      expect(store.getState().surface).toEqual({
        kind: 'editor',
        sessionId: 's1',
        parentSessionId: 'p1',
      })
      expect(store.getState().backend).toEqual({ kind: 'connected' })
      expect(store.getState().activeSessionId).toBeUndefined()

      await store.initialize()
      await vi.waitFor(() =>
        expect(client.requests.filter((request) => request.type === 'session.open')).toHaveLength(1),
      )
      expect(store.getState().activeSessionId).toBeUndefined()

      // Repeated Host assignments for the same bound tab still do not reopen.
      client.emit('ui.surface.assigned', { kind: 'editor', sessionId: 's1', parentSessionId: 'p1' })
      client.emit('connection.snapshot', { kind: 'connected', dshVersion: '0.3.0' })
      await Promise.resolve()
      expect(client.requests.filter((request) => request.type === 'session.open')).toHaveLength(1)

      resolveOpen()
      await vi.waitFor(() => expect(store.getState().activeSessionId).toBe('s1'))
      expect(store.getState().surface).toEqual({
        kind: 'editor',
        sessionId: 's1',
        parentSessionId: 'p1',
      })
    } finally {
      store.dispose()
    }
  })
})
