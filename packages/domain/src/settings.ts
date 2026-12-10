import type { AgentConfiguration, PermissionPreset } from './models.js'
import type { ConnectionMode } from './runtime.js'

export interface ConnectionConfigurationInput {
  readonly mode: 'auto' | 'custom'
  readonly endpoint?: string | undefined
  /** Custom mode only. Empty selects detection; omitted preserves the saved value. */
  readonly runtimeVersion?: string | undefined
}

export interface ConnectionSettings {
  readonly mode: ConnectionMode
  readonly serverUrl?: string
  /**
   * Optional explicit DSH wire version for an external instance whose runtime
   * version cannot be discovered (for example a containerized DSH). Bypasses
   * the compatibility-fallback probe and selects the exact adapter. Empty when
   * not configured.
   */
  readonly runtimeVersion?: string
  /** Zero means ask DSH to allocate an isolated free port. */
  readonly managedPort: number
  readonly attachPorts: readonly number[]
  /** Host-only precedence: default ports must not override the last successful endpoint. */
  readonly attachPortsConfigured?: boolean
  readonly discoveryTimeoutMs: number
  readonly requestTimeoutMs: number
}

export interface RuntimeSettings {
  readonly executablePath: string | undefined
  readonly autoStart: boolean
  readonly installPackage: '@deepseek-ai/dsh'
}

export interface SecuritySettings {
  readonly defaultPermissionPreset: PermissionPreset
  readonly redactDiagnostics: true
}

export interface ExtensionSettings {
  readonly connection: ConnectionSettings
  readonly runtime: RuntimeSettings
  readonly security: SecuritySettings
  readonly defaultAgent: AgentConfiguration
}

/** Browser-safe allowlist of extension configuration facts. Discovered or
 * managed endpoints, ports, executable paths, launch URLs and every credential
 * stay in the Extension Host. The connection setting returns its own
 * user-configured external origin so the panel can show it. */
export interface ExtensionSettingsSummary {
  /** The installed VS Code extension version, sourced from its manifest. */
  readonly extensionVersion: string
  readonly connection: Pick<ConnectionSettings, 'mode' | 'runtimeVersion'> & {
    /**
     * The user-configured external origin, normalized to an HTTP(S) origin.
     * It carries no path, query, credentials or launch token, and is never a
     * discovered or managed endpoint. Absent when no address is configured.
     */
    readonly configuredEndpoint?: string
  }
  readonly runtime: {
    readonly customExecutableConfigured: boolean
    readonly autoStart: boolean
  }
  readonly security: Pick<SecuritySettings, 'defaultPermissionPreset'>
  readonly defaultAgent: AgentConfiguration
}
