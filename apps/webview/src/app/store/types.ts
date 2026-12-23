import type { StateSubscription } from './state-subscriptions.js'
import type { MovetoOutcome } from '../client-commands.js'
import type { PendingPromptReceipt } from './pending-prompts.js'
import type {
  FeatureHostEvent,
  FeatureRequest,
  AccountLifecycleErrorCodeDto,
  AccountLifecycleSnapshotDto,
  AccountSignOutImpactDto,
  AccountProfileDetailsSnapshotDto,
  TranscriptWindow,
} from '@dsh-vscode/webview-protocol'
import type {
  AgentConfiguration,
  AgentPresetDescriptor,
  AgentPresetDocument,
  AgentPresetLocation,
  AgentPresetRoster,
  ChangeDetail,
  ChangeReviewState,
  ChangeSetFile,
  CheckpointConflictPolicy,
  CheckpointPreview,
  CheckpointSummary,
  ConnectionConfigurationInput,
  ConnectionPhase,
  ConnectionLogEntry,
  CustomProviderCreateResult,
  CustomProviderDraft,
  DshSettingsSchema,
  DshRuntimeUpdateProgress,
  DshUpdateSnapshot,
  DiagnosticsSnapshot,
  DiscoveredModel,
  DynamicCommand,
  EditorContextItem,
  EditorContextKind,
  EditorContextPreview,
  ExtensionSettingsSummary,
  GoalView,
  FeedbackCategory,
  JobView,
  MessageFeedbackItem,
  MessageFeedbackRating,
  MessageImageReference,
  ModelDescriptor,
  ModelDiscoveryInput,
  ModelProvider,
  PermissionRequest,
  PluginInventorySnapshot,
  PluginInstallProgressView,
  PromptTemplate,
  PromptTemplateDraft,
  PromptTemplateInsertion,
  PromptMode,
  PromptTemplateScope,
  PromptTemplateSummary,
  PromptTemplateUpdate,
  PromptAttachment,
  QuestionAnswer,
  QuestionRequestIdentity,
  QueuedInput,
  RunningInputMode,
  SessionExportOptions,
  SessionPage,
  SessionSummary,
  SettingsPathOperation,
  TaskListScope,
  TaskSummary,
  SubagentCatalog,
  SubagentLiveActivity,
  SubagentView,
  TodoView,
  UserQuestion,
  WorkspaceSummary,
} from '@dsh-vscode/domain'
import type { AgentFlowPayload, AgentFlowProjection, TimelineState, TimelineNode } from '@dsh-vscode/timeline'
import type { JobFollowState } from './job-follow.js'
import type { PluginInstallInput, PluginInstallRecoveryState } from '../plugin-install-recovery.js'
import type { SessionModelDirectoryState } from './model-directory-state.js'

export interface OpenFileCandidate {
  readonly id: string
  readonly name: string
  readonly mimeType?: string
  readonly active: boolean
  readonly supported: boolean
}

/** Safe, host-resolved candidates for the official DSH `@` reference menu. */
export type ReferenceCandidate =
  | {
      readonly id: string
      readonly kind: 'file' | 'directory'
      readonly path: string
      readonly label: string
      readonly description: string
    }
  | {
      readonly id: string
      readonly kind: 'session'
      readonly sessionId: string
      readonly label: string
      readonly description: string
      readonly mention: string
      /** Host session candidates carry this; synthetic child references may omit it. */
      readonly sameWorkspace?: boolean
    }

/** A paste/drop payload whose bytes the Webview already holds as base64. */
export interface IngestedFile {
  readonly name: string
  readonly mimeType?: string
  readonly dataBase64: string
}

/**
 * Host-projected connection state. The Webview deliberately receives only
 * lifecycle facts that are safe and useful to render; endpoint, process
 * handles, command lines, and credentials stay in the Extension Host.
 */
export type WebviewBackendState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'locating-runtime' }
  | { readonly kind: 'discovering'; readonly phase?: ConnectionPhase }
  | { readonly kind: 'connecting'; readonly phase?: ConnectionPhase }
  | { readonly kind: 'connected' }
  | { readonly kind: 'starting' }
  | { readonly kind: 'runtime-missing'; readonly searchedLocations: readonly string[] }
  | { readonly kind: 'failed'; readonly message: string; readonly retryable: boolean }
  | {
      readonly kind: 'port-conflict'
      readonly port: number
      readonly message: string
      readonly retryable: boolean
    }
  | { readonly kind: 'stopping' }

/**
 * Which Host surface this Webview instance is. The Host assigns it right after
 * the readiness handshake and the Webview only ever reports actions back; it
 * never chooses its own identity. `undefined` means no assignment has arrived
 * yet and is treated as the side bar, the surface every Webview starts as.
 */
export interface SurfaceAssignment {
  /** Only while the assigned editor is waiting for its first session window. */
  readonly opening?: true
  readonly kind: 'sidebar' | 'editor'
  /** The session an editor tab is bound to; absent for the side bar. */
  readonly sessionId?: string
  /** Parent session id when the Host assigned this editor tab to a subagent child. */
  readonly parentSessionId?: string
}

export interface AppState extends SessionModelDirectoryState {
  /** Recent direct sends, correlated with DSH inbox rows by request identity. */
  readonly directPromptRequestIds?: readonly string[]
  /** Direct sends stay in the composer until confirmed, including while DSH briefly projects an inbox row. */
  readonly directPromptReceipts?: readonly PendingPromptReceipt[]
  /** Queue-mode prompts accepted by the Host but not yet projected by DSH. */
  readonly pendingPrompts?: readonly PendingPromptReceipt[]
  readonly backend: WebviewBackendState
  readonly connectionOutput?: readonly ConnectionLogEntry[]
  /** Monotonic opaque counter for a newly observed connected backend epoch. */
  readonly connectionEpoch?: number
  readonly queuedQuestionReplies?: readonly string[]
  readonly settledQuestionCalls?: readonly string[]
  readonly questionReplyStates?: Readonly<
    Record<string, 'queued' | 'claimed' | 'released' | 'admitted' | 'settled'>
  >
  /** Safe connected-host version copied from the Extension Host snapshot. */
  readonly connectedDshVersion: string | undefined
  /** True only when the selected pinned adapter accepts inline subagent images. */
  readonly subagentImagePrompts: boolean
  readonly sessionRestore?: boolean
  /** False only when the connected adapter cannot export a session ZIP archive. */
  readonly sessionZipExport?: boolean
  readonly blankSessionReuse?: boolean
  readonly jobControllerAvailable: boolean
  /** Safe compatibility warning for an unknown/fallback DSH runtime. */
  readonly dshCompatibilityWarning: string | undefined
  /** Latest Host-owned npm registry snapshot for the DSH runtime. */
  readonly dshUpdate: DshUpdateSnapshot | undefined
  /** Latest phase emitted by the Host while an update request is running. */
  readonly dshUpdateProgress: DshRuntimeUpdateProgress | undefined
  readonly sessions: readonly SessionSummary[]
  /** Whether the Session and Workspace rosters have a usable shared snapshot. */
  readonly sessionDirectoryStatus?: 'loading' | 'ready' | 'error'
  readonly archivedSessionIds: readonly string[]
  /** Rows the host still holds after archiving; loaded on demand. */
  readonly archivedSessions: readonly SessionSummary[]
  readonly workspaces: readonly WorkspaceSummary[]
  readonly activeSessionId: string | undefined
  /** A local New Session draft; no DSH session exists until its first submission. */
  readonly pendingSession:
    | {
        readonly revision: number
        readonly workspaceId: string
        readonly configuration: AgentConfiguration
        readonly createdSessionId?: string
      }
    | undefined
  readonly preferredOpenFileId: string | undefined
  readonly timeline: TimelineState
  readonly transcript?: TranscriptWindow | undefined
  readonly historyHasMore: boolean
  /** Raw sequence boundary used by DSH `session.history(beforeSeq)`. */
  readonly historyBeforeSequence: number | undefined
  readonly historyLoading: boolean
  readonly projections: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  readonly configuration: AgentConfiguration | undefined
  readonly providers: readonly ModelProvider[]
  readonly models: readonly ModelDescriptor[]
  readonly presets: readonly AgentPresetDescriptor[]
  /** Upstream preset registry may disable the mode chooser for new sessions. */
  readonly presetSelectionEnabled?: boolean | undefined
  readonly permissionPresets: readonly string[]
  readonly newSessionPermissionPresets?: readonly string[]
  readonly newSessionPermissionDefault?: string | undefined
  /** Host choices for the new-session default preset setting; see PermissionPresetCatalog.defaultOptions. */
  readonly newSessionPermissionDefaultOptions?: readonly string[] | undefined
  readonly commands: readonly DynamicCommand[]
  readonly pluginInventoryRevision: number
  readonly pluginInstallProgress: PluginInstallProgressView | undefined
  readonly pluginInstallOperation: PluginInstallRecoveryState | undefined
  readonly accountLifecycleAvailable: boolean
  readonly accountLifecycle: AccountLifecycleSnapshotDto | null
  readonly accountLifecycleLoading: boolean
  readonly accountLifecycleBusy: boolean
  readonly accountLifecycleImpact: AccountSignOutImpactDto | undefined
  readonly accountSessionExpired: boolean
  readonly accountLifecycleError: AccountLifecycleErrorCodeDto | undefined
  readonly accountLifecycleRequestFailed: boolean
  readonly accountProfileDetails: AccountProfileDetailsSnapshotDto | null
  readonly accountProfileLoading: boolean
  readonly accountProfileRequestFailed: boolean
  readonly goals: readonly GoalView[]
  readonly todos: readonly TodoView[]
  readonly jobs: readonly JobView[]
  readonly jobFollow: JobFollowState | undefined
  /** Feedback keyed by assistant message id for the active session. */
  readonly feedback: Readonly<Record<string, MessageFeedbackItem>>
  /** True after the connected DSH explicitly reports that message feedback is unavailable. */
  readonly feedbackUnavailable?: boolean
  /** Complete direct-child catalog for the active ordinary or child session. */
  readonly subagents: SubagentCatalog
  /** Bounded Host-derived live activity headings keyed by child session id. */
  readonly subagentActivities?: Readonly<Record<string, SubagentLiveActivity>>
  /** Durable address facts retained when a catalog child is opened. */
  readonly activeSubagent: ActiveSubagent | undefined
  readonly queue: readonly QueuedInput[]
  /** Host-owned editor context chips; captured bytes never enter this state. */
  readonly editorContext: readonly EditorContextItem[]
  readonly editorContextAvailableKinds: readonly EditorContextKind[]
  readonly editorContextLoading: boolean
  readonly changes: readonly ChangeSetFile[]
  readonly changesRefreshFailed: boolean
  readonly changesLoading: boolean
  readonly tasks: readonly TaskSummary[]
  readonly tasksLoading: boolean
  readonly taskScope: TaskListScope
  /** The task center's "include completed" filter; a list preference kept across sessions. */
  readonly taskIncludeCompleted: boolean
  readonly tasksComplete: boolean
  readonly tasksOmittedSessions: number
  readonly checkpoints: readonly CheckpointSummary[]
  readonly unavailableLists?: readonly string[]
  readonly checkpointsLoading: boolean
  readonly promptTemplates: readonly PromptTemplateSummary[]
  readonly promptTemplatesLoading: boolean
  /** Local semantic workflow profile; only DSH-advertised commands can change host state. */
  readonly promptMode: PromptMode
  readonly permissions: readonly PermissionRequest[]
  readonly questions: readonly UserQuestion[]
  /** Host-side `ui-conversation.busyEnter` preference driving the composer. */
  readonly busyEnter: RunningInputMode
  readonly drawer: 'sessions' | 'jobs' | 'subagents' | 'settings' | 'schedules' | undefined
  /** Host-assigned surface identity; undefined until `ui.surface.assigned` arrives. */
  readonly surface?: SurfaceAssignment | undefined
  /** VS Code panel visibility, independent of Chromium document visibility. */
  readonly editorVisible?: boolean
  /** Editor-area chat tabs the Host currently holds. */
  readonly editorChats: number
  readonly surfaceError?: { readonly message: string } | undefined
}

/** Schema-driven DSH host settings snapshot (describe + resolved values). */
export interface DshSettingsSnapshot {
  readonly schema: DshSettingsSchema
  readonly values: Readonly<Record<string, unknown>>
}

export interface AppActions {
  responseRendered(this: void, sessionId: string, turn: number, focused?: boolean): Promise<boolean>
  /** Tell the Host whether this chat Webview holds renderer focus. */
  reportSurfaceFocus(this: void, focused: boolean): Promise<void>
  featureRequest<T>(this: void, request: FeatureRequest): Promise<T>
  subscribeFeature(this: void, listener: (message: FeatureHostEvent) => void): () => void
  loadAccountLifecycle(): Promise<void>
  startAccountSignIn(): Promise<void>
  cancelAccountSignIn(attemptId: string): Promise<void>
  checkAccountSignOutImpact(): Promise<void>
  signOutAccount(): Promise<void>
  loadAccountDetails(): Promise<void>
  acknowledgeAccountBonus(orderId: string): Promise<boolean>
  openAccountPage(page: 'usage' | 'top-up'): Promise<void>
  initialize(): Promise<void>
  /** Drafts an earlier Webview instance saved; the first call hands them over. */
  takeSavedDrafts?(): Readonly<Record<string, string>>
  reconnect(): Promise<void>
  readDiagnostics(): Promise<DiagnosticsSnapshot | undefined>
  showDiagnostics(): Promise<void>
  refreshSessions(): Promise<void>
  searchSessions(query: string): Promise<SessionPage>
  refreshCommands(sessionId?: string): Promise<void>
  openSession(sessionId: string): Promise<void>
  openSkillDocument(sessionId: string, skillId: string): Promise<void>
  loadOlderHistory(): Promise<void>
  navigateTranscript(direction: 'newer' | 'latest'): Promise<void>
  openTranscriptContent(nodeId: string): Promise<void>
  loadTranscriptContent(nodeId: string): Promise<string>
  loadTranscriptNode(nodeId: string, signal?: AbortSignal): Promise<TimelineNode>
  dismissPendingPrompt(id: string): void
  forgetDirectPromptRequests(ids: readonly string[]): void
  refreshQueue(sessionId: string): Promise<readonly QueuedInput[] | undefined>
  openSubagent(entry: SubagentView, parentAvailable: boolean): Promise<void>
  /** Open a local subagent child in a dedicated editor tab without leaving the parent chat. */
  openSubagentInEditor?(entry: SubagentView): Promise<void>
  /** Interrupt one running subagent child directly (`subagent.interrupt`). */
  interruptSubagent?(sessionId: string): Promise<void>
  renameSession(sessionId: string, title: string): Promise<void>
  renameWorkspace(workspaceId: string, name: string): Promise<void>
  addWorkspaceFolder(): Promise<void>
  removeWorkspace(workspaceId: string): Promise<void>
  moveWorkspace(workspaceId: string, beforeWorkspaceId?: string): Promise<void>
  moveSession(workspaceId: string, sessionId: string, beforeSessionId?: string): Promise<void>
  forkSession(sessionId: string, atSeq?: number): Promise<void>
  createSession(workspaceId?: string, presetId?: string): Promise<string | undefined>
  stageSession(workspaceId?: string, presetId?: string): Promise<void>
  configurePendingSession(configuration: AgentConfiguration): void
  sendPendingPrompt(
    text: string,
    attachments: readonly PromptAttachment[],
    mode: RunningInputMode,
    signal?: AbortSignal,
  ): Promise<void>
  removeSession(sessionId: string): Promise<void>
  /** Archived rows the host still holds, fetched with `session.list(archived: true)`. */
  loadArchivedSessions(): Promise<void>
  restoreSession(sessionId: string): Promise<void>
  /** Destructive: removes the conversation record from DSH. */
  deleteSession(sessionId: string): Promise<void>
  configureSession(sessionId: string, configuration: AgentConfiguration): Promise<void>
  executeCommand(
    sessionId: string,
    command: string,
    attachments?: readonly PromptAttachment[],
    signal?: AbortSignal,
  ): Promise<boolean>
  sendPrompt(
    sessionId: string,
    text: string,
    attachments: readonly PromptAttachment[],
    mode: RunningInputMode,
    signal?: AbortSignal,
  ): Promise<void>
  cancelSession(sessionId: string): Promise<void>
  followJob(jobId: string): Promise<void>
  stopFollowingJob(): Promise<void>
  killJob(jobId: string): Promise<'requested' | 'already-finished'>
  updateGoal(
    goalId: string,
    update: Partial<Pick<GoalView, 'title' | 'status' | 'maxGoalRounds'>>,
  ): Promise<void>
  clearGoal(goalId: string): Promise<void>
  updateQueue(inputId: string, text: string): Promise<void>
  removeQueue(inputId: string): Promise<void>
  steerQueue(inputId: string): Promise<void>
  /** Steer every still-queued pending input into the running turn (official empty-draft accelerated Enter). */
  steerAllQueued(): Promise<void>
  loadFeedback(sessionId: string): Promise<void>
  /** Ensure the active session's feedback catalog is seeded before deciding to retract. */
  ensureFeedback(sessionId: string, messageId: string): Promise<MessageFeedbackItem | undefined>
  toggleFeedback(sessionId: string, messageId: string, rating: MessageFeedbackRating): Promise<void>
  submitFeedback(
    sessionId: string,
    messageId: string,
    rating: MessageFeedbackRating,
    note?: string,
    category?: FeedbackCategory,
  ): Promise<void>
  setFeedbackNote(sessionId: string, messageId: string, note: string | undefined): Promise<void>
  removeFeedback(sessionId: string, messageId: string): Promise<void>
  listReferences(sessionId: string, query: string, quoted: boolean): Promise<readonly ReferenceCandidate[]>
  respondToPermission(interactionId: string, optionId: string): Promise<void>
  respondToQuestion(
    questionId: string,
    response: string | readonly string[] | readonly QuestionAnswer[],
    identity?: QuestionRequestIdentity,
  ): Promise<void>
  cancelQuestion(questionId: string, identity?: QuestionRequestIdentity): Promise<void>
  /** Native multi-file picker; empty when cancelled. */
  pickAttachments(): Promise<readonly PromptAttachment[]>
  ingestAttachment(input: IngestedFile): Promise<PromptAttachment | undefined>
  previewAttachment(uri: string): Promise<string | undefined>
  /** Open a pending text attachment's content in an untitled editor; false when unavailable. */
  openAttachmentText?(uri: string): Promise<boolean>
  readSessionAttachment(sessionId: string, image: MessageImageReference): Promise<string | undefined>
  releaseAttachments(uris: readonly string[]): Promise<void>
  captureEditorContext(kind: EditorContextKind, workspaceFolderId?: string): Promise<void>
  refreshEditorContext(workspaceFolderId?: string): Promise<void>
  previewEditorContext(contextRef: string): Promise<EditorContextPreview | undefined>
  releaseEditorContext(contextRefs: readonly string[]): Promise<void>
  refreshChanges(sessionId?: string): Promise<void>
  getChangeDetail(changeId: string): Promise<ChangeDetail | undefined>
  markChangeReviewed(changeId: string, reviewState: ChangeReviewState): Promise<ChangeSetFile | undefined>
  openChange(changeId: string): Promise<void>
  openChangeDiff(changeId: string): Promise<void>
  refreshTasks(sessionId?: string, includeCompleted?: boolean, scope?: TaskListScope): Promise<void>
  getTask(taskId: string): Promise<TaskSummary | undefined>
  stopTask(taskId: string, taskRevision: number): Promise<TaskSummary | undefined>
  answerTask(taskId: string, interactionId: string, answer: string): Promise<TaskSummary | undefined>
  refreshCheckpoints(sessionId?: string): Promise<void>
  createCheckpoint(label?: string): Promise<CheckpointSummary | undefined>
  previewCheckpoint(checkpointId: string): Promise<CheckpointPreview | undefined>
  deleteCheckpoint(checkpointId: string): Promise<void>
  restoreCheckpoint(
    checkpointId: string,
    previewId: string,
    conflictPolicy: CheckpointConflictPolicy,
  ): Promise<'completed' | 'partial' | undefined>
  refreshPromptTemplates(sessionId?: string, scope?: PromptTemplateScope): Promise<void>
  readPromptTemplate(templateId: string): Promise<PromptTemplate | undefined>
  insertPromptTemplate(
    templateId: string,
    variables?: Readonly<Record<string, string>>,
  ): Promise<PromptTemplateInsertion | undefined>
  createPromptTemplate(draft: PromptTemplateDraft): Promise<PromptTemplateSummary | undefined>
  updatePromptTemplate(
    templateId: string,
    patch: PromptTemplateUpdate,
  ): Promise<PromptTemplateSummary | undefined>
  deletePromptTemplate(templateId: string): Promise<void>
  setPromptMode(mode: PromptMode): Promise<boolean>
  listOpenFiles(): Promise<readonly OpenFileCandidate[]>
  attachOpenFile(
    candidateId: string,
    isCurrent: () => boolean,
  ): Promise<PromptAttachment | { readonly kind: 'context'; readonly contextRef: string } | undefined>
  rememberOpenFile(candidateId: string): void
  openLink(href: string): Promise<void>
  showInFolder(href: string): Promise<void>
  runtimeAction(action: 'install' | 'select' | 'copy-command' | 'open-docs' | 'show-output'): Promise<void>
  configureConnection(input: ConnectionConfigurationInput): Promise<void>
  checkDshUpdates(force?: boolean): Promise<DshUpdateSnapshot | undefined>
  installDshVersion(version: string): Promise<DshUpdateSnapshot | undefined>
  readSettings(): Promise<ExtensionSettingsSummary | undefined>
  readDshSettings(): Promise<DshSettingsSnapshot | undefined>
  openDshSettingsDocument(): Promise<void>
  openKeyboardShortcuts(): Promise<void>
  openExtensionSettings?(
    section?: 'all' | 'checkpoints' | 'connection' | 'completionCue' | 'runtime' | 'webUi' | 'editor',
  ): Promise<void>
  clearExternalCredentials?(): Promise<void>
  updateDshSetting(path: string, value: unknown, expectedRevision: number): Promise<void>
  unsetDshSetting(path: string, expectedRevision: number): Promise<void>
  mutateDshSettings(
    namespace: string,
    operations: readonly SettingsPathOperation[],
    expectedRevision: number,
  ): Promise<void>
  createCustomProvider(draft: CustomProviderDraft): Promise<CustomProviderCreateResult>
  configureProviderSecret(providerId: string, field: string): Promise<boolean>
  removeProviderSecret(providerId: string, field: string): Promise<void>
  /** Configure a plugin-owned credential without carrying the secret in the Webview. */
  configurePluginCredential(ref: string): Promise<boolean>
  removePluginCredential(ref: string): Promise<void>
  refreshModelCatalog(): Promise<void>
  /**
   * Re-read the active session's model directory. A refused read keeps the last
   * good directory and publishes the host's reason; this is the seat's retry.
   */
  refreshSessionModels(sessionId?: string): Promise<void>
  /** Discover provider models through the Host without carrying credentials in the Webview. */
  discoverModels(input: Omit<ModelDiscoveryInput, 'apiKey'>): Promise<readonly DiscoveredModel[]>
  /** Discover models for a new provider through a Host-only optional key prompt. */
  discoverCustomProviderModels(
    input: Omit<ModelDiscoveryInput, 'apiKey'>,
  ): Promise<readonly DiscoveredModel[]>
  /** Read the preset roster with the adapter's management and display capabilities. */
  loadPresetRoster(): Promise<AgentPresetRoster | undefined>
  /** Open one shipped preset's composition in the read-only viewer. */
  readPresetDocument(presetId: string): Promise<AgentPresetDocument | undefined>
  /** Copy one preset host-side; resolves to the created preset id. */
  copyPreset(from: string, presetId: string, name?: string): Promise<string | undefined>
  /** Delete a user preset; running sessions keep their mounted composition. */
  removePreset(presetId: string): Promise<void>
  /** Open a preset directory natively, or reveal its path. */
  openPresetDocument(presetId: string): Promise<AgentPresetLocation | undefined>
  /** Read the host's read-only plugin inventory; no mutation path exists. */
  loadPluginInventory(): Promise<PluginInventorySnapshot | undefined>
  /** Install once, retaining the same DSH request id when its reply is uncertain. */
  startPluginInstall(input: PluginInstallInput): Promise<void>
  /** Make one request-scoped cancellation attempt for the active install. */
  cancelPluginInstall(): Promise<void>
  /** Recover the active install result using its original request id. */
  recoverPluginInstall(): Promise<void>
  /** Lazily load one parent's subagent catalog level (`subagent.list`). */
  loadSubagentChildren(sessionId: string, signal?: AbortSignal): Promise<SubagentCatalog | undefined>
  /** Read one catalogued child agent's bounded sanitised flow projection (`flow.read`). */
  readAgentFlow(sessionId: string, signal?: AbortSignal): Promise<AgentFlowProjection | undefined>
  /** Read one selected flow node's bounded redacted payload from a child session (`flow.payload`). */
  readAgentFlowPayload(
    sessionId: string,
    sourceId: string,
    signal?: AbortSignal,
  ): Promise<AgentFlowPayload | undefined>
  /** Run the host-mediated save flow for one session (`session.export`). */
  exportSession(options: SessionExportOptions): Promise<void>
  /** Ask the Host to close every editor chat tab and make the side bar live again. */
  moveChatToSidebar(): Promise<void>
  /**
   * Ask the Host to show a session in the editor area. Used while the side bar
   * is handed off, when opening a session there would target a hidden chat.
   */
  openSessionInEditor(sessionId: string, title?: string): Promise<void>
  /** Run the client-owned `/moveto` command; the line never reaches DSH. */
  runMovetoCommand(line: string): Promise<MovetoOutcome>
  setDrawer(drawer: AppState['drawer']): void
}

export interface AppStore extends AppState, AppActions {
  getState(): AppState
  subscribe(listener: () => void, subscription?: StateSubscription<AppState>): () => void
  /** Wait for a structured turn end after observing its start in this Session. */
  watchSessionTurnEnd(sessionId: string): { readonly completion: Promise<void>; dispose(): void }
  dispose(): void
}

export interface ActiveSubagent {
  readonly entry: SubagentView
  readonly parentAvailable: boolean
  readonly workspaceId: string
}

export type StateSetter = (next: AppState | ((current: AppState) => AppState)) => void
