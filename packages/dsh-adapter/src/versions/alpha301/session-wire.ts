import path from 'node:path'
import { assertReleasedV4Header } from '@dsh-vscode/dsh-session-codec-alpha222'
import { recordOrUndefined } from '../../repositories/shared/guards.js'
import type { AlphaV4SessionProfile } from '../alpha171/session-wire.js'
import { alpha233SessionProfile } from '../alpha233/session-wire.js'
import { restoreRc222Artifact } from '../rc222/session-artifact.js'

/** dsh-v0.3.0-alpha.1 / 741a7ae1a55f760398cf93ae3fd9dbd97cb07e90.
 * Session V4 admits `rewind` alongside `side` in headers and summaries, and
 * `workspace-root/change` carries an optional Host-private `host` descriptor.
 */
export const alpha301SessionProfile: AlphaV4SessionProfile = {
  ...alpha233SessionProfile,
  // Sidechat forks remain outside the ordinary sidebar; rewind children are listed normally.
  includeSessionSummary: (summary) => summary.origin !== 'side',
  normalizeAddedSessionOrigin(origin) {
    if (origin === undefined || origin === 'rewind') return 'ordinary'
    if (origin === 'subagent') return 'subagent'
    if (origin === 'side') return 'ignore'
    return 'reject'
  },
  validateHeader: (header) => assertReleasedV4Header(withoutV4Origin(header)),
  restoreArtifact(artifact, known) {
    const source = recordOrUndefined(artifact)
    restoreRc222Artifact(
      source === undefined ? artifact : { ...source, header: withoutV4Origin(source.header) },
      known,
    )
  },
  eventValidators: {
    ...alpha233SessionProfile.eventValidators,
    'workspace-root/change': validWorkspaceRootChange,
  },
}

/** Mirror upstream `splitV4Origin`: strip V4-only origins before delegating to the frozen V2 header codec. */
function withoutV4Origin(value: unknown): unknown {
  const header = recordOrUndefined(value)
  if (header?.origin !== 'side' && header?.origin !== 'rewind') return value
  const { origin, ...shared } = header
  void origin
  return shared
}

function validWorkspaceRootChange(value: unknown): boolean {
  const data = recordOrUndefined(value)
  if (data === undefined || !absolutePath(data.cwd)) return false
  for (const key of Object.keys(data)) {
    if (key === 'cwd') continue
    // Upstream `2026-12-07-workspace-root-change-host` renames `environment` to `host`
    // while keeping local `cwd` readable on historical logs that still carry `environment`.
    if (key === 'host' || key === 'environment') {
      if (data[key] !== undefined && !validExecutionTarget(data[key])) return false
      continue
    }
    return false
  }
  return true
}

function validExecutionTarget(value: unknown): boolean {
  const target = recordOrUndefined(value)
  return (
    target !== undefined &&
    Object.keys(target).length === 2 &&
    typeof target.id === 'string' &&
    target.id.length > 0 &&
    target.id.length <= 1_024 &&
    typeof target.cwd === 'string' &&
    target.cwd.length <= 32_768 &&
    !target.cwd.includes('\0')
  )
}

function absolutePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 32_768 &&
    !value.includes('\0') &&
    (path.posix.isAbsolute(value) || path.win32.isAbsolute(value))
  )
}
