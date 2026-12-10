import type { BackendEndpoint } from '@dsh-vscode/domain'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import type { AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import { Alpha233VersionAdapter } from '../alpha233/adapter.js'

/** dsh-v0.2.3-alpha.4 / da0d9842537f4ce472691d53ad9467eaa5a0b0a8. */
export class Alpha234VersionAdapter extends Alpha233VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.2.3-alpha.4',
    supportedVersion: '0.2.3-alpha.4',
    protocolVersion: 'alpha234',
    compatibilityPriority: 460,
    fallback: false,
  }

  protected override createTransportOptions(endpoint: BackendEndpoint): AlphaLoopbackApiClientOptions {
    const inherited = super.createTransportOptions(endpoint)
    return {
      ...inherited,
      normalizeErrorCode(code, details) {
        switch (code) {
          case 'models/provider-credentials-unavailable':
            return 'host-provider-services-unavailable'
          case 'models/provider-models-unavailable':
            return 'account-provider-models-unavailable'
          default:
            return inherited.normalizeErrorCode?.(code, details) ?? code
        }
      },
      hostRemotes: {
        modelCatalog: 'models/catalog',
        initializeDefaultModel: 'models/initializeDefaultModel',
        openDesktopPath: 'desktopFiles/open',
      },
    }
  }
}
