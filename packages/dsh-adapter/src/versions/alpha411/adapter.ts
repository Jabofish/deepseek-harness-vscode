import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha402VersionAdapter } from '../alpha402/adapter.js'
import type { AlphaLoopbackApiClient } from '../alpha/transport.js'
import { Rc222AccountLifecycleRepository } from '../rc222/account-repository.js'

/** dsh-v0.4.1-alpha.1 / c66d0951286d8351e85186dc50d660ae2703ba4c. */
export class Alpha411VersionAdapter extends Alpha402VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.1-alpha.1',
    supportedVersion: '0.4.1-alpha.1',
    protocolVersion: 'alpha411',
    compatibilityPriority: 580,
    fallback: false,
  }

  protected override createAccountLifecycleRepository(
    transport: AlphaLoopbackApiClient,
  ): Rc222AccountLifecycleRepository {
    return new Rc222AccountLifecycleRepository(transport, 'accountNotifications')
  }
}
