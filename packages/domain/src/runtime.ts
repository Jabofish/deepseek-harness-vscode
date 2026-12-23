import type { FeatureCapabilityProfile } from './feature-contracts.js'

export type OperatingSystem = 'windows' | 'linux' | 'macos'
export type ProcessOwnership = 'external' | 'managed'
export type ConnectionMode = 'auto' | 'custom' | 'attach-only' | 'new-isolated'

export interface DshRuntime {
  readonly executable: string
  readonly version: string
  readonly supported: boolean
  /** `known` means covered by a pinned adapter; `unknown` remains launchable in best-effort mode. */
  readonly compatibility?: 'known' | 'unknown'
  readonly source: 'configured' | 'path' | 'npm-global' | 'bundled'
}

/**
 * Browser-safe result of the Extension Host's npm update check.  It contains
 * version labels only; executable paths, registry configuration and command
 * output never cross the Host/Webview boundary.
 */
export type DshUpdateFailure = 'npm-not-found' | 'registry-unavailable' | 'invalid-response'

/**
 * Host-owned lifecycle facts for a DSH package update. npm does not expose a
 * stable byte percentage across versions. Display lifecycle stages and elapsed
 * time; a stage count must never be presented as a download byte percentage.
 */
export type DshRuntimeUpdatePhase =
  'checking' | 'downloading' | 'installing' | 'verifying' | 'completed' | 'failed'

export interface DshRuntimeUpdateProgress {
  readonly phase: DshRuntimeUpdatePhase
  readonly version?: string
  readonly startedAt?: number
  readonly lastActivityAt?: number
  readonly snapshot?: DshUpdateSnapshot
}

export interface DshUpdateSnapshot {
  readonly status: 'ready' | 'unavailable'
  readonly currentVersion?: string
  readonly currentSource?: DshRuntime['source']
  readonly globalVersion?: string
  /** npm lists the version, but its launcher failed verification. It may be reinstalled. */
  readonly globalLauncherUnverified?: true
  readonly latestVersion?: string
  readonly latestTagVersion?: string
  readonly nextTagVersion?: string
  readonly availableVersions: readonly string[]
  /** Registry versions without an exact adapter in this extension build. */
  readonly unsupportedVersions?: readonly string[]
  readonly updateAvailable: boolean
  readonly checkedAt: string
  readonly failure?: DshUpdateFailure
  readonly restartRequired?: boolean
  readonly canRestart?: boolean
}

export interface BackendEndpoint {
  readonly host: string
  readonly port: number
  readonly baseUrl: string
}

export interface BackendCandidate {
  readonly endpoint: BackendEndpoint
  readonly source: 'configured' | 'known' | 'default-port' | 'process-scan' | 'companion'
  /** Optional host-side runtime hint; never forwarded to the Webview. */
  readonly runtimeVersion?: string
  /** Present only after the OS listener PID and adjacent DSH package manifest were verified. */
  readonly runtimeVersionEvidence?: 'process-manifest'
  readonly pid?: number
  /** Untrusted Host-only lookup hint; never establishes identity or ownership. */
  readonly processIdHint?: number
  readonly startedAt?: string
  readonly commandLine?: string
  readonly confidence: number
}

export interface BackendCapabilities {
  readonly protocolVersion: string
  readonly dshVersion: string
  readonly features: ReadonlySet<string>
  /** Alpha hosts accept browser-uploaded image parts on subagent continuations. */
  readonly subagentImagePrompts?: boolean
  /** Selected exact adapter exposes a real archive restoration operation. */
  readonly sessionRestore?: boolean
  /** False when the selected adapter cannot produce a session ZIP archive. */
  readonly sessionZipExport?: boolean
  /** New Session names a reusable workspace blank, respecting an explicitly requested preset. */
  readonly blankSessionReuse?: boolean
  /** Exact adapter exposes alpha171 Job Controller list/follow/kill endpoints. */
  readonly jobController?: boolean
  /** Adapter selected by the Extension Host for this connection generation. */
  readonly adapterId?: string
  /** Exact uses a pinned adapter; best-effort uses the newest verified adapter candidate. */
  readonly compatibilityMode?: 'exact' | 'best-effort'
  /** Set only when the runtime was outside the pinned compatibility range. */
  readonly compatibilityWarning?: string
  /** Contract-readiness profile for the staged feature surface. */
  readonly featureProfile?: FeatureCapabilityProfile
}

export interface ConnectedBackend {
  readonly endpoint: BackendEndpoint
  readonly ownership: ProcessOwnership
  readonly capabilities: BackendCapabilities
  /** Opaque Host identity assigned once a connection is attached. */
  readonly backendInstanceId?: string
  /** Monotonic coordinator generation; probes may omit it before attach. */
  readonly connectionGeneration?: number
  readonly pid?: number
}

/** Safe connection work labels; endpoint and process details stay in the Host. */
export const CONNECTION_PHASES = ['discovery', 'verification', 'authorization', 'initialization'] as const
export type ConnectionPhase = (typeof CONNECTION_PHASES)[number]

export type BackendState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'locating-runtime' }
  | { readonly kind: 'discovering'; readonly attempt: number; readonly phase?: ConnectionPhase }
  | { readonly kind: 'connecting'; readonly candidate: BackendCandidate; readonly phase?: ConnectionPhase }
  | { readonly kind: 'connected'; readonly backend: ConnectedBackend }
  | { readonly kind: 'starting'; readonly runtime: DshRuntime }
  | { readonly kind: 'runtime-missing'; readonly searchedLocations: readonly string[] }
  | { readonly kind: 'failed'; readonly message: string; readonly retryable: boolean }
  | {
      readonly kind: 'port-conflict'
      readonly port: number
      readonly message: string
      readonly retryable: boolean
    }
  | { readonly kind: 'stopping'; readonly ownership: ProcessOwnership }

export interface ManagedProcessHandle {
  readonly pid: number
  readonly endpoint: BackendEndpoint
  readonly stop: (signal?: AbortSignal) => Promise<void>
}

const DSH_PACKAGE_VERSION_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u

export function isDshPackageVersion(value: string): boolean {
  return DSH_PACKAGE_VERSION_PATTERN.test(value)
}
