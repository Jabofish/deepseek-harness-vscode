import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionDetail, SubagentHistoryPage } from '@dsh-vscode/domain'
import type { FeatureRequestHandler } from './feature-request-handler.js'

const host = vi.hoisted(() => {
  const panels: {
    readonly title: string
    readonly webview: { html: string }
    disposeCount: number
    revealCount: number
    receive(message: unknown): void
    setVisible(visible: boolean): void
  }[] = []
  let connectionState: { readonly kind: string; readonly message?: string; readonly retryable?: boolean } = {
    kind: 'idle',
  }
  return {
    panels,
    isTrusted: true,
    renamedTitle: 'Renamed session',
    rename: vi.fn<() => Promise<string>>(),
    setArchived: vi.fn<() => Promise<void>>(),
    refreshSession: vi.fn<() => Promise<void>>(),
    setSessionPreview: vi.fn<(sessionId: string, enabled: boolean) => void>(),
    listSubagentHistory: vi.fn<() => Promise<SubagentHistoryPage>>(),
    prepareEditor: vi.fn<(sessionId: string, signal: AbortSignal, surfaceId: string) => Promise<void>>(),
    releaseTaskSurface: vi.fn<(surfaceId: string) => void>(),
    writeGoal: vi.fn<(sessionId: string) => void>(),
    handleFeatureRequest: vi.fn<FeatureRequestHandler['handleFeatureRequest']>(),
    sendPrompt: vi.fn<(input: unknown, mode: string, signal: AbortSignal) => Promise<void>>(),
    commands: [] as string[],
    contexts: [] as { readonly key: unknown; readonly value: unknown }[],
    focusFails: false,
    deliveryFails: false,
    snapshotDropsRemaining: 0,
    sessionGate: undefined as Promise<void> | undefined,
    sessionSignal: undefined as AbortSignal | undefined,
    readyGate: undefined as Promise<void> | undefined,
    sidebarGate: undefined as { queued: () => void; resume: Promise<void> } | undefined,
    createGate: undefined as Promise<void> | undefined,
    createStarted: false,
    reuseBlank: false,
    connect: vi.fn<(signal: AbortSignal) => Promise<void>>(),
    reconnect: vi.fn<() => Promise<void>>(),
    get connectionState() {
      return connectionState
    },
    setConnectionState(next: typeof connectionState) {
      connectionState = next
    },
    windowFocused: false,
    responseRendered: vi.fn(() => ({ bell: true })),
  }
})

vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return host.isTrusted
    },
  },
  commands: {
    executeCommand: (command: string, ...args: unknown[]) => {
      host.commands.push(command)
      if (command === 'setContext') host.contexts.push({ key: args[0], value: args[1] })
      if (host.focusFails) return Promise.reject(new Error('The sidebar cannot be focused.'))
      return Promise.resolve(undefined)
    },
  },
  window: {
    createWebviewPanel: (viewType: string, title: string) => {
      void viewType
      const listeners = new Set<() => void>()
      const visibilityListeners = new Set<() => void>()
      let receive: ((message: unknown) => void) | undefined
      const panel = {
        title,
        disposeCount: 0,
        revealCount: 0,
        visible: true,
        webview: {
          options: undefined,
          html: '',
          cspSource: 'vscode-resource:',
          asWebviewUri: (uri: unknown) => uri,
          postMessage: () => Promise.resolve(true),
          onDidReceiveMessage: (listener: (message: unknown) => void) => {
            receive = listener
            return { dispose: () => undefined }
          },
        },
        onDidDispose: (listener: () => void) => {
          listeners.add(listener)
          return { dispose: () => listeners.delete(listener) }
        },
        onDidChangeViewState: (listener: () => void) => {
          visibilityListeners.add(listener)
          return { dispose: () => visibilityListeners.delete(listener) }
        },
        receive: (message: unknown) => receive?.(message),
        setVisible: (visible: boolean) => {
          panel.visible = visible
          for (const listener of visibilityListeners) listener()
        },
        reveal: () => {
          panel.revealCount += 1
        },
        dispose: () => {
          panel.disposeCount += 1
          for (const listener of [...listeners]) listener()
        },
      }
      host.panels.push(panel)
      return panel
    },
    state: {
      get focused() {
        return host.windowFocused
      },
    },
  },
  env: { language: 'en' },
  ViewColumn: { Active: -1 },
  Uri: {
    joinPath: (base: { readonly toString: () => string }, ...parts: readonly string[]) => ({
      toString: () => [base.toString(), ...parts].join('/'),
    }),
  },
}))

import { createRequestGateway } from './request-handler.js'
import { WebviewSurfaceRegistry } from '../view/webview-surface-registry.js'
import { sessionWatchFixture, transcriptWindowFixture } from '../view/transcript-window.fixture.js'

type DiagnosticsLog = {
  readonly level: string
  readonly event: string
  readonly fields: Record<string, unknown>
}

type Sent = {
  readonly surfaceId: string | undefined
  readonly type: string
  readonly requestId?: string
  readonly name?: string
  readonly payload?: unknown
  readonly ok?: boolean
  readonly error?: { readonly code?: string }
}

interface Harness {
  readonly transcript: ReturnType<typeof transcriptWindowFixture>
  readonly gateway: ReturnType<typeof createRequestGateway>
  readonly sent: Sent[]
  readonly events: Sent[]
  readonly surfaces: WebviewSurfaceRegistry
  readonly teardowns: string[]
  readonly watchShown: { readonly surfaceId: string; readonly sessionId: string }[]
  readonly watchReleased: string[]
  readonly watchVisibility: { readonly surfaceId: string; readonly visible: boolean }[]
  readonly logs: DiagnosticsLog[]
  readonly openSidebar: () => void
  readonly attachNextBackend: () => void
  readonly setSidebarVisible: (visible: boolean) => void
  readonly receive: (message: unknown) => void
  readonly rejectSession: (sessionId: string) => void
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function detail(id: string): SessionDetail {
  return {
    id,
    workspaceId: 'w1',
    title: 'Session title',
    blank: true,
    status: 'idle',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    history: [],
    configuration: {
      preset: 'default',
      toolMode: 'native',
      permissionPreset: 'default',
      planMode: false,
      model: { providerId: 'fixture', modelId: 'fixture' },
    },
  }
}

function buildGateway(): Harness {
  host.panels.length = 0
  host.commands = []
  host.contexts = []
  host.isTrusted = true
  host.focusFails = false
  host.deliveryFails = false
  host.snapshotDropsRemaining = 0
  host.rename.mockReset().mockImplementation(() => Promise.resolve(host.renamedTitle))
  host.setArchived.mockReset().mockResolvedValue(undefined)
  host.refreshSession.mockReset().mockResolvedValue(undefined)
  host.setSessionPreview.mockReset()
  host.listSubagentHistory.mockReset().mockResolvedValue({ events: [], hasMore: false })
  host.prepareEditor.mockReset().mockResolvedValue(undefined)
  host.releaseTaskSurface.mockReset()
  host.writeGoal.mockReset()
  host.handleFeatureRequest.mockReset().mockResolvedValue(undefined)
  host.sendPrompt.mockReset().mockResolvedValue(undefined)
  host.sessionGate = undefined
  host.sessionSignal = undefined
  host.readyGate = undefined
  host.sidebarGate = undefined
  host.createGate = undefined
  host.createStarted = false
  host.reuseBlank = false
  host.connect.mockReset().mockResolvedValue(undefined)
  host.reconnect.mockReset().mockResolvedValue(undefined)
  host.setConnectionState({ kind: 'idle' })
  host.windowFocused = false
  host.responseRendered.mockClear()
  const sent: Sent[] = []
  const events: Sent[] = []
  const rejected = new Set<string>()
  const listeners: ((message: unknown) => void)[] = []
  const teardowns: string[] = []
  const surfaces = new WebviewSurfaceRegistry()
  const record = (target: Sent[], surfaceId: string | undefined, message: unknown): void => {
    const parsed = message as { readonly message?: { readonly type?: string } }
    const entry = message as Sent
    target.push({
      ...entry,
      surfaceId,
      type: parsed.message?.type ?? entry.type ?? 'unknown',
    })
  }
  const transcript = transcriptWindowFixture()
  const watchShown: { readonly surfaceId: string; readonly sessionId: string }[] = []
  const watchReleased: string[] = []
  const watchVisibility: { readonly surfaceId: string; readonly visible: boolean }[] = []
  const logs: DiagnosticsLog[] = []
  let sidebarVisible: ((visible: boolean) => void) | undefined
  let backend = {
    get connection() {
      return {
        connectionGeneration: 1,
        capabilities: {
          dshVersion: 'fixture',
          features: new Set<string>(),
          blankSessionReuse: host.reuseBlank,
        },
      }
    },
    goals: {
      sessionForGoal: (_id: string, sessionId: string) => sessionId,
      update: (_id: string, _patch: unknown, _signal: AbortSignal, owner: string) => host.writeGoal(owner),
    },
    sessions: {
      rename: host.rename,
      list: () => Promise.resolve({ items: [detail('session-1')] }),
    },
    workspaces: { listArchivedSessionIds: () => Promise.resolve([]) },
    events: { refreshSession: host.refreshSession, setSessionPreview: host.setSessionPreview },
    subagents: { parentOf: (id: string) => (id === 'child-1' ? 'session-1' : undefined) },
  }
  const gateway = createRequestGateway({
    responseRendered: host.responseRendered,
    releaseTaskSurface: host.releaseTaskSurface,
    handleFeatureRequest: host.handleFeatureRequest,
    transcript,
    post: (message: unknown) => {
      record(sent, undefined, message)
      return Promise.resolve(true)
    },
    postTo: (surfaceId: string, message: unknown) => {
      record(sent, surfaceId, message)
      return Promise.resolve(true)
    },
    postEvent: (name: string, payload: unknown) => {
      events.push({ surfaceId: undefined, type: 'event', name, payload })
      return Promise.resolve(true)
    },
    postEventTo: async (surfaceId: string, name: string, payload: unknown, isCurrent?: () => boolean) => {
      if (name === 'ui.surface.openInSidebar' && host.sidebarGate !== undefined) {
        host.sidebarGate.queued()
        await host.sidebarGate.resume
      }
      if (isCurrent?.() === false) return Promise.resolve(false)
      events.push({ surfaceId, type: 'event', name, payload })
      if (name === 'connection.snapshot' && host.snapshotDropsRemaining > 0) {
        host.snapshotDropsRemaining -= 1
        return Promise.resolve(false)
      }
      if (name === 'connection.snapshot' && host.readyGate !== undefined)
        return host.readyGate.then(() => true)
      return Promise.resolve(!host.deliveryFails)
    },
    surfaces,
    diagnostics: {
      log: (level: string, event: string, fields?: Record<string, unknown>) => {
        logs.push({ level, event, fields: fields ?? {} })
      },
      show: () => {},
      recentEvents: () => [],
    },
    context: {
      extensionUri: { fsPath: '/extension' },
      subscriptions: [],
      workspaceState: { update: () => Promise.resolve() },
    },
    currentWorkspaceFolders: () => [{ uri: { fsPath: '/project' }, name: 'project', index: 0 }],
    stopAllJobFollows: () => teardowns.push('job-follows'),
    sessionWatch: {
      ...sessionWatchFixture(),
      hasRunningJobs: () => false,
      surfaceDisplaysSession: (surfaceId: string, sessionId: string) => {
        watchShown.push({ surfaceId, sessionId })
      },
      surfaceReleased: (surfaceId: string) => {
        watchReleased.push(surfaceId)
      },
      surfaceVisibilityChanged: (surfaceId: string, visible: boolean) => {
        watchVisibility.push({ surfaceId, visible })
      },
      attach: () => undefined,
      detach: () => undefined,
      dispose: () => undefined,
    },
    backendService: {
      replayEvents: () => [],
      requireBackend: () => backend,
    },
    editorContextProvider: { dispose: () => teardowns.push('editor-context') },
    connect: host.connect,
    reconnect: host.reconnect,
    coordinator: {
      getState: () =>
        host.connectionState.kind === 'connected'
          ? { kind: 'connected', backend: backend.connection }
          : host.connectionState,
    },
    workspaceFolderIdForSession: () => undefined,
    prepareEditorSession: host.prepareEditor,
    attachmentTokens: { resolve: () => [], release: () => undefined },
    contextOwnerForSession: () => ({}),
    temporaryWorkspaceManager: {},
    listCurrentWorkspaces: () => Promise.resolve([{ id: 'w1', sessionIds: ['session-1'] }]),
    ensureCurrentWorkspace: () => Promise.resolve({ id: 'w1' }),
    modelUseCases: { resolveSessionConfiguration: () => Promise.resolve(detail('new').configuration) },
    // Both sessions own a fork of the same Goal in this workspace.
    requireOwnedGoal: (_id: string, _signal: AbortSignal, owner: string) => Promise.resolve(owner),
    advancedUseCases: {
      listSubagentHistory: host.listSubagentHistory,
      clearGoal: (_id: string, _signal: AbortSignal, owner: string) => host.writeGoal(owner),
    },
    sessionUseCases: {
      sendPrompt: host.sendPrompt,
      setArchived: host.setArchived,
      fork: () => Promise.resolve(detail('forked')),
      create: async (input: { readonly sessionId?: string }) => {
        host.createStarted = true
        await host.createGate
        return detail(host.reuseBlank ? (input.sessionId ?? 'created') : 'created')
      },
    },
    requireCurrentWorkspaceSession: (sessionId: string, signal: AbortSignal) => {
      host.sessionSignal = signal
      return Promise.resolve(host.sessionGate).then(() => {
        if (rejected.has(sessionId)) throw new Error('the session is not owned by this workspace')
        return detail(sessionId)
      })
    },
  } as never)
  const openSidebar = (): void => {
    let changed: (() => void) | undefined
    const view = {
      webview: {
        cspSource: 'vscode-resource:',
        asWebviewUri: (uri: unknown) => uri,
        postMessage: () => Promise.resolve(true),
        onDidReceiveMessage: (listener: (message: unknown) => void) => {
          listeners.push(listener)
          return { dispose: () => undefined }
        },
      },
      visible: true,
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeVisibility: (listener: () => void) => {
        changed = listener
        return { dispose: () => undefined }
      },
    }
    sidebarVisible = (visible) => {
      view.visible = visible
      changed?.()
    }
    gateway.provider.resolveWebviewView(view as never)
    for (const listener of [...listeners]) {
      listener({ protocolVersion: 1, message: { type: 'app.ready', requestId: 'ready-1' } })
    }
  }
  return {
    transcript,
    gateway,
    sent,
    events,
    surfaces,
    teardowns,
    watchShown,
    watchReleased,
    watchVisibility,
    logs,
    openSidebar,
    attachNextBackend: () => {
      backend = { ...backend, connection: { ...backend.connection, connectionGeneration: 2 } }
    },
    setSidebarVisible: (visible) => sidebarVisible?.(visible),
    receive: (message: unknown) => {
      for (const listener of [...listeners]) listener(message)
    },
    rejectSession: (sessionId: string) => rejected.add(sessionId),
  }
}

const request = (type: string, requestId: string, payload?: unknown): unknown => ({
  protocolVersion: 1,
  message: { type, requestId, ...(payload === undefined ? {} : { payload }) },
})

describe('request gateway editor surface routes', () => {
  let harness: Harness

  beforeEach(() => {
    harness = buildGateway()
  })

  it('logs validated Webview timing reports with the requesting surface kind only', async () => {
    await harness.gateway.router.handle(
      request('diagnostics.timing', 'timing-1', { phase: 'webview-open-to-paint', durationMs: 42 }),
      'sidebar',
    )

    expect(harness.logs).toContainEqual({
      level: 'info',
      event: 'session-open-timing',
      fields: {
        phase: 'webview-open-to-paint',
        durationMs: 42,
        surface: 'sidebar',
        requestType: 'diagnostics.timing',
      },
    })
  })

  it('reports session.open and editor pre-open read timings with their surface kinds', async () => {
    await harness.gateway.router.handle(
      request('session.open', 'open-timed', { sessionId: 'session-1' }),
      'sidebar',
    )
    await harness.gateway.openDroppedSession('session-1', 2, new AbortController().signal)

    const openTotal = harness.logs.find(
      (entry) => entry.event === 'session-open-timing' && entry.fields.phase === 'session-open.total',
    )
    expect(openTotal).toMatchObject({
      level: 'info',
      event: 'session-open-timing',
      fields: { surface: 'sidebar', requestType: 'session.open' },
    })
    const preopenRead = harness.logs.find(
      (entry) => entry.event === 'session-open-timing' && entry.fields.phase === 'editor-preopen.read',
    )
    expect(preopenRead).toMatchObject({
      level: 'info',
      event: 'session-open-timing',
      fields: { surface: 'editor', requestType: 'editor.openDroppedSession' },
    })
  })

  it('accepts response render receipts only from the ready surface displaying that session', async () => {
    harness.openSidebar()
    await harness.gateway.router.handle(request('app.ready', 'ready'), 'sidebar')
    const window = harness.transcript.forSurface('sidebar')
    window.installPage('s', { events: [], hasMore: false }, window.begin('s'))
    for (const [source, sessionId] of [
      ['editor-foreign', 's'],
      ['sidebar', 'foreign'],
    ] as const)
      await harness.gateway.router.handle(
        request('surface.responseRendered', `${source}-${sessionId}`, { sessionId, turn: 1 }),
        source,
      )
    expect(host.responseRendered).not.toHaveBeenCalled()
    await harness.gateway.router.handle(
      request('surface.responseRendered', 'rendered', { sessionId: 's', turn: 1 }),
      'sidebar',
    )
    expect(host.responseRendered).toHaveBeenCalledExactlyOnceWith('s', 1, undefined)
    expect(harness.sent.find((entry) => entry.requestId === 'rendered')?.payload).toEqual({ bell: true })
  })

  it('forwards the renderer focus signal to the cue authority', async () => {
    harness.openSidebar()
    await harness.gateway.router.handle(request('app.ready', 'ready'), 'sidebar')
    const window = harness.transcript.forSurface('sidebar')
    window.installPage('s', { events: [], hasMore: false }, window.begin('s'))
    await harness.gateway.router.handle(
      request('surface.responseRendered', 'unfocused', { sessionId: 's', turn: 1, focused: false }),
      'sidebar',
    )
    await harness.gateway.router.handle(
      request('surface.responseRendered', 'focused', { sessionId: 's', turn: 1, focused: true }),
      'sidebar',
    )
    expect(host.responseRendered.mock.calls).toEqual([
      ['s', 1, false],
      ['s', 1, true],
    ])
  })

  it('resolves focus and a chime target for a needs-input cue', async () => {
    harness.openSidebar()
    await harness.gateway.router.handle(request('app.ready', 'ready'), 'sidebar')
    for (const id of ['sidebar', 'editor-cue']) {
      const window = harness.transcript.forSurface(id)
      window.installPage('s', { events: [], hasMore: false }, window.begin('s'))
    }
    harness.surfaces.register({
      surfaceId: 'editor-cue',
      kind: 'editor',
      visible: true,
      isReady: true,
      postMessage: () => Promise.resolve(true),
    } as never)

    await harness.gateway.router.handle(
      request('surface.focus', 'cue-focus', { focused: true }),
      'editor-cue',
    )
    const watched = harness.gateway.cueContext('s')
    expect(watched.focused).toBe(true)
    expect(typeof watched.surfaceId).toBe('string')

    host.windowFocused = true
    await harness.gateway.router.handle(
      request('surface.focus', 'cue-blur', { focused: false }),
      'editor-cue',
    )
    expect(harness.gateway.cueContext('s')).toMatchObject({ focused: false })
    expect(harness.gateway.cueContext('other')).toEqual({ focused: true })
  })

  it('keeps a watched session quiet when another visible panel renders first', async () => {
    harness.openSidebar()
    await harness.gateway.router.handle(request('app.ready', 'ready'), 'sidebar')
    for (const id of ['sidebar', 'editor-watch']) {
      const window = harness.transcript.forSurface(id)
      window.installPage('s', { events: [], hasMore: false }, window.begin('s'))
    }
    harness.surfaces.register({
      surfaceId: 'editor-watch',
      kind: 'editor',
      visible: true,
      isReady: true,
      postMessage: () => Promise.resolve(true),
    } as never)
    await harness.gateway.router.handle(request('surface.focus', 'watch', { focused: true }), 'editor-watch')
    await harness.gateway.router.handle(
      request('surface.responseRendered', 'sidebar-render', {
        sessionId: 's',
        turn: 1,
        focused: false,
      }),
      'sidebar',
    )
    expect(host.responseRendered).toHaveBeenCalledExactlyOnceWith('s', 1, true)

    await harness.gateway.router.handle(
      request('surface.focus', 'unwatch', { focused: false }),
      'editor-watch',
    )
    await harness.gateway.router.handle(
      request('surface.responseRendered', 'sidebar-render-again', {
        sessionId: 's',
        turn: 1,
        focused: false,
      }),
      'sidebar',
    )
    expect(host.responseRendered).toHaveBeenLastCalledWith('s', 1, false)
  })

  it('does not let a hidden surface consume the cue before a visible surface renders', async () => {
    harness.openSidebar()
    await harness.gateway.router.handle(request('app.ready', 'ready'), 'sidebar')
    const window = harness.transcript.forSurface('sidebar')
    window.installPage('s', { events: [], hasMore: false }, window.begin('s'))
    harness.setSidebarVisible(false)
    await harness.gateway.router.handle(
      request('surface.responseRendered', 'hidden', { sessionId: 's', turn: 1 }),
      'sidebar',
    )
    expect(host.responseRendered).not.toHaveBeenCalled()
    expect(harness.sent.find((entry) => entry.requestId === 'hidden')?.payload).toEqual({ bell: false })
    harness.setSidebarVisible(true)
    await harness.gateway.router.handle(
      request('surface.responseRendered', 'visible', { sessionId: 's', turn: 1 }),
      'sidebar',
    )
    expect(host.responseRendered).toHaveBeenCalledExactlyOnceWith('s', 1, undefined)
    expect(harness.sent.find((entry) => entry.requestId === 'visible')?.payload).toEqual({ bell: true })
  })

  it('serves complete live nodes only through the owning surface and scoped session', async () => {
    const window = harness.transcript.forSurface('sidebar')
    const snapshot = window.installPage(
      's',
      {
        events: [
          {
            sequence: 1,
            time: '2026-10-20T00:00:00Z',
            event: { type: 'message.delta', sessionId: 's', messageId: 'm', delta: 'Whole live body' },
          },
        ],
        hasMore: false,
      },
      window.begin('s'),
    )
    const payload = { sessionId: 's', nodeId: 'm', revision: snapshot.revision }
    await harness.gateway.router.handle(request('session.transcript.node', 'full-node', payload), 'sidebar')
    expect(harness.sent).toContainEqual(
      expect.objectContaining({
        requestId: 'full-node',
        ok: true,
      }),
    )
    expect(harness.sent.find((item) => item.requestId === 'full-node')?.payload).toMatchObject({
      node: { id: 'm', markdown: 'Whole live body' },
    })
    await harness.gateway.router.handle(
      request('session.transcript.node', 'other-surface', payload),
      'editor-1',
    )
    expect(harness.sent).toContainEqual(expect.objectContaining({ requestId: 'other-surface', ok: false }))
    harness.rejectSession('s')
    await harness.gateway.router.handle(
      request('session.transcript.node', 'foreign-node', payload),
      'sidebar',
    )
    expect(harness.sent).toContainEqual(expect.objectContaining({ requestId: 'foreign-node', ok: false }))
  })

  it('authorizes native resource drops and reuses the ordinary editor manager', async () => {
    const signal = new AbortController().signal
    await harness.gateway.openDroppedSession('session-1', 2, signal)
    await harness.gateway.openDroppedSession('session-1', 2, signal)
    expect(harness.gateway.editorSurfaces.count).toBe(1)
    expect(host.panels[0]?.title).toBe('Session title')
    harness.rejectSession('foreign')
    await expect(harness.gateway.openDroppedSession('foreign', 2, signal)).rejects.toThrow('not owned')
    host.isTrusted = false
    await expect(harness.gateway.openDroppedSession('session-2', 2, signal)).rejects.toThrow('Trust')
    expect(harness.gateway.editorSurfaces.count).toBe(1)
  })

  it.each([
    ['session.removed', { sessionId: 'session-1' }],
    ['archived.sessions.changed', { sessionIds: ['session-1'] }],
  ] as const)('cancels only revoked tab opens during authorization on %s', async (event, payload) => {
    host.setConnectionState({ kind: 'connected' })
    harness.openSidebar()
    const { router, sessionNavigation, openDroppedSession, editorSurfaces } = harness.gateway
    const lookup = deferred()
    host.sessionGate = lookup.promise
    const drop = openDroppedSession('session-1', 2, new AbortController().signal)
    const dropRead = host.sessionSignal
    const open = router.handle(request('surface.openInEditor', 'open', { sessionId: 'session-1' }), 'sidebar')
    const sidebarRead = host.sessionSignal
    const other = router.handle(
      request('surface.openInEditor', 'other', { sessionId: 'session-2' }),
      'sidebar',
    )
    sessionNavigation.acceptEvent(event, payload)
    lookup.resolve()
    await Promise.all([drop, open, other])

    expect(harness.watchShown.map((entry) => entry.sessionId)).toEqual(['session-2'])
    expect(editorSurfaces.forSession('session-1')).toBeUndefined()
    expect(dropRead?.aborted).toBe(true)
    expect(sidebarRead?.aborted).toBe(true)
    expect(harness.sent.find((entry) => entry.requestId === 'open')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
    expect(editorSurfaces.forSession('session-2')).toBeDefined()
    expect(harness.sent.find((entry) => entry.requestId === 'other')).toMatchObject({ ok: true })
  })

  it.each(['archived', 'lost', 'workspace', 'connected'])(
    'handles a cold drop while connecting: %s',
    async (outcome) => {
      const { sessionNavigation, openDroppedSession, editorSurfaces } = harness.gateway
      const drop = openDroppedSession('session-1', 2, new AbortController().signal)
      expect(host.connect).toHaveBeenCalledTimes(1)
      sessionNavigation.acceptEvent('connection.snapshot', { kind: 'discovering' })
      sessionNavigation.acceptEvent('connection.snapshot', { kind: 'connecting' })
      if (outcome === 'archived')
        sessionNavigation.acceptEvent('archived.sessions.changed', { sessionIds: ['session-1'] })
      if (outcome === 'lost') sessionNavigation.acceptEvent('connection.lost')
      if (outcome === 'workspace') sessionNavigation.invalidate('workspace')
      sessionNavigation.acceptEvent('connection.snapshot', { kind: 'connected' })
      await drop
      expect(editorSurfaces.count).toBe(outcome === 'connected' ? 1 : 0)
      expect(harness.watchShown.map((entry) => entry.sessionId)).toEqual(
        outcome === 'connected' ? ['session-1'] : [],
      )
    },
  )

  it('waits for the matching backend when a reconnect publishes connected before attach', async () => {
    const { sessionNavigation, openDroppedSession, editorSurfaces } = harness.gateway
    sessionNavigation.acceptEvent('connection.snapshot', { kind: 'connected', connectionGeneration: 1 })
    sessionNavigation.acceptEvent('connection.lost')
    const drop = openDroppedSession('session-1', 2, new AbortController().signal)
    sessionNavigation.acceptEvent('connection.snapshot', { kind: 'connecting' })
    const snapshot = { kind: 'connected', connectionGeneration: 2 }
    sessionNavigation.acceptEvent('connection.snapshot', snapshot)
    const readyBeforeAttach = sessionNavigation.connected
    harness.attachNextBackend()
    sessionNavigation.acceptEvent('connection.snapshot', snapshot)
    await drop
    expect(editorSurfaces.count).toBe(1)
    expect(readyBeforeAttach).toBe(false)
    expect(sessionNavigation.connected).toBe(true)
  })

  it.each(['rename', 'archive'])('stops a cancelled %s after the ownership check', async (action) => {
    const controller = new AbortController()
    const gate = deferred()
    host.sessionGate = gate.promise
    const navigation = harness.gateway.sessionNavigation
    const pending =
      action === 'rename'
        ? navigation.rename('s1', 'Requested title', controller.signal)
        : navigation.archive('s1', controller.signal)
    expect(host.sessionSignal).toBe(controller.signal)
    controller.abort()
    gate.resolve()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(host.rename).not.toHaveBeenCalled()
    expect(host.setArchived).not.toHaveBeenCalled()
  })

  it('does not publish a late rename acknowledgement after the native action was cancelled', async () => {
    const controller = new AbortController()
    await harness.gateway.openDroppedSession('s1', 2, controller.signal)
    const reply = deferred()
    host.rename.mockReturnValueOnce(reply.promise.then(() => 'Old connection'))
    const pending = harness.gateway.sessionNavigation.rename('s1', 'Requested title', controller.signal)
    await vi.waitFor(() => expect(host.rename).toHaveBeenCalledOnce())
    controller.abort()
    reply.resolve()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(host.panels[0]?.title).toBe('Session title')
    expect(harness.events).not.toContainEqual(expect.objectContaining({ name: 'session.title' }))
  })

  it('runs native renames through ownership checks and publishes the accepted full title to every list', async () => {
    const signal = new AbortController().signal
    host.renamedTitle = 'A long accepted title '.repeat(10)
    await harness.gateway.openDroppedSession('s1', 2, signal)
    await harness.gateway.sessionNavigation.rename('s1', 'Requested title', signal)
    expect(host.panels[0]?.title).toHaveLength(120)
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        name: 'session.title',
        payload: { sessionId: 's1', title: host.renamedTitle },
      }),
    )
    harness.rejectSession('foreign')
    await expect(harness.gateway.sessionNavigation.rename('foreign', 'Title', signal)).rejects.toThrow(
      'not owned',
    )
    host.isTrusted = false
    await expect(harness.gateway.sessionNavigation.rename('s1', 'Title', signal)).rejects.toThrow('Trust')
  })

  it('opens one editor tab per session and answers the surface that asked', async () => {
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r1', { sessionId: 'session-1', title: 'Session one' }),
      'sidebar',
    )
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r2', { sessionId: 'session-1' }),
      'sidebar',
    )

    expect(host.panels).toHaveLength(1)
    expect(host.panels[0]?.title).toBe('Session one')
    expect(harness.gateway.editorSurfaces.count).toBe(1)
    expect(harness.surfaces.editorCount).toBe(1)
    const responses = harness.sent.filter((entry) => entry.type === 'response')
    expect(responses.map((entry) => entry.surfaceId)).toEqual(['sidebar', 'sidebar'])
    expect(responses.map((entry) => entry.ok)).toEqual([true, true])
  })

  it('refuses a session this workspace does not own without opening a tab', async () => {
    harness.rejectSession('foreign-session')

    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r1', { sessionId: 'foreign-session' }),
      'sidebar',
    )

    expect(host.panels).toHaveLength(0)
    expect(harness.sent[0]?.ok).toBe(false)
  })

  it.each(['session-1', 'session-2'])(
    'releases a closed selection without dropping the remaining sidebar session %s',
    async (sidebarId) => {
      harness.openSidebar()
      const { router, sessionNavigation, editorSurfaces, provider, openSessionIds } = harness.gateway
      await router.handle(request('session.open', 'sidebar-open', { sessionId: sidebarId }), 'sidebar')
      expect(harness.sent.find((entry) => entry.requestId === 'sidebar-open')).toMatchObject({ ok: true })
      await router.handle(request('surface.openInEditor', 'tab', { sessionId: 'session-1' }), 'sidebar')
      host.panels[0]!.receive(request('app.ready', 'editor-ready'))
      await vi.waitFor(() => expect(editorSurfaces.forSession('session-1')?.isReady).toBe(true))
      const editorId = 'editor:session-1'
      await router.handle(request('session.open', 'editor-open', { sessionId: 'session-1' }), editorId)
      expect(harness.sent.find((entry) => entry.requestId === 'editor-open')).toMatchObject({ ok: true })
      expect(sessionNavigation.activeSessionId).toBe('session-1')
      expect(openSessionIds()).toContain('session-1')
      editorSurfaces.close(editorId)
      expect(openSessionIds()).toEqual([sidebarId])
      expect(sessionNavigation.activeSessionId).toBe(sidebarId)
      provider.dispose()
      expect(openSessionIds()).toEqual([])
      expect(sessionNavigation.activeSessionId).toBeUndefined()
    },
  )

  it('retires only the task page of an accepted open, even when returning before another list', async () => {
    harness.openSidebar()
    const { router } = harness.gateway
    const show = async (id: string, sessionId: string): Promise<void> => {
      await router.handle(request('session.open', id, { sessionId }), 'sidebar')
      expect(harness.sent.find((message) => message.requestId === id)?.ok).toBe(true)
    }
    await show('first', 'a')
    host.releaseTaskSurface.mockClear()
    harness.rejectSession('foreign')
    await router.handle(request('session.open', 'failed', { sessionId: 'foreign' }), 'sidebar')
    expect(harness.sent.find((message) => message.requestId === 'failed')?.ok).toBe(false)
    expect(host.releaseTaskSurface).not.toHaveBeenCalled()
    await show('second', 'b')
    await show('return', 'a')
    expect(host.releaseTaskSurface.mock.calls).toEqual([['sidebar'], ['sidebar']])
    await router.handle(request('subagent.history', 'child-open', { sessionId: 'child-1' }), 'sidebar')
    expect(harness.sent.find((message) => message.requestId === 'child-open')?.ok).toBe(true)
    expect(host.releaseTaskSurface.mock.calls).toEqual([['sidebar'], ['sidebar'], ['sidebar']])
  })

  it.each([
    ['goal.update', true],
    ['goal.update', false],
    ['goal.clear', true],
    ['goal.clear', false],
  ] as const)(
    'binds %s to the confirmed session while opening a fork (success: %s)',
    async (type, success) => {
      harness.openSidebar()
      const { router } = harness.gateway
      const submit = async (id: string, sessionId: string): Promise<void> => {
        const payload = { goalId: 'shared', sessionId, ...(type === 'goal.update' ? { title: 'Edit' } : {}) }
        await router.handle(request(type, id, payload), 'sidebar')
      }
      await router.handle(request('session.open', 'first', { sessionId: 'a' }), 'sidebar')
      if (!success) harness.rejectSession('b')
      const gate = deferred()
      host.sessionGate = gate.promise
      const opening = router.handle(request('session.open', 'switch', { sessionId: 'b' }), 'sidebar')
      try {
        expect(harness.transcript.forSurface('sidebar').activeSessionId()).toBe('b')
        await submit('pending', 'b')
        await submit('visible', 'a')
        expect(harness.sent.find((reply) => reply.requestId === 'pending')?.error?.code).toBe(
          'RESOURCE_NOT_OWNED',
        )
        expect(harness.sent.find((reply) => reply.requestId === 'visible')?.ok).toBe(true)
        expect(host.writeGoal.mock.calls).toEqual([['a']])
      } finally {
        gate.resolve()
        await opening
      }
      expect(harness.sent.find((reply) => reply.requestId === 'switch')?.ok).toBe(success)
      const accepted = success ? 'b' : 'a'
      await submit('after', accepted)
      expect(harness.sent.find((reply) => reply.requestId === 'after')?.ok).toBe(true)
      expect(host.writeGoal.mock.calls).toEqual([['a'], [accepted]])
    },
  )

  it('keeps tasks bound to the accepted session while the next open is pending or rejected', async () => {
    harness.openSidebar()
    const { router } = harness.gateway
    await router.handle(request('session.open', 'first', { sessionId: 'a' }), 'sidebar')
    harness.rejectSession('foreign')
    const lookup = deferred()
    host.sessionGate = lookup.promise
    const opening = router.handle(request('session.open', 'pending', { sessionId: 'foreign' }), 'sidebar')
    try {
      await router.handle(request('tasks.list', 'early', { sessionId: 'foreign' }), 'sidebar')
      expect(harness.transcript.forSurface('sidebar').activeSessionId()).toBe('foreign')
      const [, , surfaceId, selection] = host.handleFeatureRequest.mock.calls[0]!
      expect(surfaceId).toBe('sidebar')
      expect(selection?.('sidebar')).toBe('a')
      lookup.resolve()
      await opening
      expect(harness.sent.find((entry) => entry.requestId === 'pending')?.ok).toBe(false)
      expect(selection?.('sidebar')).toBe('a')
      await router.handle(request('session.open', 'next', { sessionId: 'b' }), 'sidebar')
      expect(selection?.('sidebar')).toBe('b')
    } finally {
      lookup.resolve()
      await opening
    }
  })

  it('exposes only accepted session opens to the editor companion while ownership is pending', async () => {
    harness.openSidebar()
    const { router, openSessionIds } = harness.gateway
    await router.handle(request('session.open', 'own', { sessionId: 'session-1' }), 'sidebar')
    expect(openSessionIds()).toEqual(['session-1'])
    harness.rejectSession('foreign')
    const lookup = deferred()
    host.sessionGate = lookup.promise
    const opening = router.handle(
      request('session.open', 'foreign-open', { sessionId: 'foreign' }),
      'sidebar',
    )
    const pending = openSessionIds()
    lookup.resolve()
    await opening
    expect(harness.sent.find((entry) => entry.requestId === 'foreign-open')).toMatchObject({ ok: false })
    expect(pending).toEqual(['session-1'])
    expect(openSessionIds()).toEqual(['session-1'])
  })

  it('keeps a child editor visible to the companion when the sidebar opens another session', async () => {
    harness.openSidebar()
    const { router, editorSurfaces, openSessionIds } = harness.gateway
    const child = { sessionId: 'child-1' }
    await router.handle(request('surface.openInEditor', 'tab', child), 'sidebar')
    host.panels[0]!.receive(request('app.ready', 'editor-ready'))
    await vi.waitFor(() => expect(editorSurfaces.forSession('child-1')?.isReady).toBe(true))
    await router.handle(request('subagent.history', 'history', child), 'editor:child-1')
    expect(harness.sent.find((entry) => entry.requestId === 'history')).toMatchObject({ ok: true })
    await router.handle(request('session.open', 'other', { sessionId: 'session-2' }), 'sidebar')
    expect([...openSessionIds()].sort()).toEqual(['child-1', 'session-2'])
  })

  it('does not grant editor access to a child whose history fails after authorisation', async () => {
    harness.openSidebar()
    const { router, openSessionIds } = harness.gateway
    await router.handle(request('session.open', 'parent', { sessionId: 'session-1' }), 'sidebar')
    host.listSubagentHistory.mockRejectedValueOnce(new Error('History unavailable'))
    await router.handle(request('subagent.history', 'history', { sessionId: 'child-1' }), 'sidebar')
    expect(host.listSubagentHistory).toHaveBeenCalledOnce()
    expect(harness.sent.find((entry) => entry.requestId === 'history')).toMatchObject({ ok: false })
    expect(openSessionIds()).toEqual(['session-1'])
  })

  it('does not grant editor access when a child history read outlives its workspace', async () => {
    harness.openSidebar()
    const { router, sessionNavigation, openSessionIds } = harness.gateway
    const history = deferred()
    host.listSubagentHistory.mockReturnValueOnce(history.promise.then(() => ({ events: [], hasMore: false })))
    const opening = router.handle(request('subagent.history', 'history', { sessionId: 'child-1' }), 'sidebar')
    await vi.waitFor(() => expect(host.listSubagentHistory).toHaveBeenCalledOnce())
    const pending = openSessionIds()
    sessionNavigation.invalidate('workspace')
    history.resolve()
    await opening
    expect(pending).toEqual([])
    expect(openSessionIds()).toEqual([])
    expect(sessionNavigation.activeSessionId).toBeUndefined()
  })

  it('ignores a late child ownership result after a newer sidebar session was accepted', async () => {
    harness.openSidebar()
    const { router, openSessionIds } = harness.gateway
    const lookup = deferred()
    host.sessionGate = lookup.promise
    const delayed = router.handle(request('subagent.history', 'late', { sessionId: 'child-1' }), 'sidebar')
    host.sessionGate = undefined
    await router.handle(request('session.open', 'newer', { sessionId: 'session-2' }), 'sidebar')
    lookup.resolve()
    await delayed
    expect(harness.sent.find((entry) => entry.requestId === 'newer')).toMatchObject({ ok: true })
    expect(openSessionIds()).toEqual(['session-2'])
    expect(harness.transcript.forSurface('sidebar').activeSessionId()).toBe('session-2')
  })

  it('starts a returning sidebar follow with preview but grants no display until the open succeeds', async () => {
    harness.openSidebar()
    const { router, openSessionIds } = harness.gateway
    const open = (id: string, token: string): Promise<void> =>
      router.handle(request('session.open', token, { sessionId: id }), 'sidebar')
    await open('a', 'first')
    await open('b', 'second')
    host.setSessionPreview.mockClear()
    const follow = deferred()
    const started = deferred()
    host.refreshSession.mockImplementationOnce(() => {
      started.resolve()
      return follow.promise
    })
    const pending = open('a', 'return')
    await started.promise
    const initial = host.setSessionPreview.mock.calls.slice()
    const displayed = openSessionIds()
    await open('c', 'newer')
    follow.resolve()
    await pending
    expect(initial).toEqual([['a', true]])
    expect(displayed).toEqual(['b'])
    expect(openSessionIds()).toEqual(['c'])
    expect(host.setSessionPreview).toHaveBeenLastCalledWith('a', false)
    harness.setSidebarVisible(false)
    await open('b', 'hidden')
    expect(host.setSessionPreview).toHaveBeenLastCalledWith('b', false)
  })

  it('keeps the durable follow when an optional preview hint fails', async () => {
    harness.openSidebar()
    host.setSessionPreview.mockImplementationOnce(() => {
      throw new Error('fixture preview unavailable')
    })
    await harness.gateway.router.handle(request('session.open', 'open', { sessionId: 'a' }), 'sidebar')
    expect(host.refreshSession).toHaveBeenCalledOnce()
    expect(harness.gateway.openSessionIds()).toEqual(['a'])
  })

  it('cannot restore editor access from an open completed after the connection was lost', async () => {
    harness.openSidebar()
    const { router, sessionNavigation, openSessionIds } = harness.gateway
    sessionNavigation.acceptEvent('connection.snapshot', { kind: 'connected' })
    const history = deferred()
    host.sessionGate = history.promise
    const opening = router.handle(request('session.open', 'open', { sessionId: 'session-1' }), 'sidebar')
    const signal = host.sessionSignal
    sessionNavigation.acceptEvent('connection.lost')
    history.resolve()
    await opening
    expect(signal?.aborted).toBe(true)
    expect(harness.sent.find((entry) => entry.requestId === 'open')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
    expect(sessionNavigation.activeSessionId).toBeUndefined()
    expect(openSessionIds()).toEqual([])
  })

  it.each([
    ['session.removed', { sessionId: 'session-1' }],
    ['archived.sessions.changed', { sessionIds: ['session-1'] }],
  ] as const)('retires only affected selections on %s even during follow setup', async (event, payload) => {
    harness.openSidebar()
    const { router, sessionNavigation, openSessionIds } = harness.gateway
    await router.handle(request('session.open', 'initial', { sessionId: 'session-1' }), 'sidebar')
    expect(openSessionIds()).toEqual(['session-1'])
    const follow = deferred()
    const started = deferred()
    host.refreshSession.mockImplementationOnce(() => {
      started.resolve()
      return follow.promise
    })
    const opening = router.handle(request('session.open', 'reopen', { sessionId: 'session-1' }), 'sidebar')
    await started.promise
    sessionNavigation.acceptEvent(event, payload)
    const during = openSessionIds()
    follow.resolve()
    await opening
    expect(during).toEqual([])
    expect(harness.sent.find((entry) => entry.requestId === 'reopen')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
    expect(sessionNavigation.activeSessionId).toBeUndefined()
    expect(openSessionIds()).toEqual([])
    await router.handle(request('session.open', 'other', { sessionId: 'session-2' }), 'sidebar')
    sessionNavigation.acceptEvent(event, payload)
    expect(openSessionIds()).toEqual(['session-2'])
  })

  it.each([
    ['session.removed', { sessionId: 'session-1' }],
    ['archived.sessions.changed', { sessionIds: ['session-1'] }],
  ] as const)(
    'does not prepare tools or dispatch a prompt after %s revoked its authorization',
    async (event, payload) => {
      harness.openSidebar()
      const { router, sessionNavigation } = harness.gateway
      await router.handle(request('session.open', 'open', { sessionId: 'session-1' }), 'sidebar')
      const lookup = deferred()
      host.sessionGate = lookup.promise
      const sending = router.handle(
        request('session.sendPrompt', 'revoked', {
          sessionId: 'session-1',
          text: 'fixture',
          attachments: [],
        }),
        'sidebar',
      )
      sessionNavigation.acceptEvent(event, payload)
      lookup.resolve()
      await sending
      expect(host.prepareEditor).not.toHaveBeenCalled()
      expect(host.sendPrompt).not.toHaveBeenCalled()
      expect(harness.sent.find((entry) => entry.requestId === 'revoked')).toMatchObject({
        ok: false,
        error: { code: 'REQUEST_CANCELLED' },
      })
    },
  )

  it('checks revocation again between editor preparation and prompt admission', async () => {
    harness.openSidebar()
    const { router, sessionNavigation } = harness.gateway
    host.prepareEditor.mockImplementationOnce(() => {
      sessionNavigation.acceptEvent('session.removed', { sessionId: 'session-1' })
      return Promise.resolve()
    })
    await router.handle(
      request('session.sendPrompt', 'removed', { sessionId: 'session-1', text: 'fixture', attachments: [] }),
      'sidebar',
    )
    expect(host.prepareEditor).toHaveBeenCalledOnce()
    expect(host.sendPrompt).not.toHaveBeenCalled()
    expect(harness.sent.find((entry) => entry.requestId === 'removed')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
  })

  it('leaves a dispatched prompt under the original request signal when the session is retired', async () => {
    harness.openSidebar()
    const { router, sessionNavigation } = harness.gateway
    const result = deferred()
    host.sendPrompt.mockReturnValueOnce(result.promise)
    const sending = router.handle(
      request('session.sendPrompt', 'dispatched', {
        sessionId: 'session-1',
        text: 'fixture',
        attachments: [],
      }),
      'sidebar',
    )
    await vi.waitFor(() => expect(host.sendPrompt).toHaveBeenCalledOnce())
    const signal = host.sendPrompt.mock.calls[0]![2]
    sessionNavigation.acceptEvent('session.removed', { sessionId: 'session-1' })
    result.resolve()
    await sending
    expect(signal.aborted).toBe(false)
    expect(harness.sent.find((entry) => entry.requestId === 'dispatched')).toMatchObject({ ok: true })
  })

  it('prepares a restored tab before open but never lends it to a late prompt after a rebind', async () => {
    harness.openSidebar()
    const { router } = harness.gateway
    await router.handle(request('surface.openInEditor', 'tab', { sessionId: 'session-1' }), 'sidebar')
    const editor = 'editor:session-1'
    const payload = { sessionId: 'session-1', text: 'fixture', attachments: [] }
    await router.handle(request('session.sendPrompt', 'first', payload), editor)
    expect(harness.sent.find((entry) => entry.requestId === 'first')).toMatchObject({ ok: true })
    expect(host.prepareEditor).toHaveBeenCalledExactlyOnceWith('session-1', expect.any(AbortSignal), editor)
    const lookup = deferred()
    host.sessionGate = lookup.promise
    const sending = router.handle(request('session.sendPrompt', 'late', payload), editor)
    host.sessionGate = undefined
    await router.handle(
      request('surface.openInEditor', 'switch', { sessionId: 'session-2', replaceCurrent: true }),
      editor,
    )
    expect(harness.sent.find((entry) => entry.requestId === 'switch')).toMatchObject({ ok: true })
    lookup.resolve()
    await sending
    expect(harness.sent.find((entry) => entry.requestId === 'late')).toMatchObject({ ok: true })
    expect(host.sendPrompt).toHaveBeenCalledTimes(2)
    expect(host.prepareEditor).toHaveBeenCalledOnce()
  })

  it.each([
    ['session.removed', { sessionId: 'session-1' }],
    ['archived.sessions.changed', { sessionIds: ['session-1'] }],
  ] as const)('does not close an editor for a queued move revoked by %s', async (name, payload) => {
    harness.openSidebar()
    const { router, sessionNavigation, editorSurfaces } = harness.gateway
    await router.handle(request('surface.openInEditor', 'tab', { sessionId: 'session-1' }), 'sidebar')
    const source = editorSurfaces.forSession('session-1')!
    const queued = deferred()
    const resume = deferred()
    host.sidebarGate = { queued: queued.resolve, resume: resume.promise }
    const moving = router.handle(request('surface.moveToSidebar', 'move'), source.surfaceId)
    await queued.promise
    sessionNavigation.acceptEvent(name, payload)
    resume.resolve()
    await moving
    expect(harness.events.some((event) => event.name === 'ui.surface.openInSidebar')).toBe(false)
    expect(editorSurfaces.forSession('session-1')).toBe(source)
    expect(harness.sent.find((entry) => entry.requestId === 'move')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
  })

  it('moves a single editor tab back but every tab from the sidebar', async () => {
    harness.openSidebar()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r1', { sessionId: 'session-1' }),
      'sidebar',
    )
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r2', { sessionId: 'session-2' }),
      'sidebar',
    )

    await harness.gateway.router.handle(request('surface.moveToSidebar', 'r3'), 'editor:session-1')
    expect(host.panels[0]?.disposeCount).toBe(1)
    expect(host.panels[1]?.disposeCount).toBe(0)
    expect(harness.gateway.editorSurfaces.count).toBe(1)
    expect(host.commands).toContain('dsh.chatView.focus')
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        surfaceId: 'sidebar',
        name: 'ui.surface.openInSidebar',
        payload: { sessionId: 'session-1' },
      }),
    )

    await harness.gateway.router.handle(request('surface.moveToSidebar', 'r4'), 'sidebar')
    expect(host.panels[1]?.disposeCount).toBe(1)
    expect(harness.gateway.editorSurfaces.count).toBe(0)
  })

  it('closes only the active editor tab when moveChatToSidebar is invoked without a surfaceId', async () => {
    harness.openSidebar()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r1', { sessionId: 'session-1' }),
      'sidebar',
    )
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r2', { sessionId: 'session-2' }),
      'sidebar',
    )

    await harness.gateway.moveChatToSidebar()
    expect(host.panels[0]?.disposeCount).toBe(0)
    expect(host.panels[1]?.disposeCount).toBe(1)
    expect(harness.gateway.editorSurfaces.count).toBe(1)
    expect(harness.gateway.editorSurfaces.forSession('session-1')).toBeDefined()
  })

  it('rebinds a created session using the Host sender identity and preserves both session lookups', async () => {
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'open', { sessionId: 'session-1' }),
      'sidebar',
    )
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'bind', { sessionId: 'session-2', replaceCurrent: true }),
      'editor:session-1',
    )
    expect(harness.gateway.editorSurfaces.forSession('session-2')?.surfaceId).toBe('editor:session-1')
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'reopen', { sessionId: 'session-1' }),
      'sidebar',
    )
    expect(harness.gateway.editorSurfaces.count).toBe(2)
    expect(harness.gateway.editorSurfaces.forSession('session-1')?.surfaceId).not.toBe('editor:session-1')
    harness.gateway.editorSurfaces.closeAll()
    expect(harness.gateway.editorSurfaces.forSession('session-2')).toBeUndefined()
    expect(harness.gateway.editorSurfaces.forSession('session-1')).toBeUndefined()
  })

  it('reveals a reused blank session in its existing editor and preserves the originating tab', async () => {
    host.reuseBlank = true
    for (const sessionId of ['session-1', 'session-2'])
      await harness.gateway.router.handle(
        request('surface.openInEditor', `open-${sessionId}`, { sessionId }),
        'sidebar',
      )

    const source = harness.gateway.editorSurfaces.forSession('session-1')!
    const destination = harness.gateway.editorSurfaces.forSession('session-2')!
    const watchCount = harness.watchShown.length
    await harness.gateway.router.handle(
      request('session.create', 'reuse', {
        workspaceId: 'w1',
        sessionId: 'session-2',
        configuration: detail('session-2').configuration,
      }),
      source.surfaceId,
    )
    expect(harness.sent.find((entry) => entry.requestId === 'reuse')).toMatchObject({
      ok: true,
      payload: { id: 'session-2' },
    })
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'bind-reused', { sessionId: 'session-2', replaceCurrent: true }),
      source.surfaceId,
    )

    expect(harness.sent.find((entry) => entry.requestId === 'bind-reused')).toMatchObject({
      ok: true,
      payload: { surface: 'editor', rebound: false },
    })
    expect(harness.gateway.editorSurfaces.forSession('session-1')).toBe(source)
    expect(harness.gateway.editorSurfaces.forSession('session-2')).toBe(destination)
    expect(host.panels.map(({ disposeCount, revealCount }) => ({ disposeCount, revealCount }))).toEqual([
      { disposeCount: 0, revealCount: 0 },
      { disposeCount: 0, revealCount: 1 },
    ])
    expect(harness.watchShown.slice(watchCount)).toEqual([
      { surfaceId: destination.surfaceId, sessionId: 'session-2' },
    ])
  })

  it.each([true, false] as const)(
    'keeps the latest editor navigation when replaceCurrent is %s',
    async (replace) => {
      await harness.gateway.router.handle(
        request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
        'sidebar',
      )
      const surfaceId = 'editor:session-1'
      const first = deferred()
      host.sessionGate = first.promise
      const delayed = harness.gateway.router.handle(
        request('surface.openInEditor', 'delayed', { sessionId: 'session-2', replaceCurrent: true }),
        surfaceId,
      )
      host.sessionGate = undefined
      await harness.gateway.router.handle(
        request('surface.openInEditor', 'latest', {
          sessionId: 'session-3',
          ...(replace ? { replaceCurrent: true } : {}),
        }),
        surfaceId,
      )
      first.resolve()
      await delayed

      expect(harness.sent.find((entry) => entry.requestId === 'delayed')).toMatchObject({
        ok: false,
        error: { code: 'REQUEST_CANCELLED' },
      })
      expect(harness.gateway.editorSurfaces.forSession('session-2')).toBeUndefined()
      const latestSurfaceId = replace ? surfaceId : 'editor:session-3'
      expect(harness.gateway.editorSurfaces.forSession('session-3')?.surfaceId).toBe(latestSurfaceId)
      expect(harness.watchShown.at(-1)).toEqual({ surfaceId: latestSurfaceId, sessionId: 'session-3' })
    },
  )

  it('cancels a superseded sidebar restore without replacing the new transcript', async () => {
    const history = deferred()
    host.sessionGate = history.promise
    const delayed = harness.gateway.router.handle(
      request('session.open', 'old-sidebar-history', { sessionId: 'session-1' }),
      'sidebar',
    )
    const restoreSignal = host.sessionSignal
    expect(restoreSignal?.aborted).toBe(false)
    host.sessionGate = undefined
    await harness.gateway.router.handle(
      request('session.open', 'new-sidebar-history', { sessionId: 'session-2' }),
      'sidebar',
    )
    expect(restoreSignal?.aborted).toBe(true)
    history.resolve()
    await delayed

    expect(harness.sent.find((entry) => entry.requestId === 'old-sidebar-history')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
    expect(harness.transcript.forSurface('sidebar').activeSessionId()).toBe('session-2')
  })

  it('does not install a delayed history read for the session an editor has replaced', async () => {
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
      'sidebar',
    )
    const surfaceId = 'editor:session-1'
    const history = deferred()
    host.sessionGate = history.promise
    const delayed = harness.gateway.router.handle(
      request('session.open', 'old-history', { sessionId: 'session-1' }),
      surfaceId,
    )
    host.sessionGate = undefined
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'replace', { sessionId: 'session-2', replaceCurrent: true }),
      surfaceId,
    )
    history.resolve()
    await delayed

    expect(harness.sent.find((entry) => entry.requestId === 'old-history')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
    expect(harness.transcript.forSurface(surfaceId).activeSessionId()).toBeUndefined()
    expect(harness.watchShown.at(-1)).toEqual({ surfaceId, sessionId: 'session-2' })
  })

  it('keeps editor access for the displayed sidebar session when opening its fork fails', async () => {
    harness.openSidebar()
    const { router, openSessionIds } = harness.gateway
    const source = { sessionId: 'session-1' }
    await router.handle(request('session.open', 'original', source), 'sidebar')
    expect(openSessionIds()).toEqual(['session-1'])
    await router.handle(request('session.fork', 'fork', { ...source, atSeq: 3 }), 'sidebar')
    expect(harness.sent.find((entry) => entry.requestId === 'fork')).toMatchObject({
      ok: true,
      payload: { id: 'forked' },
    })
    harness.rejectSession('forked')
    await router.handle(request('session.open', 'open-fork', { sessionId: 'forked' }), 'sidebar')
    expect(harness.sent.find((entry) => entry.requestId === 'open-fork')).toMatchObject({ ok: false })
    expect.soft(openSessionIds()).toEqual(['session-1'])
    const payload = { ...source, text: 'fixture', attachments: [] }
    await router.handle(request('session.sendPrompt', 'send', payload), 'sidebar')
    expect(harness.sent.find((entry) => entry.requestId === 'send')).toMatchObject({ ok: true })
    expect(host.prepareEditor).toHaveBeenCalledExactlyOnceWith(
      'session-1',
      expect.any(AbortSignal),
      'sidebar',
    )
  })

  it('keeps the source editor subscribed when a fork opens in its own tab', async () => {
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
      'sidebar',
    )
    const sourceId = 'editor:session-1'
    await harness.gateway.router.handle(
      request('session.fork', 'fork', { sessionId: 'session-1', atSeq: 3 }),
      sourceId,
    )
    expect(harness.sent.find((entry) => entry.requestId === 'fork')).toMatchObject({
      ok: true,
      payload: { id: 'forked' },
    })
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'open-fork', { sessionId: 'forked' }),
      sourceId,
    )

    expect(harness.watchShown).toEqual([
      { surfaceId: sourceId, sessionId: 'session-1' },
      { surfaceId: 'editor:forked', sessionId: 'forked' },
    ])
  })

  it('keeps the editor open and reports a failed sidebar delivery as retryable', async () => {
    harness.openSidebar()
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
      'sidebar',
    )
    const surfaceId = 'editor:session-1'
    host.deliveryFails = true
    await harness.gateway.router.handle(request('surface.moveToSidebar', 'move'), surfaceId)
    expect(harness.sent.find((entry) => entry.requestId === 'move')).toMatchObject({
      ok: false,
      error: { code: 'FEATURE_DISABLED', retryable: true },
    })
    expect(harness.gateway.editorSurfaces.forSession('session-1')?.surfaceId).toBe(surfaceId)
    host.deliveryFails = false
    await harness.gateway.router.handle(request('surface.moveToSidebar', 'retry'), surfaceId)
    expect(harness.gateway.editorSurfaces.count).toBe(0)
  })

  it('keeps the latest sidebar choice when the first ownership check finishes last', async () => {
    harness.openSidebar()
    const { sessionNavigation } = harness.gateway
    const { signal } = new AbortController()
    const lookup = deferred()
    host.sessionGate = lookup.promise
    const first = sessionNavigation.openInSidebar('first', signal).catch((error: unknown) => error)
    const firstRead = host.sessionSignal
    host.sessionGate = undefined
    await sessionNavigation.openInSidebar('second', signal)
    lookup.resolve()
    expect(await first).toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(firstRead?.aborted).toBe(true)
    expect(signal.aborted).toBe(false)
    expect(host.commands.filter((command) => command === 'dsh.chatView.focus')).toHaveLength(1)
    expect(harness.events.filter((e) => e.name === 'ui.surface.openInSidebar').map((e) => e.payload)).toEqual(
      [{ sessionId: 'second' }],
    )
  })

  it('releases a cancelled sidebar readiness wait without waiting for the view timeout', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    try {
      const opening = harness.gateway.sessionNavigation.openInSidebar('session-1', controller.signal)
      const settled = opening.catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)
      controller.abort()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(await settled).toMatchObject({ code: 'REQUEST_CANCELLED' })
      expect(harness.events.some((entry) => entry.name === 'ui.surface.openInSidebar')).toBe(false)
    } finally {
      harness.gateway.provider.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['ownership', 'delivery'])(
    'preserves a rebound editor if moving its previous session was delayed at %s',
    async (stage) => {
      harness.openSidebar()
      await harness.gateway.router.handle(
        request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
        'sidebar',
      )
      const surfaceId = 'editor:session-1'
      const queued = deferred()
      const resume = deferred()
      if (stage === 'delivery') host.sidebarGate = { queued: queued.resolve, resume: resume.promise }
      else host.sessionGate = resume.promise
      const moving = harness.gateway.router.handle(request('surface.moveToSidebar', 'move'), surfaceId)
      if (stage === 'delivery') await queued.promise
      host.sessionGate = undefined
      await harness.gateway.router.handle(
        request('surface.openInEditor', 'replace', { sessionId: 'session-2', replaceCurrent: true }),
        surfaceId,
      )
      resume.resolve()
      await moving
      expect(harness.events.some((entry) => entry.name === 'ui.surface.openInSidebar')).toBe(false)
      expect(harness.sent.find((entry) => entry.requestId === 'move')).toMatchObject({
        ok: false,
        error: { code: 'REQUEST_CANCELLED' },
      })
      expect(harness.gateway.editorSurfaces.forSession('session-2')?.surfaceId).toBe(surfaceId)
    },
  )

  it('does not announce an old editor assignment after a binding change during readiness recovery', async () => {
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
      'sidebar',
    )
    const surfaceId = 'editor:session-1'
    const ready = deferred()
    host.readyGate = ready.promise
    const recovering = harness.gateway.router.handle(
      request('app.ready', 'recover', { snapshotOnly: true }),
      surfaceId,
    )
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'replace', { sessionId: 'session-2', replaceCurrent: true }),
      surfaceId,
    )
    ready.resolve()
    await recovering

    expect(
      harness.events.filter((entry) => entry.name === 'ui.surface.assigned').map((entry) => entry.payload),
    ).toEqual([{ kind: 'editor', sessionId: 'session-2' }])
  })

  it.each(['sidebar', 'editor'])(
    'keeps a second editor connected if the starting %s closes',
    async (first) => {
      const { router, editorSurfaces, provider } = harness.gateway
      const gate = deferred()
      host.connect.mockImplementation(async (signal) => {
        host.setConnectionState({ kind: 'connecting' })
        await gate.promise
        signal.throwIfAborted()
        host.setConnectionState({ kind: 'connected' })
      })
      const start = first === 'sidebar' ? provider : editorSurfaces.open('first')
      if (first === 'sidebar') harness.openSidebar()
      const initial = router.handle(request('app.ready', 'initial'), start.surfaceId)
      const next = editorSurfaces.open('second')
      const joining = router.handle(request('app.ready', 'joining'), next.surfaceId)
      start.dispose()
      const cancelled = host.connect.mock.calls[0]?.[0].aborted
      gate.resolve()
      await Promise.all([initial, joining])

      expect(cancelled).toBe(false)
      expect(host.connect).toHaveBeenCalledTimes(1)
      expect(harness.sent.find((entry) => entry.requestId === 'joining')).toMatchObject({
        ok: true,
        payload: { connected: true },
      })
      expect(harness.sent.some((entry) => entry.requestId === 'initial')).toBe(false)
      expect(harness.events).toContainEqual(
        expect.objectContaining({ surfaceId: next.surfaceId, name: 'ui.surface.assigned' }),
      )
    },
  )

  it('cancels a pending startup once the last joining surface closes', async () => {
    const { editorSurfaces, router } = harness.gateway
    const gate = deferred()
    host.connect.mockReturnValue(gate.promise)
    const first = editorSurfaces.open('first')
    const second = editorSurfaces.open('second')
    const a = router.handle(request('app.ready', 'one'), first.surfaceId)
    const b = router.handle(request('app.ready', 'two'), second.surfaceId)
    second.dispose()
    await b // This closed editor must not wait for its sibling's trust prompt.
    const signal = host.connect.mock.calls[0]![0]
    expect(signal.aborted).toBe(false)
    first.dispose()
    expect(signal.aborted).toBe(true)
    gate.resolve()
    await a
    expect(host.connect).toHaveBeenCalledTimes(1)
    expect(harness.sent).toEqual([])
  })

  it('lets a cancelled native drop leave a shared startup without stopping a restored editor', async () => {
    const { router, editorSurfaces, openDroppedSession } = harness.gateway
    const gate = deferred()
    host.connect.mockReturnValue(gate.promise)
    const drop = new AbortController()
    const pending = openDroppedSession('dropped', 2, drop.signal)
    const editor = editorSurfaces.open('restored')
    const ready = router.handle(request('app.ready', 'ready'), editor.surfaceId)
    drop.abort()
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(host.connect.mock.calls[0]![0].aborted).toBe(false)
    host.setConnectionState({ kind: 'connected' })
    gate.resolve()
    await ready
    expect(host.connect).toHaveBeenCalledTimes(1)
    expect(harness.sent[0]?.payload).toEqual({ connected: true })
    expect(editorSurfaces.forSession('dropped')).toBeUndefined()
  })

  it('retires shared startup on an explicit retry, but not a snapshot-only recovery', async () => {
    const { editorSurfaces, router } = harness.gateway
    const gate = deferred()
    host.connect.mockReturnValue(gate.promise)
    const editor = editorSurfaces.open('first')
    const opening = router.handle(request('app.ready', 'opening'), editor.surfaceId)
    const signal = host.connect.mock.calls[0]![0]
    await router.handle(request('app.ready', 'snapshot', { snapshotOnly: true }), 'sidebar')
    expect(signal.aborted).toBe(false)
    expect(host.connect).toHaveBeenCalledTimes(1)
    expect(harness.sent.find((entry) => entry.requestId === 'snapshot')?.ok).toBe(true)
    await router.handle(request('connection.retry', 'retry'), 'sidebar')
    expect(signal.aborted).toBe(true)
    expect(host.reconnect).toHaveBeenCalledTimes(1)
    gate.resolve()
    await opening
    expect(harness.sent.find((entry) => entry.requestId === 'opening')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
  })

  it('drains an abandoned startup before the replacement editor starts a fresh connection', async () => {
    const { editorSurfaces, router } = harness.gateway
    const gate = deferred()
    host.connect.mockReturnValueOnce(gate.promise).mockImplementationOnce(() => {
      host.setConnectionState({ kind: 'connected' })
      return Promise.resolve()
    })
    const editor = editorSurfaces.open('first')
    const abandoned = router.handle(request('app.ready', 'old'), editor.surfaceId)
    editor.dispose()
    const fresh = editorSurfaces.open('first')
    const next = router.handle(request('app.ready', 'new'), fresh.surfaceId)
    expect(host.connect).toHaveBeenCalledTimes(1)
    gate.resolve()
    await Promise.all([abandoned, next])
    expect(host.connect).toHaveBeenCalledTimes(2)
    expect(harness.sent.map((response) => response.requestId)).toEqual(['new'])
    expect(harness.sent[0]?.payload).toEqual({ connected: true })
  })

  it('does not reuse the completed startup of an already-ready sidebar after another disconnect', async () => {
    harness.openSidebar()
    await vi.waitFor(() => expect(harness.sent.some((entry) => entry.requestId === 'ready-1')).toBe(true))
    const gate = deferred()
    host.connect.mockReturnValueOnce(gate.promise)
    host.setConnectionState({ kind: 'failed', message: 'offline', retryable: true })
    harness.setSidebarVisible(false)
    harness.setSidebarVisible(true)
    expect(host.connect).toHaveBeenCalledTimes(2)
    host.setConnectionState({ kind: 'connected' })
    gate.resolve()
    await gate.promise
    host.setConnectionState({ kind: 'idle' })
    const { router, editorSurfaces } = harness.gateway
    const editor = editorSurfaces.open('next')
    await router.handle(request('app.ready', 'next'), editor.surfaceId)
    expect(host.connect).toHaveBeenCalledTimes(3)
  })

  it('does not repeat a failed warmup during the initial sidebar handshake', async () => {
    host.connect.mockRejectedValueOnce(new Error('fixture declined'))
    harness.openSidebar()
    await vi.waitFor(() =>
      expect(harness.sent.find((entry) => entry.requestId === 'ready-1')?.ok).toBe(false),
    )
    expect(host.connect).toHaveBeenCalledTimes(1)
  })

  it('re-posts connection.snapshot once when the first announce delivery is dropped', async () => {
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
      'sidebar',
    )
    const surfaceId = 'editor:session-1'
    host.snapshotDropsRemaining = 1
    await harness.gateway.router.handle(request('app.ready', 'recover', { snapshotOnly: true }), surfaceId)

    expect(harness.events.filter((entry) => entry.name === 'connection.snapshot')).toHaveLength(2)
  })

  it('announces parentSessionId when an editor tab is assigned to a known subagent', async () => {
    host.setConnectionState({
      kind: 'failed',
      message: 'auth token=fixture-secret failed',
      retryable: true,
    })
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'r-child', { sessionId: 'child-1', title: 'reviewer · Audit' }),
      'sidebar',
    )
    const surfaceId = harness.gateway.editorSurfaces.forSession('child-1')?.surfaceId
    expect(surfaceId).toBeDefined()
    const boot = host.panels[0]?.webview.html.match(
      /<script type="application\/json" id="dsh-boot" nonce="[^"]+">([\s\S]*?)<\/script>/u,
    )?.[1]
    expect(JSON.parse(boot!)).toEqual({
      surface: { kind: 'editor', sessionId: 'child-1', parentSessionId: 'session-1' },
      connection: { kind: 'failed', message: 'auth token=[redacted] failed', retryable: true },
    })
    await harness.gateway.router.handle(request('app.ready', 'ready-child'), surfaceId)
    expect(harness.events).toContainEqual(
      expect.objectContaining({
        surfaceId,
        name: 'ui.surface.visibility',
        payload: { visible: true },
      }),
    )

    expect(harness.events).toContainEqual(
      expect.objectContaining({
        surfaceId,
        name: 'ui.surface.assigned',
        payload: { kind: 'editor', sessionId: 'child-1', parentSessionId: 'session-1' },
      }),
    )
  })
})
