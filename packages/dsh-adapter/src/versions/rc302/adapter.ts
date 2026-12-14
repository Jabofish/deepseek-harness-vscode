import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { Rc301VersionAdapter } from '../rc301/adapter.js'

/**
 * dsh-v0.3.0-rc.2 / 3c8592f5417a5cb74e52832ac656260f3a3b58ee.
 * Consumed Gateway, Session V4, Remote, preset, blocking-approval,
 * plugin-management and CLI launch contracts match 0.3.0-rc.1.
 * Upstream promotes Computer Use and frame-forwarding out of experimental,
 * migrates the CUA bundle into web-app, updates official bundle lists, and
 * accepts legacy agent-loop `agents` profile keys with a startup warning.
 */
export class Rc302VersionAdapter extends Rc301VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.3.0-rc.2',
    supportedVersion: '0.3.0-rc.2',
    protocolVersion: 'rc302',
    compatibilityPriority: 490,
    fallback: false,
  }
}
