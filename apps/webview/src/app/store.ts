import { StateSubscriptions } from './store/state-subscriptions.js'
import type { AgentConfiguration, PromptMode, SubagentCatalog, SubagentView } from '@dsh-vscode/domain'
import { QuestionSettlements } from '@dsh-vscode/domain'
import type { FeatureRequest } from '@dsh-vscode/webview-protocol'
import { transcriptNodeSchema } from '@dsh-vscode/webview-protocol'
import type { TimelineNode } from '@dsh-vscode/timeline'
import { PluginInstallRecoveryController } from './plugin-install-recovery.js'
import { createAccountActions } from './store/account-actions.js'
import { createSettingsActions } from './store/settings-actions.js'
import { createSessionConfigurationController } from './store/session-configuration-controller.js'
import { createGlobalCatalogController } from './store/global-catalog-controller.js'
import { createRetryDelays } from './store/retry-delays.js'
import { createFeatureActions } from './store/feature-actions.js'
import { defineStateView, type StoreWithoutStateView } from './store/state-view.js'
import { createJobActions } from './store/job-actions.js'
import { withAvailableList } from './store/list-availability.js'
import { getVsCodeApi } from '../vscode-api.js'
import { translate } from '../i18n.js'
import { ProtocolClient } from './protocol-client.js'
import type { AppState, AppStore, StateSetter } from './store/types.js'
import { requestId } from './store/ids.js'
import { createPendingOpenBuffer } from './store/opening-state.js'
import { createGoalQueueActions } from './store/goal-queue-actions.js'
import { createSessionActions } from './store/session-actions.js'
import { createCommandDirectoryCache, readCommandList } from './store/command-directory.js'
import { refreshSessionModelDirectory } from './store/session-model-directory.js'
import { createDshUpdateActions } from './store/dsh-update.js'
import { createFeedbackCache } from './store/feedback-cache.js'
import { createFeedbackActions } from './store/feedback-actions.js'
import { createInteractionActions } from './store/interaction-actions.js'
import { QuestionReplies } from './store/question-replies.js'
import { createSessionCatalogActions } from './store/session-catalog-actions.js'
import { createSessionOpenController } from './store/session-open-controller.js'
import { createTurnWatchers } from './store/turn-watchers.js'
import { createSurfaceActions } from './store/surface-actions.js'
import { subscribeHostEvents } from './store/host-event-subscription.js'
import { createPromptActions } from './store/prompt-actions.js'
import { createHistoryActions } from './store/history-actions.js'
import { installTranscript, parseTranscript } from './store/transcript-state.js'
import { createSessionCreationActions } from './store/session-creation-actions.js'
import { createAppLifecycleActions } from './store/app-lifecycle-actions.js'
import { parseGoalViews, parseQueuedInputs } from './store/event-values.js'
import { createInitialState } from './store/initial-state.js'
import { readWebviewBootState } from './boot-state.js'
import {
  sameGoalList,
  sameQueuedInputList,
  sameSessionSummaryList,
  strictListValues,
} from './store/list-equality.js'
import { confirmPendingPrompts } from './store/pending-prompts.js'
import { normalizedModelSelection } from './store/model-catalog.js'
import { parsePluginInventory } from './store/plugin-parsers.js'
import { isSessionSummary, persistableDrafts, readPersistedWebviewState } from './store/session-guards.js'
import { draftSnapshot, subscribeDrafts } from './draft-store.js'
import { clearedActiveSession, type ProjectionSequenceIndex } from './store/session-projection.js'
import { refreshSessions, selectStartupSessionId } from './store/session-registry.js'
import { isSubagentView, parseSubagentCatalog } from './store/subagent.js'
import { object } from './store/unknown-record.js'

export type {
  ActiveSubagent,
  AppActions,
  AppState,
  AppStore,
  DshSettingsSnapshot,
  IngestedFile,
  OpenFileCandidate,
  ReferenceCandidate,
  WebviewBackendState,
} from './store/types.js'
export type { JobFollowState } from './store/job-follow.js'

// A transient session.open failure (request timeout, BACKEND_UNREACHABLE while
// the backend is still settling) leaves the panel without any conversation at
// all. Retry the open request a bounded number of times with a short backoff;
// the host marks definitive rejections with retryable: false and those surface
// to the error banner immediately.
const OPEN_RETRY_ATTEMPTS = 3
const OPEN_RETRY_BASE_DELAY_MS = 300

const isRetryableOpenFailure = (reason: unknown): boolean =>
  reason instanceof Error && (reason as { retryable?: unknown }).retryable === true

export function createAppStore(client = new ProtocolClient(getVsCodeApi())): AppStore {
  const vscodeApi = getVsCodeApi()
  let persistedWebviewState = readPersistedWebviewState(vscodeApi.getState())
  let composerPreferences = persistedWebviewState.composerPreferences ?? {}
  const savedDrafts = persistedWebviewState.drafts ?? {}
  let savedDraftsTaken = false
  let state = createInitialState(composerPreferences, readWebviewBootState())
  let disposed = false
  const questionSettlements = new QuestionSettlements()
  const retryDelays = createRetryDelays()
  // Projection values arrive from both the Alpha Session/follow stream and
  // the independent session/control stream. Keep their DSH cut outside the
  // public state so an older snapshot cannot overwrite a newer live value.
  const projectionSequences: ProjectionSequenceIndex = {
    perKey: new Map(),
    baselines: new Map(),
    queueBySession: new Map(),
    connectionIdentity: undefined,
  }
  const subscriptions = new StateSubscriptions<AppState>()
  const turnWatchers = createTurnWatchers({ isDisposed: () => disposed })
  // Acknowledgements are cumulative by revision, so a burst of streaming
  // patches only needs its newest revision. Send one request per session per
  // microtask instead of one RPC per patch.
  let pendingTranscriptAcks = new Map<string, number>()
  let transcriptAckScheduled = false
  const flushTranscriptAcks = (): void => {
    transcriptAckScheduled = false
    const acks = pendingTranscriptAcks
    pendingTranscriptAcks = new Map()
    if (disposed) return
    for (const [sessionId, revision] of acks)
      void client
        .request<unknown>({
          type: 'session.transcript.ack',
          requestId: requestId(),
          payload: { sessionId, revision },
        })
        .catch(() => undefined)
  }
  const acknowledgeTranscript = (sessionId: string, revision: number): void => {
    if ((pendingTranscriptAcks.get(sessionId) ?? 0) >= revision) return
    pendingTranscriptAcks.set(sessionId, revision)
    if (transcriptAckScheduled) return
    transcriptAckScheduled = true
    queueMicrotask(flushTranscriptAcks)
  }
  const setState: StateSetter = (next): void => {
    if (disposed) return
    let nextState = typeof next === 'function' ? next(state) : next
    if (nextState === state) return
    if (nextState.projections !== state.projections)
      for (const [id, values] of Object.entries(nextState.projections))
        if (values.userQuestions !== state.projections[id]?.userQuestions)
          questionSettlements.project(id, values.userQuestions)
    if (
      nextState.questions !== state.questions ||
      nextState.projections !== state.projections ||
      state.settledQuestionCalls !== questionSettlements.settledCalls()
    ) {
      const questions = nextState.questions.filter((question) => !questionSettlements.has(question))
      if (questions.length !== nextState.questions.length) nextState = { ...nextState, questions }
    }
    nextState = questionReplies.reconcile(nextState)
    const settledQuestionCalls = questionSettlements.settledCalls()
    if (nextState.settledQuestionCalls !== settledQuestionCalls)
      nextState = { ...nextState, settledQuestionCalls }
    const previousState = state
    const previousTranscript = state.transcript
    state =
      nextState.transcript !== undefined && nextState.transcript.sessionId !== nextState.activeSessionId
        ? { ...nextState, transcript: undefined }
        : nextState
    if (state.transcript !== undefined) {
      const active = state.activeSessionId
      const retained = Object.entries(state.projections).filter(([id]) => id === active)
      if (retained.length !== Object.keys(state.projections).length)
        state = { ...state, projections: Object.fromEntries(retained) }
      for (const index of [
        projectionSequences.perKey,
        projectionSequences.baselines,
        projectionSequences.queueBySession,
      ])
        for (const id of index.keys()) if (id !== active) index.delete(id)
    }
    if (state.transcript !== undefined && state.transcript !== previousTranscript)
      acknowledgeTranscript(state.transcript.sessionId, state.transcript.revision)
    // Publish installed Host state immediately; do not add a timer or frame wait.
    subscriptions.publish(previousState, state)
  }
  const questionReplies = new QuestionReplies(
    client,
    () => state,
    setState,
    questionSettlements,
    (sessionId) =>
      projectionSequences.perKey.get(sessionId)?.get('inbox') ?? projectionSequences.baselines.get(sessionId),
  )
  const feedbackCache = createFeedbackCache({ client, setState, getState: () => state })
  const invalidateFeedback = feedbackCache.invalidate
  const pluginInstallRecovery = new PluginInstallRecoveryController({
    featureRequest: <T>(request: FeatureRequest): Promise<T> => client.featureRequest<T>(request),
    requestId,
    onStateChange: (pluginInstallOperation, refreshCatalog) =>
      setState((current) => ({
        ...current,
        pluginInstallOperation,
        ...(refreshCatalog ? { pluginInventoryRevision: current.pluginInventoryRevision + 1 } : {}),
      })),
  })
  // Path-scoped feature routes accept only the VS Code folder the Host
  // resolved for the session; the DSH workspace id is a different namespace
  // and a session row without this value means no folder is open at all.
  const sessionWorkspaceFolderId = (sessionId: string): string | undefined => {
    const session = state.sessions.find((candidate) => candidate.id === sessionId)
    if (session?.workspaceFolderId !== undefined) return session.workspaceFolderId
    const subagent = state.activeSubagent
    if (subagent?.entry.id !== sessionId) return undefined
    // A catalog-resolved child has no workspace row of its own; its paths
    // belong to the parent session it was delegated from.
    return state.sessions.find((candidate) => candidate.id === subagent.entry.parentSessionId)
      ?.workspaceFolderId
  }
  let jobActivityCounter = 0
  let jobActivityBaseline = 0
  const jobActivityBySession = new Map<string, { readonly revision: number; readonly running: boolean }>()
  const getJobActivity = (
    sessionId: string,
  ): { readonly revision: number; readonly running: boolean } | undefined =>
    jobActivityBySession.get(sessionId)
  const getJobActivityRevision = (sessionId: string): number =>
    jobActivityBySession.get(sessionId)?.revision ?? jobActivityBaseline
  const getJobActivitySnapshot = (): number => jobActivityCounter
  const recordJobActivity = (sessionId: string, running: boolean): void => {
    const next = ++jobActivityCounter
    if (jobActivityBySession.has(sessionId)) jobActivityBySession.delete(sessionId)
    else if (jobActivityBySession.size >= 1_024) {
      const oldest = jobActivityBySession.keys().next().value
      if (oldest !== undefined) jobActivityBySession.delete(oldest)
    }
    jobActivityBySession.set(sessionId, { revision: next, running })
  }
  let statusCounter = 0
  let statusBaseline = 0
  const statusRevisionBySession = new Map<string, number>()
  const getStatusRevision = (sessionId: string): number =>
    statusRevisionBySession.get(sessionId) ?? statusBaseline
  const getStatusSnapshot = (): number => statusCounter
  const advanceStatusRevision = (sessionId: string): void => {
    const next = ++statusCounter
    if (statusRevisionBySession.has(sessionId)) statusRevisionBySession.delete(sessionId)
    else if (statusRevisionBySession.size >= 1_024) {
      const oldest = statusRevisionBySession.keys().next().value
      if (oldest !== undefined) statusRevisionBySession.delete(oldest)
    }
    statusRevisionBySession.set(sessionId, next)
  }
  let refreshVersion = 0
  let catalogRefreshVersion = 0
  const resetLiveSessionRevisions = (): void => {
    // A new baseline invalidates the whole roster read, including workspace metadata.
    catalogRefreshVersion = ++refreshVersion
    jobActivityBaseline = ++jobActivityCounter
    jobActivityBySession.clear()
    statusBaseline = ++statusCounter
    statusRevisionBySession.clear()
    initialDirectory = undefined
  }
  const accountActions = createAccountActions({ client, getState: () => state, setState })
  const jobActions = createJobActions({
    client,
    getState: () => state,
    setState,
    getJobActivityRevision,
  })
  const featureActions = createFeatureActions({
    client,
    getState: () => state,
    setState,
    sessionWorkspaceFolderId,
  })
  const persistWebviewState = (overrides: { readonly activeSessionId?: string } = {}): void => {
    if (disposed) return
    const activeSessionId = state.surface?.sessionId ?? overrides.activeSessionId ?? state.activeSessionId
    // Until the composer has taken the saved drafts, keep them in the state.
    const drafts = persistableDrafts(
      savedDraftsTaken ? draftSnapshot() : { ...savedDrafts, ...draftSnapshot() },
    )
    persistedWebviewState = {
      version: 1,
      composerPreferences,
      ...(activeSessionId === undefined ? {} : { activeSessionId }),
      ...(Object.keys(drafts).length === 0 ? {} : { drafts }),
    }
    vscodeApi.setState(persistedWebviewState)
  }
  // Unsent composer text survives a rebuilt Webview (window reload, moving the
  // view). Writes are batched while typing and flushed when the page goes away.
  let draftPersistTimer: ReturnType<typeof setTimeout> | undefined
  const flushDrafts = (): void => {
    if (draftPersistTimer !== undefined) clearTimeout(draftPersistTimer)
    draftPersistTimer = undefined
    persistWebviewState()
  }
  const unsubscribeDrafts = subscribeDrafts(() => {
    if (disposed || draftPersistTimer !== undefined) return
    draftPersistTimer = setTimeout(flushDrafts, 300)
  })
  const flushOnHide = (): void => {
    if (draftPersistTimer !== undefined) flushDrafts()
  }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', flushOnHide)
  const rememberComposerConfiguration = (configuration: AgentConfiguration): void => {
    if (disposed) return
    const model = normalizedModelSelection(configuration.model)
    const rememberedModel = model ?? composerPreferences.model
    composerPreferences = {
      ...composerPreferences,
      ...(rememberedModel === undefined ? {} : { model: rememberedModel }),
    }
    persistWebviewState()
  }
  const callbacks: { openCreatedSession?: (sessionId: string) => Promise<void> } = {}
  let archivedLoadVersion = 0
  let goalActivationAvailable = false
  let queueReadGeneration = 0
  let goalReadGeneration = 0
  let openVersion = 0
  let sessionModelDirectoryGeneration = 0
  let pendingSessionRevision = 0
  let pendingSend: { readonly revision: number; readonly promise: Promise<void> } | undefined
  const {
    nextConfigurationGeneration,
    isConfigurationGenerationCurrent,
    nextPresetRosterGeneration,
    isPresetRosterCurrent,
  } = createSessionConfigurationController()
  const globalCatalogs = createGlobalCatalogController({
    client,
    setState,
    isDisposed: () => disposed,
    nextPresetRosterGeneration,
    isPresetRosterCurrent,
  })

  const refreshLiveGoals = async (force = false): Promise<void> => {
    const sessionId = state.activeSessionId
    if (sessionId === undefined || (!force && !goalActivationAvailable)) return
    const generation = ++goalReadGeneration
    const version = openVersion
    try {
      const goals = parseGoalViews(
        await client.request<unknown>({ type: 'goal.list', requestId: requestId(), payload: { sessionId } }),
      )
      if (
        !disposed &&
        version === openVersion &&
        generation === goalReadGeneration &&
        state.activeSessionId === sessionId &&
        goals !== undefined
      )
        setState((current) => {
          const available = withAvailableList(current, 'goals')
          return sameGoalList(available.goals, goals) ? available : { ...available, goals }
        })
    } catch {
      /* Durable goal state remains available; the next live edge retries. */
    }
  }

  // Claims the "most recent view request" slot for opens that have to await a
  // catalog read before they can claim `openVersion`.
  let openIntent = 0
  const refreshSessionModelDirectoryForSession = (sessionId: string): Promise<void> => {
    // This store projects one active session's catalog. An off-screen refresh
    // has nowhere useful to merge and must not retire that active session's
    // pending directory read.
    if (state.activeSessionId !== sessionId) return Promise.resolve()
    const generation = ++sessionModelDirectoryGeneration
    const version = openVersion
    return refreshSessionModelDirectory(
      client,
      setState,
      sessionId,
      () => !disposed && version === openVersion && generation === sessionModelDirectoryGeneration,
    )
  }
  // A newly-created store has not yet made its one automatic session choice.
  // Keep that decision pending when the first registry snapshot is empty: the
  // DSH workspace/session registries can publish in adjacent turns.
  let startupRestorePending = true
  let startupRestoreArmed = false
  const editorStartup = {
    deferred: false,
    pending: state.surface?.kind === 'editor' && state.surface.sessionId !== undefined,
  }
  let initialEditorOpen: Promise<void> | undefined
  let initialDirectory: { version: number; task: Promise<void> } | undefined
  let startupRestorePromise: Promise<void> | undefined
  const pendingOpenBuffer = createPendingOpenBuffer((sessionId) => {
    // A failed switch can leave the previous conversation visible. Its
    // control state did not participate in the failed target's overflow.
    if ((state.activeSubagent?.entry.id ?? state.activeSessionId) === sessionId) void resubscribeActiveView()
  })
  const commandDirectory = createCommandDirectoryCache((sessionId) => readCommandList(client, sessionId))
  const loadCommandDirectory = (
    sessionId: string,
    force?: boolean,
  ): ReturnType<typeof commandDirectory.load> => commandDirectory.load(sessionId, force)
  const refreshCommands = async (
    sessionId: string | undefined = state.activeSessionId,
    force = false,
  ): Promise<void> => {
    if (disposed || sessionId === undefined) return
    const commands = await loadCommandDirectory(sessionId, force)
    if (commands === undefined) return
    setState((current) =>
      current.activeSessionId === sessionId && current.commands !== commands
        ? { ...current, commands }
        : current,
    )
  }
  const subagentCatalogReads = new Map<string, object>()
  const loadSubagentCatalog = async (
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<SubagentCatalog | undefined> => {
    try {
      return parseSubagentCatalog(
        await client.request<unknown>(
          {
            type: 'subagent.list',
            requestId: requestId(),
            payload: { sessionId },
          },
          signal,
        ),
      )
    } catch {
      // Catalog discovery is an optional header surface. Keep the conversation
      // usable on a transient read failure, but never adopt a partial answer.
      return undefined
    }
  }
  // Only reads that publish shared state compete for the latest result.
  // Explicit navigation must still receive its own response.
  const beginCatalogPublication = (sessionId: string): (() => boolean) => {
    const read = {}
    const { connectionEpoch, backend } = state
    subagentCatalogReads.delete(sessionId)
    subagentCatalogReads.set(sessionId, read)
    if (subagentCatalogReads.size > 1_024) {
      const oldest = subagentCatalogReads.keys().next().value
      if (oldest !== undefined) subagentCatalogReads.delete(oldest)
    }
    return () =>
      !disposed &&
      subagentCatalogReads.get(sessionId) === read &&
      state.connectionEpoch === connectionEpoch &&
      state.backend.kind === backend.kind
  }
  const loadCurrentSubagentCatalog = async (sessionId: string): Promise<SubagentCatalog | undefined> => {
    const current = beginCatalogPublication(sessionId)
    const catalog = await loadSubagentCatalog(sessionId)
    return current() ? catalog : undefined
  }
  const refresh = async (includeCatalogs = true): Promise<void> => {
    if (disposed) return
    const version = ++refreshVersion
    if (includeCatalogs) catalogRefreshVersion = version
    // Session/workspace visibility is enough to choose the startup session.
    // Global providers, models, and presets are merged in the background so
    // their latency cannot delay opening the conversation.
    await refreshSessions(
      client,
      setState,
      // Directory invalidations cannot invalidate a concurrent global catalog
      // read. Catalogs have their own connection/generation guards.
      includeCatalogs ? () => globalCatalogs.refreshAll(() => !disposed) : () => Promise.resolve(),
      () => !disposed && version === refreshVersion,
      false,
      {
        getJobActivitySnapshot,
        getJobActivity,
        getStatusSnapshot,
        getStatusRevision,
      },
    )
    if (disposed || version !== refreshVersion) return
    // The first session.list can legitimately be an empty projection while a
    // workspace attach is still being committed. Retry the automatic restore
    // after every authoritative refresh until a session has been opened.
    if (startupRestoreArmed) void attemptStartupRestore().catch(() => undefined)
    // The command directory is also advisory during startup. The session
    // opener starts the same deduplicated load for the active session, while
    // keeping slow command/skill providers off the first-paint critical path.
    void refreshCommands().catch(() => undefined)
  }
  /**
   * The switcher's archived section is a recovery surface, so it is fetched
   * on demand instead of riding every refresh. A refused answer propagates:
   * an empty list would claim the host holds no archived sessions.
   */
  const loadArchivedSessions = async (): Promise<void> => {
    if (disposed) return
    const version = ++archivedLoadVersion
    const { connectionEpoch, archivedSessionIds } = state
    const result = await client.request<unknown>({
      type: 'session.list',
      requestId: requestId(),
      payload: { archived: true },
    })
    if (disposed || version !== archivedLoadVersion || state.connectionEpoch !== connectionEpoch) return
    const sessions = strictListValues(object(result)?.items, isSessionSummary)
    if (sessions === undefined) return
    setState((current) => {
      // A newer archive snapshot or a local mutation can finish while this list is in flight.
      const archiveIds =
        archivedSessionIds === current.archivedSessionIds ? undefined : new Set(current.archivedSessionIds)
      const rows = archiveIds === undefined ? sessions : sessions.filter(({ id }) => archiveIds.has(id))
      return sameSessionSummaryList(current.archivedSessions, rows)
        ? current
        : { ...current, archivedSessions: rows }
    })
  }
  const applyBusyEnter = (values: Readonly<Record<string, unknown>>): void => {
    const conversation = object(values['ui-conversation'])
    const busyEnter = conversation?.busyEnter
    if (busyEnter === 'queue' || busyEnter === 'steer')
      setState((current) => (current.busyEnter === busyEnter ? current : { ...current, busyEnter }))
  }
  const rememberPromptMode = (promptMode: PromptMode): void => {
    composerPreferences = { ...composerPreferences, promptMode }
    persistWebviewState()
  }
  const rememberOpenFilePreference = (openFileId: string): void => {
    composerPreferences = { ...composerPreferences, openFileId }
    persistWebviewState()
  }
  const { executeCommandRequest, sendUserTurn } = createPromptActions({
    client,
    getState: () => state,
    rememberPromptMode,
    setState,
  })
  // Recovery owns its retry budget, including the workspace-projection race.
  // Explicit user opens retain the normal request-level retry policy.
  const requestSessionOpen = async (
    sessionId: string,
    version: number,
    recovery: boolean,
  ): Promise<unknown> => {
    const attempts = recovery ? 1 : OPEN_RETRY_ATTEMPTS
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await client.request<unknown>({
          type: 'session.open',
          requestId: requestId(),
          payload: { sessionId },
        })
      } catch (reason) {
        if (attempt >= attempts || version !== openVersion || !isRetryableOpenFailure(reason)) throw reason
        if (!(await retryDelays.wait(OPEN_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)))) throw reason
        // A newer open() owns the panel now; do not re-request the stale one.
        if (version !== openVersion) throw reason
      }
    }
  }
  /**
   * A subagent child is a view onto its parent's catalog, never a root session:
   * its follow-up prompt, Stop, lineage header, and one-shot read-only guard all
   * key off `activeSubagent`. The registry projection does name children (the
   * drawer, mention links, and lineage entries rely on that), so any path that
   * asks to open one — a reload restoring the persisted view, a session mention,
   * a lineage hop, a task row — has to be presented through the catalog the
   * subagent view is built from. When the catalog no longer lists the child, the
   * nearest ancestor that it does list is the only place the transcript is still
   * reachable from.
   */
  const resolveSubagentOpen = async (
    sessionId: string,
    knownParentSessionId?: string,
  ): Promise<
    | { readonly kind: 'subagent'; readonly entry: SubagentView; readonly parentAvailable: boolean }
    | { readonly kind: 'session'; readonly sessionId: string }
  > => {
    const visited = new Set<string>([sessionId])
    let target = sessionId
    let parentHint = knownParentSessionId
    for (;;) {
      const summary = state.sessions.find((session) => session.id === target)
      const parentSessionId =
        parentHint ?? (summary?.origin === 'subagent' ? summary.parentSessionId : undefined)
      parentHint = undefined
      if (parentSessionId === undefined) break
      const catalog = await loadSubagentCatalog(parentSessionId)
      // A diagnostic entry is not presentable: `isSubagentView` keeps the climb
      // going so those stay unreachable rather than half-openable.
      const entry = catalog?.entries.find(
        (candidate): candidate is SubagentView => isSubagentView(candidate) && candidate.id === target,
      )
      if (catalog !== undefined && entry !== undefined)
        return { kind: 'subagent', entry, parentAvailable: catalog.parentAvailable }
      if (knownParentSessionId !== undefined) throw new Error(translate('app.error.openSubagent'))
      // Malformed lineage must not walk forever; fall back to the named session.
      if (visited.has(parentSessionId)) return { kind: 'session', sessionId }
      visited.add(parentSessionId)
      target = parentSessionId
    }
    return { kind: 'session', sessionId: target }
  }
  const { open, openSubagent } = createSessionOpenController({
    client,
    getState: () => state,
    setState,
    getComposerPreferences: () => composerPreferences,
    projectionSequences,
    pendingOpenBuffer,
    featureActions,
    jobActions,
    feedbackCache,
    commandDirectory,
    requestSessionOpen,
    resolveSubagentOpen,
    loadCommandDirectory,
    loadSubagentCatalog,
    loadCurrentSubagentCatalog,
    sessionWorkspaceFolderId,
    persistWebviewState,
    nextOpenIntent: () => ++openIntent,
    getOpenIntent: () => openIntent,
    nextOpenVersion: () => ++openVersion,
    getOpenVersion: () => openVersion,
    nextSessionModelDirectoryGeneration: () => ++sessionModelDirectoryGeneration,
    getSessionModelDirectoryGeneration: () => sessionModelDirectoryGeneration,
    getGoalReadGeneration: () => goalReadGeneration,
    getJobActivity,
    getJobActivityRevision,
    nextQueueReadGeneration: () => ++queueReadGeneration,
    getQueueReadGeneration: () => queueReadGeneration,
    setGoalActivationAvailable: () => {
      goalActivationAvailable = true
    },
    clearStartupRestorePending: () => {
      startupRestorePending = false
    },
  })
  /**
   * A replacement DSH process starts with no follow subscriptions of its own.
   * Whatever the user is looking at has to be re-baselined against the new
   * process, or the conversation silently stops receiving model and tool
   * events while the shell reports a healthy connection.
   *
   * `connected` is published before the replacement process has committed its
   * workspace projection, so the re-baseline can be rejected outright with the
   * definitive `retryable: false` answer `requireCurrentWorkspaceSession` gives
   * a session that is not (yet) part of the current workspace — the same race a
   * cold start recovers from by re-arming its restore. Retry it here with the
   * same bounded backoff, and stop as soon as the user looks at something else
   * so the panel never jumps back to the view that failed.
   */
  let activeViewResubscribeTask: Promise<void> | undefined
  let activeViewResubscribeTarget: string | undefined
  let activeViewResubscribeIntent: number | undefined
  const resubscribeActiveView = (): Promise<void> => {
    if (disposed) return Promise.resolve()
    const currentSubagent = state.activeSubagent
    const currentSessionId = currentSubagent === undefined ? state.activeSessionId : currentSubagent.entry.id
    if (currentSessionId === undefined) return Promise.resolve()
    const epoch = state.connectionEpoch
    let intent = openIntent
    const targetKey = JSON.stringify([
      epoch,
      currentSubagent === undefined ? 'session' : 'subagent',
      currentSessionId,
      currentSubagent?.parentAvailable,
    ])
    const stillCurrent = (): boolean =>
      !disposed &&
      state.connectionEpoch === epoch &&
      openIntent === intent &&
      (currentSubagent === undefined
        ? state.activeSubagent === undefined && state.activeSessionId === currentSessionId
        : state.activeSubagent?.entry.id === currentSessionId &&
          state.activeSubagent.parentAvailable === currentSubagent.parentAvailable)
    if (
      activeViewResubscribeTask !== undefined &&
      activeViewResubscribeTarget === targetKey &&
      activeViewResubscribeIntent === openIntent
    )
      return activeViewResubscribeTask
    const task = (async (): Promise<void> => {
      for (let attempt = 1; ; attempt += 1) {
        if (!stillCurrent()) return
        const subagent = currentSubagent
        const sessionId = currentSessionId
        try {
          const opening =
            subagent === undefined
              ? open(sessionId, { recovery: true })
              : openSubagent(subagent.entry, subagent.parentAvailable)
          intent = openIntent
          activeViewResubscribeIntent = intent
          await opening
          return
        } catch {
          if (attempt >= OPEN_RETRY_ATTEMPTS || !stillCurrent()) return
          if (!(await retryDelays.wait(OPEN_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)))) return
        }
      }
    })().finally(() => {
      if (activeViewResubscribeTask === task) {
        activeViewResubscribeTask = undefined
        activeViewResubscribeTarget = undefined
        activeViewResubscribeIntent = undefined
      }
    })
    activeViewResubscribeIntent = openIntent
    activeViewResubscribeTarget = targetKey
    activeViewResubscribeTask = task
    return task
  }
  let transcriptRecovery: { readonly key: string; readonly task: Promise<void> } | undefined
  const recoverTranscriptView = (): Promise<void> => {
    const sessionId = state.activeSessionId
    if (disposed || sessionId === undefined) return Promise.resolve()
    const epoch = state.connectionEpoch,
      version = openVersion
    const key = JSON.stringify([epoch, sessionId, version])
    if (transcriptRecovery?.key === key) return transcriptRecovery.task
    const stillCurrent = (): boolean =>
      !disposed &&
      state.connectionEpoch === epoch &&
      openVersion === version &&
      state.activeSessionId === sessionId
    const task = (async () => {
      for (let attempt = 1; attempt <= 3 && stillCurrent(); attempt++) {
        try {
          const result = await client.request<unknown>({
            type: 'session.transcript.resync',
            requestId: requestId(),
            payload: { sessionId },
          })
          if (!stillCurrent()) return
          const transcript = parseTranscript(object(result)?.transcript)
          if (transcript.sessionId !== sessionId) return
          setState((current) => installTranscript(current, transcript))
          return
        } catch {
          if (attempt >= 3 || !stillCurrent() || !(await retryDelays.wait(250 * 2 ** (attempt - 1)))) return
        }
      }
    })().finally(() => {
      if (transcriptRecovery?.task === task) transcriptRecovery = undefined
    })
    transcriptRecovery = { key, task }
    return task
  }
  const reopenActiveView = (): void => {
    void resubscribeActiveView()
    // A bound editor needs no directory to choose a session. Let its history
    // request use the connection before issuing the startup catalog fan-out.
    if (editorStartup.pending) return
    // The replacement process may expose a different catalog entirely; the
    // session switcher has to reflect that backend, not the previous one.
    const task = refresh()
    if (!startupRestoreArmed) initialDirectory = { version: refreshVersion, task }
  }
  let editorReplacementVersion = 0
  let appliedEditorReplacement = 0
  const openCreatedSession = async (sessionId: string): Promise<void> => {
    if (state.surface?.kind === 'editor') {
      const replacement = ++editorReplacementVersion
      const intent = openIntent
      let result: unknown
      try {
        result = await client.request<unknown>({
          type: 'surface.openInEditor',
          requestId: requestId(),
          payload: { sessionId, replaceCurrent: true },
        })
      } catch (error) {
        if (openIntent !== intent && object(error)?.code === 'REQUEST_CANCELLED') return
        throw error
      }
      if (disposed || replacement < appliedEditorReplacement || object(result)?.rebound === false) return
      appliedEditorReplacement = replacement
      if (state.surface?.sessionId !== sessionId) {
        // Binding is already committed. Retire the previous conversation even
        // if the new session history needs a retry, and persist the new owner.
        void featureActions.discardEditorContextForSessionSwitch(sessionId)
        setState((current) => ({
          ...current,
          ...clearedActiveSession(current, current.activeSessionId ?? ''),
          transcript: undefined,
          surface: { kind: 'editor', sessionId },
        }))
        persistWebviewState()
      }
      await open(sessionId)
    } else await openSession(sessionId)
  }
  callbacks.openCreatedSession = openCreatedSession
  // Surface identity arrives on the same generic event channel as the domain
  // traffic. The Host assigns it (never the Webview), and an editor assignment
  // opens its bound session through the ordinary open path above.
  const surfaceActions = createSurfaceActions({
    client,
    getState: () => state,
    setState,
    openSession: (id, options) => {
      const task = open(id, options)
      if (editorStartup.pending) initialEditorOpen = task
      return task
    },
  })
  const unsubscribeHostEvents = subscribeHostEvents({
    editorStartup,
    questionSettlements,
    questionReplies,
    accountActions,
    callbacks,
    client,
    commandDirectory,
    featureActions,
    getState: () => state,
    invalidateFeedback,
    invalidateJobFollow: jobActions.invalidateAfterControlLoss,
    lifecycle: {
      invalidateGlobalCatalogs: globalCatalogs.invalidate,
      retireSessionReads: () => {
        openVersion += 1
        openIntent += 1
        sessionModelDirectoryGeneration += 1
        pendingOpenBuffer.clear()
        commandDirectory.invalidate()
        invalidateFeedback()
      },
      clearStartupRestorePending: () => {
        startupRestorePending = false
      },
      getOpenVersion: () => openVersion,
      incrementGoalReadGeneration: () => {
        goalReadGeneration += 1
      },
      recordJobActivity,
      advanceStatusRevision,
      resetLiveSessionRevisions,
      isDisposed: () => disposed,
      setGoalActivationAvailable: (available) => {
        goalActivationAvailable = available
      },
    },
    loadSubagentCatalog: loadCurrentSubagentCatalog,
    pendingOpenBuffer,
    pluginInstallRecovery,
    projectionSequences,
    refresh,
    refreshSessionDirectory: () => refresh(false),
    refreshModelCatalog: globalCatalogs.refreshModels,
    refreshCommands,
    refreshLiveGoals,
    refreshSessionModelDirectoryForSession,
    reopenActiveView,
    resubscribeActiveView: recoverTranscriptView,
    setState,
    surfaceActions,
    turnWatchers,
  })
  const attemptStartupRestore = (): Promise<void> => {
    // An editor surface is bound to one session: its assignment opens that
    // session, and the side bar's "remembered/last session" choice must never
    // load a different conversation into the tab.
    if (
      disposed ||
      state.backend.kind !== 'connected' ||
      state.surface?.kind === 'editor' ||
      !startupRestorePending ||
      state.activeSessionId !== undefined
    )
      return Promise.resolve()
    if (startupRestorePromise !== undefined) return startupRestorePromise
    const sessionId = selectStartupSessionId(
      state.sessions,
      state.workspaces,
      state.archivedSessionIds,
      persistedWebviewState.activeSessionId,
    )
    if (sessionId === undefined) return Promise.resolve()
    const restore = open(sessionId, { startup: true })
      .then(() => {
        if (state.activeSessionId === sessionId) startupRestorePending = false
      })
      .finally(() => {
        if (startupRestorePromise === restore) startupRestorePromise = undefined
      })
    startupRestorePromise = restore
    return restore
  }
  const { checkDshUpdates, installDshVersion } = createDshUpdateActions({ client, setState })
  const lifecycleActions = createAppLifecycleActions({
    attemptStartupRestore,
    checkDshUpdates,
    client,
    getState: () => state,
    isEditorSurface: () => state.surface?.kind === 'editor',
    invalidateFeedback,
    markStartupRestoreArmed: () => {
      startupRestoreArmed = true
      editorStartup.pending = false
    },
    refreshStartup: async () => {
      if (initialEditorOpen !== undefined) {
        const version = refreshVersion
        const opening = initialEditorOpen
        initialEditorOpen = undefined
        // Surface actions report the failure. Keep the directory usable for
        // recovery unless a reconnect already replaced the startup snapshot.
        // A bound editor can finish initialization before its history arrives.
        void opening
          .catch(() => undefined)
          .then(async () => {
            if (disposed || catalogRefreshVersion > version) return
            if (state.editorVisible === false) editorStartup.deferred = true
            // A membership event refreshed only the directory while history loaded.
            else if (version !== refreshVersion) await globalCatalogs.refreshAll(() => !disposed)
            else await refresh()
          })
          .catch(() => undefined)
        return
      }
      // An explicit open already has a destination. Keep a second directory
      // read for automatic sidebar restore, which can race workspace attach.
      const pending = initialDirectory
      initialDirectory = undefined
      const explicitOpen =
        state.surface?.kind === 'editor' || (state.surface?.kind === 'sidebar' && !startupRestorePending)
      if (explicitOpen && pending?.version === refreshVersion) {
        await pending.task
        if (disposed || pending.version !== refreshVersion || state.sessionDirectoryStatus === 'ready') return
      }
      await refresh()
    },
    refresh,
  })
  const settingsActions = createSettingsActions({
    client,
    getState: () => state,
    setState,
    refreshModelCatalog: globalCatalogs.refreshModels,
    applyBusyEnter,
    nextPresetRosterGeneration,
    isPresetRosterCurrent,
  })
  const feedbackActions = createFeedbackActions({ client, setState, getState: () => state, feedbackCache })
  const interactionActions = createInteractionActions(client, setState, () => state, questionSettlements)
  const sessionCatalogActions = createSessionCatalogActions({
    client,
    getState: () => state,
    setState,
    refresh,
    open: (sessionId) => openSession(sessionId),
    loadArchivedSessions,
    nextOpenIntent: () => ++openIntent,
    currentOpenIntent: () => openIntent,
    isOpenIntentCurrent: (intent) => intent === openIntent,
  })
  const { loadOlderHistory } = createHistoryActions({
    client,
    getState: () => state,
    setState,
  })
  const sessionCreationActions = createSessionCreationActions({
    client,
    clearStartupRestorePending: () => {
      startupRestorePending = false
    },
    discardEditorContextForSessionSwitch: (sessionId) =>
      featureActions.discardEditorContextForSessionSwitch(sessionId),
    getComposerPreferences: () => composerPreferences,
    getOpenIntent: () => openIntent,
    getPendingSend: () => pendingSend,
    getPendingSessionRevision: () => pendingSessionRevision,
    getState: () => state,
    nextOpenIntent: () => ++openIntent,
    nextOpenVersion: () => ++openVersion,
    nextPendingSessionRevision: () => ++pendingSessionRevision,
    openSession: openCreatedSession,
    persistWebviewState: () => persistWebviewState(),
    rememberComposerConfiguration,
    refresh: () => refresh(false),
    sendUserTurn,
    setPendingSend: (pending) => {
      pendingSend = pending
    },
    setState,
    stopJobsBeforeSessionOpen: () => jobActions.stopBeforeSessionOpen(),
  })
  const sessionActions = createSessionActions({
    client,
    getState: () => state,
    setState,
    executeCommandRequest,
    sendUserTurn,
    runMovetoCommand: surfaceActions.methods.runMovetoCommand,
    refreshCommands: (sessionId) => refreshCommands(sessionId),
    refreshSessionModelDirectoryForSession,
    rememberComposerConfiguration,
    rememberPromptMode,
    rememberOpenFileId: rememberOpenFilePreference,
    nextConfigurationGeneration,
    isConfigurationGenerationCurrent,
  })
  const goalQueueActions = createGoalQueueActions({
    client,
    getState: () => state,
    refreshGoals: () => refreshLiveGoals(true),
  })

  /**
   * Editor tabs stay bound to their session; picking another session there
   * opens its own tab. The sidebar always navigates locally, independently of
   * how many editor tabs exist.
   */
  const openSessionInEditor = (sessionId: string, title?: string): Promise<void> => {
    if (state.surface?.kind === 'editor') openIntent += 1
    return surfaceActions.methods.openSessionInEditor(sessionId, title)
  }
  const openSession = (sessionId: string): Promise<void> => {
    if (state.surface?.kind === 'editor') {
      if (state.surface.sessionId !== sessionId) return openSessionInEditor(sessionId)
      if (state.surface.parentSessionId !== undefined)
        return open(sessionId, { parentSessionId: state.surface.parentSessionId })
    }
    return open(sessionId)
  }
  const openSubagentInEditor = async (entry: SubagentView): Promise<void> => {
    if (entry.mode === 'external') throw new Error(translate('subagents.externalUnavailable'))
    const title = [entry.name, entry.label?.trim()].filter(Boolean).join(' · ')
    await openSessionInEditor(entry.id, title || undefined)
  }
  const store: StoreWithoutStateView = {
    ...accountActions.methods,
    ...jobActions.methods,
    ...featureActions.methods,
    ...surfaceActions.methods,
    openSession,
    openSessionInEditor,
    ...settingsActions,
    ...feedbackActions,
    ...interactionActions,
    ...sessionCatalogActions,
    ...sessionCreationActions,
    get sessionRestore() {
      return state.sessionRestore === true
    },
    get feedbackUnavailable() {
      return state.feedbackUnavailable ?? false
    },
    get unavailableLists() {
      return state.unavailableLists ?? []
    },
    getState: () => state,
    subscribe: (listener, keys) =>
      disposed ? () => undefined : subscriptions.subscribe(listener, state, keys),
    responseRendered: async (sessionId, turn, focused) => {
      const result = await client.request<{ bell?: unknown }>({
        type: 'surface.responseRendered',
        requestId: requestId(),
        payload: { sessionId, turn, ...(focused === undefined ? {} : { focused }) },
      })
      return result?.bell === true
    },
    reportSurfaceFocus: async (focused) => {
      await client.request({
        type: 'surface.focus',
        requestId: requestId(),
        payload: { focused },
      })
    },
    watchSessionTurnEnd: (sessionId) => turnWatchers.watch(sessionId),
    ...lifecycleActions,
    refreshSessions: refresh,
    refreshCommands: (sessionId) => refreshCommands(sessionId),
    refreshSessionModels: async (sessionId) => {
      const target = sessionId ?? state.activeSessionId
      if (target === undefined) return
      await refreshSessionModelDirectoryForSession(target)
    },
    loadOlderHistory,
    navigateTranscript: async (direction) => {
      const window = state.transcript
      if (window === undefined) return
      const result = await client.request<unknown>({
        type: 'session.transcript.navigate',
        requestId: requestId(),
        payload: { sessionId: window.sessionId, revision: window.revision, direction },
      })
      setState((current) => installTranscript(current, parseTranscript(result)))
    },
    openTranscriptContent: async (nodeId) => {
      const window = state.transcript
      if (window === undefined) return
      await client.request<unknown>({
        type: 'session.transcript.openContent',
        requestId: requestId(),
        payload: { sessionId: window.sessionId, revision: window.revision, nodeId },
      })
    },
    loadTranscriptNode: async (nodeId, signal) => {
      const window = state.transcript
      if (window === undefined) throw new Error('Transcript content is unavailable.')
      const epoch = state.connectionEpoch
      const result = await client.request<{ readonly node?: unknown }>(
        {
          type: 'session.transcript.node',
          requestId: requestId(),
          payload: { sessionId: window.sessionId, revision: window.revision, nodeId },
        },
        signal,
      )
      if (
        signal?.aborted === true ||
        state.connectionEpoch !== epoch ||
        state.transcript?.sessionId !== window.sessionId ||
        state.transcript.historical !== window.historical ||
        (window.historical && state.transcript.revision !== window.revision)
      )
        throw new Error('Transcript view has changed.')
      const node = transcriptNodeSchema.parse(result?.node) as TimelineNode
      if (node.id !== nodeId) throw new Error('Unexpected transcript node.')
      return node
    },
    loadTranscriptContent: async (nodeId) => {
      const window = state.transcript
      if (window === undefined) throw new Error('Transcript content is unavailable.')
      const version = openVersion
      const epoch = state.connectionEpoch
      const result = await client.request<{ readonly content?: unknown }>({
        type: 'session.transcript.content',
        requestId: requestId(),
        payload: { sessionId: window.sessionId, revision: window.revision, nodeId },
      })
      if (
        disposed ||
        openVersion !== version ||
        state.connectionEpoch !== epoch ||
        state.transcript?.sessionId !== window.sessionId ||
        state.transcript.historical !== window.historical ||
        (window.historical && state.transcript.revision !== window.revision)
      )
        throw new DOMException('Transcript view has changed.', 'AbortError')
      if (typeof result?.content !== 'string') throw new Error('Transcript content is unavailable.')
      return result.content
    },
    dismissPendingPrompt: (id) => {
      setState((current) => {
        const pending = current.pendingPrompts
        if (pending === undefined || !pending.some((prompt) => prompt.id === id)) return current
        return { ...current, pendingPrompts: pending.filter((prompt) => prompt.id !== id) }
      })
    },
    forgetDirectPromptRequests: (ids) => {
      if (ids.length === 0) return
      const dropped = new Set(ids)
      setState((current) => ({
        ...current,
        directPromptRequestIds: (current.directPromptRequestIds ?? []).filter((id) => !dropped.has(id)),
        directPromptReceipts: (current.directPromptReceipts ?? []).filter(
          (entry) => entry.rpcId === undefined || !dropped.has(entry.rpcId),
        ),
      }))
    },
    refreshQueue: async (sessionId) => {
      const generation = ++queueReadGeneration
      const version = openVersion
      const epoch = state.connectionEpoch
      const before = state.queue
      const active = state.activeSessionId
      const sequence = projectionSequences.queueBySession.get(sessionId)
      const result = await client.request<unknown>({
        type: 'session.queue.list',
        requestId: requestId(),
        payload: { sessionId },
      })
      if (
        disposed ||
        generation !== queueReadGeneration ||
        version !== openVersion ||
        epoch !== state.connectionEpoch
      )
        return undefined
      // A live Inbox cut received during this read is newer authority, even
      // when it repeats identical rows. Never replace it with a delayed RPC.
      if (
        sequence !== projectionSequences.queueBySession.get(sessionId) ||
        (active === sessionId && !sameQueuedInputList(state.queue, before))
      )
        return state.activeSessionId === sessionId ? state.queue : undefined
      const queue = parseQueuedInputs(result, sessionId)
      if (queue === undefined) return undefined
      setState((current) => {
        const next =
          current.activeSessionId === sessionId ? { ...withAvailableList(current, 'queue'), queue } : current
        const remaining = confirmPendingPrompts(next.pendingPrompts ?? [], queue)
        return remaining === undefined ? next : { ...next, pendingPrompts: remaining }
      })
      return queue
    },
    openSubagent: (entry, parentAvailable) =>
      state.surface?.kind === 'editor' && state.surface.sessionId !== entry.id
        ? openSubagentInEditor(entry)
        : openSubagent(entry, parentAvailable),
    openSubagentInEditor,
    interruptSubagent: async (sessionId) => {
      await client.request<unknown>({
        type: 'subagent.interrupt',
        requestId: requestId(),
        payload: { sessionId },
      })
    },
    ...sessionActions,
    ...goalQueueActions,
    runtimeAction: (action) =>
      client
        .request<unknown>({ type: 'runtime.action', requestId: requestId(), payload: { action } })
        .then(() => undefined),
    configureConnection: async (payload) => {
      await client.request<unknown>({
        type: 'connection.configure',
        requestId: requestId(),
        payload,
      })
    },
    checkDshUpdates,
    installDshVersion,
    loadPluginInventory: async () =>
      parsePluginInventory(
        await client.request<unknown>({ type: 'plugin.inventory', requestId: requestId() }),
      ),
    startPluginInstall: (input) => pluginInstallRecovery.start(input),
    cancelPluginInstall: () => pluginInstallRecovery.cancel(),
    recoverPluginInstall: () => pluginInstallRecovery.recover(),
    exportSession: async (options) => {
      // The host resolves `{ cancelled: true }` when the user closes the save
      // dialog; that is a successful no-op, not an error.
      await client.request<unknown>({
        type: 'session.export',
        requestId: requestId(),
        payload: {
          sessionId: options.sessionId,
          format: options.format,
          includeAttachments: options.includeAttachments,
          includeReasoning: options.includeReasoning,
        },
      })
    },
    loadSubagentChildren: async (sessionId, signal) => {
      const current = beginCatalogPublication(sessionId)
      const catalog = await loadSubagentCatalog(sessionId, signal)
      if (catalog !== undefined && current())
        setState((current) =>
          current.activeSessionId === sessionId ? { ...current, subagents: catalog } : current,
        )
      return catalog
    },
    featureRequest: <T>(request: FeatureRequest): Promise<T> => questionReplies.request<T>(request),
    subscribeFeature: (listener) => client.subscribeFeature(listener),
    setDrawer: (drawer) => {
      const openingSessionsDrawer = drawer === 'sessions' && state.drawer !== 'sessions'
      setState((current) => ({ ...current, drawer }))
      persistWebviewState()
      if (openingSessionsDrawer) void refresh()
    },
    takeSavedDrafts: () => {
      // A later remount reads the freshest saved text, including a pending write.
      if (draftPersistTimer !== undefined) flushDrafts()
      const pending = state.pendingSession
      const pendingOwner = pending === undefined ? undefined : `pending:${pending.revision}`
      const pendingText = pendingOwner === undefined ? undefined : draftSnapshot()[pendingOwner]
      savedDraftsTaken = true
      return {
        ...persistedWebviewState.drafts,
        ...(pendingOwner === undefined || pendingText === undefined ? {} : { [pendingOwner]: pendingText }),
      }
    },
    dispose: () => {
      if (disposed) return
      if (draftPersistTimer !== undefined) flushDrafts()
      disposed = true
      unsubscribeDrafts()
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', flushOnHide)
      retryDelays.dispose()
      // Retire in-flight opens and release their bounded snapshots immediately.
      pendingOpenBuffer.clear()
      turnWatchers.disposeAll()
      pluginInstallRecovery.dispose()
      openVersion += 1
      sessionModelDirectoryGeneration += 1
      globalCatalogs.invalidate()
      commandDirectory.invalidate()
      accountActions.invalidate()
      invalidateFeedback()
      unsubscribeHostEvents()
      featureActions.retireForSessionSwitch()
      client.dispose()
      subscriptions.clear()
    },
  }
  return defineStateView(store, () => state)
}
