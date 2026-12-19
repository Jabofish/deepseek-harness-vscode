import { describe, expect, it } from 'vitest'
import type { SessionDetail, SessionSummary } from '@dsh-vscode/domain'
import type { HostMessage } from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from './protocol-client.js'
import {
  createHostBackedAppStore as createAppStore,
  type FixtureRequest as WebviewRequest,
} from '../test/host-window-store.js'

const SESSION = 'fresh-summary'
const CREATED = 1_700_000_000_000
const PROMPT = CREATED + 60_000

const listed: SessionSummary = {
  id: SESSION,
  workspaceId: 'workspace-1',
  title: 'Old title',
  blank: true,
  status: 'running',
  createdAt: new Date(CREATED).toISOString(),
  updatedAt: new Date(CREATED).toISOString(),
}
const opened: SessionDetail = {
  ...listed,
  title: 'Accepted title',
  blank: false,
  status: 'idle',
  updatedAt: new Date(PROMPT).toISOString(),
  agentPreset: 'review',
  history: [],
  historyHasMore: false,
  configuration: {
    preset: 'review',
    toolMode: 'native',
    permissionPreset: 'workspace-write',
    planMode: false,
    model: { providerId: '', modelId: '' },
  },
}

// UI boundary regression: a structured event is actually delivered to the
// store before the refreshed detail arrives. Adapter races are tested at the
// repository boundary; neither suite substitutes for an Extension Host replay.
class SummaryClient {
  private readonly listeners = new Set<(message: HostMessage) => void>()
  private deferred: { readonly type: WebviewRequest['type']; readonly promise: Promise<unknown> } | undefined

  public deferNext(type: WebviewRequest['type']): (value: unknown) => void {
    let resolve!: (value: unknown) => void
    const promise = new Promise<unknown>((resolvePromise) => {
      resolve = resolvePromise
    })
    this.deferred = { type, promise }
    return resolve
  }

  public request<T>(request: WebviewRequest): Promise<T> {
    if (this.deferred?.type === request.type) {
      const { promise } = this.deferred
      this.deferred = undefined
      return promise as Promise<T>
    }
    switch (request.type) {
      case 'session.list':
        return Promise.resolve({ items: [listed] } as T)
      case 'session.open':
        return Promise.resolve(opened as T)
      case 'subagent.list':
        return Promise.resolve({ entries: [], parentAvailable: true } as T)
      default:
        return Promise.resolve([] as T)
    }
  }

  public subscribe(listener: (message: HostMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  public dispose(): void {
    this.listeners.clear()
  }

  public idle(): void {
    const payload = { type: 'session.status', sessionId: SESSION, status: 'idle' } as const
    for (const listener of this.listeners)
      listener({ type: 'event', sequence: 1, name: payload.type, payload })
  }

  public emit(name: string, payload: unknown, sequence = 2): void {
    for (const listener of this.listeners) listener({ type: 'event', sequence, name, payload })
  }
}

describe('Reopened session summaries in the Webview store', () => {
  it('keeps a received idle status and refreshed durable fields across repeated opens', async () => {
    const client = new SummaryClient()
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      await store.refreshSessions()
      expect(store.getState().sessions[0]?.status).toBe('running')
      client.idle()
      expect(store.getState().sessions[0]?.status).toBe('idle')
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await store.openSession(SESSION)
        expect(store.getState().sessions[0]).toMatchObject({
          title: 'Accepted title',
          blank: false,
          status: 'idle',
          updatedAt: new Date(PROMPT).toISOString(),
          agentPreset: 'review',
        })
        expect(store.getState().configuration?.preset).toBe('review')
      }
    } finally {
      store.dispose()
    }
  })

  it('tracks live session.jobs.activity across refreshes and ignores malformed payloads', async () => {
    const client = new SummaryClient()
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      await store.refreshSessions()
      expect(store.getState().sessions[0]?.hasRunningJobs).toBeUndefined()

      client.emit('session.jobs.activity', { sessionId: SESSION, running: true, extra: 'rejected' }, 2)
      expect(store.getState().sessions[0]?.hasRunningJobs).toBeUndefined()

      client.emit('session.jobs.activity', { sessionId: SESSION, running: true }, 3)
      expect(store.getState().sessions[0]?.hasRunningJobs).toBe(true)

      await store.openSession(SESSION)
      // Reopening a session retains its known running-job indicator on first paint.
      expect(store.getState().sessions[0]?.hasRunningJobs).toBe(true)

      client.emit('session.jobs.activity', { sessionId: SESSION, running: false }, 4)
      expect(store.getState().sessions[0]?.hasRunningJobs).toBeUndefined()
    } finally {
      store.dispose()
    }
  })

  it('discards an outstanding directory read when the connection is lost', async () => {
    const client = new SummaryClient()
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      await store.refreshSessions()
      client.emit('session.jobs.activity', { sessionId: SESSION, running: true })
      const finish = client.deferNext('session.list')
      const oldRead = store.refreshSessions()
      client.emit('connection.lost', { reason: 'Disconnected' }, 3)
      const afterLoss = store.getState().sessions
      finish({ items: [{ ...listed, title: 'Departed host' }] })
      await oldRead
      expect(store.getState().sessions).toEqual(afterLoss)

      const reply = client.deferNext('session.list')
      const freshRead = store.refreshSessions()
      reply({ items: [{ ...listed, title: 'Fresh roster', status: 'idle' }] })
      await freshRead
      expect(store.getState().sessions[0]).toMatchObject({ title: 'Fresh roster', status: 'idle' })
      expect(store.getState().sessions[0]?.hasRunningJobs).toBeUndefined()
    } finally {
      store.dispose()
    }
  })

  it('prevents stale session.open and session.list snapshots from clobbering live job activity or newer statuses', async () => {
    const client = new SummaryClient()
    const store = createAppStore(client as unknown as ProtocolClient)
    try {
      await store.refreshSessions()
      client.idle()
      expect(store.getState().sessions[0]?.status).toBe('idle')

      // 1) In-flight session.list returns fresh status:'running' + stale hasRunningJobs:true
      //    plus a brand-new subagent whose live job event arrived before session.list settled.
      const resolveList = client.deferNext('session.list')
      const listPromise = store.refreshSessions()
      client.emit('session.jobs.activity', { sessionId: SESSION, running: true }, 10)
      client.emit('session.jobs.activity', { sessionId: SESSION, running: false }, 11)
      client.emit('session.jobs.activity', { sessionId: 'new-subagent', running: true }, 12)
      resolveList({
        items: [
          { ...listed, status: 'running', hasRunningJobs: true },
          {
            ...listed,
            id: 'new-subagent',
            origin: 'subagent',
            parentSessionId: SESSION,
            status: 'idle',
          },
        ],
      })
      await listPromise

      const rootAfterList = store.getState().sessions.find((row) => row.id === SESSION)
      const childAfterList = store.getState().sessions.find((row) => row.id === 'new-subagent')
      expect(rootAfterList?.status).toBe('running')
      expect(rootAfterList?.hasRunningJobs).toBeUndefined()
      expect(childAfterList?.hasRunningJobs).toBe(true)

      // 2) In-flight session.open returns stale hasRunningJobs:true after a live clearing event.
      client.emit('session.jobs.activity', { sessionId: SESSION, running: true }, 13)
      const resolveOpen = client.deferNext('session.open')
      const openPromise = store.openSession(SESSION)
      client.emit('session.jobs.activity', { sessionId: SESSION, running: false }, 14)
      resolveOpen({ ...opened, hasRunningJobs: true })
      await openPromise

      expect(store.getState().sessions.find((row) => row.id === SESSION)?.hasRunningJobs).toBeUndefined()
    } finally {
      store.dispose()
    }
  })
})
