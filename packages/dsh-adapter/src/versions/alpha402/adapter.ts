import type { BackendEndpoint } from '@dsh-vscode/domain'
import type { AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha401VersionAdapter } from '../alpha401/adapter.js'

/** dsh-v0.4.0-alpha.2 / 22f5e5ba5fe4990824a6d5101e75d752763d9ac0. */
export class Alpha402VersionAdapter extends Alpha401VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-alpha.2',
    supportedVersion: '0.4.0-alpha.2',
    protocolVersion: 'alpha402',
    compatibilityPriority: 540,
    fallback: false,
  }

  protected override createTransportOptions(endpoint: BackendEndpoint): AlphaLoopbackApiClientOptions {
    return { ...super.createTransportOptions(endpoint), sessionSearchStream: true }
  }
}
