import type { BackendEndpoint, ScheduleRepository } from '@dsh-vscode/domain'
import type { VersionAdapterIdentity } from '../../adapter-base.js'
import { recordOrUndefined } from '../../repositories/shared/guards.js'
import { Alpha223ScheduleRepository } from '../alpha223/schedule-repository.js'
import type { AlphaLoopbackApiClient, AlphaLoopbackApiClientOptions } from '../alpha/transport.js'
import type { AlphaV4SessionProfile } from '../alpha171/session-wire.js'
import { projectWorkspaceFrame } from './workspace-wire.js'
import { alpha301SessionProfile } from '../alpha301/session-wire.js'
import { Rc302VersionAdapter } from '../rc302/adapter.js'

export const alpha401SessionProfile: AlphaV4SessionProfile = {
  ...alpha301SessionProfile,
  normalizeEvent(event) {
    // This registry reference grants no access and has no transcript content.
    if (event.type === 'environment/change')
      return { type: 'system/message', seq: event.seq, time: event.time, data: {} }
    return alpha301SessionProfile.normalizeEvent?.(event) ?? event
  },
  eventValidators: {
    ...alpha301SessionProfile.eventValidators,
    'environment/change': (value: unknown) => {
      const data = recordOrUndefined(value)
      return typeof data?.id === 'string' && data.id.trim() !== '' && Object.keys(data).length === 1
    },
  },
}

/** dsh-v0.4.0-alpha.1 / e018ed8b99eca2bef24dcd5299146e4e9ab002c4. */
export class Alpha401VersionAdapter extends Rc302VersionAdapter {
  protected override readonly identity: VersionAdapterIdentity = {
    id: 'dsh-0.4.0-alpha.1',
    supportedVersion: '0.4.0-alpha.1',
    protocolVersion: 'alpha401',
    compatibilityPriority: 530,
    fallback: false,
  }

  protected override createScheduleRepository(transport: AlphaLoopbackApiClient): ScheduleRepository {
    return new Alpha223ScheduleRepository(transport, true)
  }

  protected override createTransportOptions(endpoint: BackendEndpoint): AlphaLoopbackApiClientOptions {
    return {
      ...super.createTransportOptions(endpoint),
      sessionWireProfile: alpha401SessionProfile,
      sessionPassiveReads: true,
      projectWorkspaceFrame,
      sessionHistoryRemote: 'session/events',
    }
  }
}
