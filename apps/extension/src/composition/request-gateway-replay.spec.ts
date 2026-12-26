import { describe, expect, it, vi } from 'vitest'
import { BackendService } from '@dsh-vscode/application'
import type { BackendEvent, BackendState, DshBackend } from '@dsh-vscode/domain'
import type { HostMessage } from '@dsh-vscode/webview-protocol'
import { WebviewSurfaceRegistry } from '../view/webview-surface-registry.js'
import { sessionWatchFixture, transcriptWindowFixture } from '../view/transcript-window.fixture.js'
import { createHostEventPipeline } from './host-event-pipeline.js'
import { createRequestGateway } from './request-handler.js'

vi.mock('vscode', () => ({
  commands: { executeCommand: () => Promise.resolve() },
  workspace: { isTrusted: true },
}))

type Event = Extract<HostMessage, { type: 'event' }>

function replayFixture(failFirstApproval?: () => void): {
  posted: Event[]
  replies: HostMessage[]
  attach: (generation: number) => void
  emit: (event: BackendEvent) => void
  leave: () => void
  recover: (requestId: string) => Promise<void>
  run: (onReceipt?: () => void | Promise<void>, at?: string) => Promise<void>
} {
  const service = new BackendService()
  const posted: Event[] = []
  const replies: HostMessage[] = []
  let emit!: (event: BackendEvent) => void
  let state: BackendState = { kind: 'idle' }
  let ready = false
  let beforeAck: ((event: Event) => void) | undefined
  const diagnostics = { log: vi.fn() }
  const shared = {
    diagnostics,
    backendService: service,
    currentWorkspaceFolders: () => [],
    temporaryWorkspaceManager: {},
    post: () => Promise.resolve(true),
  }
  const pipeline = createHostEventPipeline({
    ...shared,
    surfaceIds: () => (ready ? ['sidebar'] : []),
    transcript: { accept: () => false, dispose: vi.fn() },
    runtimeUpdateProgress: { current: vi.fn() },
    postTo: (surface: string, message: HostMessage) => {
      if (message.type === 'event') {
        if (message.name === 'permission.requested' && failFirstApproval !== undefined) {
          failFirstApproval()
          failFirstApproval = undefined
          return Promise.resolve(false)
        }
        posted.push(message)
        beforeAck?.(message)
        pipeline.acknowledgeEvents(surface, message.sequence)
      }
      return Promise.resolve(true)
    },
  } as never)
  const attach = (generation: number): void => {
    const backend = {
      connection: {
        connectionGeneration: generation,
        capabilities: { features: new Set(), dshVersion: 'fixture' },
      },
      events: {
        subscribe: (listener: (event: BackendEvent) => void) => {
          emit = listener
          return () => undefined
        },
      },
    } as unknown as DshBackend
    service.attach(backend, (event) => {
      void pipeline.postBackendEvent(backend, event)
    })
    state = { kind: 'connected', backend: backend.connection }
  }
  const gateway = createRequestGateway({
    ...shared,
    postTo: (_surface: string, message: HostMessage) => {
      replies.push(message)
      return Promise.resolve(true)
    },
    postEvent: pipeline.postEvent,
    postEventTo: pipeline.postEventTo,
    forgetHostSurface: pipeline.forgetSurface,
    surfaces: new WebviewSurfaceRegistry(),
    sessionWatch: sessionWatchFixture(),
    transcript: transcriptWindowFixture(),
    context: { extensionUri: { fsPath: '/fixture' }, subscriptions: [] },
    coordinator: { getState: () => state },
  } as never)
  attach(1)
  emit({ type: 'session.status', sessionId: 's', status: 'running' })
  emit({ type: 'session.subscribed', sessionId: 's', lastSequence: 1, controlBaseline: false })
  emit({
    type: 'permission.requested',
    request: {
      id: 'approve',
      rpcId: 'p',
      sessionId: 's',
      title: 'Fixture',
      description: 'Confirm',
      risk: 'medium',
      options: [{ id: 'deny', label: 'Reject', kind: 'deny' }],
    },
  })
  emit({
    type: 'question.requested',
    question: { id: 'next', sessionId: 's', rpcId: 'q', prompt: 'Next?', allowFreeText: true },
  })
  const recover = (requestId: string): Promise<void> =>
    gateway.router.handle(
      { protocolVersion: 1, message: { type: 'app.ready', requestId, payload: { snapshotOnly: true } } },
      'sidebar',
    )
  return {
    posted,
    replies,
    attach,
    emit: (event: BackendEvent) => emit(event),
    leave: () => {
      state = { kind: 'idle' }
      pipeline.publishState(state)
    },
    recover,
    run: async (onReceipt?: () => void | Promise<void>, at = 'session.status') => {
      let followUp = Promise.resolve()
      ready = true
      beforeAck = (message) => {
        if (message.name !== at) return
        beforeAck = undefined
        followUp = Promise.resolve(onReceipt?.())
      }
      try {
        await recover('restore')
        await followUp
        expect(posted.some((message) => message.name === 'session.status')).toBe(true)
      } finally {
        gateway.router.cancelAll()
        pipeline.dispose()
        await service.detach()
      }
    },
  }
}

describe('surface recovery while control delivery waits for a receipt', () => {
  it('cannot replay dead interactions when only the global event stream reconnects', async () => {
    const f = replayFixture()
    f.emit({ type: 'connection.lost', reason: 'Remote events closed' })
    f.emit({ type: 'connection.restored' })
    await f.run()
    expect(f.posted.filter((message) => message.name.endsWith('.requested'))).toHaveLength(0)
    expect(f.replies[0]).toMatchObject({ ok: true, payload: { connected: true } })
  })
  it.each([true, false, undefined])(
    'honours a resubscription with controlBaseline=%s before reload',
    async (controlBaseline) => {
      const f = replayFixture()
      f.emit({
        type: 'jobs.updated',
        sessionId: 's',
        jobs: [{ id: 'build', kind: 'task', label: 'Build', status: 'running', startedAt: 1 }],
      })
      f.emit({
        type: 'queue.updated',
        sessionId: 's',
        items: [
          {
            id: 'prev',
            sessionId: 's',
            text: 'previous',
            mode: 'queue',
            textOnly: true,
            attachments: [],
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      })
      f.emit({
        type: 'question.requested',
        question: {
          id: 'sibling',
          sessionId: 'other',
          rpcId: 'sibling-rpc',
          prompt: 'Sibling?',
          allowFreeText: true,
        },
      })
      f.emit({
        type: 'session.subscribed',
        sessionId: 's',
        lastSequence: 2,
        ...(controlBaseline === undefined ? {} : { controlBaseline }),
      })
      f.emit({
        type: 'question.requested',
        question: {
          id: 'fresh',
          sessionId: 's',
          rpcId: 'fresh-rpc',
          prompt: 'Fresh?',
          allowFreeText: true,
        },
      })
      await f.run()
      const previous = ['permission.requested', 'jobs.updated', 'queue.updated']
      expect(f.posted.map((message) => message.name).filter((name) => previous.includes(name))).toEqual(
        controlBaseline === false ? previous : [],
      )
      const questions = f.posted.filter((message) => message.name === 'question.requested')
      expect(questions.map((message) => message.payload)).toMatchObject(
        (controlBaseline === false ? ['next', 'sibling', 'fresh'] : ['sibling', 'fresh']).map((id) => ({
          question: { id },
        })),
      )
    },
  )
  it('only continues the latest resync for a surface when another ready request resets its mailbox', async () => {
    const f = replayFixture()
    await f.run(() => f.recover('replacement'))
    expect(
      f.posted.filter((message) => message.name.endsWith('.requested')).map((message) => message.name),
    ).toEqual(['permission.requested', 'question.requested'])
    expect(f.replies).toHaveLength(2)
    expect(f.replies.every((reply) => 'ok' in reply && reply.ok)).toBe(true)
  })
  it('does not assign the same view twice if resync interrupts the connection receipt', async () => {
    const f = replayFixture()
    await f.run(() => f.recover('replacement'), 'connection.snapshot')
    expect(f.posted.filter((message) => message.name === 'ui.surface.assigned')).toHaveLength(1)
    expect(f.posted.filter((message) => message.name === 'connection.snapshot')).toHaveLength(2)
    expect(f.posted.filter((message) => message.name === 'question.requested')).toHaveLength(1)
    expect(f.replies).toHaveLength(2)
  })
  it('does not replay an already resolved approval but keeps a sibling question', async () => {
    const f = replayFixture()
    await f.run(() =>
      f.emit({ type: 'permission.resolved', sessionId: 's', requestId: 'approve', outcome: 'denied' }),
    )
    expect(
      f.posted.map((message) => message.name).filter((name) => /^(permission|question)\./.test(name)),
    ).toEqual(['permission.resolved', 'question.requested'])
    expect(f.replies[0]).toMatchObject({ ok: true, payload: { connected: true } })
  })
  it('checks a failed post again on retry, without blocking the next interaction', async () => {
    vi.useFakeTimers()
    try {
      const fail = vi.fn(() =>
        f.emit({ type: 'permission.resolved', sessionId: 's', requestId: 'approve', outcome: 'denied' }),
      )
      const f = replayFixture(fail)
      const restored = f.run()
      await vi.advanceTimersByTimeAsync(100)
      await restored
      expect(fail).toHaveBeenCalledOnce()
      expect(
        f.posted.map((message) => message.name).filter((name) => /^(permission|question)\./.test(name)),
      ).toEqual(['permission.resolved', 'question.requested'])
    } finally {
      vi.useRealTimers()
    }
  })
  it('never overwrites a live idle status with a stale running snapshot', async () => {
    const f = replayFixture()
    f.emit({ type: 'session.status', sessionId: 'other', status: 'running' })
    await f.run(() => f.emit({ type: 'session.status', sessionId: 'other', status: 'idle' }))
    expect(f.posted.filter((event) => event.name === 'session.status').map((event) => event.payload)).toEqual(
      [
        expect.objectContaining({ sessionId: 's', status: 'running' }),
        expect.objectContaining({ sessionId: 'other', status: 'idle' }),
      ],
    )
  })
  it('discards removed-session controls during recovery', async () => {
    const f = replayFixture()
    await f.run(() => f.emit({ type: 'session.removed', sessionId: 's' }))
    expect(f.posted.some((message) => message.name === 'session.removed')).toBe(true)
    expect(f.posted.filter((message) => message.name.endsWith('.requested'))).toHaveLength(0)
  })
  it('keeps the other sessions in a baseline after removal', async () => {
    const f = replayFixture()
    f.emit({
      type: 'session.projection.baseline',
      projections: {
        s: { asOfSequence: 1, values: {} },
        other: { asOfSequence: 2, values: { plan: { active: true } } },
      },
    })
    f.emit({ type: 'session.removed', sessionId: 's' })
    f.emit({ type: 'session.status', sessionId: 'other', status: 'idle' })
    await f.run()
    expect(f.posted.filter((message) => message.name.endsWith('.requested'))).toHaveLength(0)
    expect(f.posted.find((message) => message.name === 'session.projection.baseline')?.payload).toEqual({
      type: 'session.projection.baseline',
      projections: { other: { asOfSequence: 2, values: { plan: { active: true } } } },
    })
  })
  it('replays merged configuration without reverting a more recent edit', async () => {
    const f = replayFixture()
    f.emit({ type: 'session.configuration', sessionId: 's', patch: { planMode: true, toolMode: 'native' } })
    await f.run(() => f.emit({ type: 'session.configuration', sessionId: 's', patch: { planMode: false } }))
    expect(f.posted.findLast((message) => message.name === 'session.configuration')?.payload).toMatchObject({
      patch: { planMode: false, toolMode: 'native' },
    })
  })
  it('keeps a live projection delta that arrived while an unrelated control was in flight', async () => {
    const f = replayFixture()
    f.emit({
      type: 'session.projection.baseline',
      projections: { s: { asOfSequence: 1, values: { plan: { active: false } } } },
    })
    await f.run(() =>
      f.emit({
        type: 'session.projection',
        sessionId: 's',
        key: 'plan',
        sequence: 2,
        value: { active: true },
      }),
    )
    const projections = f.posted.filter((message) => message.name.startsWith('session.projection'))
    expect(projections.map((message) => message.name)).toEqual([
      'session.projection.baseline',
      'session.projection',
    ])
    expect(projections.at(-1)?.payload).toMatchObject({
      sessionId: 's',
      key: 'plan',
      value: { active: true },
    })
  })
  it.each(['switch', 'disconnect'])(
    'does not enqueue a previous connection’s controls after %s',
    async (action) => {
      const f = replayFixture()
      await f.run(() => {
        f.leave()
        if (action === 'switch') f.attach(2)
      })
      expect(f.posted.filter((message) => message.name.endsWith('.requested'))).toHaveLength(0)
      expect(f.replies[0]).toMatchObject({ ok: true, payload: { connected: action === 'switch' } })
    },
  )
})
