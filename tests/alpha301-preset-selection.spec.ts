import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendService, ModelSettingsUseCases, SessionUseCases } from '../packages/application/src/index.js'
import type {
  AgentConfiguration,
  DshBackend,
  SessionDetail,
  WorkspaceSummary,
} from '../packages/domain/src/index.js'
import { PROTOCOL_VERSION } from '../packages/webview-protocol/src/index.js'

vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return true
    },
  },
}))

import { Alpha301VersionAdapter } from '../packages/dsh-adapter/src/versions/alpha301/adapter.js'
import {
  bodyText,
  endpoint,
  transportOptions,
  wrappedResponse,
} from '../packages/dsh-adapter/test/support/contract-harness.js'
import { FakeWebSocket } from '../packages/dsh-adapter/test/support/fake-web-socket.js'
import {
  createRequestGateway,
  type RequestGatewayDependencies,
} from '../apps/extension/src/composition/request-handler.js'
import { WebviewSurfaceRegistry } from '../apps/extension/src/view/webview-surface-registry.js'
import {
  sessionWatchFixture,
  transcriptWindowFixture,
} from '../apps/extension/src/view/transcript-window.fixture.js'
import { ProtocolClient } from '../apps/webview/src/app/protocol-client.js'
import { createAppStore } from '../apps/webview/src/app/store.js'

const WORKSPACE_PATH = '/fixture/workspace'

const workspace: WorkspaceSummary = {
  id: 'workspace-1',
  name: 'Workspace',
  path: WORKSPACE_PATH,
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
  sessionCount: 1,
}

const baseConfiguration: AgentConfiguration = {
  preset: '',
  toolMode: 'native',
  permissionPreset: 'workspace-write',
  planMode: false,
  model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
}

const importedSessionGuard: SessionDetail = {
  id: 'imported-session',
  workspaceId: workspace.id,
  title: 'Imported conversation',
  blank: false,
  status: 'idle',
  createdAt: workspace.createdAt,
  updatedAt: workspace.updatedAt,
  cwd: WORKSPACE_PATH,
  configuration: baseConfiguration,
}

async function createEndToEndHarness(
  projectionValues: Readonly<Record<string, unknown>>,
  blank: boolean,
): Promise<{
  readonly backend: DshBackend
  readonly store: ReturnType<typeof createAppStore>
  readonly rpcRequests: ReadonlyArray<{ readonly method: string; readonly payload: unknown }>
  readonly dispose: () => Promise<void>
}> {
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout,
    clearTimeout,
  })
  const rpcRequests: Array<{ readonly method: string; readonly payload: unknown }> = []

  class SessionFollowSocket extends FakeWebSocket {
    public constructor(...args: ConstructorParameters<typeof FakeWebSocket>) {
      super(...args)
      queueMicrotask(() => this.open())
    }

    public override send(data: string): void {
      super.send(data)
      const frame = JSON.parse(data) as { type: string; streamId: string; endpoint?: string }
      if (frame.type === 'cancel') {
        queueMicrotask(() => this.message({ type: 'end', streamId: frame.streamId }))
        return
      }
      if (frame.type !== 'open') return
      if (frame.endpoint === 'workspace/follow') {
        queueMicrotask(() =>
          this.message({
            type: 'item',
            streamId: frame.streamId,
            value: {
              type: 'baseline',
              value: {
                items: [],
                archivedSessionIds: [],
                pinnedSessionIds: [],
              },
            },
          }),
        )
        return
      }
      if (frame.endpoint === 'session/follow') {
        queueMicrotask(() =>
          this.message({
            type: 'item',
            streamId: frame.streamId,
            value: {
              type: 'snapshot',
              header: {
                version: 4,
                id: 'imported-session',
                cwd: workspace.path,
                createdAt: 100,
                isSeeded: false,
              },
              cursor: blank ? -1 : 0,
              records: blank
                ? []
                : [
                    {
                      type: 'event',
                      event: {
                        type: 'user/message',
                        seq: 0,
                        time: 101,
                        surfaceOp: 'append',
                        data: {
                          id: 'msg-1',
                          role: 'user',
                          content: [{ type: 'text', text: 'Imported prompt' }],
                          source: { kind: 'user' },
                        },
                      },
                    },
                  ],
              hasMore: false,
              projections: {
                asOfSeq: blank ? -1 : 0,
                values: {
                  modelSelection: {
                    lastUsed: null,
                    next: { provider: 'deepseek', model: 'deepseek-chat' },
                  },
                  ...projectionValues,
                },
              },
            },
          }),
        )
      }
    }
  }

  const options = transportOptions((_input, init) => {
    const request = JSON.parse(bodyText(init)) as { method: string; payload: unknown }
    rpcRequests.push(request)
    if (request.method === 'agentPresets/list') {
      return Promise.resolve(
        wrappedResponse(init, {
          presets: [
            { id: 'standard', isDefault: true },
            { id: 'chat', isDefault: false },
          ],
        }),
      )
    }
    if (request.method === 'agentPresets/select') {
      const args = (request.payload as { args: { agentPreset: string } }).args
      return Promise.resolve(wrappedResponse(init, args.agentPreset))
    }
    return Promise.resolve(wrappedResponse(init, {}))
  })
  const adapter = new Alpha301VersionAdapter({ ...options, webSocket: SessionFollowSocket })
  const backend = await adapter.createBackend({
    endpoint,
    ownership: 'external',
    capabilities: {
      adapterId: 'dsh-0.3.0-alpha.1',
      protocolVersion: 'alpha301',
      dshVersion: '0.3.0-alpha.1',
      compatibilityMode: 'exact',
      features: new Set(),
    },
  })
  const service = new BackendService()
  service.attach(backend, () => undefined)
  const client = new ProtocolClient({
    postMessage: (message) => {
      void gateway.router.handle(message, 'sidebar')
    },
    getState: () => undefined,
    setState: () => undefined,
  })
  const gateway = createRequestGateway({
    postTo: (_surfaceId: string, message: unknown) => {
      client.handle({ protocolVersion: PROTOCOL_VERSION, message })
      return Promise.resolve(true)
    },
    post: (message: unknown) => {
      client.handle({ protocolVersion: PROTOCOL_VERSION, message })
      return Promise.resolve(true)
    },
    postEvent: () => Promise.resolve(true),
    postEventTo: () => Promise.resolve(true),
    surfaces: new WebviewSurfaceRegistry(),
    transcript: transcriptWindowFixture(),
    sessionWatch: sessionWatchFixture(),
    backendService: service,
    modelUseCases: new ModelSettingsUseCases(service),
    sessionUseCases: new SessionUseCases(service),
    ensureCurrentWorkspace: () => Promise.resolve(workspace),
    requireCurrentWorkspaceSession: () => Promise.resolve({ ...importedSessionGuard, blank }),
    currentWorkspaceFolders: () => [{ uri: { fsPath: workspace.path }, name: 'workspace', index: 0 }],
    workspaceFolderIdForSession: () => 'folder-1',
    temporaryWorkspaceManager: {},
    diagnostics: { log: () => {} },
    context: { extensionUri: { fsPath: '/extension' }, subscriptions: [] },
  } as unknown as RequestGatewayDependencies)
  const store = createAppStore(client)
  return {
    backend,
    store,
    rpcRequests,
    dispose: async () => {
      gateway.router.cancelAll()
      store.dispose()
      await backend.close()
    },
  }
}

describe('alpha301 preset selection across Store, ProtocolClient, Host router, and Adapter', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('commits agentPresets/select for a non-blank session when agentPresetSelectable is true', async () => {
    const harness = await createEndToEndHarness({ agentPresetSelectable: true }, false)
    try {
      const roster = await harness.backend.presets.list()
      expect(roster.presets).toContainEqual({ id: 'chat', trust: 'system', isDefault: false })
      await harness.store.configureSession('imported-session', { ...baseConfiguration, preset: 'chat' })
      expect(harness.rpcRequests).toContainEqual(
        expect.objectContaining({
          method: 'agentPresets/select',
          payload: { args: { agentId: 'imported-session', agentPreset: 'chat' } },
        }),
      )
    } finally {
      await harness.dispose()
    }
  })

  it('rejects preset changes when agentPresetSelectable is false even on a blank session', async () => {
    const harness = await createEndToEndHarness({ agentPresetSelectable: false }, true)
    try {
      await expect(
        harness.store.configureSession('imported-session', { ...baseConfiguration, preset: 'chat' }),
      ).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })
      expect(harness.rpcRequests.some((entry) => entry.method === 'agentPresets/select')).toBe(false)
    } finally {
      await harness.dispose()
    }
  })

  it('falls back to blank when agentPresetSelectable is absent and refuses non-blank sessions', async () => {
    const harness = await createEndToEndHarness({}, false)
    try {
      await expect(
        harness.store.configureSession('imported-session', { ...baseConfiguration, preset: 'chat' }),
      ).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })
      expect(harness.rpcRequests.some((entry) => entry.method === 'agentPresets/select')).toBe(false)
    } finally {
      await harness.dispose()
    }
  })
})
