import path from 'node:path'
import { isNonEmptyString, malformedResponse, recordOrUndefined } from '../alpha/remote-mux.js'

function validId(value: unknown): value is string {
  return isNonEmptyString(value) && value.trim() !== '' && !value.includes('\0')
}

function directory(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw.length > 32768 ||
    raw.includes('\0') ||
    !(path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw))
  )
    throw malformedResponse('workspace directory')
  return raw
}

function environment(raw: unknown): { id: string; main: string } {
  const value = recordOrUndefined(raw)
  if (!validId(value?.environmentId) || !Array.isArray(value.resources))
    throw malformedResponse('workspace environment')
  let main: string | undefined
  for (const item of value.resources) {
    const resource = recordOrUndefined(item)
    if (resource?.kind !== 'dir') throw malformedResponse('workspace resource')
    const path = directory(resource.path)
    main ??= path
  }
  if (!main) throw malformedResponse('workspace directory')
  return { id: value.environmentId, main }
}

// The Host scopes a workspace by its main directory only. The remaining
// environment resources never become trusted editor roots or Webview data.
export function projectWorkspaceFrame(raw: unknown): unknown {
  const frame = recordOrUndefined(raw)
  if (frame?.type === 'environment') {
    environment(frame.environment)
    return { type: frame.type }
  }
  if (frame?.type === 'environmentRemoved') {
    if (!validId(frame.environmentId)) throw malformedResponse('workspace environment removal')
    return { type: frame.type }
  }
  if (frame?.type === 'upsert') {
    const workspace = recordOrUndefined(frame.workspace)
    if (!validId(workspace?.workspaceId) || !validId(workspace.defaultEnvironmentId))
      throw malformedResponse('workspace upsert')
    directory(workspace.path)
    return { type: frame.type, workspace: { workspaceId: workspace.workspaceId } }
  }
  if (frame?.type !== 'baseline' && frame?.type !== 'replace') return raw
  const value = recordOrUndefined(frame.value)
  const environments = value?.environments
  if (
    !Array.isArray(value?.items) ||
    !Array.isArray(environments) ||
    environments.length !== value.items.length
  )
    throw malformedResponse('workspace environments')
  const workspaceIds = new Set<string>()
  const environmentIds = new Set<string>()
  for (const [i, item] of value.items.entries()) {
    const workspace = recordOrUndefined(item)
    const entry = environment(environments[i])
    if (
      !validId(workspace?.workspaceId) ||
      entry.id !== workspace.defaultEnvironmentId ||
      workspace.path !== entry.main ||
      workspaceIds.has(workspace.workspaceId) ||
      environmentIds.has(entry.id)
    )
      throw malformedResponse('workspace environment identity')
    workspaceIds.add(workspace.workspaceId)
    environmentIds.add(entry.id)
  }
  return {
    type: frame.type,
    value: {
      items: value.items,
      archivedSessionIds: value.archivedSessionIds,
      pinnedSessionIds: value.pinnedSessionIds,
    },
  }
}
