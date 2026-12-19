// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostMessage, WebviewRequest } from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from './protocol-client.js'
import { createHostBackedAppStore as createAppStore } from '../test/host-window-store.js'

const activeSession = {
  id: 'session-timing',
  workspaceId: 'workspace-1',
  title: 'Timing conversation',
  blank: false,
  status: 'idle',
  createdAt: '2026-08-31T08:00:00.000Z',
  updatedAt: '2026-08-31T08:05:00.000Z',
} as const

function sessionOpenDetail(sessionId: string): unknown {
  return {
    ...activeSession,
    id: sessionId,
    history: [
      {
        sequence: 1,
        time: '2026-08-31T08:00:00.000Z',
        event: {
          type: 'message.user',
          sessionId,
          messageId: 'message-1',
          markdown: 'hello',
        },
      },
    ],
    historyHasMore: false,
    permissionPresets: [],
    configuration: {
      preset: 'standard',
      toolMode: 'native',
      permissionPreset: 'workspace-write',
      planMode: false,
      model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
    },
  }
}

function baseResponse(request: WebviewRequest, timing: 'ok' | 'throw' | 'reject'): unknown {
  switch (request.type) {
    case 'diagnostics.timing':
      if (timing === 'throw') throw new Error('timing endpoint failed')
      if (timing === 'reject') return Promise.reject(new Error('timing endpoint rejected'))
      return { reported: true }
    case 'app.ready':
    case 'runtime.update.check':
    case 'settings.read':
    case 'workspace.list':
    case 'providers.list':
    case 'models.list':
      return request.type === 'workspace.list' ? { items: [] } : undefined
    case 'session.list':
      return { items: [activeSession] }
    case 'preset.list':
      return { presets: [] }
    case 'session.queue.list':
    case 'goal.list':
    case 'job.list':
    case 'feedback.list':
    case 'command.list':
    case 'skill.list':
      return []
    case 'subagent.list':
      return { entries: [], parentAvailable: true }
    case 'models.session.list':
      return {
        models: [],
        failures: [],
        current: { providerId: 'deepseek', modelId: 'deepseek-chat' },
        routable: true,
      }
    case 'session.open':
      return sessionOpenDetail(request.payload.sessionId)
    default:
      return undefined
  }
}

type TimingRequest = Extract<WebviewRequest, { type: 'diagnostics.timing' }>

class TimingClient {
  public readonly requests: WebviewRequest[] = []
  private readonly listeners = new Set<(message: HostMessage) => void>()

  public constructor(private readonly timing: 'ok' | 'throw' | 'reject' = 'ok') {}

  public request<T>(request: WebviewRequest): Promise<T> {
    this.requests.push(request)
    return Promise.resolve(baseResponse(request, this.timing) as T)
  }

  public subscribe(listener: (message: HostMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  public dispose(): void {
    this.listeners.clear()
  }
}

const timingRequests = (client: TimingClient): readonly TimingRequest[] =>
  client.requests.filter((request): request is TimingRequest => request.type === 'diagnostics.timing')

describe('AppStore session.open timing report', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.body.replaceChildren()
  })

  it('reports boot/open/paint timings after first paint with only phase and duration', async () => {
    const client = new TimingClient()
    const store = createAppStore(client as unknown as ProtocolClient)
    const seenActive: (string | undefined)[] = []
    const originalRequest = client.request.bind(client)
    client.request = <T>(request: WebviewRequest): Promise<T> => {
      if (request.type === 'diagnostics.timing') seenActive.push(store.getState().activeSessionId)
      return originalRequest<T>(request)
    }

    await store.openSession(activeSession.id)

    const reported = timingRequests(client)
    expect(reported).toHaveLength(3)
    expect(new Set(reported.map((request) => request.payload.phase))).toEqual(
      new Set(['webview-boot-to-open', 'webview-open-to-paint', 'webview-boot-to-paint']),
    )
    for (const request of reported) {
      expect(Object.keys(request.payload).sort()).toEqual(['durationMs', 'phase'])
      expect(Number.isInteger(request.payload.durationMs)).toBe(true)
      expect(request.payload.durationMs).toBeGreaterThanOrEqual(0)
    }
    expect(JSON.stringify(reported)).not.toContain(activeSession.id)
    expect(JSON.stringify(reported)).not.toContain(activeSession.title)
    expect(seenActive).toEqual([activeSession.id, activeSession.id, activeSession.id])
    store.dispose()
  })

  it.each(['throw', 'reject'] as const)(
    'keeps the open flow intact when the timing report fails synchronously or asynchronously (%s)',
    async (mode) => {
      const client = new TimingClient(mode)
      const store = createAppStore(client as unknown as ProtocolClient)

      await expect(store.openSession(activeSession.id)).resolves.toBeUndefined()
      expect(store.getState().activeSessionId).toBe(activeSession.id)
      expect(timingRequests(client)).toHaveLength(3)
      store.dispose()
    },
  )

  it('reports boot phases only for the first painted open', async () => {
    const client = new TimingClient()
    const store = createAppStore(client as unknown as ProtocolClient)

    await store.openSession(activeSession.id)
    await store.openSession('session-timing-2')

    const phases = timingRequests(client).map((request) => request.payload.phase)
    expect(phases.filter((phase) => phase === 'webview-boot-to-open')).toHaveLength(1)
    expect(phases.filter((phase) => phase === 'webview-boot-to-paint')).toHaveLength(1)
    expect(phases.filter((phase) => phase === 'webview-open-to-paint')).toHaveLength(2)
    expect(phases.slice(3)).toEqual(['webview-open-to-paint'])
    store.dispose()
  })
})
