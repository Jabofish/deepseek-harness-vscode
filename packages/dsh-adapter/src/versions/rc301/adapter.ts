import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Alpha301VersionAdapter } from '../alpha301/adapter.js'

/**
 * dsh-v0.3.0-rc.1 / bb6cdc38265d7e445b9ae6e18ff025cc918a9b87.
 * Consumed Gateway, Session V4, Remote, preset, blocking-approval,
 * plugin-management and CLI launch contracts match 0.3.0-alpha.1.
 * Upstream removes the experimental `@deepseek-ai/dsh-client-ui-rewind` package,
 * updates experimental CUA / app-cast preferences and official bundle ordering,
 * and bumps vendor dependencies.
 */
export class Rc301VersionAdapter extends Alpha301VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.3.0-rc.1',
    supportedVersion: '0.3.0-rc.1',
    protocolVersion: 'rc301',
    compatibilityPriority: 480,
    fallback: false,
  }
}
