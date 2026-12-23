import {
  isDshPackageVersion,
  type DshRuntimeUpdateProgress,
  type DshSettingsSchema,
  type DshUpdateSnapshot,
  type ExtensionSettingsSummary,
} from '@dsh-vscode/domain'
import { isAgentConfiguration, isPermissionPreset } from './model-catalog.js'
import type { DshSettingsSnapshot } from './types.js'
import { object } from './unknown-record.js'

/** The Host normalizes the configured origin; accept only that bounded shape. */
function isConfiguredEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.length > 512 || value.trim() !== value) return false
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.hostname !== '' &&
      url.username === '' &&
      url.password === '' &&
      (url.pathname === '' || url.pathname === '/') &&
      url.search === '' &&
      url.hash === ''
    )
  } catch {
    return false
  }
}

export function parseExtensionSettings(value: unknown): ExtensionSettingsSummary | undefined {
  const settings = object(value)
  const extensionVersion = settings?.extensionVersion
  const connection = object(settings?.connection)
  const runtimeVersion = connection?.runtimeVersion
  const runtime = object(settings?.runtime)
  const security = object(settings?.security)
  const defaultAgent = object(settings?.defaultAgent)
  if (
    typeof extensionVersion !== 'string' ||
    extensionVersion.length === 0 ||
    extensionVersion.length > 128 ||
    connection === undefined ||
    runtime === undefined ||
    security === undefined ||
    (connection.mode !== 'auto' &&
      connection.mode !== 'custom' &&
      connection.mode !== 'attach-only' &&
      connection.mode !== 'new-isolated') ||
    (connection.configuredEndpoint !== undefined && !isConfiguredEndpoint(connection.configuredEndpoint)) ||
    (runtimeVersion !== undefined &&
      (typeof runtimeVersion !== 'string' ||
        runtimeVersion.length > 128 ||
        !isDshPackageVersion(runtimeVersion))) ||
    typeof runtime.customExecutableConfigured !== 'boolean' ||
    typeof runtime.autoStart !== 'boolean' ||
    !isPermissionPreset(security.defaultPermissionPreset) ||
    !isAgentConfiguration(defaultAgent)
  )
    return undefined
  const configuredEndpoint = isConfiguredEndpoint(connection.configuredEndpoint)
    ? connection.configuredEndpoint
    : undefined
  return {
    extensionVersion,
    connection: {
      mode: connection.mode,
      ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
      ...(configuredEndpoint === undefined ? {} : { configuredEndpoint }),
    },
    runtime: {
      customExecutableConfigured: runtime.customExecutableConfigured,
      autoStart: runtime.autoStart,
    },
    security: {
      defaultPermissionPreset: security.defaultPermissionPreset,
    },
    defaultAgent: {
      preset: defaultAgent.preset,
      toolMode: defaultAgent.toolMode,
      permissionPreset: defaultAgent.permissionPreset,
      planMode: defaultAgent.planMode,
      ...(defaultAgent.sandboxMode === undefined ? {} : { sandboxMode: defaultAgent.sandboxMode }),
      ...(defaultAgent.approvalPolicy === undefined ? {} : { approvalPolicy: defaultAgent.approvalPolicy }),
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

export function parseDshUpdateSnapshot(value: unknown): DshUpdateSnapshot | undefined {
  const snapshot = object(value)
  if (
    snapshot === undefined ||
    (snapshot.status !== 'ready' && snapshot.status !== 'unavailable') ||
    !Array.isArray(snapshot.availableVersions) ||
    !snapshot.availableVersions.every(
      (entry): entry is string => typeof entry === 'string' && entry.length <= 128,
    ) ||
    typeof snapshot.updateAvailable !== 'boolean' ||
    typeof snapshot.checkedAt !== 'string'
  )
    return undefined
  const optionalString = (key: string): string | undefined => {
    const entry = snapshot[key]
    return entry === undefined ? undefined : typeof entry === 'string' ? entry : undefined
  }
  const { availableVersions, unsupportedVersions } = snapshot
  if (
    unsupportedVersions !== undefined &&
    (!Array.isArray(unsupportedVersions) ||
      !unsupportedVersions.every(
        (version): version is string => typeof version === 'string' && availableVersions.includes(version),
      ))
  )
    return undefined
  const currentSource = optionalString('currentSource')
  const currentVersion = optionalString('currentVersion')
  const globalVersion = optionalString('globalVersion')
  const latestVersion = optionalString('latestVersion')
  const latestTagVersion = optionalString('latestTagVersion')
  const nextTagVersion = optionalString('nextTagVersion')
  const failure = optionalString('failure')
  if (
    currentSource !== undefined &&
    currentSource !== 'configured' &&
    currentSource !== 'path' &&
    currentSource !== 'npm-global' &&
    currentSource !== 'bundled'
  )
    return undefined
  if (
    failure !== undefined &&
    failure !== 'npm-not-found' &&
    failure !== 'registry-unavailable' &&
    failure !== 'invalid-response'
  )
    return undefined
  const restartRequired = snapshot.restartRequired
  if (restartRequired !== undefined && typeof restartRequired !== 'boolean') return undefined
  if (
    snapshot.globalLauncherUnverified !== undefined &&
    (snapshot.globalLauncherUnverified !== true || globalVersion === undefined)
  )
    return undefined
  return {
    status: snapshot.status,
    ...(currentVersion === undefined ? {} : { currentVersion }),
    ...(currentSource === undefined ? {} : { currentSource }),
    ...(globalVersion === undefined ? {} : { globalVersion }),
    ...(snapshot.globalLauncherUnverified === true ? { globalLauncherUnverified: true } : {}),
    ...(latestVersion === undefined ? {} : { latestVersion }),
    ...(latestTagVersion === undefined ? {} : { latestTagVersion }),
    ...(nextTagVersion === undefined ? {} : { nextTagVersion }),
    availableVersions,
    ...(unsupportedVersions === undefined ? {} : { unsupportedVersions }),
    updateAvailable: snapshot.updateAvailable,
    checkedAt: snapshot.checkedAt,
    ...(failure === undefined ? {} : { failure }),
    ...(restartRequired === true ? { restartRequired: true } : {}),
    ...(typeof snapshot.canRestart === 'boolean' ? { canRestart: snapshot.canRestart } : {}),
  }
}

export function parseDshUpdateProgress(value: unknown): DshRuntimeUpdateProgress | undefined {
  const progress = object(value)
  if (progress === undefined) return undefined
  const phase = progress.phase
  if (
    phase !== 'checking' &&
    phase !== 'downloading' &&
    phase !== 'installing' &&
    phase !== 'verifying' &&
    phase !== 'completed' &&
    phase !== 'failed'
  )
    return undefined
  const version = progress.version
  const snapshot = phase === 'completed' ? parseDshUpdateSnapshot(progress.snapshot) : undefined
  if (version !== undefined && (typeof version !== 'string' || version.length === 0 || version.length > 128))
    return undefined
  return {
    phase,
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(version === undefined ? {} : { version }),
    ...(typeof progress.startedAt === 'number' &&
    Number.isSafeInteger(progress.startedAt) &&
    progress.startedAt >= 0
      ? { startedAt: progress.startedAt }
      : {}),
    ...(typeof progress.lastActivityAt === 'number' &&
    Number.isSafeInteger(progress.lastActivityAt) &&
    progress.lastActivityAt >= 0
      ? { lastActivityAt: progress.lastActivityAt }
      : {}),
  }
}

export function parseDshSettingsSnapshot(value: unknown): DshSettingsSnapshot | undefined {
  const settings = object(value)
  const schema = object(settings?.schema)
  if (
    schema === undefined ||
    typeof schema.version !== 'string' ||
    typeof schema.writable !== 'boolean' ||
    typeof schema.hasDocument !== 'boolean' ||
    !Array.isArray(schema.fields) ||
    !schema.fields.every(isSettingsField) ||
    !Array.isArray(schema.namespaces) ||
    !schema.namespaces.every(isSettingsNamespace)
  )
    return undefined
  const values = object(settings?.values)
  if (values === undefined) return undefined
  return {
    schema: {
      version: schema.version,
      writable: schema.writable,
      hasDocument: schema.hasDocument,
      fields: schema.fields,
      namespaces: schema.namespaces,
    },
    values,
  }
}

export function isSettingsNamespace(value: unknown): value is DshSettingsSchema['namespaces'][number] {
  const namespace = object(value)
  return (
    namespace !== undefined &&
    typeof namespace.ns === 'string' &&
    (namespace.applies === 'live' || namespace.applies === 'restart') &&
    Number.isSafeInteger(namespace.revision) &&
    (namespace.revision as number) >= 0 &&
    Array.isArray(namespace.userFields) &&
    namespace.userFields.every((field) => typeof field === 'string') &&
    Array.isArray(namespace.secrets) &&
    namespace.secrets.every(
      (secret) =>
        object(secret) !== undefined &&
        typeof object(secret)?.field === 'string' &&
        typeof object(secret)?.set === 'boolean',
    )
  )
}

export function isSettingsField(value: unknown): value is DshSettingsSchema['fields'][number] {
  const field = object(value)
  return (
    field !== undefined &&
    typeof field.path === 'string' &&
    typeof field.label === 'string' &&
    typeof field.required === 'boolean' &&
    typeof field.restartRequired === 'boolean' &&
    (field.enumValues === undefined ||
      (Array.isArray(field.enumValues) && field.enumValues.every((entry) => typeof entry === 'string'))) &&
    (field.type === 'string' ||
      field.type === 'number' ||
      field.type === 'boolean' ||
      field.type === 'enum' ||
      field.type === 'secret' ||
      field.type === 'object' ||
      field.type === 'array')
  )
}
