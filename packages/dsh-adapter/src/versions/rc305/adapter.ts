import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Rc302VersionAdapter } from '../rc302/adapter.js'

/** dsh-v0.3.0-rc.5 / 42235f1263a2e7bd2e07617d27f498dcbb77a261. Gateway, Session V4 and Remote match rc302. */
export class Rc305VersionAdapter extends Rc302VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.3.0-rc.5',
    supportedVersion: '0.3.0-rc.5',
    protocolVersion: 'rc305',
    compatibilityPriority: 520,
    fallback: false,
  }
}
