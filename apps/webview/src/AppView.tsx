import { useCallback, useState, type ReactElement } from 'react'
import { EmptyState } from '@dsh-vscode/ui'
import { AppErrorBoundary } from './features/errors/AppErrorBoundary.js'
import { AppSettingsDrawer } from './features/settings/AppSettingsDrawer.js'
import { ScheduleDrawer } from './features/schedules/ScheduleDrawer.js'
import { RuntimeMissingView } from './features/runtime/RuntimeMissingView.js'
import { RuntimeConnectionView } from './features/runtime/RuntimeConnectionView.js'
import { EmptySessionPosture } from './features/sessions/EmptySessionPosture.js'
import { ConnectedComposer } from './features/composer/ConnectedComposer.js'
import { isSessionPresetMutable } from './features/composer/SessionControls.js'
import { useRecentPrompts } from './features/composer/prompt-history.js'
import { ModsBand } from './features/mods/ModsBand.js'
import { SessionInspector } from './features/inspector/SessionInspector.js'
import { AppNotices, type AppNotice } from './features/shell/AppNotices.js'
import { AppHeader } from './features/shell/AppHeader.js'
import { SessionLineage } from './features/subagents/SessionLineage.js'
import { SubagentActivityStrip } from './features/subagents/SubagentActivityStrip.js'
import { SessionTitlePicker } from './features/sessions/SessionTitlePicker.js'
import { displaySessionTitle } from './features/sessions/session-title.js'
import { ConversationActionsMenu } from './features/shell/ConversationActionsMenu.js'
import { ExportDialog } from './features/export/ExportDialog.js'
import { GoalsTasksStrip } from './features/goals/GoalsTasksStrip.js'
import { Timeline } from './features/chat/Timeline.js'
import { TrajectoryView } from './features/trajectory/TrajectoryView.js'
import { FlowView } from './features/flow/FlowView.js'
import { QueuePanel } from './features/input/QueuePanel.js'
import { ApprovalCard } from './features/interactions/ApprovalCard.js'
import { UserQuestionCard } from './features/interactions/UserQuestionCard.js'
import { AnswerableQuestionsProvider } from './app/answerable-questions.js'
import { Icon } from './ui/Icon.js'
import { rememberWelcomeDismissal, rememberRuntimeUpdateDismissal } from './app/dismissed-notices.js'
import type { useAppController } from './AppController.js'
import { CONVERSATION_VIEW_IDS } from './app/conversation-view-ids.js'
import { useConversationLayout } from './app/ConversationLayoutProvider.js'
import { latestAuthoredPrompt, promptHasAttachments } from './features/chat/retry-prompt.js'
import { setDraftFor } from './app/draft-store.js'

export function AppView(props: ReturnType<typeof useAppController>): ReactElement {
  const layoutPreference = useConversationLayout()
  const {
    acknowledgeAccountBonusFromSettings,
    active,
    activeRunning,
    activeSubagent,
    activeSubagentState,
    adoptExplicitLocaleFromDsh,
    applyLocale,
    approvalRespondFor,
    archivedSession,
    assistantLabel,
    attachedOpenFileIds,
    attachingOpenFileId,
    attachmentPreviewFailures,
    attachmentPreviews,
    attachments,
    backend,
    beginNewDraft,
    branching,
    busyAction,
    codingToolsEnabled,
    compatibilityWarning,
    composerOnCancel,
    composerOnCaptureEditorContext,
    composerFocusRequest,
    focusComposer,
    composerOnFocusHandled,
    composerOnCommand,
    composerOnCommandQueryChange,
    composerOnConfigurationChange,
    composerOnExtrasOpenChange,
    composerOnIngestFiles,
    composerOnPickAttachment,
    composerOnPopupSelect,
    composerOnPreviewEditorContext,
    composerOnPromptModeChange,
    composerOnReferenceQueryChange,
    composerOnRemoveAttachment,
    composerOnOpenAttachmentText,
    composerOnRemoveEditorContext,
    composerOnSelectOpenFile,
    composerOnSteerQueue,
    composerOnSubmit,
    composerOnToggleOpenFilePicker,
    composerStatus,
    connectionKey,
    connectionMessage,
    contextPressure,
    contextWindowTokens,
    conversationActionItems,
    conversationActionsTriggerRef,
    conversationFontSize,
    conversationFontStyle,
    conversationView,
    trajectoryAvailable,
    discardAttachmentDrafts,
    dismissedConnection,
    error,
    estimatedContextTokens,
    getScheduleLinkedSession,
    goalOnClear,
    goalOnUpdate,
    headerOnNewSession,
    headerOnOpenSchedules,
    headerOnOpenSettings,
    hostConversationFontSizePx,
    imageLimits,
    lineageActiveSubagent,
    lineageOnOpenSession,
    loadAccountDetailsFromSettings,
    locale,
    modelPickerOpenRequest,
    mutateDshSettingsFromDrawer,
    newSessionPresetSelectionEnabled,
    onConversationTabKeyDown,
    openAccountPageFromSettings,
    pendingPermissions,
    pendingQuestions,
    questionWaitFor,
    performanceUsage,
    collapseTiming,
    popupSelects,
    questionCancelFor,
    questionRespondFor,
    queueOnEdit,
    queueOnModeChange,
    queueOnRemove,
    readDshSettingsForUi,
    readyDshUiPreferences,
    respondingInteractionId,
    retryConnection,
    runRuntimeAction,
    runtimeUpdateVersion,
    runtimeUpdateVisible,
    scheduleOnOpenLinkedSession,
    scheduleOnStartSession,
    sessionControl,
    sessionOnDismissArchiveNotice,
    sessionOnOpen,
    sessionOnOpenChange,
    sessionOnUndoArchive,
    setConversationFontSize,
    setConversationView,
    setDismissedConnection,
    setDismissedRuntimeUpdateVersion,
    setError,
    setExportOpen,
    setThemePreference,
    setWelcomeVisible,
    settingsDrawerVersionKey,
    showDshEvents,
    state,
    store,
    streaming,
    subagentReadOnlyReason,
    t,
    themePreference,
    timelineOnBranch,
    timelineOnFeedback,
    timelineOnFeedbackPrepare,
    timelineOnFeedbackSubmit,
    timelineOnLoadImage,
    timelineOnLoadOlderHistory,
    timelineOnOpenLink,
    timelineOnOpenSession,
    timelineOnShowInFolder,
    transcriptView,
    unsetDshSettingFromDrawer,
    updateDshSettingFromDrawer,
    visibleExportSessionId,
    visibleOpenFileCandidates,
    visibleOpenFilePickerLoading,
    visibleOpenFilePickerOpen,
    visibleReferenceCandidates,
    visibleReferenceLoading,
    welcomeVisible,
  } = props
  const readDiagnostics = useCallback(() => store.readDiagnostics(), [store])
  const [inspectorOpenRequestId, setInspectorOpenRequestId] = useState<string>()
  // Belongs to the conversation whose retry raised it; another chat never shows it.
  const [retryNotice, setRetryNotice] = useState<{ readonly sessionId: string; readonly message: string }>()
  const isCurrentConversation = (sessionId: string): boolean => {
    const current = store.getState()
    return current.activeSessionId === sessionId && current.connectionEpoch === state.connectionEpoch
  }
  // Recalling a prompt reads the conversation's own durable messages; a new
  // draft has no transcript yet, so its history stays empty.
  const promptHistoryOwner = `${state.connectionEpoch}:${state.timeline.sessionId ?? ''}`
  const promptHistory = useRecentPrompts(
    state.timeline.nodes,
    promptHistoryOwner,
    state.transcript?.omittedNodeIds,
  )
  const [inspectorReveal, setInspectorReveal] = useState<{
    readonly sessionKey: string
    readonly nodeId: string
    readonly requestId: string
  }>()
  // The task and job drawers live inside the overflow menu, so their
  // needs-input/running state is surfaced on the menu trigger itself.
  let actionsAttentionCount = 0
  let actionsRunningCount = 0
  for (const task of state.tasks) {
    if (task.needsUserAction) actionsAttentionCount += 1
    else if (task.status === 'running') actionsRunningCount += 1
  }
  for (const job of state.jobs)
    if (job.status === 'running' || job.status === 'stopping') actionsRunningCount += 1
  const compactActions = (closeMenu: () => void): ReactElement => (
    <div className="dsh-conversation__compact-actions">
      <button
        type="button"
        className="dsh-conversation__navigation-trigger"
        onClick={() => {
          closeMenu()
          sessionOnOpenChange(true)
        }}
      >
        <Icon name="session" />
        {t('sessions.title')}
      </button>
      <button
        type="button"
        className="dsh-conversation__navigation-trigger"
        onClick={() => {
          closeMenu()
          headerOnNewSession()
        }}
      >
        <Icon name="add" />
        {t('sessions.new')}
      </button>
      <button
        type="button"
        className="dsh-conversation__navigation-trigger"
        onClick={() => {
          closeMenu()
          headerOnOpenSchedules()
        }}
      >
        <Icon name="clock" />
        {t('schedules.title')}
      </button>
      <button
        type="button"
        className="dsh-conversation__navigation-trigger"
        onClick={() => {
          closeMenu()
          headerOnOpenSettings()
        }}
      >
        <Icon name="settings" />
        {t('settings.title')}
      </button>
    </div>
  )
  const showWelcome =
    backend.kind === 'connected' &&
    active === undefined &&
    state.pendingSession === undefined &&
    state.sessions.length === 0 &&
    state.workspaces.length > 0 &&
    welcomeVisible
  // A bound editor tab is loading its one Host-assigned session: do not show
  // the connection log or the new-session workspace composer for that wait.
  // Real connection failures still render their existing recovery views.
  const connectionFailed =
    backend.kind === 'failed' || backend.kind === 'port-conflict' || backend.kind === 'runtime-missing'
  const openingBoundEditor =
    active === undefined &&
    state.pendingSession === undefined &&
    state.surface?.kind === 'editor' &&
    state.surface.sessionId !== undefined &&
    !connectionFailed
  const showConnectionAlert = connectionMessage !== undefined && connectionKey !== dismissedConnection
  const notices: AppNotice[] = []
  if (error !== undefined) {
    notices.push({
      id: 'error',
      tone: 'danger',
      title: error,
      dismissLabel: t('app.dismissError'),
      onDismiss: () => setError(undefined),
    })
  }
  if (retryNotice !== undefined && retryNotice.sessionId === state.activeSessionId) {
    notices.push({
      id: 'retry-attachments',
      tone: 'warning',
      title: retryNotice.message,
      dismissLabel: t('app.dismissError'),
      onDismiss: () => setRetryNotice(undefined),
    })
  }
  if (showConnectionAlert) {
    notices.push({
      id: 'connection',
      tone: compatibilityWarning === undefined ? 'danger' : 'warning',
      title:
        compatibilityWarning !== undefined
          ? t('app.compatibilityWarning')
          : backend.kind === 'port-conflict'
            ? t('app.portConflict')
            : t('app.connectionFailed'),
      message: connectionMessage,
      dismissLabel: t('app.dismissConnectionError'),
      onDismiss: () => setDismissedConnection(connectionKey),
    })
  }
  if (
    archivedSession !== undefined &&
    archivedSession.connectionEpoch === state.connectionEpoch &&
    state.sessionRestore === true &&
    state.archivedSessionIds.includes(archivedSession.id)
  ) {
    notices.push({
      id: 'session-archived',
      tone: 'info',
      title: t('app.sessionArchived', { title: displaySessionTitle(archivedSession.title, t) }),
      dismissLabel: t('app.dismissArchivedNotice'),
      onDismiss: sessionOnDismissArchiveNotice,
      action: { label: t('app.undoArchive'), icon: 'refresh', run: sessionOnUndoArchive },
    })
  }
  if (runtimeUpdateVisible) {
    notices.push({
      id: 'runtime-update',
      tone: 'warning',
      title: t('runtime.updateAvailable'),
      message: state.dshUpdate?.unsupportedVersions?.includes(runtimeUpdateVersion)
        ? t('runtime.unsupportedVersion', { version: runtimeUpdateVersion })
        : t('runtime.updateAvailableDetail', { version: runtimeUpdateVersion }),
      dismissLabel: t('runtime.dismissUpdate'),
      onDismiss: () => {
        setDismissedRuntimeUpdateVersion(runtimeUpdateVersion)
        rememberRuntimeUpdateDismissal(runtimeUpdateVersion)
      },
      action: { label: t('runtime.openSettings'), icon: 'settings', run: () => store.setDrawer('settings') },
    })
  }
  if (showWelcome) {
    notices.push({
      id: 'welcome',
      tone: 'info',
      title: t('welcome.title'),
      message: t('welcome.description'),
      dismissLabel: t('welcome.dismiss'),
      onDismiss: () => {
        setWelcomeVisible(false)
        rememberWelcomeDismissal()
      },
    })
  }
  const loadAgentFlow = useCallback(
    (sessionId: string, signal?: AbortSignal) => store.readAgentFlow(sessionId, signal),
    [store],
  )
  const loadAgentChildren = useCallback(
    (sessionId: string, signal?: AbortSignal) => store.loadSubagentChildren(sessionId, signal),
    [store],
  )
  const loadAgentPayload = useCallback(
    (sessionId: string, sourceId: string, signal?: AbortSignal) =>
      store.readAgentFlowPayload(sessionId, sourceId, signal),
    [store],
  )
  const loadFullNode = useCallback(
    (nodeId: string, signal?: AbortSignal) => store.loadTranscriptNode(nodeId, signal),
    [store],
  )
  return (
    <AppErrorBoundary>
      <main
        className="dsh-app"
        data-dsh-theme={themePreference}
        data-conversation-layout={layoutPreference?.layout ?? 'classic'}
      >
        <AppSettingsDrawer
          key={settingsDrawerVersionKey}
          state={state}
          store={store}
          themePreference={themePreference}
          setThemePreference={setThemePreference}
          locale={locale}
          applyLocale={applyLocale}
          adoptExplicitLocaleFromDsh={adoptExplicitLocaleFromDsh}
          conversationFontSize={conversationFontSize}
          setConversationFontSize={setConversationFontSize}
          readDshSettingsForUi={readDshSettingsForUi}
          updateDshSettingFromDrawer={updateDshSettingFromDrawer}
          unsetDshSettingFromDrawer={unsetDshSettingFromDrawer}
          mutateDshSettingsFromDrawer={mutateDshSettingsFromDrawer}
          setError={setError}
          t={t}
          loadAccountDetailsFromSettings={loadAccountDetailsFromSettings}
          acknowledgeAccountBonusFromSettings={acknowledgeAccountBonusFromSettings}
          openAccountPageFromSettings={openAccountPageFromSettings}
        />
        <ScheduleDrawer
          open={state.drawer === 'schedules'}
          onClose={() => store.setDrawer(undefined)}
          featureRequest={store.featureRequest}
          subscribeFeature={store.subscribeFeature}
          onStartScheduleSession={scheduleOnStartSession}
          getLinkedSession={getScheduleLinkedSession}
          onOpenLinkedSession={scheduleOnOpenLinkedSession}
          connectionEpoch={state.connectionEpoch ?? 0}
        />
        {notices.length === 0 ? null : <AppNotices notices={notices} />}
        <section className="dsh-app__body">
          {backend.kind === 'runtime-missing' ? (
            <RuntimeMissingView
              connectionEpoch={state.connectionEpoch ?? 0}
              searchedLocations={backend.searchedLocations}
              busyAction={busyAction}
              onAction={runRuntimeAction}
              onRetry={retryConnection}
              onOpenSettings={() => store.setDrawer('settings')}
              onReadDiagnostics={readDiagnostics}
              onReconnectDiagnostics={() => store.reconnect()}
              onShowDiagnosticsOutput={() => store.showDiagnostics()}
            />
          ) : (
            <>
              {active === undefined && state.pendingSession !== undefined ? (
                <section
                  className="dsh-conversation"
                  data-conversation-font-size={conversationFontSize}
                  aria-label={t('app.createSession')}
                >
                  <div className="dsh-conversation__topbar">
                    <span className="dsh-conversation__header-title">{t('sessions.new')}</span>
                    <AppHeader
                      runtime={backend}
                      connectedDshVersion={state.connectedDshVersion}
                      compatibilityWarning={compatibilityWarning}
                      sessionControl={sessionControl}
                      onNewSession={headerOnNewSession}
                      onOpenSchedules={headerOnOpenSchedules}
                      onOpenSettings={headerOnOpenSettings}
                      onRetryConnection={retryConnection}
                    />
                    <div className="dsh-conversation__compact-menu">
                      <ConversationActionsMenu triggerRef={conversationActionsTriggerRef}>
                        {compactActions}
                      </ConversationActionsMenu>
                    </div>
                  </div>
                  <div className="dsh-app__empty">
                    <EmptyState title={t('app.createSession')} description={t('app.workspacePickerHint')} />
                  </div>
                  <div className="dsh-compose-area">
                    <ConnectedComposer
                      store={store}
                      modelScope="global"
                      key={state.pendingSession.revision}
                      draftKey={`pending:${state.pendingSession.revision}`}
                      disabled={backend.kind !== 'connected'}
                      focusRequest={
                        composerFocusRequest?.connectionEpoch === state.connectionEpoch
                          ? composerFocusRequest
                          : undefined
                      }
                      onFocusRequestHandled={composerOnFocusHandled}
                      running={false}
                      attachments={attachments}
                      editorContext={state.editorContext}
                      editorContextAvailableKinds={state.editorContextAvailableKinds}
                      editorContextLoading={state.editorContextLoading}
                      onCaptureEditorContext={composerOnCaptureEditorContext}
                      onRemoveEditorContext={composerOnRemoveEditorContext}
                      onPreviewEditorContext={composerOnPreviewEditorContext}
                      configuration={state.pendingSession.configuration}
                      configurationDraft
                      permissionPresets={state.newSessionPermissionPresets ?? []}
                      {...(state.newSessionPermissionDefault === undefined
                        ? {}
                        : { defaultPermissionPreset: state.newSessionPermissionDefault })}
                      presets={state.presets}
                      presetMutable
                      {...(newSessionPresetSelectionEnabled === undefined
                        ? {}
                        : { presetSelectionEnabled: newSessionPresetSelectionEnabled })}
                      commands={state.commands}
                      popupSelects={popupSelects}
                      references={visibleReferenceCandidates}
                      referenceLoading={visibleReferenceLoading}
                      {...(imageLimits === undefined ? {} : { imageLimits })}
                      promptMode={state.promptMode}
                      onConfigurationChange={(configuration) => store.configurePendingSession(configuration)}
                      onPromptModeChange={composerOnPromptModeChange}
                      onCommand={composerOnCommand}
                      onPopupSelect={composerOnPopupSelect}
                      onCommandQueryChange={composerOnCommandQueryChange}
                      onReferenceQueryChange={composerOnReferenceQueryChange}
                      onPickAttachment={composerOnPickAttachment}
                      onIngestFiles={composerOnIngestFiles}
                      attachmentPreviews={attachmentPreviews}
                      attachmentPreviewFailures={attachmentPreviewFailures}
                      openFileCandidates={visibleOpenFileCandidates}
                      openFilePickerOpen={visibleOpenFilePickerOpen}
                      openFilePickerLoading={visibleOpenFilePickerLoading}
                      {...(state.preferredOpenFileId === undefined
                        ? {}
                        : { preferredOpenFileId: state.preferredOpenFileId })}
                      attachedOpenFileIds={attachedOpenFileIds}
                      {...(attachingOpenFileId === undefined ? {} : { attachingOpenFileId })}
                      onToggleOpenFilePicker={composerOnToggleOpenFilePicker}
                      onExtrasOpenChange={composerOnExtrasOpenChange}
                      onSelectOpenFile={composerOnSelectOpenFile}
                      onRemoveAttachment={composerOnRemoveAttachment}
                      onOpenAttachmentText={composerOnOpenAttachmentText}
                      onSubmit={composerOnSubmit}
                      onCancel={() => undefined}
                      onSteerQueue={() => undefined}
                      queue={[]}
                    />
                  </div>
                </section>
              ) : active === undefined ? (
                <>
                  {sessionControl}
                  <div className="dsh-app__empty" aria-busy={openingBoundEditor ? true : undefined}>
                    {openingBoundEditor ? (
                      <EmptyState
                        title={t('app.openingSession')}
                        description={t('app.openingSessionDescription')}
                      />
                    ) : backend.kind === 'connected' && state.workspaces.length > 0 ? (
                      <EmptySessionPosture
                        workspaces={state.workspaces}
                        presets={state.presets}
                        {...(newSessionPresetSelectionEnabled === undefined
                          ? {}
                          : { presetSelectionEnabled: newSessionPresetSelectionEnabled })}
                        empty={state.sessions.length === 0}
                        onCreate={(workspaceId, presetId) => {
                          void beginNewDraft(workspaceId, presetId).catch((reason: unknown) =>
                            setError(reason instanceof Error ? reason.message : t('app.error.createSession')),
                          )
                        }}
                        onOpenSessions={() => store.setDrawer('sessions')}
                        onOpenSettings={() => store.setDrawer('settings')}
                      />
                    ) : (
                      <RuntimeConnectionView
                        {...(state.connectionOutput === undefined ? {} : { output: state.connectionOutput })}
                        state={backend}
                        loadingSessionCatalog={backend.kind === 'connected'}
                        onRetry={retryConnection}
                        onOpenSettings={() => store.setDrawer('settings')}
                        onShowDiagnosticsOutput={() => store.showDiagnostics()}
                        onReadDiagnostics={readDiagnostics}
                        onReconnectDiagnostics={() => store.reconnect()}
                        connectionEpoch={state.connectionEpoch ?? 0}
                      />
                    )}
                  </div>
                </>
              ) : (
                <section
                  className="dsh-conversation"
                  data-conversation-font-size={conversationFontSize}
                  data-conversation-surface={state.surface?.kind}
                  {...(hostConversationFontSizePx === undefined
                    ? {}
                    : { 'data-conversation-font-size-px': hostConversationFontSizePx })}
                  {...(conversationFontStyle === undefined ? {} : { style: conversationFontStyle })}
                  aria-label={active.title.trim() === '' ? t('app.conversation') : active.title}
                >
                  <div className="dsh-conversation__topbar">
                    <div
                      className="dsh-conversation__views"
                      role="tablist"
                      aria-label={t('app.conversationView')}
                    >
                      <button
                        id={CONVERSATION_VIEW_IDS.chat.tab}
                        data-conversation-view="chat"
                        className={`dsh-conversation__view-tab${
                          conversationView === 'chat' ? ' dsh-conversation__view-tab--active' : ''
                        }`}
                        type="button"
                        role="tab"
                        aria-selected={conversationView === 'chat'}
                        aria-controls={CONVERSATION_VIEW_IDS.chat.panel}
                        tabIndex={conversationView === 'chat' ? 0 : -1}
                        onKeyDown={onConversationTabKeyDown}
                        onClick={() => setConversationView('chat')}
                      >
                        {t('app.chat')}
                      </button>
                      {trajectoryAvailable ? (
                        <button
                          id={CONVERSATION_VIEW_IDS.trajectory.tab}
                          data-conversation-view="trajectory"
                          className={`dsh-conversation__view-tab${
                            conversationView === 'trajectory' ? ' dsh-conversation__view-tab--active' : ''
                          }`}
                          type="button"
                          role="tab"
                          aria-selected={conversationView === 'trajectory'}
                          aria-controls={CONVERSATION_VIEW_IDS.trajectory.panel}
                          tabIndex={conversationView === 'trajectory' ? 0 : -1}
                          onKeyDown={onConversationTabKeyDown}
                          onClick={() => setConversationView('trajectory')}
                        >
                          {t('app.trajectory')}
                        </button>
                      ) : null}
                      {codingToolsEnabled ? (
                        <button
                          id={CONVERSATION_VIEW_IDS.flow.tab}
                          data-conversation-view="flow"
                          className={`dsh-conversation__view-tab${
                            conversationView === 'flow' ? ' dsh-conversation__view-tab--active' : ''
                          }`}
                          type="button"
                          role="tab"
                          aria-selected={conversationView === 'flow'}
                          aria-controls={CONVERSATION_VIEW_IDS.flow.panel}
                          tabIndex={conversationView === 'flow' ? 0 : -1}
                          onKeyDown={onConversationTabKeyDown}
                          onClick={() => setConversationView('flow')}
                        >
                          {t('app.flow')}
                        </button>
                      ) : null}
                    </div>
                    <SessionTitlePicker
                      active={active}
                      sessions={state.sessions}
                      workspaces={state.workspaces}
                      onOpen={sessionOnOpen}
                    />
                    <GoalsTasksStrip
                      key={active.id}
                      goals={state.goals}
                      todos={state.todos}
                      onUpdateGoal={goalOnUpdate}
                      onClearGoal={goalOnClear}
                    />
                    <AppHeader
                      runtime={backend}
                      connectedDshVersion={state.connectedDshVersion}
                      compatibilityWarning={compatibilityWarning}
                      sessionControl={sessionControl}
                      onNewSession={headerOnNewSession}
                      onOpenSchedules={headerOnOpenSchedules}
                      onOpenSettings={headerOnOpenSettings}
                      onRetryConnection={retryConnection}
                    />
                    {activeSubagent !== undefined || active.parentSessionId !== undefined ? (
                      <SessionLineage
                        active={active}
                        {...(lineageActiveSubagent === undefined
                          ? {}
                          : { activeSubagent: lineageActiveSubagent })}
                        sessions={state.sessions}
                        subagents={state.subagents.entries.flatMap((entry) =>
                          entry.kind === 'child'
                            ? [
                                {
                                  id: entry.id,
                                  ...(entry.label === undefined ? {} : { label: entry.label }),
                                  parentSessionId: entry.parentSessionId,
                                },
                              ]
                            : [],
                        )}
                        onOpenSession={lineageOnOpenSession}
                      />
                    ) : null}
                    <ConversationActionsMenu
                      triggerRef={conversationActionsTriggerRef}
                      attentionCount={actionsAttentionCount}
                      runningCount={actionsRunningCount}
                    >
                      {(closeMenu) => (
                        <>
                          {compactActions(closeMenu)}
                          {conversationActionItems(closeMenu)}
                          <button
                            type="button"
                            className="dsh-button dsh-button--secondary dsh-button--compact dsh-conversation__inspector-trigger"
                            aria-haspopup="dialog"
                            onClick={() => {
                              closeMenu()
                              setInspectorOpenRequestId(crypto.randomUUID())
                            }}
                          >
                            {t('inspector.title')}
                          </button>
                        </>
                      )}
                    </ConversationActionsMenu>
                  </div>
                  {state.transcript?.historical !== true ? null : (
                    <div className="dsh-timeline__history-more dsh-timeline__history-more--inline">
                      <button
                        type="button"
                        className="dsh-button dsh-button--secondary dsh-button--compact"
                        onClick={() => {
                          void store.navigateTranscript('newer').catch((reason) => setError(String(reason)))
                        }}
                      >
                        {t('transcript.newer')}
                      </button>
                      <button
                        type="button"
                        className="dsh-button dsh-button--secondary dsh-button--compact"
                        onClick={() => {
                          void store.navigateTranscript('latest').catch((reason) => setError(String(reason)))
                        }}
                      >
                        {t('transcript.latest')}
                      </button>
                    </div>
                  )}
                  <SessionInspector
                    key={`${state.connectionEpoch}:${active.id}`}
                    {...(state.transcript === undefined ? {} : { eventFacts: state.transcript.eventFacts })}
                    nodes={state.timeline.nodes}
                    hasMore={state.historyHasMore}
                    loading={state.historyLoading}
                    loadOlder={timelineOnLoadOlderHistory}
                    featureRequest={store.featureRequest}
                    showDshEvents={showDshEvents}
                    transcriptView={transcriptView}
                    openRequestId={inspectorOpenRequestId}
                    showTrigger={false}
                    onBeforePick={() => setConversationView('chat')}
                    onRevealNode={(nodeId) => {
                      setConversationView('chat')
                      setInspectorReveal({
                        sessionKey: `${state.connectionEpoch}:${active.id}`,
                        nodeId,
                        requestId: crypto.randomUUID(),
                      })
                    }}
                  />
                  {visibleExportSessionId === undefined ? null : (
                    <ExportDialog
                      sessionId={visibleExportSessionId}
                      zipAvailable={state.sessionZipExport !== false}
                      onClose={() => setExportOpen(false)}
                      onExport={(options) =>
                        // The dialog stays open with an "Exporting…" state until the
                        // Host finished; the Host reports success with an open action.
                        store
                          .exportSession(options)
                          .catch((reason: unknown) =>
                            setError(reason instanceof Error ? reason.message : t('export.failed')),
                          )
                          .finally(() => setExportOpen(false))
                      }
                    />
                  )}
                  {conversationView === 'chat' || (conversationView === 'flow' && !codingToolsEnabled) ? (
                    <AnswerableQuestionsProvider questions={pendingQuestions}>
                      <Timeline
                        sessionId={active.id}
                        {...(inspectorReveal?.sessionKey === `${state.connectionEpoch}:${active.id}`
                          ? { revealTarget: inspectorReveal }
                          : {})}
                        panelId={CONVERSATION_VIEW_IDS.chat.panel}
                        panelLabelledBy={CONVERSATION_VIEW_IDS.chat.tab}
                        onResponseRendered={store.responseRendered}
                        nodes={state.timeline.nodes}
                        {...(state.timeline.nodeChangeStart === undefined
                          ? {}
                          : { nodeChangeStart: state.timeline.nodeChangeStart })}
                        {...(state.timeline.nodeChangeBase === undefined
                          ? {}
                          : { nodeChangeBase: state.timeline.nodeChangeBase })}
                        streaming={streaming}
                        showDshEvents={showDshEvents}
                        transcriptView={transcriptView}
                        performanceUsage={performanceUsage}
                        collapseTiming={collapseTiming}
                        codingToolsEnabled={codingToolsEnabled}
                        running={activeRunning}
                        {...(state.timeline.activeTurn === undefined
                          ? {}
                          : { activeTurn: state.timeline.activeTurn })}
                        assistantLabel={assistantLabel}
                        {...(activeSubagent === undefined ? { onBranch: timelineOnBranch } : {})}
                        branching={branching}
                        onOpenLink={timelineOnOpenLink}
                        onLoadImage={timelineOnLoadImage}
                        onShowInFolder={timelineOnShowInFolder}
                        onOpenSession={timelineOnOpenSession}
                        feedback={state.feedback}
                        feedbackUnavailable={state.feedbackUnavailable}
                        hasMoreHistory={state.historyHasMore}
                        loadingOlderHistory={state.historyLoading}
                        onLoadOlderHistory={timelineOnLoadOlderHistory}
                        onFeedback={timelineOnFeedback}
                        onFeedbackPrepare={timelineOnFeedbackPrepare}
                        onFeedbackSubmit={timelineOnFeedbackSubmit}
                        {...(state.transcript === undefined
                          ? {}
                          : {
                              omittedNodeIds: state.transcript.omittedNodeIds,
                              contentVersions: state.transcript.contentVersions,
                            })}
                        loadFullNode={(nodeId, signal) => store.loadTranscriptNode(nodeId, signal)}
                        loadFullContent={(nodeId) => store.loadTranscriptContent(nodeId)}
                        onEditPrompt={(text) => {
                          if (!isCurrentConversation(active.id)) return
                          setDraftFor(active.id, text)
                          focusComposer(active.id)
                        }}
                        onRetryTurn={(reason) => {
                          if (activeRunning || backend.kind !== 'connected') return
                          // DSH exposes no structured "resume turn" request, so continuing an
                          // interrupted/token-limited turn is an explicit follow-up prompt and a
                          // retry resends the latest prompt text. Attachments are recorded by name
                          // only and cannot be replayed, so such a prompt returns to the composer.
                          const lastUser = latestAuthoredPrompt(state.timeline.nodes)
                          const continuing = reason === 'interrupted' || reason === 'max-tokens'
                          if (!continuing && lastUser === undefined) return
                          void (async () => {
                            // A long prompt outside the transcript window is shown shortened;
                            // resend the whole text, never the shortened preview.
                            const text = continuing
                              ? t('timeline.continuePrompt')
                              : lastUser === undefined
                                ? undefined
                                : state.transcript?.omittedNodeIds.includes(lastUser.id) === true
                                  ? await store.loadTranscriptContent(lastUser.id)
                                  : lastUser.markdown
                            if (text === undefined || !isCurrentConversation(active.id)) return
                            const hadAttachments =
                              !continuing && lastUser !== undefined && promptHasAttachments(lastUser)
                            if (hadAttachments) {
                              // A resend without its files would silently answer a different
                              // question; hand the text back so the user can re-attach.
                              const hasText = text.trim() !== ''
                              if (hasText) setDraftFor(active.id, text)
                              focusComposer(active.id)
                              setRetryNotice({
                                sessionId: active.id,
                                message: t(
                                  hasText
                                    ? 'timeline.retryNeedsAttachments'
                                    : 'timeline.retryNeedsAttachmentsOnly',
                                ),
                              })
                              return
                            }
                            await store.sendPrompt(active.id, text, [], state.busyEnter)
                          })().catch((err: unknown) => {
                            if (
                              !isCurrentConversation(active.id) ||
                              (err instanceof DOMException && err.name === 'AbortError')
                            )
                              return
                            setError(err instanceof Error ? err.message : t('app.error.sendPrompt'))
                          })
                        }}
                      />
                    </AnswerableQuestionsProvider>
                  ) : conversationView === 'trajectory' ? (
                    <TrajectoryView
                      sessionId={active.id}
                      contentScope={`${state.connectionEpoch}:${state.timeline.sessionId ?? active.id}`}
                      {...(state.transcript === undefined
                        ? {}
                        : {
                            omittedNodeIds: state.transcript.omittedNodeIds,
                            contentVersions: state.transcript.contentVersions,
                          })}
                      loadFullNode={(nodeId, signal) => store.loadTranscriptNode(nodeId, signal)}
                      panelId={CONVERSATION_VIEW_IDS.trajectory.panel}
                      panelLabelledBy={CONVERSATION_VIEW_IDS.trajectory.tab}
                      nodes={state.timeline.nodes}
                      {...(state.timeline.nodeChangeStart === undefined
                        ? {}
                        : { nodeChangeStart: state.timeline.nodeChangeStart })}
                      {...(state.timeline.nodeChangeBase === undefined
                        ? {}
                        : { nodeChangeBase: state.timeline.nodeChangeBase })}
                      streaming={streaming}
                      running={activeRunning}
                      hasMoreHistory={state.historyHasMore}
                      loadingOlderHistory={state.historyLoading}
                      onLoadOlderHistory={timelineOnLoadOlderHistory}
                    />
                  ) : conversationView === 'flow' && codingToolsEnabled ? (
                    <FlowView
                      sessionId={active.id}
                      timeline={state.timeline}
                      subagents={state.subagents.entries}
                      parentSessionId={state.surface?.parentSessionId ?? active.parentSessionId}
                      sessionTitle={active.title}
                      sessionPreset={state.configuration?.preset ?? active.agentPreset}
                      presets={state.presets}
                      omittedNodeIds={state.transcript?.omittedNodeIds}
                      panelId={CONVERSATION_VIEW_IDS.flow.panel}
                      panelLabelledBy={CONVERSATION_VIEW_IDS.flow.tab}
                      loadAgentFlow={loadAgentFlow}
                      loadAgentChildren={loadAgentChildren}
                      loadAgentPayload={loadAgentPayload}
                      loadFullNode={loadFullNode}
                      onShowInConversation={(nodeId) => {
                        if (!state.timeline.nodes.some((node) => node.id === nodeId)) return
                        setConversationView('chat')
                        setInspectorReveal({
                          sessionKey: `${state.connectionEpoch}:${active.id}`,
                          nodeId,
                          requestId: crypto.randomUUID(),
                        })
                      }}
                    />
                  ) : null}
                  <SubagentActivityStrip
                    key={`subagent-strip-${state.connectionEpoch}:${active.id}`}
                    parentSessionId={active.id}
                    catalog={state.subagents}
                    summaries={state.sessions}
                    {...(state.subagentActivities === undefined
                      ? {}
                      : { activities: state.subagentActivities })}
                    jobs={state.jobs}
                    permissions={state.permissions}
                    questions={state.questions}
                    onLoadChildren={(sessionId) => store.loadSubagentChildren(sessionId)}
                    onOpenChild={(entry, parentAvailable) => {
                      if (!state.subagentImagePrompts) discardAttachmentDrafts()
                      void store
                        .openSubagent(entry, parentAvailable)
                        .catch((reason: unknown) =>
                          setError(reason instanceof Error ? reason.message : t('app.error.openSubagent')),
                        )
                    }}
                    onOpenInEditor={(entry) => {
                      void store
                        .openSubagentInEditor?.(entry)
                        ?.catch((reason: unknown) =>
                          setError(reason instanceof Error ? reason.message : t('app.error.openSubagent')),
                        )
                    }}
                    onInterruptChild={async (entry) => {
                      await store.interruptSubagent?.(entry.id)
                    }}
                  />
                  <QueuePanel
                    key={state.activeSessionId}
                    items={state.queue}
                    directEntries={state.directPromptReceipts}
                    {...(state.pendingPrompts === undefined
                      ? {}
                      : {
                          pendingEntries: state.pendingPrompts.filter(
                            (prompt) => prompt.sessionId === state.activeSessionId,
                          ),
                        })}
                    transcript={state.transcript}
                    connected={backend.kind === 'connected'}
                    running={activeRunning}
                    onEdit={queueOnEdit}
                    onRemove={queueOnRemove}
                    onModeChange={queueOnModeChange}
                    onSteerAll={composerOnSteerQueue}
                    onDismissPending={(id) => store.dismissPendingPrompt(id)}
                    onLoadImage={timelineOnLoadImage}
                  />
                  {pendingPermissions.length > 0 || pendingQuestions.length > 0 ? (
                    // No live region here: the cards in this slot carry their
                    // own semantics, and a timed question re-renders its
                    // countdown every 250ms. A `polite` container would queue an
                    // announcement per tick and keep interrupting the user for
                    // as long as the card is on screen. The cards themselves
                    // announce the transitions that matter (an unreachable wait,
                    // a queued reply), and the composer's own `role="status"`
                    // already reports a newly arrived question.
                    <div className="dsh-conversation__interactions">
                      {activeRunning ? null : (
                        <button
                          className="dsh-button dsh-button--danger dsh-button--compact dsh-conversation__interaction-stop"
                          type="button"
                          aria-label={t('composer.stopResponse')}
                          disabled={backend.kind !== 'connected'}
                          onClick={composerOnCancel}
                        >
                          <Icon name="stop" />
                          {t('composer.stop')}
                        </button>
                      )}
                      {pendingPermissions.map(
                        ({ request, command, paths, summary, contentPending, contentFailed }) => (
                          <ApprovalCard
                            key={request.id}
                            request={request}
                            disabled={respondingInteractionId !== undefined}
                            contentPending={contentPending}
                            contentFailed={contentFailed}
                            {...(command === undefined ? {} : { command })}
                            {...(paths === undefined ? {} : { paths })}
                            {...(summary === undefined ? {} : { summary })}
                            onRespond={approvalRespondFor(request)}
                          />
                        ),
                      )}
                      {pendingQuestions.map((question) => (
                        <UserQuestionCard
                          key={JSON.stringify([
                            question.sessionId,
                            question.callId ?? question.rpcId ?? question.id,
                          ])}
                          question={question}
                          disabled={respondingInteractionId !== undefined}
                          onRespond={questionRespondFor(question)}
                          onCancel={questionCancelFor(question)}
                          {...(question.state === 'open' && question.timed === true
                            ? {
                                onAttachWait: questionWaitFor(question).attach,
                                onReleaseWait: questionWaitFor(question).release,
                              }
                            : {})}
                        />
                      ))}
                    </div>
                  ) : null}
                  <div className="dsh-compose-area">
                    {backend.kind === 'connected' ? (
                      <ModsBand
                        key={`${state.connectionEpoch}:${active.id}`}
                        sessionId={active.id}
                        featureRequest={store.featureRequest}
                      />
                    ) : null}
                    {subagentReadOnlyReason === undefined || activeRunning ? (
                      <>
                        <ConnectedComposer
                          key={active.id}
                          draftKey={active.id}
                          store={store}
                          modelScope="session"
                          disabled={backend.kind !== 'connected'}
                          focusRequest={
                            composerFocusRequest?.connectionEpoch === state.connectionEpoch
                              ? composerFocusRequest
                              : undefined
                          }
                          onFocusRequestHandled={composerOnFocusHandled}
                          promptHistory={promptHistory}
                          promptHistoryOwner={promptHistoryOwner}
                          inputDisabled={
                            subagentReadOnlyReason !== undefined ||
                            (activeSubagent !== undefined && activeSubagentState?.parentAvailable === false)
                          }
                          attachmentsDisabled={activeSubagent !== undefined && !state.subagentImagePrompts}
                          running={activeRunning}
                          attachments={attachments}
                          {...(activeSubagent === undefined
                            ? {
                                editorContext: state.editorContext,
                                editorContextAvailableKinds: state.editorContextAvailableKinds,
                                editorContextLoading: state.editorContextLoading,
                                onCaptureEditorContext: composerOnCaptureEditorContext,
                                onRemoveEditorContext: composerOnRemoveEditorContext,
                                onPreviewEditorContext: composerOnPreviewEditorContext,
                              }
                            : {})}
                          configuration={state.configuration}
                          presets={state.presets}
                          {...(newSessionPresetSelectionEnabled === undefined
                            ? {}
                            : { presetSelectionEnabled: newSessionPresetSelectionEnabled })}
                          permissionPresets={state.permissionPresets}
                          commands={state.commands}
                          popupSelects={popupSelects}
                          references={visibleReferenceCandidates}
                          referenceLoading={visibleReferenceLoading}
                          {...(imageLimits === undefined ? {} : { imageLimits })}
                          busyEnter={readyDshUiPreferences?.busyEnter ?? state.busyEnter}
                          modelPickerOpenRequest={modelPickerOpenRequest}
                          {...(estimatedContextTokens === undefined ? {} : { estimatedContextTokens })}
                          {...(contextWindowTokens === undefined ? {} : { contextWindowTokens })}
                          {...(contextPressure?.breakdown === undefined
                            ? {}
                            : { contextBreakdown: contextPressure.breakdown })}
                          promptMode={state.promptMode}
                          configurationDisabled={backend.kind !== 'connected'}
                          presetMutable={isSessionPresetMutable({
                            activeSubagent,
                            blank: active.blank,
                            status: active.status,
                            ...(state.projections[active.id] === undefined
                              ? {}
                              : { projection: state.projections[active.id] }),
                          })}
                          onConfigurationChange={composerOnConfigurationChange}
                          onPromptModeChange={composerOnPromptModeChange}
                          onCommand={composerOnCommand}
                          onOpenSkillDocument={(skillId) => {
                            void store
                              .openSkillDocument(active.id, skillId)
                              .catch((reason: unknown) =>
                                setError(
                                  reason instanceof Error
                                    ? reason.message
                                    : t('commands.openSkillDocumentFailed'),
                                ),
                              )
                          }}
                          onPopupSelect={composerOnPopupSelect}
                          onCommandQueryChange={composerOnCommandQueryChange}
                          onReferenceQueryChange={composerOnReferenceQueryChange}
                          onPickAttachment={composerOnPickAttachment}
                          onIngestFiles={composerOnIngestFiles}
                          attachmentPreviews={attachmentPreviews}
                          attachmentPreviewFailures={attachmentPreviewFailures}
                          openFileCandidates={visibleOpenFileCandidates}
                          openFilePickerOpen={visibleOpenFilePickerOpen}
                          openFilePickerLoading={visibleOpenFilePickerLoading}
                          {...(state.preferredOpenFileId === undefined
                            ? {}
                            : { preferredOpenFileId: state.preferredOpenFileId })}
                          attachedOpenFileIds={attachedOpenFileIds}
                          {...(attachingOpenFileId === undefined ? {} : { attachingOpenFileId })}
                          onToggleOpenFilePicker={composerOnToggleOpenFilePicker}
                          onExtrasOpenChange={composerOnExtrasOpenChange}
                          onSelectOpenFile={composerOnSelectOpenFile}
                          onRemoveAttachment={composerOnRemoveAttachment}
                          onOpenAttachmentText={composerOnOpenAttachmentText}
                          onSubmit={composerOnSubmit}
                          onCancel={composerOnCancel}
                          onSteerQueue={composerOnSteerQueue}
                          queue={state.queue}
                        />
                        {composerStatus === undefined ? null : (
                          <div className="dsh-composer__status">{composerStatus}</div>
                        )}
                      </>
                    ) : (
                      <div className="dsh-subagent-readonly" role="status">
                        <strong>{t('subagents.readOnly.title')}</strong>
                        <span>
                          {t(
                            subagentReadOnlyReason === 'oneShot'
                              ? 'subagents.readOnly.oneShot'
                              : 'subagents.readOnly.parent',
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </>
          )}
        </section>
      </main>
    </AppErrorBoundary>
  )
}
