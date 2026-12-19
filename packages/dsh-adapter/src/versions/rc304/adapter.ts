import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Rc302VersionAdapter } from '../rc302/adapter.js'

/** dsh-v0.3.0-rc.4 / 22a53e17f6b4c38096bfa655da76c46f2f9887b3. Gateway, Session V4 and Remote match rc302. */
export class Rc304VersionAdapter extends Rc302VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.3.0-rc.4',
    supportedVersion: '0.3.0-rc.4',
    protocolVersion: 'rc304',
    compatibilityPriority: 510,
    fallback: false,
  }
}
