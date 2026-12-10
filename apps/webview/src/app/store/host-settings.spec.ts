import { describe, expect, it } from 'vitest'
import { parseExtensionSettings } from './host-settings.js'

function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    extensionVersion: '0.1.3',
    connection: { mode: 'custom', configuredEndpoint: 'https://dsh.example:443' },
    runtime: { customExecutableConfigured: false, autoStart: true },
    security: { defaultPermissionPreset: 'workspace-write' },
    defaultAgent: {
      preset: 'standard',
      toolMode: 'native',
      permissionPreset: 'workspace-write',
      planMode: false,
      model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
    },
    ...overrides,
  }
}

describe('extension settings summary parsing', () => {
  it('keeps the configured external origin shown by the connection setting', () => {
    expect(parseExtensionSettings(summary())?.connection).toEqual({
      mode: 'custom',
      configuredEndpoint: 'https://dsh.example:443',
    })
  })

  it('accepts an exact saved protocol version but rejects a range', () => {
    const value = (runtimeVersion: string): Record<string, unknown> =>
      summary({ connection: { mode: 'custom', runtimeVersion } })
    expect(parseExtensionSettings(value('0.2.3-alpha.4'))?.connection.runtimeVersion).toBe('0.2.3-alpha.4')
    expect(parseExtensionSettings(value('^0.2.3'))).toBeUndefined()
  })

  it('accepts a summary without a configured origin', () => {
    expect(parseExtensionSettings(summary({ connection: { mode: 'auto' } }))?.connection).toEqual({
      mode: 'auto',
    })
  })

  it.each([
    'https://dsh.example:443/path',
    'https://dsh.example:443?query=1',
    'https://dsh.example:443#fragment',
    'https://user:pass@dsh.example:443',
    'ftp://dsh.example:443',
    'not-a-url',
    ' https://dsh.example:443',
    'x'.repeat(513),
  ])('rejects a non-origin configured endpoint: %s', (configuredEndpoint) => {
    expect(
      parseExtensionSettings(summary({ connection: { mode: 'custom', configuredEndpoint } })),
    ).toBeUndefined()
  })

  it('rejects a non-string configured endpoint', () => {
    expect(
      parseExtensionSettings(summary({ connection: { mode: 'custom', configuredEndpoint: 42 } })),
    ).toBeUndefined()
  })
})
