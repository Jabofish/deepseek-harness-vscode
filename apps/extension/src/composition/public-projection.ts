import type * as vscode from 'vscode'
import path from 'node:path'
import type {
  BackendState,
  ConnectionLogEntry,
  DiagnosticsSnapshot,
  ExtensionSettings,
  ExtensionSettingsSummary,
} from '@dsh-vscode/domain'
import { redactText } from '@dsh-vscode/dsh-adapter/redaction'
import { sanitizePublicValue } from '../view/public-value.js'

export function stateSubscriptionDisposable(unsubscribe: () => void): vscode.Disposable {
  return { dispose: unsubscribe }
}

export function publicState(state: BackendState, output?: readonly ConnectionLogEntry[]): unknown {
  return {
    kind: state.kind,
    ...(output === undefined ? {} : { output }),
    ...((state.kind === 'discovering' || state.kind === 'connecting') && state.phase !== undefined
      ? { phase: state.phase }
      : {}),
    ...(state.kind === 'connected'
      ? {
          dshVersion: state.backend.capabilities.dshVersion,
          sessionRestore: state.backend.capabilities.sessionRestore === true,
          blankSessionReuse: state.backend.capabilities.blankSessionReuse === true,
          ...(state.backend.capabilities.sessionZipExport === false ? { sessionZipExport: false } : {}),
          jobController: state.backend.capabilities.jobController === true,
          accountLifecycleAvailable: state.backend.capabilities.features.has('account-lifecycle'),
          ...(state.backend.capabilities.subagentImagePrompts === true ? { subagentImagePrompts: true } : {}),
          ...(state.backend.backendInstanceId === undefined
            ? {}
            : { backendInstanceId: state.backend.backendInstanceId }),
          ...(state.backend.connectionGeneration === undefined
            ? {}
            : { connectionGeneration: state.backend.connectionGeneration }),
          ...(state.backend.capabilities.compatibilityWarning === undefined
            ? {}
            : { compatibilityWarning: state.backend.capabilities.compatibilityWarning }),
        }
      : {}),
    ...(state.kind === 'failed'
      ? { message: safeStateMessage(state.message), retryable: state.retryable }
      : {}),
    ...(state.kind === 'port-conflict'
      ? { message: 'The configured DSH port is unavailable.', retryable: state.retryable, port: state.port }
      : {}),
    ...(state.kind === 'runtime-missing'
      ? { searchedLocations: publicRuntimeLocations(state.searchedLocations) }
      : {}),
  }
}

export function publicDiagnosticsSnapshot(
  state: BackendState,
  extensionVersion: string,
  recentEvents: readonly string[],
  connectionMode: ExtensionSettings['connection']['mode'],
): DiagnosticsSnapshot {
  const dshVersion = state.kind === 'connected' ? state.backend.capabilities.dshVersion : undefined
  const endpointKind =
    state.kind === 'connected'
      ? state.backend.ownership
      : connectionMode === 'custom'
        ? 'configured'
        : undefined
  const canReconnect =
    state.kind === 'connected' ||
    state.kind === 'runtime-missing' ||
    state.kind === 'port-conflict' ||
    (state.kind === 'failed' && state.retryable)
  return {
    extensionVersion,
    ...(dshVersion === undefined ? {} : { dshVersion }),
    state: state.kind,
    ...(endpointKind === undefined ? {} : { endpointKind }),
    canReconnect,
    recentEvents: recentEvents.slice(-32),
  }
}

function publicRuntimeLocations(locations: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const location of locations) {
    const normalized = path.normalize(location)
    const name = path.basename(normalized)
    const parent = path.basename(path.dirname(normalized))
    const label = parent === '' || parent === '.' ? name : `${parent}/${name}`
    if (label === '' || seen.has(label)) continue
    seen.add(label)
    result.push(label)
  }
  return result
}
export function safeStateMessage(message: string): string {
  const redacted = redactText(message, 320)
  return redacted === '' ? 'The DSH connection operation failed.' : redacted
}

export function publicList(value: readonly unknown[]): readonly unknown[] {
  return value.map((item) => publicValue(item))
}
export function publicValue(value: unknown, roots: readonly string[] = [], sessionCwd?: string): unknown {
  return sanitizePublicValue(value, undefined, roots, sessionCwd)
}

export function publicExtensionSettings(
  settings: ExtensionSettings,
  extensionVersion: string,
): ExtensionSettingsSummary {
  return {
    extensionVersion,
    connection: {
      mode: settings.connection.mode,
      // The one endpoint allowed across this boundary: the user's own
      // external origin, already normalized by the configuration source, so
      // it has no path, query, credentials or launch token. Discovered and
      // managed endpoints remain Host-only.
      ...(settings.connection.serverUrl === undefined
        ? {}
        : { configuredEndpoint: settings.connection.serverUrl }),
    },
    runtime: {
      customExecutableConfigured: settings.runtime.executablePath !== undefined,
      autoStart: settings.runtime.autoStart,
    },
    security: { defaultPermissionPreset: settings.security.defaultPermissionPreset },
    defaultAgent: settings.defaultAgent,
  }
}
