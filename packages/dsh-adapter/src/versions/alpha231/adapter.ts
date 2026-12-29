import type {
  BackendEndpoint,
  BackendEvent,
  SessionProjectionSnapshot,
  SessionProjectionValues,
} from '@dsh-vscode/domain'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import type { DshTransport } from '../../contracts.js'
import type { SubagentRepositoryOptions } from '../../repositories/subagent-repository.js'
import type { AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import { Rc222SubagentRepository } from '../rc222/subagent-repository.js'
import { mapRc222PublicProjection } from '../rc222/projections.js'
import { Rc225VersionAdapter } from '../rc225/adapter.js'
import { alpha231SessionProfile } from './session-wire.js'

const privateKeys = ['actionCards']
// Both are excluded from summaries, but control and follow still carry input and review bodies.
const alpha411PrivateKeys = [...privateKeys, 'admitting', 'autoReview']

/** dsh-v0.2.3-alpha.1 / d98f5d68519215da48f3002da2cb9c9d2068d81d. */
export class Alpha231VersionAdapter extends Rc225VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.2.3-alpha.1',
    supportedVersion: '0.2.3-alpha.1',
    protocolVersion: 'alpha231',
    compatibilityPriority: 430,
    fallback: false,
  }

  protected override createTransportOptions(endpoint: BackendEndpoint): AlphaLoopbackApiClientOptions {
    return { ...super.createTransportOptions(endpoint), sessionWireProfile: alpha231SessionProfile }
  }

  protected override mapProjectionValues(values: Readonly<Record<string, unknown>>): SessionProjectionValues {
    return this.publicProjectionValues(super.mapProjectionValues(values))
  }

  protected override createSubagentRepository(
    transport: DshTransport,
    options: SubagentRepositoryOptions,
  ): Rc222SubagentRepository {
    return new Rc222SubagentRepository(transport, options, (projection) =>
      this.sanitizeProjection(mapRc222PublicProjection(projection)),
    )
  }

  protected override mapBackendEvent(event: BackendEvent): BackendEvent {
    const mapped = super.mapBackendEvent(event)
    if (mapped.type === 'session.projection' && this.privateProjectionKeys.includes(mapped.key))
      return { type: 'session.system', sessionId: mapped.sessionId }
    if (mapped.type === 'session.subscribed' && mapped.projection !== undefined)
      return {
        ...mapped,
        projection: this.sanitizeProjection(mapped.projection),
      }
    if (mapped.type === 'session.projection.baseline')
      return {
        ...mapped,
        projections: Object.fromEntries(
          Object.entries(mapped.projections).map(([id, projection]) => [
            id,
            this.sanitizeProjection(projection),
          ]),
        ),
      }
    return mapped
  }

  private get privateProjectionKeys(): readonly string[] {
    return this.protocolVersion === 'alpha411' ? alpha411PrivateKeys : privateKeys
  }

  private sanitizeProjection(projection: SessionProjectionSnapshot): SessionProjectionSnapshot {
    const values = this.publicProjectionValues(projection.values)
    return values === projection.values ? projection : { ...projection, values }
  }

  private publicProjectionValues(values: SessionProjectionValues): SessionProjectionValues {
    const keys = this.privateProjectionKeys
    if (!keys.some((key) => Object.hasOwn(values, key))) return values
    const publicValues = { ...values }
    for (const key of keys) delete publicValues[key]
    return publicValues
  }
}
