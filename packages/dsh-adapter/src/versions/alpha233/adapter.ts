import type { BackendEndpoint } from '@dsh-vscode/domain'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import type { AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import { Alpha232VersionAdapter } from '../alpha232/adapter.js'
import { alpha233SessionProfile } from './session-wire.js'

/** dsh-v0.2.3-alpha.3 / 841f76d3c51966375ebed9b25512ebce4ac02079. */
export class Alpha233VersionAdapter extends Alpha232VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.2.3-alpha.3',
    supportedVersion: '0.2.3-alpha.3',
    protocolVersion: 'alpha233',
    compatibilityPriority: 450,
    fallback: false,
  }

  protected override createTransportOptions(endpoint: BackendEndpoint): AlphaLoopbackApiClientOptions {
    return { ...super.createTransportOptions(endpoint), sessionWireProfile: alpha233SessionProfile }
  }
}
