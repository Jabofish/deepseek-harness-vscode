import { describe, expect, it } from 'vitest'
import { CONNECTION_PHASES, type ExtensionSettings } from '@dsh-vscode/domain'
import {
  publicBootConnection,
  publicExtensionSettings,
  publicState,
  publicValue,
} from './public-projection.js'

function extensionSettings(serverUrl?: string): ExtensionSettings {
  return {
    connection: {
      mode: 'custom',
      ...(serverUrl === undefined ? {} : { serverUrl }),
      managedPort: 0,
      attachPorts: [3080],
      discoveryTimeoutMs: 1500,
      requestTimeoutMs: 30_000,
    },
    runtime: { executablePath: undefined, autoStart: true, installPackage: '@deepseek-ai/dsh' },
    security: { defaultPermissionPreset: 'workspace-write', redactDiagnostics: true },
    defaultAgent: {
      preset: 'standard',
      toolMode: 'native',
      permissionPreset: 'workspace-write',
      planMode: false,
      model: { providerId: '', modelId: '' },
    },
  }
}

describe('public connection progress', () => {
  it.each(CONNECTION_PHASES)('projects only the safe phase for %s', (phase) => {
    expect(
      publicState({
        kind: 'connecting',
        phase,
        candidate: {
          endpoint: { host: '127.0.0.1', port: 3939, baseUrl: 'http://127.0.0.1:3939' },
          source: 'process-scan',
          confidence: 100,
          pid: 1234,
          commandLine: 'private-runtime --token=fixture-private',
        },
      }),
    ).toEqual({ kind: 'connecting', phase })
    expect(publicState({ kind: 'discovering', attempt: 3, phase })).toEqual({ kind: 'discovering', phase })
  })

  it('keeps local runtime details private', () => {
    expect(
      publicState({
        kind: 'starting',
        runtime: {
          executable: '/private/runtime',
          version: '0.2.1-rc.2',
          supported: true,
          source: 'configured',
        },
      }),
    ).toEqual({ kind: 'starting' })
  })
})

describe('public extension settings', () => {
  it('projects only the user-configured external origin for the connection setting', () => {
    const projected = publicExtensionSettings(extensionSettings('https://DSH.example/'), '0.4.12')
    expect(projected.connection).toEqual({
      mode: 'custom',
      configuredEndpoint: 'https://dsh.example:443',
    })
    expect(projected).not.toHaveProperty('connection.serverUrl')
  })

  it('omits the origin when no external address is configured', () => {
    expect(publicExtensionSettings(extensionSettings(), '0.4.12').connection).toEqual({
      mode: 'custom',
    })
  })

  it.each([
    'https://user:password@dsh.example',
    'https://dsh.example/private',
    'https://dsh.example/?token=private',
    'https://dsh.example/#private',
    'file:///private',
  ])('omits an address outside the settings DTO boundary', (address) => {
    expect(publicExtensionSettings(extensionSettings(address), '0.4.12').connection).toEqual({
      mode: 'custom',
    })
  })

  it('redacts endpoint fields inside any generic connection payload', () => {
    expect(
      publicValue({
        configuredEndpoint: 'https://private.example:443',
        result: {
          connection: {
            mode: 'custom',
            endpoint: 'https://private.example:443',
            serverUrl: 'https://private.example:443',
            baseUrl: 'https://private.example:443',
            configuredEndpoint: 'https://private.example:443',
          },
        },
      }),
    ).toEqual({ result: { connection: { mode: 'custom' } } })
  })
})

describe('public first-paint connection summary', () => {
  it('keeps only the safe connection facts for each state', () => {
    expect(publicBootConnection({ kind: 'idle' })).toEqual({ kind: 'idle' })
    expect(publicBootConnection({ kind: 'discovering', attempt: 2, phase: 'discovery' })).toEqual({
      kind: 'discovering',
      phase: 'discovery',
    })
    expect(
      publicBootConnection({
        kind: 'connecting',
        phase: 'authorization',
        candidate: {
          endpoint: { host: '127.0.0.1', port: 3939, baseUrl: 'http://127.0.0.1:3939' },
          source: 'process-scan',
          confidence: 100,
          pid: 1234,
          commandLine: 'private-runtime --token=fixture-private',
        },
      }),
    ).toEqual({ kind: 'connecting', phase: 'authorization' })
    expect(
      publicBootConnection({
        kind: 'connected',
        backend: {
          endpoint: { host: '127.0.0.1', port: 3939, baseUrl: 'http://127.0.0.1:3939' },
          ownership: 'managed',
          pid: 1234,
          capabilities: {
            protocolVersion: '1',
            dshVersion: '0.3.0',
            sessionRestore: true,
            blankSessionReuse: true,
            jobController: true,
            features: new Set(),
          },
        },
      }),
    ).toEqual({ kind: 'connected' })
    expect(
      publicBootConnection({
        kind: 'failed',
        message: 'access token=private-token rejected',
        retryable: true,
      }),
    ).toEqual({
      kind: 'failed',
      message: 'access token=[redacted] rejected',
      retryable: true,
    })
    expect(
      publicBootConnection({
        kind: 'port-conflict',
        port: 4096,
        message: 'private detail',
        retryable: false,
      }),
    ).toEqual({
      kind: 'port-conflict',
      port: 4096,
      message: 'The configured DSH port is unavailable.',
      retryable: false,
    })
    expect(
      publicBootConnection({ kind: 'runtime-missing', searchedLocations: ['/private/secret/dsh'] }),
    ).toEqual({
      kind: 'runtime-missing',
      searchedLocations: ['secret/dsh'],
    })
  })
})
