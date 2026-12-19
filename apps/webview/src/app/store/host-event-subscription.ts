import type { PluginInstallProgressView, SubagentCatalog, QuestionSettlements } from '@dsh-vscode/domain'
import { PLAY_COMPLETION_CUE_EVENT, sessionJobsActivitySchema } from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from '../protocol-client.js'
import type { PluginInstallRecoveryController } from '../plugin-install-recovery.js'
import type { AppState, StateSetter } from './types.js'
import { requestId } from './ids.js'
import type { PendingOpenBuffer } from './opening-state.js'
import type { ProjectionSequenceIndex } from './session-projection.js'
import { isCommandDirectoryRefresh, isModelCatalogRefresh } from './command-directory.js'
import type { createCommandDirectoryCache } from './command-directory.js'
import type { createFeatureActions } from './feature-actions.js'
import type { createAccountActions } from './account-actions.js'
import type { createTurnWatchers } from './turn-watchers.js'
import type { createSurfaceActions } from './surface-actions.js'
import { parseHostDomainEvent } from './event-parser.js'
import { backendEventSessionId, applyHostMessage } from './host-message-reducers.js'
import { playCompletionCueBell } from '../cue-audio.js'
import { object } from './unknown-record.js'
import { parsePermissionCatalog } from './permission-catalog.js'
import { connectionIdentity } from './session-projection.js'
import type { QuestionReplies } from './question-replies.js'

type AccountEventActions = Pick<
  ReturnType<typeof createAccountActions>,
  'applyConnectionIdentity' | 'applyFeatureEvent'
>
type FeatureEventActions = Pick<
  ReturnType<typeof createFeatureActions>,
  | 'setEditorVisible'
  | 'retireForSessionSwitch'
  | 'applyFeatureEvent'
  | 'discardEditorContextForWorkspaceChange'
>
type CommandDirectory = Pick<ReturnType<typeof createCommandDirectoryCache>, 'invalidate'>
type TurnWatchers = ReturnType<typeof createTurnWatchers>
type SurfaceActions = ReturnType<typeof createSurfaceActions>

export interface HostEventSubscriptionLifecycle {
  readonly invalidateGlobalCatalogs: () => void
  readonly retireSessionReads: () => void
  readonly clearStartupRestorePending: () => void
  readonly getOpenVersion: () => number
  readonly incrementGoalReadGeneration: () => void
  readonly recordJobActivity: (sessionId: string, running: boolean) => void
  readonly advanceStatusRevision: (sessionId: string) => void
  readonly resetLiveSessionRevisions: () => void
  readonly isDisposed: () => boolean
  readonly setGoalActivationAvailable: (available: boolean) => void
}

export interface HostEventSubscriptionDependencies {
  readonly editorStartup: { deferred: boolean; pending: boolean }
  readonly questionSettlements: QuestionSettlements
  readonly questionReplies: QuestionReplies
  readonly accountActions: AccountEventActions
  readonly callbacks: { openCreatedSession?: (sessionId: string) => Promise<void> }
  readonly client: ProtocolClient
  readonly commandDirectory: CommandDirectory
  readonly featureActions: FeatureEventActions
  readonly getState: () => AppState
  readonly invalidateFeedback: () => void
  readonly invalidateJobFollow: () => void
  readonly lifecycle: HostEventSubscriptionLifecycle
  readonly loadSubagentCatalog: (sessionId: string) => Promise<SubagentCatalog | undefined>
  readonly pendingOpenBuffer: PendingOpenBuffer
  readonly pluginInstallRecovery: Pick<PluginInstallRecoveryController, 'progress'>
  readonly projectionSequences: ProjectionSequenceIndex
  readonly refresh: () => Promise<void>
  readonly refreshSessionDirectory: () => Promise<void>
  readonly refreshModelCatalog: () => Promise<void>
  readonly refreshCommands: (sessionId?: string, force?: boolean) => Promise<void>
  readonly refreshLiveGoals: () => Promise<void>
  readonly refreshSessionModelDirectoryForSession: (sessionId: string) => Promise<void>
  readonly reopenActiveView: () => void
  readonly resubscribeActiveView?: () => Promise<void>
  readonly setState: StateSetter
  readonly surfaceActions: SurfaceActions
  readonly turnWatchers: TurnWatchers
}

/** Owns both protocol subscriptions and translates events into store actions. */
export function subscribeHostEvents(deps: HostEventSubscriptionDependencies): () => void {
  let questionBackendInstance: string | undefined
  const {
    accountActions,
    callbacks,
    client,
    commandDirectory,
    featureActions,
    getState,
    invalidateFeedback,
    lifecycle,
    loadSubagentCatalog,
    pendingOpenBuffer,
    pluginInstallRecovery,
    projectionSequences,
    refresh,
    refreshSessionDirectory,
    refreshCommands,
    refreshLiveGoals,
    refreshSessionModelDirectoryForSession,
    reopenActiveView,
    resubscribeActiveView,
    setState,
    surfaceActions,
    turnWatchers,
  } = deps
  const recoverActiveTranscript = (): Promise<void> =>
    resubscribeActiveView !== undefined
      ? resubscribeActiveView()
      : Promise.resolve().then(() => reopenActiveView())
  let permissionCatalogGeneration = 0
  let resyncing = false
  let resyncRerun = false
  let subscriptionDisposed = false
  let resyncTimer: ReturnType<typeof setTimeout> | undefined
  const hiddenEditor = (): boolean => {
    const { editorVisible, surface } = getState()
    return (
      surface?.kind === 'editor' &&
      (editorVisible === undefined ? typeof document !== 'undefined' && document.hidden : !editorVisible)
    )
  }
  let deferredDirectoryRefresh = false
  let membershipRead: Promise<void> | undefined
  // A subscription replay can repeat every session in the workspace. Allow
  // one in-flight editor read and one trailing refresh for later additions.
  const refreshDirectoryForMembership = (): void => {
    if (getState().surface?.kind !== 'editor') {
      void refreshSessionDirectory()
      return
    }
    if (hiddenEditor() || membershipRead !== undefined) {
      deferredDirectoryRefresh = true
      return
    }
    deferredDirectoryRefresh = false
    const task = refreshSessionDirectory()
    membershipRead = task
    const finish = (): void => {
      if (membershipRead !== task) return
      membershipRead = undefined
      if (deferredDirectoryRefresh && !subscriptionDisposed) refreshDirectoryForMembership()
    }
    void task.then(finish, finish)
  }
  // Follow baselines can arrive in bursts. Rebuild the child catalog at
  // most once concurrently and catch up after the last invalidation.
  let catalogRead: { sessionId: string; version: number; dirty: boolean; running: boolean } | undefined
  const drainCatalog = (): void => {
    const pending = catalogRead
    if (!pending || pending.running || subscriptionDisposed) return
    const current = (): boolean =>
      !subscriptionDisposed &&
      catalogRead === pending &&
      lifecycle.getOpenVersion() === pending.version &&
      getState().activeSessionId === pending.sessionId
    if (!current()) {
      catalogRead = undefined
      return
    }
    if (hiddenEditor()) return
    pending.running = true
    pending.dirty = false
    void loadSubagentCatalog(pending.sessionId).then((catalog) => {
      if (!current()) return
      pending.running = false
      if (pending.dirty) {
        drainCatalog()
        return
      }
      catalogRead = undefined
      if (catalog !== undefined) setState((state) => ({ ...state, subagents: catalog }))
    })
  }
  const invalidateCatalog = (sessionId: string): void => {
    const version = lifecycle.getOpenVersion()
    if (catalogRead?.sessionId === sessionId && catalogRead.version === version) catalogRead.dirty = true
    else catalogRead = { sessionId, version, running: false, dirty: true }
    drainCatalog()
  }
  const onVisibilityChange = (): void => {
    drainCatalog()
    if (hiddenEditor() || !deferredDirectoryRefresh || subscriptionDisposed) return
    refreshDirectoryForMembership()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange)
  const recoverGlobalState = (): void => {
    resyncRerun = true
    if (resyncing || resyncTimer !== undefined || subscriptionDisposed) return
    resyncing = true
    // The missing control frame may itself have been the connection snapshot.
    // Recover it and replay process-local interactions before reopening a view,
    // keeping single-flight protection active until all async reads settle.
    void (async () => {
      try {
        for (let pass = 0; pass < 2; pass++) {
          resyncRerun = false
          await client
            .request({ type: 'app.ready', requestId: requestId(), payload: { snapshotOnly: true } })
            .catch(() => undefined)
          if (subscriptionDisposed || lifecycle.isDisposed()) return
          const state = getState()
          if (state.backend.kind !== 'connected') break
          // A lost frame may have invalidated the command directory. Recover
          // it even when the Host returns the same connection identity.
          commandDirectory.invalidate()
          const tasks: Promise<unknown>[] = [
            refreshCommands(undefined, true).catch(() => undefined),
            refresh().catch(() => undefined),
          ]
          if (state.activeSessionId !== undefined) {
            tasks.push(recoverActiveTranscript().catch(() => undefined))
          }
          await Promise.all(tasks)
          if (!resyncRerun || subscriptionDisposed || lifecycle.isDisposed()) break
        }
      } finally {
        resyncing = false
        if (resyncRerun && !subscriptionDisposed && !lifecycle.isDisposed()) {
          resyncTimer = setTimeout(() => {
            resyncTimer = undefined
            recoverGlobalState()
          }, 1_000)
        }
      }
    })()
  }
  const unsubscribe = client.subscribe((message) => {
    if (lifecycle.isDisposed()) return
    const previousBackendKind = getState().backend.kind
    const previousConnectionEpoch = getState().connectionEpoch
    const snapshot =
      message.type === 'event' && message.name === 'connection.snapshot' ? object(message.payload) : undefined
    const nextIdentity = connectionIdentity(snapshot)
    const sameConnection =
      previousBackendKind === 'connected' &&
      snapshot?.kind === 'connected' &&
      nextIdentity !== undefined &&
      nextIdentity === projectionSequences.connectionIdentity
    // Surface frames are Host-owned UI control messages whose handling includes
    // store side effects (opening the bound session, asking the Host to open the
    // active session in the editor area). They own their own reduction and never
    // reach the conversation pipeline.
    if (message.type === 'event' && message.name === 'ui.surface.visibility') {
      const visible = object(message.payload)?.visible
      if (typeof visible === 'boolean') {
        if (getState().editorVisible !== visible)
          setState((current) => ({ ...current, editorVisible: visible }))
        featureActions.setEditorVisible(visible)
        if (visible && deps.editorStartup.deferred) {
          drainCatalog()
          deps.editorStartup.deferred = false
          deferredDirectoryRefresh = false
          void refresh().catch(() => undefined)
        } else onVisibilityChange()
      }
      return
    }
    if (surfaceActions.applySurfaceEvent(message)) return
    if (message.type === 'event' && message.name === PLAY_COMPLETION_CUE_EVENT) {
      void playCompletionCueBell()
      return
    }
    if (message.type === 'event' && message.name === 'ui.resync') {
      deps.invalidateJobFollow()
      turnWatchers.disposeAll()
      recoverGlobalState()
      return
    }
    if (message.type === 'event' && message.name === 'session.transcript.invalidated') {
      if (
        object(message.payload)?.sessionId === getState().activeSessionId &&
        getState().transcript !== undefined &&
        getState().transcript?.historical !== true
      )
        void recoverActiveTranscript()
      return
    }
    if (
      message.type === 'event' &&
      (message.name === 'connection.lost' || (message.name === 'connection.snapshot' && !sameConnection))
    ) {
      permissionCatalogGeneration += 1
      lifecycle.resetLiveSessionRevisions()
      lifecycle.invalidateGlobalCatalogs()
      if (
        message.name === 'connection.lost' ||
        object(message.payload)?.kind !== 'connected' ||
        (nextIdentity !== undefined &&
          projectionSequences.connectionIdentity !== undefined &&
          nextIdentity !== projectionSequences.connectionIdentity)
      )
        featureActions.retireForSessionSwitch()
    }
    if (
      message.type === 'event' &&
      (message.name === 'connection.lost' ||
        (message.name === 'connection.snapshot' && object(message.payload)?.kind !== 'connected'))
    )
      // Retire every pending session read before clearing connection state;
      // late open/advisory results must not repopulate the departed host's data.
      lifecycle.retireSessionReads()
    if (
      message.type === 'event' &&
      (message.name === 'connection.snapshot' || message.name === 'connection.lost')
    ) {
      const snapshot = message.name === 'connection.snapshot' ? object(message.payload) : undefined
      const identity =
        snapshot?.kind === 'connected' &&
        typeof snapshot.backendInstanceId === 'string' &&
        typeof snapshot.connectionGeneration === 'number'
          ? `${snapshot.backendInstanceId}:${snapshot.connectionGeneration}`
          : undefined
      accountActions.applyConnectionIdentity(identity)
    }
    const parsedEvent = parseHostDomainEvent(message)
    if (message.type === 'event' && message.name === 'connection.snapshot') {
      const snapshot = object(message.payload)
      const instance = snapshot?.backendInstanceId
      if (snapshot?.kind === 'connected' && typeof instance === 'string') {
        if (questionBackendInstance !== undefined && instance !== questionBackendInstance) {
          deps.questionSettlements.clear()
          deps.questionReplies.clear()
        }
        questionBackendInstance = instance
      }
    }
    if (parsedEvent?.type === 'question.resolved') {
      deps.questionSettlements.resolve(parsedEvent, getState().questions)
      setState((current) => ({ ...current }))
    }
    if (parsedEvent?.type === 'question.reply.status') {
      deps.questionReplies.observe(parsedEvent)
      setState((current) => ({ ...current }))
    }
    if (parsedEvent?.type === 'goal.updated' && parsedEvent.sessionId === getState().activeSessionId)
      lifecycle.incrementGoalReadGeneration()
    if (
      parsedEvent?.type === 'session.status' ||
      parsedEvent?.type === 'turn.started' ||
      parsedEvent?.type === 'turn.ended'
    )
      lifecycle.advanceStatusRevision(parsedEvent.sessionId)
    if (parsedEvent?.type === 'jobs.updated') {
      const running = parsedEvent.jobs.some((job) => job.status === 'running' || job.status === 'stopping')
      lifecycle.recordJobActivity(parsedEvent.sessionId, running)
    }
    if (message.type === 'event' && message.name === 'session.jobs.activity') {
      const parsed = sessionJobsActivitySchema.safeParse(message.payload)
      if (parsed.success) lifecycle.recordJobActivity(parsed.data.sessionId, parsed.data.running)
    }
    if (parsedEvent?.type === 'turn.started' || parsedEvent?.type === 'turn.ended')
      turnWatchers.notify(parsedEvent)
    const messageSessionId =
      message.type === 'event' &&
      (message.name === 'session.transcript' || message.name === 'session.transcript.patch') &&
      typeof object(message.payload)?.sessionId === 'string'
        ? (object(message.payload)!.sessionId as string)
        : parsedEvent === undefined || parsedEvent === null
          ? undefined
          : backendEventSessionId(parsedEvent)
    let deferredToOpen = false
    if (messageSessionId !== undefined) {
      const pending = pendingOpenBuffer.capture(messageSessionId, message)
      if (pending !== undefined) {
        deferredToOpen = true
        // The Host window is the opening barrier. Keep only bounded windows
        // and idempotent control facts while advisory list reads settle.
        if (
          pending.ready &&
          pending.version === lifecycle.getOpenVersion() &&
          getState().activeSessionId === pending.sessionId
        )
          applyHostMessage(
            message,
            getState(),
            setState,
            parsedEvent,
            projectionSequences,
            reopenActiveView,
            () => void recoverActiveTranscript(),
          )
      }
    }
    // Buffer session-scoped view/control updates during the opening barrier.
    // Global shell facts and pending interactions remain immediately available.
    if (!deferredToOpen)
      applyHostMessage(
        message,
        getState(),
        setState,
        parsedEvent,
        projectionSequences,
        reopenActiveView,
        () => void recoverActiveTranscript(),
      )
    const currentState = getState()
    if (currentState.connectionEpoch !== previousConnectionEpoch) {
      membershipRead = undefined
      catalogRead = undefined
      deferredDirectoryRefresh = false
    }
    // The switcher only caches its rows, so a session whose title changed
    // while the drawer was closed (a missed live frame, a reconnect gap, or a
    // title generated before this client attached) would keep showing the
    // stale value. Re-fetch the authoritative list whenever the drawer opens,
    // mirroring the subagent drawer's open-reads-fresh behavior.
    if (
      !deferredToOpen &&
      message.type === 'event' &&
      message.name === 'ui.sessions.toggle' &&
      currentState.drawer === 'sessions'
    )
      void refreshSessionDirectory()
    if (
      message.type === 'event' &&
      message.name === 'connection.snapshot' &&
      object(message.payload)?.kind === 'connected'
    ) {
      // An app.ready snapshot of the same connection must not retire the
      // startup catalog without replacing it. A new identity always refreshes.
      // applyHostMessage already reopens/refreshes a changed connection epoch.
      // Legacy snapshots without an identity still need the fallback refresh.
      if (
        !deps.editorStartup.pending &&
        !sameConnection &&
        currentState.connectionEpoch === previousConnectionEpoch
      )
        void refresh().catch(() => undefined)
      setState((current) => ({
        ...current,
        pluginInventoryRevision: current.pluginInventoryRevision + 1,
        pluginInstallProgress: undefined,
      }))
    }
    if (
      message.type === 'event' &&
      message.name === 'remote.event' &&
      object(message.payload)?.name === 'goal/activation-changed'
    )
      lifecycle.setGoalActivationAvailable(true)
    if (
      message.type === 'event' &&
      (message.name === 'connection.lost' ||
        (message.name === 'connection.snapshot' && object(message.payload)?.kind !== 'connected'))
    ) {
      lifecycle.setGoalActivationAvailable(false)
      lifecycle.incrementGoalReadGeneration()
      setState((current) => ({ ...current, pluginInstallProgress: undefined }))
    }
    if (
      message.type === 'event' &&
      ((message.name === 'remote.event' && object(message.payload)?.name === 'goal/activation-changed') ||
        message.name === 'session.status' ||
        message.name === 'session.subscribed' ||
        (message.name === 'connection.snapshot' && object(message.payload)?.kind === 'connected'))
    )
      void refreshLiveGoals()
    if (
      message.type === 'event' &&
      message.name === 'remote.event' &&
      object(message.payload)?.name === 'permission-presets/catalog-changed'
    ) {
      const sessionId = currentState.activeSessionId
      const version = lifecycle.getOpenVersion()
      const generation = ++permissionCatalogGeneration
      // Clear the stale allowlist immediately; a failed read must not keep Auto
      // selectable after its live integration has been removed.
      setState((current) => ({
        ...current,
        permissionPresets: [],
        newSessionPermissionPresets: [],
        newSessionPermissionDefault: undefined,
        newSessionPermissionDefaultOptions: undefined,
      }))
      void client
        .request<unknown>({
          type: 'permissions.presets.list',
          requestId: requestId(),
        })
        .then((value) => {
          if (lifecycle.isDisposed() || generation !== permissionCatalogGeneration) return
          const catalog = parsePermissionCatalog(value)
          if (catalog !== undefined)
            setState((current) => ({
              ...current,
              newSessionPermissionPresets: catalog.items,
              newSessionPermissionDefault: catalog.defaultPreset,
              newSessionPermissionDefaultOptions: catalog.defaultOptions,
              ...(version === lifecycle.getOpenVersion() && current.activeSessionId === sessionId
                ? { permissionPresets: catalog.items }
                : {}),
            }))
        })
        .catch(() => {
          /* Preserve the fail-closed roster; reopening retries the read. */
        })
    }
    if (
      message.type === 'event' &&
      message.name === 'remote.event' &&
      isCommandDirectoryRefresh(message.payload)
    )
      void refreshCommands(undefined, true)
    if (
      message.type === 'event' &&
      message.name === 'remote.event' &&
      isModelCatalogRefresh(message.payload)
    ) {
      void deps.refreshModelCatalog()
      // The same host events invalidate the session-scoped directory. Without
      // this re-read a failure row the picker is showing would outlive its
      // cause, for example after the user repairs the credential it names.
      const refreshSessionId = getState().activeSessionId
      if (refreshSessionId !== undefined) void refreshSessionModelDirectoryForSession(refreshSessionId)
    }
    if (
      message.type === 'event' &&
      message.name === 'connection.snapshot' &&
      object(message.payload)?.kind === 'connected' &&
      !sameConnection
    ) {
      commandDirectory.invalidate()
      void refreshCommands(undefined, true)
    }
    if (message.type === 'event' && message.name === 'connection.lost') {
      commandDirectory.invalidate()
      invalidateFeedback()
    }
    if (
      message.type === 'event' &&
      (message.name === 'workspace.changed' || message.name === 'workspace.removed')
    )
      void featureActions.discardEditorContextForWorkspaceChange()
    if (
      message.type === 'event' &&
      (message.name === 'workspace.changed' ||
        message.name === 'workspace.removed' ||
        message.name === 'workspace.order.changed' ||
        message.name === 'archived.sessions.changed' ||
        message.name === 'session.added' ||
        message.name === 'session.removed')
    )
      // Workspace/session membership does not change the global model,
      // credential or preset catalogs. Their own events refresh those owners.
      if (
        message.name === 'session.added' ||
        message.name === 'workspace.changed' ||
        message.name === 'workspace.order.changed'
      )
        refreshDirectoryForMembership()
      else {
        // Archive and removal changes must reach even hidden surfaces promptly.
        deferredDirectoryRefresh = false
        void refreshSessionDirectory()
      }
    if (message.type === 'event' && message.name === 'session.created') {
      const created = object(message.payload)
      const createdId = typeof created?.id === 'string' ? created.id : undefined
      if (createdId !== undefined) {
        // This is an explicit creation path. It owns the startup choice and
        // must not race the fallback selected from a concurrent refresh.
        lifecycle.clearStartupRestorePending()
        void refreshSessionDirectory()
          .then(() => callbacks.openCreatedSession?.(createdId))
          .catch(() => undefined)
      }
    }
    if (message.type === 'event' && message.name === 'session.added') {
      const added = object(message.payload)
      const parentSessionId =
        added?.origin === 'subagent' && typeof added.parentSessionId === 'string'
          ? added.parentSessionId
          : undefined
      const activeSessionId = getState().activeSessionId
      if (
        activeSessionId !== undefined &&
        parentSessionId !== undefined &&
        (parentSessionId === activeSessionId ||
          getState().subagents.entries.some((entry) => entry.id === parentSessionId))
      )
        invalidateCatalog(activeSessionId)
    }
    if (
      message.type === 'event' &&
      (message.name === 'session.subscribed' || message.name === 'subagent.catalog.updated')
    ) {
      const subscribed = object(message.payload)
      const sessionId = typeof subscribed?.sessionId === 'string' ? subscribed.sessionId : undefined
      const activeSessionId = getState().activeSessionId
      if (
        activeSessionId !== undefined &&
        sessionId !== undefined &&
        (sessionId === activeSessionId ||
          getState().subagents.entries.some((entry) => entry.id === sessionId))
      )
        invalidateCatalog(activeSessionId)
    }
  })
  const unsubscribeFeature =
    typeof client.subscribeFeature === 'function'
      ? client.subscribeFeature((message) => {
          if (lifecycle.isDisposed()) return
          if (accountActions.applyFeatureEvent(message)) return
          if (message.name === 'plugin.manager.changed')
            setState((current) => ({
              ...current,
              pluginInventoryRevision: current.pluginInventoryRevision + 1,
              pluginInstallProgress: undefined,
            }))
          if (message.name === 'plugin.install.progress') {
            const progress: PluginInstallProgressView = {
              requestId: message.requestId,
              phase: message.phase,
              ...(message.attemptIndex === undefined ? {} : { attemptIndex: message.attemptIndex }),
              ...(message.attemptTotal === undefined ? {} : { attemptTotal: message.attemptTotal }),
            }
            pluginInstallRecovery.progress(progress)
            setState((current) => ({ ...current, pluginInstallProgress: progress }))
          }
          if (featureActions.applyFeatureEvent(message)) return
        })
      : () => undefined
  return () => {
    subscriptionDisposed = true
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange)
    if (resyncTimer !== undefined) clearTimeout(resyncTimer)
    resyncTimer = undefined
    unsubscribe()
    unsubscribeFeature()
  }
}
