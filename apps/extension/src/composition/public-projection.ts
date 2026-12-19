import type * as vscode from 'vscode'
import path from 'node:path'
import {
  parseServerOrigin,
  isDshPackageVersion,
  type BackendState,
  type ConnectionLogEntry,
  type DiagnosticsSnapshot,
  type ExtensionSettings,
  type ExtensionSettingsSummary,
} from '@dsh-vscode/domain'
import type { WebviewBootConnection } from '@dsh-vscode/webview-protocol'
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

/**
 * The safe connection summary embedded in an editor Webview's first-paint HTML.
 * It carries only the same redacted facts a `connection.snapshot` may contain;
 * endpoints, process handles, command lines and raw diagnostics stay Host-only.
 */
export function publicBootConnection(state: BackendState): WebviewBootConnection {
  switch (state.kind) {
    case 'connected':
      return { kind: 'connected' }
    case 'discovering':
    case 'connecting':
      return state.phase === undefined ? { kind: state.kind } : { kind: state.kind, phase: state.phase }
    case 'failed':
      return { kind: 'failed', message: safeStateMessage(state.message), retryable: state.retryable }
    case 'port-conflict':
      return {
        kind: 'port-conflict',
        port: state.port,
        message: 'The configured DSH port is unavailable.',
        retryable: state.retryable,
      }
    case 'runtime-missing':
      return {
        kind: 'runtime-missing',
        searchedLocations: [...publicRuntimeLocations(state.searchedLocations)],
      }
    case 'idle':
    case 'locating-runtime':
    case 'starting':
    case 'stopping':
      return { kind: state.kind }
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
  const { connection, defaultAgent } = settings
  const configuredEndpoint =
    connection.serverUrl === undefined ? undefined : parseServerOrigin(connection.serverUrl)?.baseUrl
  return {
    extensionVersion,
    connection: {
      mode: connection.mode,
      ...(connection.runtimeVersion !== undefined &&
      connection.runtimeVersion.length <= 128 &&
      isDshPackageVersion(connection.runtimeVersion)
        ? { runtimeVersion: connection.runtimeVersion }
        : {}),
      // Only extensionSettings.read sends this dedicated projection.
      ...(configuredEndpoint === undefined || configuredEndpoint.length > 512 ? {} : { configuredEndpoint }),
    },
    runtime: {
      customExecutableConfigured: settings.runtime.executablePath !== undefined,
      autoStart: settings.runtime.autoStart,
    },
    security: { defaultPermissionPreset: settings.security.defaultPermissionPreset },
    defaultAgent: {
      preset: defaultAgent.preset,
      toolMode: defaultAgent.toolMode,
      permissionPreset: defaultAgent.permissionPreset,
      planMode: defaultAgent.planMode,
      model: {
        providerId: defaultAgent.model.providerId,
        modelId: defaultAgent.model.modelId,
        ...(defaultAgent.model.reasoningLevel === undefined
          ? {}
          : { reasoningLevel: defaultAgent.model.reasoningLevel }),
      },
    },
  }
}
