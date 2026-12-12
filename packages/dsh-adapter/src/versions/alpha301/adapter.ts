import type { BackendEndpoint, BackendEvent, PresetRepository } from '@dsh-vscode/domain'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import type { AlphaLoopbackApiClient, AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import { Alpha234VersionAdapter } from '../alpha234/adapter.js'
import { Rc172PresetRepository } from '../rc172/preset-repository.js'
import { normalizeAlpha301GlobalEvent } from './interaction-events.js'
import { alpha301SessionProfile } from './session-wire.js'

// Mirrors dsh-v0.3.0-alpha.1's agent-preset-registry/display.ts shipped preset ids.
const ALPHA301_BUILT_IN_PRESET_IDS = new Set(['standard', 'chat', 'ptc', 'minimal', 'cordis'])

/** dsh-v0.3.0-alpha.1 / 741a7ae1a55f760398cf93ae3fd9dbd97cb07e90. */
export class Alpha301VersionAdapter extends Alpha234VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.3.0-alpha.1',
    supportedVersion: '0.3.0-alpha.1',
    protocolVersion: 'alpha301',
    compatibilityPriority: 470,
    fallback: false,
  }

  protected override createGlobalEventNormalizer(): (frame: unknown) => BackendEvent | undefined {
    return normalizeAlpha301GlobalEvent
  }

  protected override createPresetRepository(transport: AlphaLoopbackApiClient): PresetRepository {
    return new Rc172PresetRepository(transport, ALPHA301_BUILT_IN_PRESET_IDS)
  }

  protected override createTransportOptions(endpoint: BackendEndpoint): AlphaLoopbackApiClientOptions {
    return {
      ...super.createTransportOptions(endpoint),
      sessionWireProfile: alpha301SessionProfile,
    }
  }
}
