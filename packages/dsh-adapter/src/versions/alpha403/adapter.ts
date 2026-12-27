import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha402VersionAdapter } from '../alpha402/adapter.js'

/** dsh-v0.4.0-alpha.3 / aea4633933c8dbe57e6f1dec92d368e28f117ce4. */
export class Alpha403VersionAdapter extends Alpha402VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-alpha.3',
    supportedVersion: '0.4.0-alpha.3',
    protocolVersion: 'alpha403',
    compatibilityPriority: 550,
    fallback: false,
  }
}
