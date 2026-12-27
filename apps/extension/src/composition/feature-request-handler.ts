import * as vscode from 'vscode'
import type { BillingFeatureHost } from '../billing/billing-feature-handler.js'
import type { EditorBridgeHost } from '../editor/editor-bridge-host.js'
import {
  AppError,
  SCHEDULE_INPUT_ERROR_CODES,
  fitPromptTemplateVariableValue,
  type CheckpointSummary,
  type EditorContextOwner,
  type SessionDetail,
  type TimedUserQuestionAnswer,
  type TimedUserQuestionAnswerItem,
} from '@dsh-vscode/domain'
import type {
  BackendService,
  AdvancedAgentUseCases,
  ChangeUseCases,
  CheckpointUseCases,
  EditorContextUseCases,
  NavigationUseCases,
  PromptTemplateUseCases,
} from '@dsh-vscode/application'
import {
  TaskUseCases,
  PluginBundleUseCases,
  ScheduleUseCases,
  UserQuestionUseCases,
  ModsBandUseCases,
  InspectorUseCases,
} from '@dsh-vscode/application'
import { redactMultilineText } from '@dsh-vscode/dsh-adapter/redaction'
import type { FeatureRequest } from '@dsh-vscode/webview-protocol'
import { handleAccountFeatureRequest } from '../account/account-feature-handler.js'
import type { AccountLifecycleHost } from '../account/account-lifecycle-host.js'
import {
  handlePluginBundleFeatureRequest,
  type PluginInstallRequestCoordinator,
} from '../plugins/plugin-bundle-feature-handler.js'
import {
  createPluginBundleEnableConfirmation,
  createPluginEntryEnableConfirmation,
} from '../plugins/confirm-plugin-bundle-enable.js'
import {
  createPluginBuildApprovalConfirmation,
  createPluginInstallConfirmation,
  createPluginRemoveConfirmation,
} from '../plugins/plugin-manager-confirmations.js'
import { handleScheduleFeatureRequest } from '../schedules/schedule-feature-handler.js'
import { scopedSchedule } from '../schedules/schedule-scope.js'
import { handleCheckpointFeatureRequest } from '../checkpoints/checkpoint-feature-handler.js'
import { handleTaskFeatureRequest } from '../tasks/task-feature-handler.js'
import { handlePromptTemplateFeatureRequest } from '../prompts/prompt-template-feature-handler.js'
import { handleChangeFeatureRequest } from '../changes/change-feature-handler.js'
import { handleFlowFeatureRequest } from '../flow/flow-feature-handler.js'
import type { ChangeSetTracker } from '../changes/change-set-tracker.js'
import type { TaskCenterRegistry } from '../tasks/task-center-registry.js'
import { workspaceFolderId } from '../editor/workspace-path-guard.js'
import { featureContextItem, featureContextKinds } from './editor-files.js'
import type { SessionScope } from './session-scope.js'
import type { PostFeatureEvent } from './host-event-pipeline.js'
import { inspectorClientUrl } from './inspector-client-url.js'
import { workspaceSafeDiagnosticText } from './diagnostic-text.js'

export interface FeatureRequestHandlerDependencies {
  readonly billing?: BillingFeatureHost
  readonly editorCompanion?: () => Pick<EditorBridgeHost, 'snapshot' | 'readStatus' | 'configure' | 'action'>
  readonly getAccountLifecycleHost: () => AccountLifecycleHost | undefined
  readonly backendService: BackendService
  readonly pluginInstallRequests: PluginInstallRequestCoordinator
  readonly listCurrentWorkspaces: SessionScope['listCurrentWorkspaces']
  readonly requireCurrentWorkspaceSession: SessionScope['requireCurrentWorkspaceSession']
  readonly featureContextOwner: (workspaceFolderIdValue?: string) => EditorContextOwner
  readonly editorContextUseCases: EditorContextUseCases
  readonly postFeatureEvent: PostFeatureEvent
  readonly postEditorContextAvailabilityEvent: () => Promise<void>
  readonly navigationUseCases: NavigationUseCases
  readonly changeUseCases: ChangeUseCases
  readonly changeTracker: ChangeSetTracker
  readonly checkpointUseCases: CheckpointUseCases
  readonly featureWorkspaceFolderId: (
    requestedWorkspaceFolderId: string | undefined,
    session: SessionDetail | undefined,
  ) => string
  readonly postCheckpointFeatureEvent: (checkpoint: CheckpointSummary) => Promise<boolean>
  readonly taskRegistry: TaskCenterRegistry
  readonly promptTemplateUseCases: PromptTemplateUseCases
  readonly currentWorkspaceFolders: () => readonly vscode.WorkspaceFolder[]
  readonly advancedUseCases: AdvancedAgentUseCases
}

export interface FeatureRequestHandler {
  readonly handleFeatureRequest: (
    request: FeatureRequest,
    signal: AbortSignal,
    surfaceId?: string,
    selectionForSurface?: (surfaceId: string) => string | undefined,
  ) => Promise<unknown>
}

/** Dispatch every staged feature route (account, plugins, schedules, editor
 * context, navigation, checkpoints, tasks, prompt templates, changes). */
export function createFeatureRequestHandler(deps: FeatureRequestHandlerDependencies): FeatureRequestHandler {
  const {
    getAccountLifecycleHost,
    backendService,
    pluginInstallRequests,
    listCurrentWorkspaces,
    requireCurrentWorkspaceSession,
    featureContextOwner,
    editorContextUseCases,
    postFeatureEvent,
    postEditorContextAvailabilityEvent,
    navigationUseCases,
    changeUseCases,
    changeTracker,
    checkpointUseCases,
    featureWorkspaceFolderId,
    postCheckpointFeatureEvent,
    taskRegistry,
    promptTemplateUseCases,
    currentWorkspaceFolders,
    advancedUseCases,
  } = deps
  const requireTrustedWorkspace = (message: string): void => {
    if (!vscode.workspace.isTrusted)
      throw new AppError({ code: 'PERMISSION_DENIED', message, retryable: false })
  }
  const handleFeatureRequest = async (
    request: FeatureRequest,
    signal: AbortSignal,
    surfaceId?: string,
    selectionForSurface?: (surfaceId: string) => string | undefined,
  ): Promise<unknown> => {
    if (
      request.type === 'billing.settings.read' ||
      request.type === 'billing.settings.save' ||
      request.type === 'billing.estimate' ||
      request.type === 'billing.catalog.read' ||
      request.type === 'billing.reference.read' ||
      request.type === 'billing.reference.search'
    ) {
      if (deps.billing === undefined)
        throw new AppError({ code: 'FEATURE_DISABLED', message: 'Billing is unavailable.', retryable: false })
      return deps.billing.handle(request, signal)
    }
    if (
      request.type === 'editor.companion.status' ||
      request.type === 'editor.companion.configure' ||
      request.type === 'editor.companion.action'
    ) {
      signal.throwIfAborted()
      const editor = deps.editorCompanion?.()
      if (editor === undefined)
        throw new AppError({
          code: 'FEATURE_DISABLED',
          message: 'Editor integration is still starting. Try again shortly.',
          retryable: true,
        })
      if (request.type === 'editor.companion.configure')
        return editor.configure({
          ...(request.payload.enabled === undefined ? {} : { enabled: request.payload.enabled }),
          ...(request.payload.autoSetup === undefined ? {} : { autoSetup: request.payload.autoSetup }),
          ...(request.payload.allowEdits === undefined ? {} : { allowEdits: request.payload.allowEdits }),
        })
      if (request.type === 'editor.companion.action') return editor.action(request.payload.action)
      return editor.readStatus()
    }
    if (
      request.type === 'inspector.devtools.status' ||
      request.type === 'inspector.devtools.open' ||
      request.type === 'inspector.devtools.copy'
    ) {
      const backend = backendService.requireBackend()
      if (vscode.env.remoteName !== undefined && vscode.env.uiKind === vscode.UIKind.Web)
        return { kind: 'inspector.devtools', available: false, outcome: 'unavailable' }
      const target =
        backend.inspectorDevtools === undefined
          ? { available: false as const }
          : await new InspectorUseCases(backend.inspectorDevtools).discover(signal)
      if (signal.aborted || backendService.requireBackend() !== backend)
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'Inspector discovery was cancelled.',
          retryable: false,
        })
      if (!target.available) return { kind: 'inspector.devtools', available: false, outcome: 'unavailable' }
      if (request.type === 'inspector.devtools.status')
        return { kind: 'inspector.devtools', available: true, outcome: 'status' }
      const frontendUrl = await inspectorClientUrl(target.frontendUrl, signal)
      if (signal.aborted || backendService.requireBackend() !== backend)
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'Inspector forwarding was cancelled.',
          retryable: false,
        })
      if (request.type === 'inspector.devtools.copy') {
        await vscode.env.clipboard.writeText(frontendUrl)
        return { kind: 'inspector.devtools', available: true, outcome: 'copied' }
      }
      if (request.type === 'inspector.devtools.open') {
        const opened = await vscode.env.openExternal(vscode.Uri.parse(frontendUrl))
        if (!opened)
          throw new AppError({
            code: 'PROCESS_FAILED',
            message: 'Chrome DevTools could not be opened. Copy the Inspector link and open it in Chrome.',
            retryable: true,
          })
        return { kind: 'inspector.devtools', available: true, outcome: 'opened' }
      }
      return { kind: 'inspector.devtools', available: true, outcome: 'status' }
    }
    if (request.type === 'mods.band.read' || request.type === 'mods.band.press') {
      const backend = backendService.requireBackend()
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      if (backendService.requireBackend() !== backend || signal.aborted)
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'The mod drawing request was cancelled.',
          retryable: false,
        })
      if (backend.modsBand === undefined) {
        if (request.type === 'mods.band.read') return { kind: 'mods.band', available: false, snapshot: null }
        throw new AppError({
          code: 'CAPABILITY_UNAVAILABLE',
          message: 'This DSH connection does not expose mod drawings.',
          retryable: false,
        })
      }
      const useCases = new ModsBandUseCases(backend.modsBand)
      const result =
        request.type === 'mods.band.read'
          ? await useCases.read(request.payload.sessionId, request.payload.afterGeneration, signal)
          : {
              available: true,
              snapshot: await useCases.press(
                request.payload.sessionId,
                request.payload.generation,
                request.payload.actionId,
                signal,
              ),
            }
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      if (backendService.requireBackend() !== backend || signal.aborted)
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'The mod drawing request was cancelled.',
          retryable: false,
        })
      return { kind: 'mods.band', ...result }
    }
    if (
      request.type === 'user-question.wait.attach' ||
      request.type === 'user-question.wait.release' ||
      request.type === 'user-question.reply.read' ||
      request.type === 'user-question.answer'
    ) {
      const questionBackend = backendService.requireBackend()
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      if (backendService.requireBackend() !== questionBackend || signal.aborted)
        throw new AppError({
          code: 'STALE_INTERACTION',
          message: 'The DSH question connection changed.',
          retryable: true,
        })
      const userQuestions = new UserQuestionUseCases(backendService)
      if (request.type === 'user-question.reply.read') {
        const status = await userQuestions.replyStatus(
          request.payload.sessionId,
          request.payload.callId,
          signal,
        )
        if (backendService.requireBackend() !== questionBackend || signal.aborted)
          throw new AppError({
            code: 'STALE_INTERACTION',
            message: 'The DSH question connection changed.',
            retryable: true,
          })
        return { kind: 'question.reply', status }
      }
      if (request.type === 'user-question.wait.attach') {
        const remainingMs = await userQuestions.attachWait(
          request.payload.sessionId,
          request.payload.callId,
          signal,
        )
        return { kind: 'question.wait', remainingMs: remainingMs ?? null }
      }
      if (request.type === 'user-question.wait.release') {
        await userQuestions.releaseWait(request.payload.sessionId, request.payload.callId)
        return { kind: 'empty' }
      }
      requireTrustedWorkspace('Trust the workspace before responding to DSH questions.')
      const answer: TimedUserQuestionAnswer = {
        answers: request.payload.answer.answers.map((item): TimedUserQuestionAnswerItem => {
          const projected = { id: item.id, selected: item.selected }
          return typeof item.custom === 'string' ? { ...projected, custom: item.custom } : projected
        }),
      }
      return {
        kind: 'question.answer',
        accepted: await userQuestions.answer(
          request.payload.sessionId,
          request.payload.callId,
          answer,
          signal,
        ),
      }
    }
    if (
      request.type === 'account.state' ||
      request.type === 'account.signIn' ||
      request.type === 'account.cancelSignIn' ||
      request.type === 'account.signOutImpact' ||
      request.type === 'account.signOut' ||
      request.type === 'account.details.read' ||
      request.type === 'account.bonus.ack' ||
      request.type === 'account.page.open'
    ) {
      return handleAccountFeatureRequest(request, getAccountLifecycleHost(), signal)
    }
    if (
      request.type === 'plugin.bundles.list' ||
      request.type === 'plugin.registries.list' ||
      request.type === 'plugin.spec.inspect' ||
      request.type === 'plugin.bundle.install' ||
      request.type === 'plugin.bundle.cancelInstall' ||
      request.type === 'plugin.bundle.waitForInstall' ||
      request.type === 'plugin.bundle.setEnabled' ||
      request.type === 'plugin.bundle.remove' ||
      request.type === 'plugin.entry.setEnabled'
    ) {
      if (
        request.type === 'plugin.bundle.install' ||
        request.type === 'plugin.bundle.setEnabled' ||
        request.type === 'plugin.bundle.remove' ||
        request.type === 'plugin.entry.setEnabled'
      )
        requireTrustedWorkspace('Trust the workspace before modifying DSH plugins.')
      const backend = backendService.requireBackend()
      const bundles = new PluginBundleUseCases(backend)
      const present = (
        message: string,
        options: { readonly modal: true; readonly detail: string },
        confirmLabel: string,
      ): Thenable<string | undefined> => vscode.window.showWarningMessage(message, options, confirmLabel)
      const translate = (message: string, detail?: string): string =>
        detail === undefined ? vscode.l10n.t(message) : vscode.l10n.t(message, detail)
      const confirmEnable = createPluginBundleEnableConfirmation(present, translate, vscode.env.language)
      const confirmPluginEntryEnable = createPluginEntryEnableConfirmation(
        present,
        translate,
        vscode.env.language,
      )
      return handlePluginBundleFeatureRequest(
        request,
        bundles,
        signal,
        {
          enable: confirmEnable,
          pluginEntryEnable: confirmPluginEntryEnable,
          install: createPluginInstallConfirmation(present, translate),
          remove: createPluginRemoveConfirmation(present, translate),
          builds: createPluginBuildApprovalConfirmation(present, translate),
        },
        pluginInstallRequests,
      )
    }
    if (
      request.type === 'schedule.catalog' ||
      request.type === 'schedule.list' ||
      request.type === 'schedule.history' ||
      request.type === 'schedule.update' ||
      request.type === 'schedule.delete' ||
      request.type === 'schedule.create' ||
      request.type === 'schedule.run'
    ) {
      const backend = backendService.requireBackend()
      if (backend.schedules === undefined)
        throw new AppError({
          code: 'CAPABILITY_UNAVAILABLE',
          message: 'The connected DSH version does not expose scheduled tasks.',
          retryable: false,
        })
      const schedules = new ScheduleUseCases(backend.schedules)
      const ensureTrust = (): void => {
        if (
          !vscode.workspace.isTrusted &&
          (request.type === 'schedule.create' ||
            request.type === 'schedule.run' ||
            (request.type === 'schedule.update' &&
              (request.payload.active !== false ||
                request.payload.title !== undefined ||
                request.payload.prompt !== undefined ||
                request.payload.change !== undefined)))
        )
          throw new AppError({
            code: 'PERMISSION_DENIED',
            message: 'Trust the workspace before changing Schedule execution.',
            retryable: false,
          })
      }
      ensureTrust()
      const ensureConnection = (): void => {
        if (signal.aborted || backendService.requireBackend() !== backend)
          throw new AppError({
            code: 'REQUEST_CANCELLED',
            message: 'The Schedule connection changed.',
            retryable: true,
          })
      }
      if (request.type === 'schedule.create') {
        const workspaces = await listCurrentWorkspaces(signal)
        ensureConnection()
        const workspace = workspaces.find((item) => item.id === request.payload.workspaceId)
        if (workspace?.path === undefined)
          throw new AppError({
            code: 'RESOURCE_NOT_OWNED',
            message: 'The Schedule workspace is not owned by this window.',
            retryable: false,
          })
        const { title, prompt, timing, targetMode } = request.payload
        let created
        ensureTrust()
        try {
          created = await schedules.create(
            {
              title,
              prompt,
              timing,
              targetMode,
              workspaceId: workspace.id,
              workingDirectory: workspace.path,
            },
            signal,
          )
        } catch (error) {
          ensureConnection()
          const reason =
            error instanceof AppError
              ? SCHEDULE_INPUT_ERROR_CODES.find((value) => value === error.context?.scheduleReason)
              : undefined
          if (reason !== undefined) return { kind: 'schedule.create.refused', reason }
          throw error
        }
        ensureConnection()
        const item = scopedSchedule(created, workspaces)
        if (item === undefined || item.workspaceId !== workspace.id)
          throw new AppError({
            code: 'PROTOCOL_ERROR',
            message: 'The created Schedule target did not match its workspace.',
            retryable: false,
          })
        return { kind: 'schedule.created', item }
      }
      if (request.type === 'schedule.catalog') {
        const [items, workspaces] = await Promise.all([
          schedules.catalog(signal),
          listCurrentWorkspaces(signal),
        ])
        ensureConnection()
        return {
          kind: 'schedule.catalog',
          items: items.flatMap((item) => {
            const safe = scopedSchedule(item, workspaces)
            return safe === undefined ? [] : [safe]
          }),
          ...(backend.schedules.management === 'host'
            ? { management: 'host', workspaces: workspaces.map(({ id, name }) => ({ id, name })) }
            : {}),
        }
      }
      if (backend.schedules.management === 'host' && request.type !== 'schedule.list') {
        const [items, workspaces] = await Promise.all([
          schedules.catalog(signal),
          listCurrentWorkspaces(signal),
        ])
        ensureConnection()
        const found = items.find((item) => item.id === request.payload.id)
        const owned = found === undefined ? undefined : scopedSchedule(found, workspaces)
        if (
          owned === undefined ||
          ('sessionId' in request.payload &&
            request.payload.sessionId !== undefined &&
            request.payload.sessionId !== owned.sessionId)
        )
          throw new AppError({
            code: 'RESOURCE_NOT_OWNED',
            message: 'The Schedule is not owned by this window.',
            retryable: false,
          })
        if (
          (request.type === 'schedule.update' || request.type === 'schedule.delete') &&
          request.payload.expectedUpdatedAt === undefined
        )
          throw new AppError({
            code: 'INVALID_CONFIGURATION',
            message: 'An explicit Schedule edit revision is required.',
            retryable: false,
          })
      } else if ('sessionId' in request.payload && typeof request.payload.sessionId === 'string') {
        await requireCurrentWorkspaceSession(request.payload.sessionId, signal, { allowArchived: true })
        ensureConnection()
      } else
        throw new AppError({
          code: 'RESOURCE_NOT_OWNED',
          message: 'A Schedule session is required.',
          retryable: false,
        })
      // Trust authorises dispatch. A later revocation cannot turn an already
      // committed write into a definite preflight refusal that invites replay.
      ensureTrust()
      const result = await handleScheduleFeatureRequest(request, schedules, signal)
      ensureConnection()
      return result
    }
    if (
      !vscode.workspace.isTrusted &&
      (request.type === 'editor.context.capture' ||
        request.type === 'editor.context.list' ||
        request.type === 'editor.context.preview' ||
        request.type === 'editor.context.release' ||
        request.type === 'navigation.open')
    )
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: 'Trust the workspace before using editor context or navigation.',
        retryable: false,
      })
    if (request.type === 'editor.context.capture') {
      const owner = featureContextOwner(request.payload.workspaceFolderId)
      const item = await editorContextUseCases.capture(
        {
          kind: request.payload.kind === 'open-document' ? 'file' : request.payload.kind,
          ...(request.payload.workspaceFolderId === undefined
            ? {}
            : { workspaceFolderId: request.payload.workspaceFolderId }),
        },
        owner,
        signal,
      )
      void postFeatureEvent('editor.context.changed', { contextRef: item.ref.contextRef, action: 'added' })
      return {
        kind: 'editor.context',
        items: [featureContextItem(item)],
        availableKinds: featureContextKinds(await editorContextUseCases.availability(owner, signal)),
      }
    }
    if (request.type === 'editor.context.list') {
      const owner = featureContextOwner(request.payload.workspaceFolderId)
      const [items, availability] = await Promise.all([
        editorContextUseCases.list(owner, signal),
        editorContextUseCases.availability(owner, signal),
      ])
      return {
        kind: 'editor.context',
        items: items.map(featureContextItem),
        availableKinds: featureContextKinds(availability),
      }
    }
    if (request.type === 'editor.context.preview') {
      const preview = await editorContextUseCases.preview(
        request.payload.contextRef,
        featureContextOwner(request.payload.workspaceFolderId),
        signal,
      )
      return {
        kind: 'editor.preview',
        contextRef: preview.contextRef,
        // The preview renders inside a `<pre>`: its line breaks and indentation
        // are the content, so only credentials are replaced.
        redactedPreviewText: redactMultilineText(preview.text, 32_768),
        language: 'plaintext',
        truncated: preview.truncated,
        expiresAt: preview.expiresAt,
      }
    }
    if (request.type === 'editor.context.release') {
      const owner = featureContextOwner(request.payload.workspaceFolderId)
      await editorContextUseCases.release(request.payload.contextRefs, owner, signal)
      for (const contextRef of request.payload.contextRefs)
        void postFeatureEvent('editor.context.changed', { contextRef, action: 'released' })
      void postEditorContextAvailabilityEvent()
      return { kind: 'empty' }
    }
    if (request.type === 'navigation.open') {
      await navigationUseCases.openFile(
        request.payload.workspaceFolderId,
        request.payload.relativePath,
        request.payload.range,
        signal,
        request.payload.reveal === 'preserve-focus',
      )
      return { kind: 'operation', operationId: request.requestId, state: 'completed' }
    }
    if (
      request.type === 'checkpoint.create' ||
      request.type === 'checkpoint.list' ||
      request.type === 'checkpoint.preview' ||
      request.type === 'checkpoint.delete' ||
      request.type === 'checkpoint.restore'
    )
      return handleCheckpointFeatureRequest(request, signal, {
        changeUseCases,
        checkpointUseCases,
        refreshAuthoritativeChanges: (sessionId, workspaceId, abortSignal) =>
          changeTracker.refreshAuthoritative(
            backendService.requireBackend(),
            sessionId,
            workspaceId,
            abortSignal,
          ),
        requireCurrentWorkspaceSession,
        featureWorkspaceFolderId,
        postCheckpointFeatureEvent,
      })
    if (
      request.type === 'tasks.list' ||
      request.type === 'tasks.open' ||
      request.type === 'tasks.stop' ||
      request.type === 'tasks.answer'
    ) {
      if (request.type === 'tasks.answer')
        requireTrustedWorkspace('Trust the workspace before responding to DSH interactions.')
      const { repository, assertCurrent, getTaskSessionId, setTaskSessionId, setTaskListScope } =
        taskRegistry.forSurface(
          surfaceId,
          surfaceId === undefined ? undefined : () => selectionForSurface?.(surfaceId),
        )
      return handleTaskFeatureRequest(request, signal, {
        taskUseCases: new TaskUseCases(repository),
        assertCurrent,
        requireCurrentWorkspaceSession,
        featureWorkspaceFolderId,
        isOpenWorkspaceFolderId: (id) =>
          currentWorkspaceFolders().some((folder) => workspaceFolderId(folder) === id),
        hasWorkspaceFolders: () => currentWorkspaceFolders().length > 0,
        getTaskSessionId,
        setTaskSessionId,
        setTaskListScope,
      })
    }
    if (
      request.type === 'prompt.template.list' ||
      request.type === 'prompt.template.read' ||
      request.type === 'prompt.template.insert' ||
      request.type === 'prompt.template.create' ||
      request.type === 'prompt.template.update' ||
      request.type === 'prompt.template.delete'
    )
      return handlePromptTemplateFeatureRequest(request, signal, {
        promptTemplateUseCases,
        requireCurrentWorkspaceSession,
        featureWorkspaceFolderId,
        resolveVariables: (session) => resolvePromptTemplateVariables(session, currentWorkspaceFolders()),
      })
    if (
      request.type === 'changes.list' ||
      request.type === 'changes.detail' ||
      request.type === 'changes.markReviewed' ||
      request.type === 'changes.openDiff'
    )
      return handleChangeFeatureRequest(request, signal, {
        changeUseCases,
        changeTracker,
        requireBackend: () => backendService.requireBackend(),
        requireCurrentWorkspaceSession,
        featureWorkspaceFolderId,
        isOpenWorkspaceFolderId: (id) =>
          currentWorkspaceFolders().some((folder) => workspaceFolderId(folder) === id),
        openChangeDiff: (change, abortSignal) =>
          navigationUseCases.openChangeDiff(
            change.workspaceFolderId,
            change.relativePath,
            change.status,
            change.diffs ?? [],
            abortSignal,
          ),
      })
    if (request.type === 'flow.read' || request.type === 'flow.payload') {
      if (request.type === 'flow.payload')
        requireTrustedWorkspace('Trust the workspace before reading flow payloads.')
      return handleFlowFeatureRequest(request, signal, {
        advancedUseCases,
        requireBackend: () => backendService.requireBackend(),
        requireCurrentWorkspaceSession,
      })
    }
    throw new AppError({
      code: 'FEATURE_DISABLED',
      message: `The staged feature route ${request.type} is not enabled yet.`,
      retryable: false,
    })
  }
  return { handleFeatureRequest }
}

async function resolvePromptTemplateVariables(
  session: SessionDetail,
  folders: readonly vscode.WorkspaceFolder[],
): Promise<Readonly<Record<string, string>>> {
  // Every value must fit the per-variable budget the template expander
  // enforces; one oversized value would otherwise fail the whole insert.
  const values = await collectPromptTemplateVariables(session, folders)
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, fitPromptTemplateVariableValue(value)]),
  )
}

async function collectPromptTemplateVariables(
  session: SessionDetail,
  folders: readonly vscode.WorkspaceFolder[],
): Promise<Readonly<Record<string, string>>> {
  const values: Record<string, string> = {}
  const sessionTitle = session.title.trim()
  if (sessionTitle !== '') values.sessionTitle = sessionTitle
  const activeEditor = vscode.window.activeTextEditor
  const activeFolder =
    activeEditor === undefined
      ? folders[0]
      : (vscode.workspace.getWorkspaceFolder(activeEditor.document.uri) ?? folders[0])
  if (activeFolder !== undefined) values.workspaceName = activeFolder.name
  if (activeEditor === undefined) return values
  const ownedFolder = vscode.workspace.getWorkspaceFolder(activeEditor.document.uri)
  if (ownedFolder === undefined) return values
  const relativePath = vscode.workspace.asRelativePath(activeEditor.document.uri, false)
  if (relativePath !== '') values.currentFile = relativePath
  if (!activeEditor.selection.isEmpty) {
    const selectedText = activeEditor.document.getText(activeEditor.selection)
    if (selectedText.trim() !== '') values.selection = selectedText
  }
  const diagnostics = vscode.languages.getDiagnostics(activeEditor.document.uri)
  const roots = folders.map((folder) => folder.uri.fsPath)
  if (diagnostics.length > 0) {
    const formatted = diagnostics
      .slice(0, 20)
      .map(
        (diag) =>
          `${relativePath}:${diag.range.start.line + 1}:${diag.range.start.character + 1} ${workspaceSafeDiagnosticText(diag.message, roots)}`,
      )
      .join('\n')
    if (formatted !== '') values.currentDiagnostics = formatted
  }
  try {
    const symbols = await vscode.commands.executeCommand<
      readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[]
    >('vscode.executeDocumentSymbolProvider', activeEditor.document.uri)
    const symbolName = enclosingSymbolName(symbols, activeEditor.selection.active)
    if (symbolName !== undefined) values.currentSymbol = symbolName
  } catch {
    // Language services are optional; leave currentSymbol unset when unavailable.
  }
  return values
}

function enclosingSymbolName(
  symbols: readonly (vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined,
  position: vscode.Position,
): string | undefined {
  if (symbols === undefined) return undefined
  for (const symbol of symbols) {
    if ('range' in symbol) {
      if (symbol.range.contains(position)) {
        const nested = enclosingSymbolName(symbol.children, position)
        return nested ?? symbol.name
      }
    } else if (symbol.location.range.contains(position)) {
      return symbol.name
    }
  }
  return undefined
}
