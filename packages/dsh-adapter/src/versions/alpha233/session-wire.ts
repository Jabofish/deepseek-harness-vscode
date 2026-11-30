import { assertReleasedV4Header } from '@dsh-vscode/dsh-session-codec-alpha222'
import { recordOrUndefined } from '../../repositories/shared/guards.js'
import type { AlphaV4SessionProfile } from '../alpha171/session-wire.js'
import { alpha231SessionProfile } from '../alpha231/session-wire.js'
import { restoreRc222Artifact } from '../rc222/session-artifact.js'

export const alpha233SessionProfile: AlphaV4SessionProfile = {
  ...alpha231SessionProfile,
  // Side conversations are excluded from the upstream sidebar and search.
  includeSessionSummary: (summary) => summary.origin !== 'side',
  validateHeader: (header) => assertReleasedV4Header(withoutSideOrigin(header)),
  restoreArtifact(artifact, known) {
    const source = recordOrUndefined(artifact)
    restoreRc222Artifact(
      source === undefined ? artifact : { ...source, header: withoutSideOrigin(source.header) },
      known,
    )
  },
}

/** The new V4 header wraps the shared codec in the same way for the side origin. */
function withoutSideOrigin(value: unknown): unknown {
  const header = recordOrUndefined(value)
  if (header?.origin !== 'side') return value
  const { origin, ...shared } = header
  void origin
  return shared
}
