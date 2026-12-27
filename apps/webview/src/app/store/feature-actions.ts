import type { EditorContextItem, PromptTemplateScope, TaskListScope, TaskSummary } from '@dsh-vscode/domain'
import { AppError } from '@dsh-vscode/domain'
import type { FeatureHostEvent, FeatureRequest } from '@dsh-vscode/webview-protocol'
import { translate } from '../../i18n.js'
import type { ProtocolClient } from '../protocol-client.js'
import {
  mergeEditorContext,
  parseEditorContextAvailableKinds,
  parseEditorContextItems,
  promptTemplateVariables,
} from './editor-context.js'
import {
  mergeTask,
  parseFeatureAgentFlowResult,
  parseFeatureAgentFlowPayloadResult,
  parseFeatureChangeDetail,
  parseFeatureChangesResult,
  parseFeatureCheckpointPreviewResult,
  parseFeatureCheckpointsResult,
  parseFeatureOperationResult,
  parseFeaturePromptTemplateInsertionResult,
  parseFeaturePromptTemplateResult,
  parseFeaturePromptTemplatesResult,
  parseFeatureTasksResult,
} from './feature-parsers.js'
import { requestId } from './ids.js'
import type { AppActions, AppState, StateSetter } from './types.js'
import { object } from './unknown-record.js'

export interface FeatureActionHost {
  readonly client: ProtocolClient
  readonly getState: () => AppState
  readonly setState: StateSetter
  /** The VS Code folder the Host resolved for a session; path-scoped routes require it. */
  readonly sessionWorkspaceFolderId: (sessionId: string) => string | undefined
}

export type FeatureActionMethods = Pick<
  AppActions,
  | 'captureEditorContext'
  | 'refreshEditorContext'
  | 'previewEditorContext'
  | 'releaseEditorContext'
  | 'refreshChanges'
  | 'getChangeDetail'
  | 'markChangeReviewed'
  | 'openChange'
  | 'openChangeDiff'
  | 'refreshTasks'
  | 'getTask'
  | 'stopTask'
  | 'answerTask'
  | 'refreshCheckpoints'
  | 'createCheckpoint'
  | 'previewCheckpoint'
  | 'deleteCheckpoint'
  | 'restoreCheckpoint'
  | 'refreshPromptTemplates'
  | 'readPromptTemplate'
  | 'insertPromptTemplate'
  | 'createPromptTemplate'
  | 'updatePromptTemplate'
  | 'deletePromptTemplate'
  | 'readAgentFlow'
  | 'readAgentFlowPayload'
>

export interface FeatureActions {
  readonly methods: FeatureActionMethods
  readonly setEditorVisible: (visible: boolean) => void
  /** Answer one folder/session-scoped feature event; false when it is not this group's traffic. */
  readonly applyFeatureEvent: (message: FeatureHostEvent) => boolean
  /** Re-read every session-scoped surface after a session or subagent becomes visible. */
  readonly refreshSessionScopedStates: (sessionId: string) => void
  /** Re-read the editor-context strip for the folder that guards the opened session. */
  readonly refreshEditorContextForOpen: (workspaceFolderId: string | undefined) => void
  /** Retire the in-flight reads of every surface that is about to be re-based on a new session. */
  readonly retireForSessionSwitch: () => void
  readonly discardEditorContextForSessionSwitch: (nextSessionId: string) => Promise<void>
  readonly discardEditorContextForWorkspaceChange: () => Promise<void>
}

export function createFeatureActions(host: FeatureActionHost): FeatureActions {
  const client = host.client
  const readState = (): AppState => host.getState()
  const setState = host.setState
  const sessionWorkspaceFolderId = host.sessionWorkspaceFolderId

  let editorContextRefreshGeneration = 0
  let editorContextNavigation = 0
  let editorContextRelease: Promise<void> | undefined
  const editorContextCaptures = new Set<Promise<void>>()
  let changesRefresh:
    { key: string; dirty: boolean; requestId: string | undefined; promise: Promise<void> } | undefined
  let taskViewGeneration = 0
  let taskRefresh:
    | {
        key: string
        scope: TaskListScope
        controller: AbortController
        dirty: boolean
        promise: Promise<void>
      }
    | undefined
  let checkpointsRefreshGeneration = 0
  let promptTemplatesRefreshGeneration = 0

  const refreshEditorContextState = async (workspaceFolderId?: string): Promise<void> => {
    if (typeof client.featureRequest !== 'function') return
    const generation = ++editorContextRefreshGeneration
    setState((current) => ({ ...current, editorContextLoading: true }))
    try {
      // Only the context strip waits for discarded handles to be reclaimed.
      // The next conversation can already paint, accept input and be stopped.
      if (editorContextRelease !== undefined) {
        await editorContextRelease
        if (generation !== editorContextRefreshGeneration) return
      }
      const result = object(
        await client.featureRequest({
          type: 'editor.context.list',
          requestId: requestId(),
          payload: workspaceFolderId === undefined ? {} : { workspaceFolderId },
        }),
      )
      const items = result?.kind === 'editor.context' ? parseEditorContextItems(result.items) : undefined
      const availableKinds =
        result?.kind === 'editor.context'
          ? parseEditorContextAvailableKinds(result.availableKinds)
          : undefined
      if (
        items !== undefined &&
        availableKinds !== undefined &&
        generation === editorContextRefreshGeneration
      )
        setState((current) => ({
          ...current,
          editorContext: mergeEditorContext([], items),
          editorContextAvailableKinds: availableKinds,
        }))
    } finally {
      if (generation === editorContextRefreshGeneration)
        setState((current) => ({ ...current, editorContextLoading: false }))
    }
  }
  const retireChangesRefresh = (): void => {
    const targetRequestId = changesRefresh?.requestId
    changesRefresh = undefined
    if (targetRequestId !== undefined)
      void client
        .featureRequest({
          type: 'feature.request.cancel',
          requestId: requestId(),
          payload: { targetRequestId },
        })
        .catch(() => undefined)
  }
  let editorVisible = true
  let deferredChanges: string | undefined
  const refreshChangesState = async (
    sessionId: string | undefined = readState().activeSessionId,
  ): Promise<void> => {
    if (typeof client.featureRequest !== 'function' || sessionId === undefined) return
    if (sessionId === deferredChanges) deferredChanges = undefined
    const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
    if (workspaceFolderId === undefined) {
      setState((current) =>
        current.activeSessionId === sessionId ? { ...current, changesRefreshFailed: false } : current,
      )
      return
    }
    const key = JSON.stringify([sessionId, workspaceFolderId])
    if (changesRefresh?.key === key) {
      changesRefresh.dirty = true
      return changesRefresh.promise
    }
    retireChangesRefresh()
    const pending: NonNullable<typeof changesRefresh> = {
      key,
      dirty: false,
      requestId: undefined,
      // Register the refresh before sending a request that can publish changes.
      promise: Promise.resolve()
        .then(async () => {
          while (changesRefresh === pending && readState().activeSessionId === sessionId) {
            pending.dirty = false
            pending.requestId = requestId()
            try {
              const result = await client.featureRequest<{ refreshFailed?: boolean }>({
                type: 'changes.list',
                requestId: pending.requestId,
                payload: { sessionId, workspaceFolderId, limit: 200 },
              })
              const changes = parseFeatureChangesResult(result)
              if (changes === undefined) throw new Error('Invalid Changes response')
              setState((current) =>
                changesRefresh === pending && current.activeSessionId === sessionId
                  ? { ...current, changes, changesRefreshFailed: result.refreshFailed === true }
                  : current,
              )
            } catch {
              setState((current) =>
                changesRefresh === pending && current.activeSessionId === sessionId
                  ? { ...current, changesRefreshFailed: true }
                  : current,
              )
            } finally {
              pending.requestId = undefined
            }
            // One follow-up read is enough for all invalidations during the last scan.
            if (!pending.dirty) break
          }
        })
        .finally(() => {
          if (changesRefresh !== pending) return
          changesRefresh = undefined
          setState((current) => ({ ...current, changesLoading: false }))
        }),
    }
    changesRefresh = pending
    setState((current) => ({ ...current, changesLoading: true }))
    return pending.promise
  }
  const controlTask = async (
    request: Extract<FeatureRequest, { type: 'tasks.stop' | 'tasks.answer' }>,
  ): Promise<TaskSummary | undefined> => {
    if (typeof client.featureRequest !== 'function') return undefined
    const { taskId } = request.payload
    const { activeSessionId, connectionEpoch } = readState()
    const generation = taskViewGeneration
    const original = readState().tasks.find((row) => row.taskId === taskId)
    const result = await client.featureRequest<unknown>(request)
    const task = parseFeatureTasksResult(result)?.items[0]
    // An acknowledgement is not a new listing. Never reinsert a removed
    // row or complete a replacement run with the same session id.
    const current = readState()
    if (
      task?.taskId !== taskId ||
      generation !== taskViewGeneration ||
      current.activeSessionId !== activeSessionId ||
      current.connectionEpoch !== connectionEpoch ||
      original === undefined ||
      current.tasks.find((row) => row.taskId === taskId)?.taskRevision !== original.taskRevision ||
      (request.type === 'tasks.stop' && request.payload.taskRevision !== original.taskRevision)
    )
      return undefined
    setState({ ...current, tasks: mergeTask(current.tasks, task) })
    return task
  }
  const retireTaskRefresh = (): void => {
    const previous = taskRefresh
    if (previous === undefined) return
    taskRefresh = undefined
    previous.controller.abort()
  }
  const refreshTasksState = (
    sessionId: string | undefined = readState().activeSessionId,
    // Background and session-switch refreshes keep the filter the user chose.
    includeCompleted = readState().taskIncludeCompleted,
    scope: TaskListScope = 'current-session',
  ): Promise<void> => {
    const { activeSessionId, connectionEpoch } = readState()
    const folderSessionId = sessionId ?? activeSessionId
    const workspaceFolderId =
      folderSessionId === undefined ? undefined : sessionWorkspaceFolderId(folderSessionId)
    if (
      typeof client.featureRequest !== 'function' ||
      (scope === 'current-session' && sessionId === undefined) ||
      // Both task views are rooted in the folder the Host resolved.
      workspaceFolderId === undefined
    ) {
      retireTaskRefresh()
      if (readState().tasksLoading) setState((current) => ({ ...current, tasksLoading: false }))
      return Promise.resolve()
    }
    const key = JSON.stringify([
      sessionId,
      includeCompleted,
      scope,
      activeSessionId,
      workspaceFolderId,
      connectionEpoch,
    ])
    if (taskRefresh?.key === key) {
      taskRefresh.dirty = true
      return taskRefresh.promise
    }
    let resolve!: () => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<void>((fulfilled, failed) => {
      resolve = fulfilled
      reject = failed
    })
    const controller = new AbortController()
    const pending = { key, scope, controller, dirty: false, promise }
    const previous = taskRefresh
    taskRefresh = pending
    previous?.controller.abort()
    const run = async (): Promise<void> => {
      try {
        if (!readState().tasksLoading) setState((current) => ({ ...current, tasksLoading: true }))
        // Keep the same selection and loading state across coalesced reads.
        do {
          pending.dirty = false
          const result = await client.featureRequest(
            {
              type: 'tasks.list',
              requestId: requestId(),
              payload: {
                ...(scope === 'workspace' || sessionId === undefined ? {} : { sessionId }),
                workspaceFolderId,
                scope,
                includeCompleted,
                limit: 200,
              },
            },
            controller.signal,
          )
          const current = readState()
          if (
            taskRefresh !== pending ||
            current.activeSessionId !== activeSessionId ||
            current.connectionEpoch !== connectionEpoch
          )
            return
          const snapshot = parseFeatureTasksResult(result)
          if (snapshot !== undefined)
            setState({
              ...current,
              tasks: snapshot.items,
              taskScope: snapshot.scope,
              taskIncludeCompleted: includeCompleted,
              tasksComplete: snapshot.complete,
              tasksOmittedSessions: snapshot.omittedSessions,
            })
        } while (taskRefresh === pending && pending.dirty)
      } catch (reason) {
        if (!controller.signal.aborted) throw reason
      } finally {
        if (taskRefresh === pending) {
          taskRefresh = undefined
          setState((current) => ({ ...current, tasksLoading: false }))
        }
      }
    }
    void run().then(resolve, reject)
    return promise
  }
  const refreshCheckpointsState = async (
    sessionId: string | undefined = readState().activeSessionId,
  ): Promise<void> => {
    if (typeof client.featureRequest !== 'function' || sessionId === undefined) return
    const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
    if (workspaceFolderId === undefined) return
    const generation = ++checkpointsRefreshGeneration
    setState((current) => ({ ...current, checkpointsLoading: true }))
    try {
      const result = await client.featureRequest({
        type: 'checkpoint.list',
        requestId: requestId(),
        payload: { sessionId, workspaceFolderId },
      })
      const checkpoints = parseFeatureCheckpointsResult(result)
      if (checkpoints === undefined) throw new Error('Invalid checkpoint list')
      if (checkpoints !== undefined)
        setState((current) =>
          generation === checkpointsRefreshGeneration && current.activeSessionId === sessionId
            ? {
                ...current,
                checkpoints,
                unavailableLists: (current.unavailableLists ?? []).filter((key) => key !== 'checkpoints'),
              }
            : current,
        )
    } catch {
      if (generation === checkpointsRefreshGeneration && readState().activeSessionId === sessionId)
        setState((current) => ({
          ...current,
          unavailableLists: [...new Set([...(current.unavailableLists ?? []), 'checkpoints'])],
        }))
    } finally {
      if (generation === checkpointsRefreshGeneration)
        setState((current) => ({ ...current, checkpointsLoading: false }))
    }
  }
  const refreshPromptTemplatesState = async (
    sessionId: string | undefined = readState().activeSessionId,
    scope?: PromptTemplateScope,
  ): Promise<void> => {
    if (typeof client.featureRequest !== 'function' || sessionId === undefined) return
    const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
    if (workspaceFolderId === undefined) return
    const generation = ++promptTemplatesRefreshGeneration
    setState((current) => ({ ...current, promptTemplatesLoading: true }))
    try {
      const result = await client.featureRequest({
        type: 'prompt.template.list',
        requestId: requestId(),
        payload: { sessionId, workspaceFolderId, ...(scope === undefined ? {} : { scope }) },
      })
      const templates = parseFeaturePromptTemplatesResult(result)
      if (templates === undefined) throw new Error('Invalid prompt template list')
      if (templates !== undefined)
        setState((current) =>
          generation === promptTemplatesRefreshGeneration && current.activeSessionId === sessionId
            ? {
                ...current,
                promptTemplates: templates,
                unavailableLists: (current.unavailableLists ?? []).filter((key) => key !== 'templates'),
              }
            : current,
        )
    } catch {
      if (generation === promptTemplatesRefreshGeneration && readState().activeSessionId === sessionId)
        setState((current) => ({
          ...current,
          unavailableLists: [...new Set([...(current.unavailableLists ?? []), 'templates'])],
        }))
    } finally {
      if (generation === promptTemplatesRefreshGeneration)
        setState((current) => ({ ...current, promptTemplatesLoading: false }))
    }
  }
  const releaseEditorContextRefs = async (
    refs: readonly string[],
    items: readonly EditorContextItem[],
  ): Promise<void> => {
    if (typeof client.featureRequest !== 'function') return
    const itemsByRef = new Map(items.map((item) => [item.ref.contextRef, item]))
    const grouped = new Map<string, string[]>()
    for (const contextRef of refs) {
      const item = itemsByRef.get(contextRef)
      if (item === undefined) continue
      const group = grouped.get(item.ref.workspaceFolderId) ?? []
      group.push(contextRef)
      grouped.set(item.ref.workspaceFolderId, group)
    }
    const results = await Promise.allSettled(
      [...grouped].map(([workspaceFolderId, contextRefs]) =>
        client.featureRequest({
          type: 'editor.context.release',
          requestId: requestId(),
          payload: { contextRefs, workspaceFolderId },
        }),
      ),
    )
    const failed = results.find((result) => result.status === 'rejected')
    if (failed?.status === 'rejected') throw failed.reason
  }
  const discardEditorContextForSessionSwitch = async (nextSessionId: string): Promise<void> => {
    if (readState().activeSessionId === undefined || readState().activeSessionId === nextSessionId) return
    editorContextNavigation += 1
    editorContextRefreshGeneration += 1
    const refs = readState().editorContext.map((item) => item.ref.contextRef)
    if (refs.length === 0 && editorContextCaptures.size === 0) return
    const items = [...readState().editorContext]
    // Clear the Webview immediately so a slow release cannot leave context
    // chips visually attached to the next session. The Host remains the
    // authority and will reject any stale in-flight resolution by generation
    // or owner/session binding.
    setState((current) => ({
      ...current,
      editorContext: [],
      editorContextAvailableKinds: [],
      editorContextLoading: false,
    }))
    // Wait for all old cleanups before another context read/capture can reuse
    // the Host's draft handles. Expired handles do not block navigation.
    const release = Promise.allSettled([
      editorContextRelease,
      releaseEditorContextRefs(refs, items),
      ...editorContextCaptures,
    ]).then(() => undefined)
    editorContextRelease = release
    await release
    if (editorContextRelease === release) editorContextRelease = undefined
  }
  const discardEditorContextForWorkspaceChange = async (): Promise<void> => {
    editorContextRefreshGeneration += 1
    const refs = readState().editorContext.map((item) => item.ref.contextRef)
    if (refs.length === 0) {
      setState((current) => ({
        ...current,
        editorContext: [],
        editorContextAvailableKinds: [],
        editorContextLoading: false,
      }))
      return
    }
    const items = [...readState().editorContext]
    setState((current) => ({
      ...current,
      editorContext: [],
      editorContextAvailableKinds: [],
      editorContextLoading: false,
    }))
    try {
      await releaseEditorContextRefs(refs, items)
    } catch {
      // Workspace changes dispose the Host handles; stale releases are harmless.
    }
  }
  const methods: FeatureActionMethods = {
    captureEditorContext: async (kind, workspaceFolderId) => {
      if (typeof client.featureRequest !== 'function') throw new Error(translate('app.error.dshMode'))
      const { activeSessionId, pendingSession, connectionEpoch } = readState()
      const navigation = editorContextNavigation
      const sameConversation = (): boolean => {
        const current = readState()
        return (
          editorContextNavigation === navigation &&
          current.activeSessionId === activeSessionId &&
          current.pendingSession?.revision === pendingSession?.revision &&
          current.connectionEpoch === connectionEpoch
        )
      }
      if (editorContextRelease !== undefined) {
        await editorContextRelease
        if (!sameConversation())
          throw new AppError({
            code: 'REQUEST_CANCELLED',
            message: 'The conversation changed before the editor context could be captured.',
            retryable: true,
          })
      }
      const capture = client
        .featureRequest<unknown>({
          type: 'editor.context.capture',
          requestId: requestId(),
          payload:
            workspaceFolderId === undefined
              ? { kind: kind === 'file' ? 'open-document' : kind }
              : { kind: kind === 'file' ? 'open-document' : kind, workspaceFolderId },
        })
        .then(async (value) => {
          const result = object(value)
          const items = result?.kind === 'editor.context' ? parseEditorContextItems(result.items) : undefined
          if (items === undefined) throw new Error(translate('app.error.dshMode'))
          if (!sameConversation()) {
            await releaseEditorContextRefs(
              items.map((item) => item.ref.contextRef),
              items,
            ).catch(() => undefined)
            return
          }
          const availableKinds = parseEditorContextAvailableKinds(result?.availableKinds)
          setState((current) => ({
            ...current,
            editorContext: mergeEditorContext(current.editorContext, items),
            ...(availableKinds === undefined ? {} : { editorContextAvailableKinds: availableKinds }),
          }))
        })
      editorContextCaptures.add(capture)
      try {
        await capture
      } finally {
        editorContextCaptures.delete(capture)
      }
    },
    refreshEditorContext: refreshEditorContextState,
    previewEditorContext: async (contextRef) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const item = readState().editorContext.find((candidate) => candidate.ref.contextRef === contextRef)
      if (item === undefined) return undefined
      const result = object(
        await client.featureRequest<unknown>({
          type: 'editor.context.preview',
          requestId: requestId(),
          payload: { contextRef, workspaceFolderId: item.ref.workspaceFolderId },
        }),
      )
      if (result?.kind !== 'editor.preview' || typeof result.contextRef !== 'string') return undefined
      if (typeof result.redactedPreviewText !== 'string') return undefined
      return {
        contextRef: result.contextRef,
        text: result.redactedPreviewText,
        truncated: result.truncated === true,
        expiresAt: typeof result.expiresAt === 'number' ? result.expiresAt : 0,
      }
    },
    releaseEditorContext: async (contextRefs) => {
      if (contextRefs.length === 0 || typeof client.featureRequest !== 'function') return
      const items = [...readState().editorContext]
      await releaseEditorContextRefs(contextRefs, items)
      const released = new Set(contextRefs)
      setState((current) => ({
        ...current,
        editorContext: current.editorContext.filter((item) => !released.has(item.ref.contextRef)),
      }))
    },
    readAgentFlow: async (sessionId, signal) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const expected = readState()
      const result = await client.featureRequest<unknown>(
        {
          type: 'flow.read',
          requestId: requestId(),
          payload: { sessionId },
        },
        signal,
      )
      const current = readState()
      if (
        current.connectionEpoch !== expected.connectionEpoch ||
        current.activeSessionId !== expected.activeSessionId
      )
        return undefined
      return parseFeatureAgentFlowResult(result)
    },
    readAgentFlowPayload: async (sessionId, sourceId, signal) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const expected = readState()
      const result = await client.featureRequest<unknown>(
        {
          type: 'flow.payload',
          requestId: requestId(),
          payload: { sessionId, sourceId },
        },
        signal,
      )
      const current = readState()
      if (
        current.connectionEpoch !== expected.connectionEpoch ||
        current.activeSessionId !== expected.activeSessionId
      )
        return undefined
      return parseFeatureAgentFlowPayloadResult(result)
    },
    refreshChanges: refreshChangesState,
    getChangeDetail: async (changeId) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const result = await client.featureRequest<unknown>({
        type: 'changes.detail',
        requestId: requestId(),
        payload: { changeId },
      })
      return parseFeatureChangeDetail(result)
    },
    markChangeReviewed: async (changeId, reviewState) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const result = await client.featureRequest<unknown>({
        type: 'changes.markReviewed',
        requestId: requestId(),
        payload: { changeId, reviewState },
      })
      const changes = parseFeatureChangesResult(result)
      const change = changes?.[0]
      if (change !== undefined)
        setState((current) => ({
          ...current,
          changes: current.changes.map((entry) => (entry.changeId === change.changeId ? change : entry)),
        }))
      return change
    },
    openChangeDiff: async (changeId) => {
      if (typeof client.featureRequest !== 'function') return
      await client.featureRequest<unknown>({
        type: 'changes.openDiff',
        requestId: requestId(),
        payload: { changeId },
      })
    },
    openChange: async (changeId) => {
      if (typeof client.featureRequest !== 'function') return
      const change = readState().changes.find((entry) => entry.changeId === changeId)
      if (change === undefined) return
      const location =
        change.locations.find(
          (candidate) => candidate.path === change.relativePath && candidate.line !== undefined,
        ) ?? change.locations.find((candidate) => candidate.path === change.relativePath)
      await client.featureRequest<unknown>({
        type: 'navigation.open',
        requestId: requestId(),
        payload: {
          workspaceFolderId: change.workspaceFolderId,
          relativePath: change.relativePath,
          reveal: 'focus',
          ...(location?.line === undefined
            ? {}
            : {
                range: {
                  start: { line: location.line, column: 0 },
                  end: { line: location.line, column: 0 },
                },
              }),
        },
      })
    },
    refreshTasks: refreshTasksState,
    getTask: async (taskId) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const result = await client.featureRequest<unknown>({
        type: 'tasks.open',
        requestId: requestId(),
        payload: { taskId },
      })
      return parseFeatureTasksResult(result)?.items[0]
    },
    stopTask: (taskId, taskRevision) =>
      controlTask({
        type: 'tasks.stop',
        requestId: requestId(),
        payload: { taskId, taskRevision },
      }),
    answerTask: (taskId, interactionId, answer) =>
      controlTask({
        type: 'tasks.answer',
        requestId: requestId(),
        payload: { taskId, interactionId, answer },
      }),
    refreshCheckpoints: refreshCheckpointsState,
    createCheckpoint: async (label) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return undefined
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return undefined
      const normalizedLabel = label?.trim()
      const result = await client.featureRequest<unknown>({
        type: 'checkpoint.create',
        requestId: requestId(),
        payload: {
          sessionId,
          workspaceFolderId,
          ...(normalizedLabel === undefined || normalizedLabel === '' ? {} : { label: normalizedLabel }),
        },
      })
      const checkpoint = parseFeatureCheckpointsResult(result)?.[0]
      if (checkpoint === undefined) throw new Error(translate('app.error.checkpoint'))
      setState((current) =>
        current.activeSessionId !== sessionId
          ? current
          : {
              ...current,
              checkpoints: [
                checkpoint,
                ...current.checkpoints.filter((entry) => entry.checkpointId !== checkpoint.checkpointId),
              ],
            },
      )
      return checkpoint
    },
    previewCheckpoint: async (checkpointId) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return undefined
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return undefined
      const result = await client.featureRequest<unknown>({
        type: 'checkpoint.preview',
        requestId: requestId(),
        payload: { checkpointId, sessionId, workspaceFolderId },
      })
      return parseFeatureCheckpointPreviewResult(result)
    },
    deleteCheckpoint: async (checkpointId) => {
      if (typeof client.featureRequest !== 'function') return
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return
      const result = await client.featureRequest<unknown>({
        type: 'checkpoint.delete',
        requestId: requestId(),
        payload: { checkpointId, sessionId, workspaceFolderId },
      })
      const deleted = parseFeatureCheckpointsResult(result)?.[0]
      if (deleted === undefined) throw new Error(translate('app.error.checkpoint'))
      setState((current) => ({
        ...current,
        checkpoints: current.checkpoints.filter((entry) => entry.checkpointId !== checkpointId),
      }))
    },
    restoreCheckpoint: async (checkpointId, previewId, conflictPolicy) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return undefined
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return undefined
      const checkpoint = readState().checkpoints.find((entry) => entry.checkpointId === checkpointId)
      if (checkpoint?.expectedRevision === undefined) throw new Error(translate('app.error.checkpoint'))
      const result = await client.featureRequest<unknown>({
        type: 'checkpoint.restore',
        requestId: requestId(),
        payload: {
          checkpointId,
          sessionId,
          workspaceFolderId,
          expectedCurrentRevision: checkpoint.expectedRevision,
          previewId,
          conflictPolicy,
        },
      })
      const operation = parseFeatureOperationResult(result)
      if (operation === undefined) throw new Error(translate('app.error.checkpoint'))
      await refreshCheckpointsState(sessionId)
      return operation.state === 'completed' || operation.state === 'partial' ? operation.state : undefined
    },
    refreshPromptTemplates: refreshPromptTemplatesState,
    readPromptTemplate: async (templateId) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return undefined
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return undefined
      const result = await client.featureRequest<unknown>({
        type: 'prompt.template.read',
        requestId: requestId(),
        payload: { templateId, sessionId, workspaceFolderId },
      })
      return parseFeaturePromptTemplateResult(result)
    },
    insertPromptTemplate: async (templateId, variables) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return undefined
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return undefined
      const result = await client.featureRequest<unknown>({
        type: 'prompt.template.insert',
        requestId: requestId(),
        payload: {
          templateId,
          sessionId,
          workspaceFolderId,
          ...(variables === undefined ? {} : { variables }),
        },
      })
      return parseFeaturePromptTemplateInsertionResult(result)
    },
    createPromptTemplate: async (draft) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return undefined
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return undefined
      const result = await client.featureRequest<unknown>({
        type: 'prompt.template.create',
        requestId: requestId(),
        payload: {
          ...draft,
          sessionId,
          workspaceFolderId,
          variables: promptTemplateVariables(draft.variables),
        },
      })
      const template = parseFeaturePromptTemplatesResult(result)?.[0]
      if (template === undefined) throw new Error(translate('app.error.promptTemplate'))
      setState((current) => ({
        ...current,
        promptTemplates: [
          template,
          ...current.promptTemplates.filter((entry) => entry.templateId !== template.templateId),
        ],
      }))
      return template
    },
    updatePromptTemplate: async (templateId, patch) => {
      if (typeof client.featureRequest !== 'function') return undefined
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return undefined
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return undefined
      const result = await client.featureRequest<unknown>({
        type: 'prompt.template.update',
        requestId: requestId(),
        payload: {
          templateId,
          sessionId,
          workspaceFolderId,
          ...(patch.title === undefined ? {} : { title: patch.title }),
          ...(patch.description === undefined ? {} : { description: patch.description }),
          ...(patch.templateText === undefined ? {} : { templateText: patch.templateText }),
          ...(patch.variables === undefined ? {} : { variables: promptTemplateVariables(patch.variables) }),
        },
      })
      const template = parseFeaturePromptTemplatesResult(result)?.[0]
      if (template === undefined) throw new Error(translate('app.error.promptTemplate'))
      setState((current) => ({
        ...current,
        promptTemplates: [
          template,
          ...current.promptTemplates.filter((entry) => entry.templateId !== template.templateId),
        ],
      }))
      return template
    },
    deletePromptTemplate: async (templateId) => {
      if (typeof client.featureRequest !== 'function') return
      const sessionId = readState().activeSessionId
      if (sessionId === undefined) return
      const workspaceFolderId = sessionWorkspaceFolderId(sessionId)
      if (workspaceFolderId === undefined) return
      const result = await client.featureRequest<unknown>({
        type: 'prompt.template.delete',
        requestId: requestId(),
        payload: { templateId, sessionId, workspaceFolderId },
      })
      if (parseFeatureOperationResult(result) === undefined)
        throw new Error(translate('app.error.promptTemplate'))
      setState((current) => ({
        ...current,
        promptTemplates: current.promptTemplates.filter((entry) => entry.templateId !== templateId),
      }))
    },
  }

  const applyFeatureEvent = (message: FeatureHostEvent): boolean => {
    if (message.name === 'editor.context.changed') {
      void refreshEditorContextState()
      return true
    }
    if (message.name === 'editor.context.availability.changed') {
      const availableKinds = parseEditorContextAvailableKinds(message.availableKinds)
      if (availableKinds !== undefined)
        setState((current) => ({ ...current, editorContextAvailableKinds: availableKinds }))
      return true
    }
    if (message.name === 'changes.invalidated' && message.sessionId === readState().activeSessionId) {
      scheduleChanges(message.sessionId)
      return true
    }
    if (message.name === 'changes.updated' && message.change.sessionId === readState().activeSessionId) {
      scheduleChanges(message.change.sessionId)
      return true
    }
    if (message.name === 'tasks.updated' || message.name === 'tasks.invalidated') {
      const { activeSessionId, taskScope, taskIncludeCompleted } = readState()
      const sessionId = message.name === 'tasks.updated' ? message.task.sessionId : message.sessionId
      // Until a requested scope/filter is published, the visible snapshot
      // still describes the previous choice. Reconcile the in-flight read.
      if ((taskRefresh?.scope ?? taskScope) !== 'workspace' && sessionId !== activeSessionId) return false
      if (taskRefresh !== undefined) taskRefresh.dirty = true
      else void refreshTasksState(activeSessionId, taskIncludeCompleted, taskScope).catch(() => undefined)
      return true
    }
    if (
      message.name === 'checkpoint.updated' &&
      message.checkpoint.sessionId === readState().activeSessionId
    ) {
      void refreshCheckpointsState(message.checkpoint.sessionId)
      return true
    }
    return false
  }

  // A Changes scan may walk the entire history. Retain only the latest
  // automatic request while a panel is hidden. Explicit reads stay immediate.
  const scheduleChanges = (sessionId: string): void => {
    if (editorVisible) void refreshChangesState(sessionId)
    else deferredChanges = sessionId
  }
  const refreshSessionScopedStates = (sessionId: string): void => {
    scheduleChanges(sessionId)
    void refreshTasksState(sessionId).catch(() => undefined)
    void refreshCheckpointsState(sessionId)
    void refreshPromptTemplatesState(sessionId)
  }

  return {
    methods,
    applyFeatureEvent,
    refreshSessionScopedStates,
    setEditorVisible: (visible) => {
      editorVisible = visible
      if (!visible) return
      const pending = deferredChanges
      deferredChanges = undefined
      if (pending !== undefined && pending === readState().activeSessionId) void refreshChangesState(pending)
    },
    refreshEditorContextForOpen: (workspaceFolderId) => {
      void refreshEditorContextState(workspaceFolderId)
    },
    retireForSessionSwitch: () => {
      deferredChanges = undefined
      editorContextRefreshGeneration += 1
      retireChangesRefresh()
      taskViewGeneration += 1
      retireTaskRefresh()
      checkpointsRefreshGeneration += 1
      promptTemplatesRefreshGeneration += 1
      // A failed open keeps the previous conversation on screen. Retired
      // reads no longer own their finally blocks, so release their UI here.
      setState((current) =>
        current.editorContextLoading ||
        current.changesLoading ||
        current.tasksLoading ||
        current.checkpointsLoading ||
        current.promptTemplatesLoading
          ? {
              ...current,
              editorContextLoading: false,
              changesLoading: false,
              tasksLoading: false,
              checkpointsLoading: false,
              promptTemplatesLoading: false,
            }
          : current,
      )
    },
    discardEditorContextForSessionSwitch,
    discardEditorContextForWorkspaceChange,
  }
}
