import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as vscode from 'vscode'
import { AppError } from '@dsh-vscode/domain'

interface NativeInputOptions {
  readonly value?: string
  readonly validateInput?: (value: string) => string | undefined
}

vi.mock('vscode', () => ({
  workspace: {
    isTrusted: true,
    getConfiguration: () => ({
      update: async (key: string, value: unknown): Promise<void> => {
        if (key === 'connection.serverUrl') harness.configuration.connection.serverUrl = String(value)
        if (key === 'connection.mode') harness.configuration.connection.mode = value as 'auto' | 'custom'
        // VS Code fires the transport-change listener once per committed
        // write; the extension subscribes to it through
        // `reconnectOnTransportChange`.
        for (const listener of harness.transportListeners) await listener()
        await harness.afterWrite?.(key)
      },
    }),
  },
  window: {
    showInputBox: (options: NativeInputOptions): Promise<string | undefined> => {
      harness.lastInputOptions = options
      return harness.showInputBox(options)
    },
  },
  ConfigurationTarget: { Global: 1 },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  Uri: { joinPath: () => ({ fsPath: '/fixture/resources' }) },
}))

const harness = vi.hoisted(() => {
  const state = {
    configuration: {
      connection: { mode: 'auto' as 'auto' | 'custom', serverUrl: '' },
      runtime: { autoStart: false },
    },
    connects: [] as Array<{
      readonly mode: string
      readonly endpoint?: unknown
      readonly autoStart: boolean
    }>,
    transportListeners: [] as Array<(signal?: AbortSignal) => Promise<unknown>>,
    afterWrite: undefined as ((key: string) => Promise<void>) | undefined,
    lastInputOptions: undefined as NativeInputOptions | undefined,
    showInputBox: (_options: NativeInputOptions): Promise<string | undefined> => Promise.resolve(undefined),
  }
  return state
})
vi.mock('../editor/editor-integration-settings.js', () => ({
  readEditorPreferences: () => ({ enabled: true, autoSetup: true, allowEdits: true }),
}))

import { createConnectionLifecycle } from './connection-assembly.js'

function lifecycle(
  connect: (
    request: {
      readonly mode: string
      readonly endpoint?: unknown
      readonly autoStart: boolean
    },
    signal?: AbortSignal,
  ) => Promise<unknown> = vi.fn().mockResolvedValue({
    backend: { connection: { endpoint: { port: 3080 } } },
    state: { kind: 'connected' },
  }),
  extensionMode = vscode.ExtensionMode.Production,
  withResources = false,
  externalConnection?: unknown,
): ReturnType<typeof createConnectionLifecycle> {
  const result = createConnectionLifecycle({
    context: {
      extensionMode,
      ...(withResources ? { extensionUri: { fsPath: '/fixture' } } : {}),
      workspaceState: { update: () => Promise.resolve(undefined) },
    },
    configuration: { read: () => harness.configuration },
    coordinator: {
      connect: (
        request: {
          readonly mode: string
          readonly endpoint?: unknown
          readonly autoStart: boolean
        },
        signal?: AbortSignal,
      ) => {
        harness.connects.push(request)
        return connect(request, signal)
      },
      disconnect: () => Promise.resolve(),
    },
    currentWorkspaceFolders: () => [],
    endpointLaunchUrls: new Map(),
    externalConnection,
    loginWithToken: () => Promise.resolve(),
    hasCookie: () => false,
    attach: () => Promise.resolve(),
    publishState: () => undefined,
    disposeAccountLifecycleHost: () => Promise.resolve(),
    detachSessionAdapters: () => undefined,
  } as never)
  harness.transportListeners.push(result.reconnectOnTransportChange)
  return result
}

describe('connection.configure reconnect', () => {
  afterEach(() => vi.unstubAllEnvs())
  beforeEach(() => {
    harness.connects.length = 0
    harness.transportListeners.length = 0
    harness.configuration.connection.mode = 'auto'
    harness.configuration.connection.serverUrl = ''
    harness.afterWrite = undefined
    harness.configuration.runtime.autoStart = false
    harness.lastInputOptions = undefined
    harness.showInputBox = () => Promise.resolve(undefined)
  })

  it('uses a fresh owned runtime for F5 without changing or attaching to the configured external server', async () => {
    vi.stubEnv('DSH_VSCODE_DEV_MANAGED_RUNTIME', '1')
    harness.configuration.connection.mode = 'custom'
    harness.configuration.connection.serverUrl = 'http://127.0.0.1:3080'
    const development = lifecycle(undefined, vscode.ExtensionMode.Development)
    await development.connect()
    expect(harness.connects.at(-1)).toMatchObject({ mode: 'new-isolated', autoStart: true })
    expect(harness.connects.at(-1)?.endpoint).toBeUndefined()
    expect(harness.configuration.connection).toEqual({ mode: 'custom', serverUrl: 'http://127.0.0.1:3080' })
    const production = lifecycle()
    await production.connect()
    expect(harness.connects.at(-1)).toMatchObject({ mode: 'custom', endpoint: { port: 3080 } })
  })

  it('reconnects once, on the fully committed configuration', async () => {
    // configureConnection writes its settings in several awaited steps, and
    // VS Code delivers a configuration-change event for every committed
    // write. Each of those events used to start (or adopt) a reconnect that
    // read the partially updated configuration: switching to a custom
    // endpoint could reconnect under the old auto mode, and the coalescer
    // then swallowed the explicit reconnect, leaving the connection on the
    // pre-update settings with nothing to correct it.
    harness.connects.length = 0
    harness.transportListeners.length = 0
    harness.configuration.connection.mode = 'auto'
    harness.configuration.connection.serverUrl = ''
    const lifecycle = createConnectionLifecycle({
      context: { workspaceState: { update: () => Promise.resolve(undefined) } },
      configuration: { read: () => harness.configuration },
      coordinator: {
        connect: (request: {
          readonly mode: string
          readonly endpoint?: unknown
          readonly autoStart: boolean
        }) => {
          harness.connects.push(request)
          return Promise.resolve({
            backend: { connection: { endpoint: { port: 3080 } } },
            state: { kind: 'connected' },
          })
        },
        disconnect: () => Promise.resolve(),
      },
      currentWorkspaceFolders: () => [],
      endpointLaunchUrls: new Map<string, string>(),
      loginWithToken: () => Promise.resolve(),
      hasCookie: () => false,
      attach: () => Promise.resolve(undefined),
      publishState: () => undefined,
      disposeAccountLifecycleHost: () => Promise.resolve(undefined),
      detachSessionAdapters: () => undefined,
    } as never)
    harness.transportListeners.push((signal) => lifecycle.reconnectOnTransportChange(signal))

    await lifecycle.configureConnection('custom', 'http://127.0.0.1:3080')

    expect(harness.connects).toEqual([
      {
        mode: 'custom',
        endpoint: { host: '127.0.0.1', port: 3080, baseUrl: 'http://127.0.0.1:3080' },
        autoStart: false,
        credentialRevision: 0,
      },
    ])
  })

  it('releases the settings queue and listener suppression after a failed write', async () => {
    harness.afterWrite = () => {
      harness.afterWrite = undefined
      return Promise.reject(new Error('Settings write failed'))
    }
    const subject = lifecycle()
    await expect(subject.configureConnection('custom', 'http://127.0.0.1:3080')).rejects.toThrow(
      'Settings write failed',
    )
    await subject.configureConnection('auto', undefined)
    await subject.reconnectOnTransportChange()
    expect(harness.connects.map((request) => request.mode)).toEqual(['auto', 'auto'])
  })

  it('does not write settings for an already-cancelled submission', async () => {
    const signal = AbortSignal.abort(new Error('Cancelled'))
    const subject = lifecycle()
    await expect(subject.configureConnection('custom', 'http://127.0.0.1:3080', signal)).rejects.toThrow(
      'Cancelled',
    )
    expect(harness.configuration.connection).toEqual({ mode: 'auto', serverUrl: '' })
    expect(harness.connects).toEqual([])
  })

  it('cancels an in-flight reconnect as soon as a new mode is submitted', async () => {
    let attempts = 0
    const subject = lifecycle((_request, signal) => {
      attempts += 1
      if (attempts > 1)
        return Promise.resolve({
          backend: { connection: { endpoint: { port: 3080 } } },
          state: { kind: 'connected' },
        })
      return new Promise((_resolve, reject) => {
        signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Connection settings changed.', 'AbortError')),
          { once: true },
        )
      })
    })
    const first = subject.configureConnection('custom', 'http://127.0.0.1:3080')
    await vi.waitFor(() => expect(harness.connects).toHaveLength(1))
    const second = subject.configureConnection('auto', undefined)
    await expect(first).rejects.toThrow()
    await second
    expect(harness.connects.map((request) => request.mode)).toEqual(['custom', 'auto'])
  })

  it('reuses the configured origin when custom mode is applied without a new address', async () => {
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    const subject = lifecycle()
    await subject.configureConnection('custom', undefined)
    expect(harness.configuration.connection).toEqual({
      mode: 'custom',
      serverUrl: 'https://old.example:443',
    })
    expect(harness.connects.at(-1)).toMatchObject({
      mode: 'custom',
      endpoint: { host: 'old.example', port: 443, baseUrl: 'https://old.example:443' },
    })
  })

  it('still requires an address in custom mode when none is configured', async () => {
    const subject = lifecycle()
    await expect(subject.configureConnection('custom', undefined)).rejects.toThrow(
      'Enter an HTTP(S) endpoint',
    )
    expect(harness.configuration.connection).toEqual({ mode: 'auto', serverUrl: '' })
    expect(harness.connects).toEqual([])
  })

  it('opens a native input pre-filled with the configured origin and commits a changed value', async () => {
    harness.configuration.connection.mode = 'custom'
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    harness.showInputBox = (options) => {
      expect(options.value).toBe('https://old.example:443')
      expect(options.validateInput?.('https://new.example:443')).toBeUndefined()
      expect(options.validateInput?.('')).toContain('Enter an HTTP(S) origin')
      expect(options.validateInput?.('https://new.example:443/path')).toContain('without a path')
      expect(options.validateInput?.('https://user:pass@new.example:443')).toContain('without a path')
      expect(options.validateInput?.('https://new.example:443?query=1')).toContain('without a path')
      return Promise.resolve('https://new.example:443')
    }
    const subject = lifecycle()
    const beforeCommit = vi.fn()
    await expect(subject.editEndpoint(undefined, beforeCommit)).resolves.toEqual({ changed: true })
    expect(beforeCommit).toHaveBeenCalledTimes(1)
    expect(harness.configuration.connection).toEqual({
      mode: 'custom',
      serverUrl: 'https://new.example:443',
    })
    expect(harness.connects.at(-1)).toMatchObject({
      mode: 'custom',
      endpoint: { host: 'new.example', port: 443, baseUrl: 'https://new.example:443' },
    })
  })

  it('leaves the configured origin unchanged when the native input is cancelled', async () => {
    harness.configuration.connection.mode = 'custom'
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    const subject = lifecycle()
    const beforeCommit = vi.fn()
    await expect(subject.editEndpoint(undefined, beforeCommit)).resolves.toEqual({ changed: false })
    expect(beforeCommit).not.toHaveBeenCalled()
    expect(harness.configuration.connection.serverUrl).toBe('https://old.example:443')
    expect(harness.connects).toEqual([])
  })

  it('does not reconnect when the submitted address normalizes to the configured origin', async () => {
    harness.configuration.connection.mode = 'custom'
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    harness.showInputBox = () => Promise.resolve('https://old.example:443/')
    const subject = lifecycle()
    const beforeCommit = vi.fn()
    await expect(subject.editEndpoint(undefined, beforeCommit)).resolves.toEqual({ changed: false })
    expect(beforeCommit).not.toHaveBeenCalled()
    expect(harness.connects).toEqual([])
  })

  it('authorizes a changed custom origin before writing it', async () => {
    harness.configuration.connection.mode = 'custom'
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    harness.showInputBox = () => Promise.resolve('https://new.example:443')
    const authorize = vi.fn().mockResolvedValue(undefined)
    const subject = lifecycle(undefined, vscode.ExtensionMode.Production, false, {
      authorize,
      revision: 0,
      release: () => Promise.resolve(),
    })
    await expect(subject.editEndpoint()).resolves.toEqual({ changed: true })
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://new.example:443' }),
      undefined,
    )
  })

  it('treats a declined origin authorization as an unchanged address', async () => {
    harness.configuration.connection.mode = 'custom'
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    harness.showInputBox = () => Promise.resolve('https://new.example:443')
    const authorize = vi
      .fn()
      .mockRejectedValue(
        new AppError({ code: 'REQUEST_CANCELLED', message: 'Authorization cancelled.', retryable: true }),
      )
    const subject = lifecycle(undefined, vscode.ExtensionMode.Production, false, {
      authorize,
      revision: 0,
      release: () => Promise.resolve(),
    })
    const beforeCommit = vi.fn()
    await expect(subject.editEndpoint(undefined, beforeCommit)).resolves.toEqual({ changed: false })
    expect(beforeCommit).not.toHaveBeenCalled()
    expect(harness.configuration.connection.serverUrl).toBe('https://old.example:443')
  })

  it('authorizes a changed remote origin in auto mode', async () => {
    harness.configuration.connection.mode = 'auto'
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    harness.showInputBox = () => Promise.resolve('https://new.example:443')
    const authorize = vi.fn().mockResolvedValue(undefined)
    const subject = lifecycle(undefined, vscode.ExtensionMode.Production, false, {
      authorize,
      revision: 0,
      release: () => Promise.resolve(),
    })
    await expect(subject.editEndpoint()).resolves.toEqual({ changed: true })
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://new.example:443' }),
      undefined,
    )
    expect(harness.configuration.connection.mode).toBe('auto')
  })

  it('does not require an external grant for a loopback origin in auto mode', async () => {
    harness.configuration.connection.mode = 'auto'
    harness.configuration.connection.serverUrl = 'http://127.0.0.1:3080'
    harness.showInputBox = () => Promise.resolve('http://localhost:3081')
    const authorize = vi.fn()
    const subject = lifecycle(undefined, vscode.ExtensionMode.Production, false, {
      authorize,
      revision: 0,
      release: () => Promise.resolve(),
    })
    await expect(subject.editEndpoint()).resolves.toEqual({ changed: true })
    expect(authorize).not.toHaveBeenCalled()
  })

  it('surfaces a cancellation after the new address was written', async () => {
    harness.configuration.connection.mode = 'custom'
    harness.configuration.connection.serverUrl = 'https://old.example:443'
    harness.showInputBox = () => Promise.resolve('https://new.example:443')
    const subject = lifecycle(() =>
      Promise.reject(
        new AppError({ code: 'REQUEST_CANCELLED', message: 'Reconnect cancelled.', retryable: true }),
      ),
    )
    await expect(subject.editEndpoint()).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(harness.configuration.connection.serverUrl).toBe('https://new.example:443')
  })
})
