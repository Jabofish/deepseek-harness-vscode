import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha402VersionAdapter } from '../alpha402/adapter.js'

/** dsh-v0.4.0-rc.1 / a27af8b2726eccfcbdbffc1c79b5100248bb81bc. */
export class Rc401VersionAdapter extends Alpha402VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-rc.1',
    supportedVersion: '0.4.0-rc.1',
    protocolVersion: 'rc401',
    compatibilityPriority: 560,
    fallback: false,
  }
}
