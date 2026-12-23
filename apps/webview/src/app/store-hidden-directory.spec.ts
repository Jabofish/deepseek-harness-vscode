// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostMessage } from '@dsh-vscode/webview-protocol'
import { WEBVIEW_BOOT_ELEMENT_ID } from './boot-state.js'
import type { ProtocolClient } from './protocol-client.js'
import { createHostBackedAppStore, type FixtureRequest } from '../test/host-window-store.js'

const session = {
  id: 's1',
  workspaceId: 'w1',
  title: 'Session',
  blank: false,
  status: 'idle',
  createdAt: '2026-08-31T08:00:00Z',
  updatedAt: '2026-08-31T08:00:00Z',
}

class Client {
  public readonly requests: FixtureRequest[] = []
  public onReady: (() => void) | undefined
  public subagentRead: (() => unknown) | undefined
  private readonly listeners = new Set<(message: HostMessage) => void>()
  public request<T>(request: FixtureRequest): Promise<T> {
    this.requests.push(request)
    let value: unknown
    switch (request.type) {
      case 'app.ready':
        this.onReady?.()
        break
      case 'session.open':
        value = {
          ...session,
          id: request.payload.sessionId,
          history: [],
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
        break
      case 'session.list':
      case 'workspace.list':
        value = { items: [] }
        break
      case 'subagent.list':
        value = this.subagentRead?.() ?? { entries: [], parentAvailable: true }
        break
      case 'models.session.list':
        value = { models: [], failures: [], routable: true }
        break
      default:
        value = []
    }
    return Promise.resolve(value as T)
  }
  public subscribe(listener: (message: HostMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  public emit(name: string, payload: unknown, sequence = 1): void {
    const message = { type: 'event', name, payload, sequence } as unknown as HostMessage
    for (const listener of this.listeners) listener(message)
  }
  public count(type: FixtureRequest['type']): number {
    return this.requests.filter((request) => request.type === type).length
  }
  public dispose(): void {
    this.listeners.clear()
  }
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}
const connected = (client: Client, generation: number): void =>
  client.emit('connection.snapshot', {
    kind: 'connected',
    backendInstanceId: 'fixture',
    connectionGeneration: generation,
  })
const make = (): { store: ReturnType<typeof createHostBackedAppStore>; client: Client } => {
  const client = new Client()
  return { client, store: createHostBackedAppStore(client as unknown as ProtocolClient) }
}

describe('hidden editor directory refresh', () => {
  afterEach(() => vi.restoreAllMocks())

  it('keeps a newer child catalog when an opening advisory read settles late', async () => {
    const { store, client } = make()
    let finish!: (value: unknown) => void
    const old = new Promise((resolve) => (finish = resolve))
    let reads = 0
    const latest = {
      entries: [{ kind: 'diagnostic', id: 'new', parentSessionId: 's1', reason: 'unavailable' }],
      parentAvailable: true,
    }
    client.subagentRead = () => (++reads === 1 ? old : latest)
    try {
      connected(client, 1)
      await store.openSession('s1')
      client.emit('session.subscribed', { sessionId: 's1' })
      await flush()
      expect(store.getState().subagents).toEqual(latest)
      finish({ entries: [], parentAvailable: true })
      await flush()
      expect(store.getState().subagents).toEqual(latest)
    } finally {
      store.dispose()
    }
  })

  it('returns an explicit child read even when a newer advisory read owns publication', async () => {
    const { store, client } = make()
    let finish!: (value: unknown) => void
    const old = new Promise((resolve) => (finish = resolve))
    const latest = {
      entries: [{ kind: 'diagnostic', id: 'new', parentSessionId: 's1', reason: 'unavailable' }],
      parentAvailable: true,
    }
    try {
      connected(client, 1)
      await store.openSession('s1')
      await flush()
      let reads = 0
      client.subagentRead = () => (++reads === 1 ? old : latest)
      const explicit = store.loadSubagentChildren('s1')
      client.emit('session.subscribed', { sessionId: 's1' })
      await flush()
      expect(store.getState().subagents).toEqual(latest)
      const original = { entries: [], parentAvailable: true }
      finish(original)
      await expect(explicit).resolves.toEqual(original)
      expect(store.getState().subagents).toEqual(latest)
    } finally {
      store.dispose()
    }
  })

  it('coalesces hidden membership updates on reveal while refreshing archives and removals immediately', async () => {
    let hidden = true
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    const { store, client } = make()
    try {
      client.emit('ui.surface.assigned', { kind: 'editor' })
      connected(client, 1)
      await flush()
      const baseline = client.count('session.list')
      for (let n = 0; n < 20; n++) client.emit('session.added', { ...session, id: 'added-' + n }, n + 2)
      client.emit('workspace.order.changed', {})
      await flush()
      expect(client.count('session.list')).toBe(baseline)
      client.emit('archived.sessions.changed', {})
      client.emit('session.removed', { sessionId: 'removed' })
      await flush()
      expect(client.count('session.list')).toBe(baseline + 2)
      client.emit('session.added', { ...session, id: 'last' })
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()
      expect(client.count('session.list')).toBe(baseline + 3)
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()
      expect(client.count('session.list')).toBe(baseline + 3)
    } finally {
      store.dispose()
    }
  })

  it('coalesces a visible replay and reads again after its last addition', async () => {
    const { store, client } = make()
    try {
      client.emit('ui.surface.assigned', { kind: 'editor' })
      client.emit('ui.surface.visibility', { visible: true })
      connected(client, 1)
      await flush()
      const baseline = client.count('session.list')
      for (let n = 0; n < 100; n++) client.emit('session.added', { ...session, id: 'added-' + n }, n + 2)
      expect(client.count('session.list')).toBe(baseline + 1)
      await flush()
      expect(client.count('session.list')).toBe(baseline + 2)
    } finally {
      store.dispose()
    }
  })

  it('opens a bound hidden transcript but loads startup catalogs once at reveal', async () => {
    const seed = document.createElement('script')
    seed.type = 'application/json'
    seed.id = WEBVIEW_BOOT_ELEMENT_ID
    seed.textContent = JSON.stringify({
      surface: { kind: 'editor', sessionId: 's1' },
      connection: { kind: 'connected' },
    })
    document.body.append(seed)
    const { store, client } = make()
    try {
      client.onReady = () => {
        connected(client, 1)
        client.emit('ui.surface.visibility', { visible: false })
        client.emit('ui.surface.assigned', { kind: 'editor', sessionId: 's1' })
      }
      await store.initialize()
      expect(client.count('session.open')).toBe(1)
      expect(client.count('session.list')).toBe(0)
      client.emit('session.added', session)
      client.emit('ui.surface.visibility', { visible: true })
      await flush()
      expect(client.count('session.list')).toBe(1)
    } finally {
      store.dispose()
      seed.remove()
    }
  })

  it('coalesces subscription replays before rebuilding a hidden editor child catalog', async () => {
    const { store, client } = make()
    try {
      connected(client, 1)
      client.emit('ui.surface.assigned', { kind: 'editor', sessionId: 's1' })
      await flush()
      expect(store.getState().activeSessionId).toBe('s1')
      const baseline = client.count('subagent.list')
      const repeat = (): void => {
        for (let n = 0; n < 20; n++)
          client.emit('session.subscribed', { sessionId: 's1', lastSequence: n }, n + 1)
      }
      client.emit('ui.surface.visibility', { visible: false })
      repeat()
      await flush()
      expect(client.count('subagent.list')).toBe(baseline)
      client.emit('ui.surface.visibility', { visible: true })
      repeat()
      expect(client.count('subagent.list')).toBe(baseline + 1)
      await flush()
      expect(client.count('subagent.list')).toBe(baseline + 2)
      client.emit('ui.surface.visibility', { visible: false })
      repeat()
      client.emit('ui.surface.assigned', { kind: 'editor', sessionId: 's2' })
      await flush()
      expect(store.getState().activeSessionId).toBe('s2')
      const next = client.count('subagent.list')
      client.emit('ui.surface.visibility', { visible: true })
      await flush()
      expect(client.count('subagent.list')).toBe(next)
    } finally {
      store.dispose()
    }
  })

  it('uses retained panel visibility even when Chromium reports a visible document', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const { store, client } = make()
    try {
      client.emit('ui.surface.visibility', { visible: false })
      client.emit('ui.surface.assigned', { kind: 'editor' })
      connected(client, 1)
      await flush()
      const baseline = client.count('session.list')
      for (let n = 0; n < 20; n++) client.emit('session.added', { ...session, id: 'new-' + n })
      document.dispatchEvent(new Event('visibilitychange'))
      client.emit('ui.surface.visibility', { visible: 'false' })
      await flush()
      expect(client.count('session.list')).toBe(baseline)
      client.emit('ui.surface.visibility', { visible: true })
      client.emit('ui.surface.visibility', { visible: true })
      await flush()
      expect(client.count('session.list')).toBe(baseline + 1)
    } finally {
      store.dispose()
    }
  })

  it('keeps sidebar membership refreshes immediate even when the document is hidden', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const { store, client } = make()
    try {
      client.emit('ui.surface.assigned', { kind: 'sidebar' })
      connected(client, 1)
      await flush()
      const baseline = client.count('session.list')
      client.emit('session.added', { ...session, id: 'new' })
      await flush()
      expect(client.count('session.list')).toBe(baseline + 1)
    } finally {
      store.dispose()
    }
  })

  it('deduplicates same-identity command reads and refreshes after resync or a new connection', async () => {
    const { store, client } = make()
    try {
      connected(client, 1)
      await store.openSession('s1')
      await flush()
      const commands = client.count('command.list')
      const skills = client.count('skill.list')
      for (let n = 0; n < 15; n++) connected(client, 1)
      await flush()
      expect(client.count('command.list')).toBe(commands)
      expect(client.count('skill.list')).toBe(skills)
      // The Host answers snapshot-only readiness with the same identity.
      client.onReady = () => connected(client, 1)
      client.emit('ui.resync', {})
      await flush()
      expect(client.count('command.list')).toBeGreaterThan(commands)
      expect(client.count('skill.list')).toBeGreaterThan(skills)
      const recovered = client.count('command.list')
      client.emit('remote.event', { name: 'commands/change' })
      await flush()
      expect(client.count('command.list')).toBeGreaterThan(recovered)
      const changed = client.count('command.list')
      connected(client, 2)
      await flush()
      expect(client.count('command.list')).toBeGreaterThan(changed)
      const identified = client.count('command.list')
      client.emit('connection.snapshot', { kind: 'connected' })
      await flush()
      expect(client.count('command.list')).toBeGreaterThan(identified)
    } finally {
      store.dispose()
    }
  })
})
