import { useCallback, type ReactElement } from 'react'
import type { SubagentView } from '@dsh-vscode/domain'
import type { AppStore } from '../../app/store.js'
import { setDraft } from '../../app/draft-store.js'
import type { useI18n } from '../../i18n.js'
import { SelectMenu } from '../../components/common/SelectMenu.js'
import { JobsDrawer } from '../jobs/JobsDrawer.js'
import { ChangesDrawer } from '../changes/ChangesDrawer.js'
import { TasksDrawer } from '../tasks/TasksDrawer.js'
import { CheckpointDrawer } from '../checkpoints/CheckpointDrawer.js'
import { PromptTemplatesDrawer } from '../prompt-templates/PromptTemplatesDrawer.js'
import { SubagentDrawer } from '../subagents/SubagentDrawer.js'
import { DiagnosticsDrawer } from '../diagnostics/DiagnosticsDrawer.js'
import { ConversationEventToggle } from './ConversationEventToggle.js'

interface ConversationActionItemsProps {
  readonly activeId: string | undefined
  readonly isSubagent: boolean
  readonly state: Pick<
    ReturnType<AppStore['getState']>,
    | 'unavailableLists'
    | 'connectionEpoch'
    | 'jobs'
    | 'jobControllerAvailable'
    | 'jobFollow'
    | 'changes'
    | 'changesLoading'
    | 'changesRefreshFailed'
    | 'tasks'
    | 'tasksLoading'
    | 'taskScope'
    | 'taskIncludeCompleted'
    | 'tasksComplete'
    | 'tasksOmittedSessions'
    | 'checkpoints'
    | 'checkpointsLoading'
    | 'promptTemplates'
    | 'promptTemplatesLoading'
    | 'subagents'
    | 'subagentActivities'
    | 'sessions'
    | 'permissions'
    | 'questions'
    | 'subagentImagePrompts'
  >
  readonly store: AppStore
  readonly codingToolsEnabled: boolean
  readonly dshEventCount: number
  readonly showDshEvents: boolean
  readonly setShowDshEvents: (visible: boolean) => void
  readonly visibleExportSessionId: string | undefined
  readonly toggleExport: () => void
  readonly closeMenu: () => void
  readonly locale: ReturnType<typeof useI18n>['locale']
  readonly applyLocale: (locale: 'en' | 'zh') => void
  readonly timelineOnOpenLink: (href: string) => Promise<void>
  readonly discardAttachmentDrafts: () => void
  readonly setError: (message: string | undefined) => void
  readonly t: ReturnType<typeof useI18n>['t']
}

export function ConversationActionItems({
  activeId,
  isSubagent,
  state,
  store,
  codingToolsEnabled,
  dshEventCount,
  showDshEvents,
  setShowDshEvents,
  visibleExportSessionId,
  toggleExport,
  closeMenu,
  locale,
  applyLocale,
  timelineOnOpenLink,
  discardAttachmentDrafts,
  setError,
  t,
}: ConversationActionItemsProps): ReactElement | null {
  const readDiagnostics = useCallback(() => store.readDiagnostics(), [store])
  if (activeId === undefined) return null
  return (
    <>
      {/* The keys reset popover state when the last entry disappears,
        so a refilled catalog never reopens stale. */}
      {(state.unavailableLists?.length ?? 0) > 0 ? (
        <div role="alert">
          {t('app.listsUnavailable', {
            lists: state
              .unavailableLists!.map(
                (key) =>
                  ({
                    queue: t('lists.queue'),
                    goals: t('lists.goals'),
                    jobs: t('lists.jobs'),
                    checkpoints: t('lists.checkpoints'),
                    templates: t('lists.templates'),
                  })[key] ?? key,
              )
              .join(', '),
          })}
        </div>
      ) : null}
      <JobsDrawer
        key={state.jobs.length > 0 ? 'jobs' : 'jobs-empty'}
        jobs={state.jobs}
        jobControllerAvailable={state.jobControllerAvailable}
        following={state.jobFollow}
        onFollow={(jobId) => store.followJob(jobId)}
        onStopFollowing={() => store.stopFollowingJob()}
        onKill={(jobId) => store.killJob(jobId)}
      />
      {codingToolsEnabled ? (
        <ChangesDrawer
          key={`changes-${activeId}`}
          changes={state.changes}
          loading={state.changesLoading}
          refreshFailed={state.changesRefreshFailed}
          onRefresh={() => store.refreshChanges(activeId)}
          onOpen={(changeId) => store.openChange(changeId)}
          onOpenDiff={(changeId) => store.openChangeDiff(changeId)}
          onDetail={(changeId) => store.getChangeDetail(changeId)}
          onMarkReviewed={(changeId, reviewState) => store.markChangeReviewed(changeId, reviewState)}
        />
      ) : null}
      <TasksDrawer
        key={`tasks-${activeId}`}
        tasks={state.tasks}
        loading={state.tasksLoading}
        scope={state.taskScope}
        includeCompleted={state.taskIncludeCompleted}
        complete={state.tasksComplete}
        omittedSessions={state.tasksOmittedSessions}
        alwaysVisible
        onRefresh={() => store.refreshTasks(activeId, state.taskIncludeCompleted, state.taskScope)}
        onScopeChange={(scope) => store.refreshTasks(activeId, state.taskIncludeCompleted, scope)}
        onIncludeCompletedChange={(include) => store.refreshTasks(activeId, include, state.taskScope)}
        onOpen={async (task) => {
          if (task.sessionId === undefined) return
          // A subagent row names the child in `sourceId`; `sessionId` is its
          // parent. The store resolves the child through whichever catalog
          // actually lists it, so a workspace-scoped row stays openable while
          // a different conversation is on screen.
          await store.openSession(task.kind === 'subagent' ? task.sourceId : task.sessionId)
        }}
        onStop={async (task) => {
          const stopped = await store.stopTask(task.taskId, task.taskRevision)
          const current = store.getState()
          if (
            stopped !== undefined &&
            current.activeSessionId === activeId &&
            current.connectionEpoch === state.connectionEpoch
          )
            await store.refreshTasks(activeId, current.taskIncludeCompleted, current.taskScope)
        }}
      />
      <CheckpointDrawer
        key={`checkpoints-${activeId}`}
        checkpoints={state.checkpoints}
        loading={state.checkpointsLoading}
        onRefresh={() => store.refreshCheckpoints(activeId)}
        onCreate={(label) => store.createCheckpoint(label)}
        onPreview={(checkpointId) => store.previewCheckpoint(checkpointId)}
        onDelete={(checkpointId) => store.deleteCheckpoint(checkpointId)}
        onRestore={(checkpointId, previewId, conflictPolicy) =>
          store.restoreCheckpoint(checkpointId, previewId, conflictPolicy)
        }
        {...(store.openExtensionSettings === undefined
          ? {}
          : { onOpenSettings: () => void store.openExtensionSettings?.('checkpoints') })}
      />
      <PromptTemplatesDrawer
        onOpenLink={timelineOnOpenLink}
        key={`prompt-templates-${activeId}`}
        templates={state.promptTemplates}
        loading={state.promptTemplatesLoading}
        onRefresh={() => store.refreshPromptTemplates(activeId)}
        onRead={(templateId) => store.readPromptTemplate(templateId)}
        onInsert={(templateId, variables) => store.insertPromptTemplate(templateId, variables)}
        onCreate={(draft) => store.createPromptTemplate(draft)}
        onUpdate={(templateId, patch) => store.updatePromptTemplate(templateId, patch)}
        onDelete={(templateId) => store.deletePromptTemplate(templateId)}
        onApply={(text) => {
          setDraft((current) => (current.trim() === '' ? text : `${current}\n\n${text}`))
          setError(undefined)
        }}
      />
      <SubagentDrawer
        key={`subagents-${activeId}`}
        parentSessionId={activeId}
        catalog={state.subagents}
        summaries={state.sessions}
        {...(state.subagentActivities === undefined ? {} : { activities: state.subagentActivities })}
        jobs={state.jobs}
        permissions={state.permissions}
        questions={state.questions}
        onLoadChildren={(sessionId) => store.loadSubagentChildren(sessionId)}
        onOpenChild={(entry, parentAvailable) => {
          // rc.6 requires already-durable image blocks and therefore does
          // not advertise inline subagent image prompts. Alpha hosts do;
          // preserve those opaque drafts across child navigation.
          if (!state.subagentImagePrompts) discardAttachmentDrafts()
          void store
            .openSubagent(entry, parentAvailable)
            .catch((reason: unknown) =>
              setError(reason instanceof Error ? reason.message : t('app.error.openSubagent')),
            )
        }}
        {...(store.interruptSubagent === undefined
          ? {}
          : { onInterruptChild: async (entry: SubagentView) => await store.interruptSubagent?.(entry.id) })}
        onOpenInEditor={(entry) => {
          closeMenu()
          void store
            .openSubagentInEditor?.(entry)
            ?.catch((reason: unknown) =>
              setError(reason instanceof Error ? reason.message : t('app.error.openSubagent')),
            )
        }}
      />
      <DiagnosticsDrawer
        key={`diagnostics-${state.connectionEpoch}:${activeId}`}
        placement="below"
        onRead={readDiagnostics}
        onReconnect={() => store.reconnect()}
        onShowOutput={() => store.showDiagnostics()}
      />
      {codingToolsEnabled && dshEventCount > 0 ? (
        <ConversationEventToggle
          count={dshEventCount}
          pressed={showDshEvents}
          onPressedChange={setShowDshEvents}
        />
      ) : null}
      {!isSubagent ? (
        <button
          type="button"
          className="dsh-conversation__export-trigger"
          aria-expanded={visibleExportSessionId !== undefined}
          onClick={() => {
            closeMenu()
            toggleExport()
          }}
        >
          {t('export.trigger')}
        </button>
      ) : null}
      <SelectMenu
        className="dsh-conversation__locale-control"
        icon="list"
        density="regular"
        displayLabel
        label={t(locale === 'zh' ? 'locale.chinese' : 'locale.english')}
        ariaLabel={t('locale.label')}
        title={t('locale.label')}
        placement="below"
        value={locale}
        options={[
          { value: 'en', label: t('locale.english') },
          { value: 'zh', label: t('locale.chinese') },
        ]}
        onChange={(value) => {
          if (value === 'en' || value === 'zh') applyLocale(value)
        }}
      />
    </>
  )
}
