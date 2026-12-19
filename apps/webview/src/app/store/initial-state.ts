import type { ModelSelection, PromptMode, SubagentCatalog } from '@dsh-vscode/domain'
import type { WebviewBootState } from '@dsh-vscode/webview-protocol'
import type { AppState, SurfaceAssignment, WebviewBackendState } from './types.js'

export interface ComposerPreferences {
  readonly model?: ModelSelection
  readonly openFileId?: string
  readonly promptMode?: PromptMode
}

export interface PersistedWebviewState {
  readonly version: 1
  readonly composerPreferences?: ComposerPreferences
  readonly activeSessionId?: string
  /** Unsent composer text by conversation, so a rebuilt Webview keeps it. */
  readonly drafts?: Readonly<Record<string, string>>
}

export const EMPTY_SUBAGENT_CATALOG: SubagentCatalog = { entries: [], parentAvailable: false }

function bootBackend(bootState: WebviewBootState | undefined): WebviewBackendState {
  const connection = bootState?.connection
  if (connection === undefined) return { kind: 'idle' }
  if (connection.kind === 'discovering' || connection.kind === 'connecting')
    return connection.phase === undefined
      ? { kind: connection.kind }
      : { kind: connection.kind, phase: connection.phase }
  return connection
}

function bootSurface(bootState: WebviewBootState | undefined): SurfaceAssignment | undefined {
  const surface = bootState?.surface
  if (surface === undefined) return undefined
  return surface.parentSessionId === undefined
    ? { kind: 'editor', sessionId: surface.sessionId }
    : { kind: 'editor', sessionId: surface.sessionId, parentSessionId: surface.parentSessionId }
}

export function createInitialState(
  composerPreferences: ComposerPreferences,
  bootState?: WebviewBootState,
): AppState {
  return {
    // Seeded only from the Host's safe first-paint projection; the regular
    // connection snapshot and surface assignment still replace it on arrival.
    backend: bootBackend(bootState),
    connectionEpoch: 0,
    connectedDshVersion: undefined,
    subagentImagePrompts: false,
    sessionRestore: false,
    blankSessionReuse: false,
    jobControllerAvailable: false,
    dshCompatibilityWarning: undefined,
    dshUpdate: undefined,
    dshUpdateProgress: undefined,
    sessions: [],
    sessionDirectoryStatus: 'loading',
    archivedSessionIds: [],
    archivedSessions: [],
    workspaces: [],
    activeSessionId: undefined,
    pendingSession: undefined,
    preferredOpenFileId: composerPreferences.openFileId,
    timeline: { sessionId: undefined, nodes: [], lastSequence: -1, nodeChangeStart: 0, eventCount: 0 },
    historyHasMore: false,
    historyBeforeSequence: undefined,
    historyLoading: false,
    projections: {},
    configuration: undefined,
    providers: [],
    models: [],
    sessionModels: [],
    sessionModelFailures: [],
    sessionModelCurrent: undefined,
    sessionModelRoutable: undefined,
    sessionModelDirectoryLoading: false,
    sessionModelDirectoryError: undefined,
    presets: [],
    presetSelectionEnabled: undefined,
    permissionPresets: [],
    newSessionPermissionPresets: [],
    newSessionPermissionDefault: undefined,
    newSessionPermissionDefaultOptions: undefined,
    commands: [],
    pluginInventoryRevision: 0,
    pluginInstallProgress: undefined,
    pluginInstallOperation: undefined,
    accountLifecycleAvailable: false,
    accountLifecycle: null,
    accountLifecycleLoading: false,
    accountLifecycleBusy: false,
    accountLifecycleImpact: undefined,
    accountSessionExpired: false,
    accountLifecycleError: undefined,
    accountLifecycleRequestFailed: false,
    accountProfileDetails: null,
    accountProfileLoading: false,
    accountProfileRequestFailed: false,
    goals: [],
    todos: [],
    jobs: [],
    jobFollow: undefined,
    feedback: {},
    feedbackUnavailable: false,
    subagents: EMPTY_SUBAGENT_CATALOG,
    subagentActivities: {},
    activeSubagent: undefined,
    queue: [],
    editorContext: [],
    editorContextAvailableKinds: [],
    editorContextLoading: false,
    changes: [],
    changesRefreshFailed: false,
    changesLoading: false,
    tasks: [],
    tasksLoading: false,
    taskScope: 'current-session',
    taskIncludeCompleted: false,
    tasksComplete: true,
    tasksOmittedSessions: 0,
    checkpoints: [],
    unavailableLists: [],
    checkpointsLoading: false,
    promptTemplates: [],
    promptTemplatesLoading: false,
    promptMode: composerPreferences.promptMode ?? 'ask',
    permissions: [],
    questions: [],
    busyEnter: 'queue',
    drawer: undefined,
    surface: bootSurface(bootState),
    editorChats: 0,
  }
}
