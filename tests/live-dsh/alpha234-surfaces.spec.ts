import { describe, expect, it } from 'vitest'

import { canConnect, LIVE_TIMEOUT_MS, startManagedRuntime } from './harness.js'
import { dsh040Protocols } from '../dsh-040-versions.js'

const version = process.env.DSH_LIVE_RUNTIME_VERSION ?? ''
const protocols: Readonly<Record<string, string>> = {
  '0.2.3-alpha.4': 'alpha234',
  '0.3.0-alpha.1': 'alpha301',
  '0.3.0-rc.1': 'rc301',
  '0.3.0-rc.2': 'rc302',
  '0.3.0-rc.3': 'rc303',
  '0.3.0-rc.4': 'rc304',
  '0.3.0-rc.5': 'rc305',
  ...dsh040Protocols,
}
const enabled = process.env.DSH_LIVE_SMOKE === '1' && protocols[version] !== undefined

describe.skipIf(!enabled)('native Alpha.4 model Remotes', () => {
  it(
    'reads the deployment catalog and the selection of a new Session without a model request',
    async () => {
      const runtime = await startManagedRuntime()
      try {
        const { backend } = runtime
        expect(backend.connection.capabilities.protocolVersion).toBe(protocols[version])
        const workspace = await backend.workspaces.create({
          name: 'Alpha.4 catalog fixture',
          path: runtime.snapshot.workspace,
        })
        const session = await backend.sessions.create({
          workspaceId: workspace.id,
          configuration: {
            preset: '',
            toolMode: 'native',
            permissionPreset: '',
            planMode: false,
            model: { providerId: '', modelId: '' },
          },
        })
        expect(Array.isArray(await backend.models.listModels())).toBe(true)
        const catalog = await backend.models.listSessionModels(session.id)
        expect(catalog.current.providerId).not.toBe('')
        expect(catalog.current.modelId).not.toBe('')
        expect(typeof catalog.routable).toBe('boolean')
        expect(Array.isArray(catalog.models)).toBe(true)
        expect(Array.isArray(catalog.failures)).toBe(true)
      } finally {
        await runtime.stop()
        expect(await canConnect(runtime.snapshot.port)).toBe(false)
      }
    },
    LIVE_TIMEOUT_MS,
  )
})
