import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha402VersionAdapter } from '../alpha402/adapter.js'

/** dsh-v0.4.0-rc.2 / 29eacede0b60be1d4943f53ab40854d55a207ffd. */
export class Rc402VersionAdapter extends Alpha402VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-rc.2',
    supportedVersion: '0.4.0-rc.2',
    protocolVersion: 'rc402',
    compatibilityPriority: 570,
    fallback: false,
  }
}
