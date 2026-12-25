import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionDetail } from '@dsh-vscode/domain'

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
    commands: [] as string[],
    contexts: [] as { readonly key: unknown; readonly value: unknown }[],
    focusFails: false,
    deliveryFails: false,
    snapshotDropsRemaining: 0,
    sessionGate: undefined as Promise<void> | undefined,
    sessionSignal: undefined as AbortSignal | undefined,
    readyGate: undefined as Promise<void> | undefined,
    createGate: undefined as Promise<void> | undefined,
    createStarted: false,
    reuseBlank: false,
    connectCount: 0,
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
import { transcriptWindowFixture } from '../view/transcript-window.fixture.js'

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
  host.sessionGate = undefined
  host.sessionSignal = undefined
  host.readyGate = undefined
  host.createGate = undefined
  host.createStarted = false
  host.reuseBlank = false
  host.connectCount = 0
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
  const backend = {
    get connection() {
      return { capabilities: { blankSessionReuse: host.reuseBlank } }
    },
    sessions: {
      rename: () => Promise.resolve(host.renamedTitle),
      list: () => Promise.resolve({ items: [detail('session-1')] }),
    },
    workspaces: { listArchivedSessionIds: () => Promise.resolve([]) },
    subagents: { parentOf: (id: string) => (id === 'child-1' ? 'session-1' : undefined) },
  }
  const gateway = createRequestGateway({
    responseRendered: host.responseRendered,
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
    postEventTo: (surfaceId: string, name: string, payload: unknown, isCurrent?: () => boolean) => {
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
    connect: () => {
      host.connectCount += 1
      return Promise.resolve()
    },
    coordinator: { getState: () => host.connectionState },
    workspaceFolderIdForSession: () => undefined,
    temporaryWorkspaceManager: {},
    listCurrentWorkspaces: () => Promise.resolve([{ id: 'w1', sessionIds: ['session-1'] }]),
    ensureCurrentWorkspace: () => Promise.resolve({ id: 'w1' }),
    modelUseCases: { resolveSessionConfiguration: () => Promise.resolve(detail('new').configuration) },
    sessionUseCases: {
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

  it('preserves a rebound editor if moving its previous session to the sidebar was delayed', async () => {
    harness.openSidebar()
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'initial', { sessionId: 'session-1' }),
      'sidebar',
    )
    const surfaceId = 'editor:session-1'
    const lookup = deferred()
    host.sessionGate = lookup.promise
    const delayed = harness.gateway.router.handle(request('surface.moveToSidebar', 'move'), surfaceId)
    host.sessionGate = undefined
    await harness.gateway.router.handle(
      request('surface.openInEditor', 'replace', { sessionId: 'session-2', replaceCurrent: true }),
      surfaceId,
    )
    lookup.resolve()
    await delayed

    expect(harness.sent.find((entry) => entry.requestId === 'move')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_CANCELLED' },
    })
    expect(harness.events.some((entry) => entry.name === 'ui.surface.openInSidebar')).toBe(false)
    expect(harness.gateway.editorSurfaces.forSession('session-2')?.surfaceId).toBe(surfaceId)
  })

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
