import * as vscode from 'vscode'
import { AppError, type DshBackend, type SessionDetail, type SessionSummary } from '@dsh-vscode/domain'
import type { WebviewRequest } from '@dsh-vscode/webview-protocol'
import { publicList } from './public-projection.js'
import { listScopedSessions } from './session-directory.js'
import { pathExists } from './runtime.js'
import { requireCatalogOwnedSession, type SessionOpenRetrySnapshot } from './session-scope.js'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'
import type { TranscriptWindowService } from '../view/transcript-window.js'
import { unsupportedRequest } from './request-routing.js'
import { exportFileBaseName } from './export-file-name.js'
import {
  elapsedTimingMs,
  safeTimingReporter,
  timingNow,
  type SessionOpenTimingReporter,
} from './session-open-timing.js'

type SessionRequest = Extract<WebviewRequest, { type: `session.${string}` | 'subagent.history' }>
type SessionDependencies = Pick<
  RequestGatewayDependencies,
  | 'backendService'
  | 'workspaceUseCases'
  | 'sessionUseCases'
  | 'modelUseCases'
  | 'exportUseCases'
  | 'attachmentTokens'
  | 'editorContextUseCases'
  | 'contextOwnerForSession'
  | 'currentFeatureSessionBinding'
  | 'workspaceFolderIdForSession'
  | 'currentWorkspaceFolders'
  | 'listCurrentWorkspaces'
  | 'listCurrentArchivedSessionIds'
  | 'ensureCurrentWorkspace'
  | 'requireCurrentWorkspaceSession'
  | 'requireCurrentWorkspaceId'
  | 'requireOwnedQueuedInput'
> & {
  readonly prepareEditorSession?: (sessionId: string, signal: AbortSignal) => Promise<void>
  readonly advancedUseCases: Pick<RequestGatewayDependencies['advancedUseCases'], 'listSubagentHistory'>
  readonly sessionWatch?: Pick<RequestGatewayDependencies['sessionWatch'], 'hasRunningJobs'>
  readonly previewDemand?: (sessionId: string, opening: boolean) => boolean | undefined
  readonly transcript: TranscriptWindowService
  readonly publicValue: (value: unknown) => unknown
  /** Advisory per-phase timings for the explicit session.open route. */
  readonly reportOpenTiming?: SessionOpenTimingReporter
}

export function isSessionRequest(request: WebviewRequest): request is SessionRequest {
  return request.type.startsWith('session.') || request.type === 'subagent.history'
}

export function createSessionRequestHandler(
  deps: SessionDependencies,
): (
  request: SessionRequest,
  signal: AbortSignal,
  assertOpenCurrent: (sessionId: string) => void,
  promptRead?: AbortSignal,
) => Promise<unknown> {
  const {
    backendService,
    workspaceUseCases,
    sessionUseCases,
    modelUseCases,
    exportUseCases,
    attachmentTokens,
    editorContextUseCases,
    contextOwnerForSession,
    currentFeatureSessionBinding,
    workspaceFolderIdForSession,
    currentWorkspaceFolders,
    listCurrentWorkspaces,
    ensureCurrentWorkspace,
    requireCurrentWorkspaceSession,
    requireCurrentWorkspaceId,
    requireOwnedQueuedInput,
    publicValue,
  } = deps
  const reportOpenTiming = safeTimingReporter(deps.reportOpenTiming)

  /**
   * State the VS Code folder that guards a session's paths. Only this id is
   * accepted by feature routes, and the DSH workspace id is a different
   * namespace, so the Webview reads the ownership here instead of inferring it.
   */
  const withSessionWorkspaceScope = <T extends Pick<SessionSummary, 'cwd'>>(
    session: T,
  ): T & { readonly workspaceFolderId?: string } => {
    const folderId = workspaceFolderIdForSession(session)
    return folderId === undefined ? session : { ...session, workspaceFolderId: folderId }
  }
  return async (request, signal, assertOpenCurrent, promptRead = signal): Promise<unknown> => {
    if (request.type === 'session.move') {
      await requireCurrentWorkspaceId(request.payload.workspaceId, signal)
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return workspaceUseCases.insertSessionBefore(
        request.payload.workspaceId,
        request.payload.sessionId,
        request.payload.beforeSessionId,
        signal,
      )
    }

    if (request.type === 'session.list') {
      const { workspaceId, search, archived, cursor, limit } = request.payload
      const page = await listScopedSessions(
        deps,
        {
          ...(workspaceId === undefined ? {} : { workspaceId }),
          ...(search === undefined ? {} : { search }),
          ...(archived === undefined ? {} : { archived }),
          ...(cursor === undefined ? {} : { cursor }),
          ...(limit === undefined ? {} : { limit }),
        },
        signal,
      )
      return publicValue({ ...page, items: page.items.map(withSessionWorkspaceScope) })
    }

    if (request.type === 'subagent.history') {
      const { sessionId } = request.payload
      assertOpenCurrent(sessionId)
      const detail = await requireCurrentWorkspaceSession(sessionId, signal)
      assertOpenCurrent(sessionId)
      const generation = deps.transcript.begin(sessionId, true)
      try {
        const page = await deps.advancedUseCases.listSubagentHistory(sessionId, {}, signal)
        assertOpenCurrent(sessionId)
        const transcript = deps.transcript.installPage(sessionId, page, generation, detail.cwd)
        return publicValue({
          transcript,
          ...(page.projection === undefined ? {} : { projection: page.projection }),
        })
      } finally {
        deps.transcript.cancel(generation)
      }
    }

    if (request.type === 'session.open') {
      const { sessionId } = request.payload
      const totalStartedAt = timingNow()
      try {
        assertOpenCurrent(sessionId)
        const generation = deps.transcript.begin(sessionId)
        const openRetry: SessionOpenRetrySnapshot = {}
        const readOpen = (): Promise<SessionDetail> =>
          requireCurrentWorkspaceSession(sessionId, signal, {
            refresh: 'open',
            deferFollow: true,
            openRetry,
          })
        try {
          const scopeReadStartedAt = timingNow()
          let detail: SessionDetail
          try {
            detail = await readOpen()
          } finally {
            reportOpenTiming({
              phase: 'session-open.scope-read',
              durationMs: elapsedTimingMs(scopeReadStartedAt),
              requestType: 'session.open',
            })
          }
          assertOpenCurrent(sessionId)
          let retries = 0
          const retryLoopStartedAt = timingNow()
          try {
            for (let retry = 0; retry < 3 && deps.transcript.needsRefresh(generation); retry++) {
              retries += 1
              deps.transcript.restart(generation)
              const retryReadStartedAt = timingNow()
              try {
                detail = await readOpen()
              } finally {
                reportOpenTiming({
                  phase: 'session-open.scope-read',
                  durationMs: elapsedTimingMs(retryReadStartedAt),
                  requestType: 'session.open',
                })
              }
              assertOpenCurrent(sessionId)
            }
          } finally {
            reportOpenTiming({
              phase: 'session-open.retry-loop',
              durationMs: elapsedTimingMs(retryLoopStartedAt),
              count: retries,
              requestType: 'session.open',
            })
          }
          const installStartedAt = timingNow()
          const transcript = deps.transcript.install(detail, generation, { refreshFollow: false })
          reportOpenTiming({
            phase: 'session-open.transcript-install',
            durationMs: elapsedTimingMs(installStartedAt),
            count: transcript.nodes.length,
            requestType: 'session.open',
          })
          // The history read deferred the follow baseline so a replay could
          // not fill the pending mailbox while it was in flight. Start or
          // re-baseline the live stream only after the window owns the cut.
          const follow = openRetry.follow
          let currentBackend: DshBackend | undefined
          try {
            currentBackend = backendService.requireBackend()
          } catch {
            currentBackend = undefined
          }
          const events =
            follow === undefined
              ? currentBackend?.events
              : follow.deferred && currentBackend === follow.backend
                ? follow.backend.events
                : undefined
          const selectionCurrent = (): boolean => {
            if (signal.aborted) return false
            try {
              assertOpenCurrent(sessionId)
              return true
            } catch {
              return false
            }
          }
          if (events?.refreshSession !== undefined && selectionCurrent()) {
            const rebaselineStartedAt = timingNow()
            // The previous panel may have left this stream in durable-only
            // mode. Re-open with the expected demand in one pass; selection
            // itself still belongs to the gateway after the open succeeds.
            const updatePreview = (opening: boolean): void => {
              if (events.setSessionPreview === undefined) return
              try {
                const enabled = deps.previewDemand?.(sessionId, opening)
                if (enabled !== undefined) events.setSessionPreview(sessionId, enabled)
              } catch {
                // A transient preview is optional; the durable follow is not.
              }
            }
            try {
              updatePreview(true)
              await events.refreshSession(sessionId)
            } catch {
              // The authoritative window is already installed; a failed
              // follow re-baseline is recovered by stream/connection lifecycle.
            } finally {
              if (!selectionCurrent()) updatePreview(false)
              reportOpenTiming({
                phase: 'session-open.rebaseline',
                durationMs: elapsedTimingMs(rebaselineStartedAt),
                requestType: 'session.open',
              })
            }
          }
          return publicValue(
            withSessionWorkspaceScope({
              ...detail,
              ...(deps.sessionWatch?.hasRunningJobs(detail.id) === true ? { hasRunningJobs: true } : {}),
              history: [],
              transcript,
              historyHasMore: transcript.hasMore,
              historyBeforeSequence: transcript.beforeSequence,
            }),
          )
        } finally {
          deps.transcript.cancel(generation)
        }
      } finally {
        reportOpenTiming({
          phase: 'session-open.total',
          durationMs: elapsedTimingMs(totalStartedAt),
          requestType: 'session.open',
        })
      }
    }

    if (request.type === 'session.transcript.navigate') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return deps.transcript.navigate(
        request.payload.sessionId,
        request.payload.direction,
        request.payload.revision,
        signal,
      )
    }
    if (request.type === 'session.transcript.ack') {
      deps.transcript.acknowledge(request.payload.sessionId, request.payload.revision)
      return {}
    }
    if (request.type === 'session.transcript.resync') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return { transcript: await deps.transcript.resync(request.payload.sessionId, signal) }
    }
    if (request.type === 'session.transcript.openContent') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const content = await deps.transcript.content(
        request.payload.sessionId,
        request.payload.nodeId,
        request.payload.revision,
        signal,
      )
      const document = await vscode.workspace.openTextDocument({ content, language: 'markdown' })
      signal.throwIfAborted()
      await vscode.window.showTextDocument(document, { preview: true })
      return { opened: true }
    }
    if (request.type === 'session.transcript.content') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const content = await deps.transcript.content(
        request.payload.sessionId,
        request.payload.nodeId,
        request.payload.revision,
        signal,
        false,
      )
      return { content }
    }
    if (request.type === 'session.transcript.node') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return {
        node: deps.transcript.fullNode(
          request.payload.sessionId,
          request.payload.nodeId,
          request.payload.revision,
          signal,
        ),
      }
    }

    if (request.type === 'session.create') {
      const backend = backendService.requireBackend()
      const workspace = await ensureCurrentWorkspace(request.payload.workspaceId, signal)
      if (
        request.payload.sessionId !== undefined &&
        backend.connection?.capabilities.blankSessionReuse === true
      ) {
        // An archived/stale candidate may no longer be reusable. Authorize its
        // ownership and let native create leave it intact and mint a replacement.
        const candidate = await requireCurrentWorkspaceSession(request.payload.sessionId, signal, {
          allowArchived: true,
        })
        if (candidate.workspaceId !== workspace.id)
          throw new AppError({
            code: 'PERMISSION_DENIED',
            message: 'The blank session does not belong to the selected workspace.',
            retryable: false,
          })
      }
      const resolvedConfiguration = await modelUseCases.resolveSessionConfiguration(
        request.payload.configuration,
        signal,
      )
      if (
        backend.connection?.capabilities.blankSessionReuse === true &&
        backendService.requireBackend() !== backend
      )
        throw new AppError({
          code: 'REQUEST_CANCELLED',
          message: 'The connection changed before session creation.',
          retryable: true,
        })
      return publicValue(
        withSessionWorkspaceScope(
          await sessionUseCases.create(
            {
              workspaceId: workspace.id,
              ...(request.payload.sessionId === undefined ? {} : { sessionId: request.payload.sessionId }),
              ...(request.payload.reuseWorkspaceBlank === true ? { reuseWorkspaceBlank: true as const } : {}),
              ...(request.payload.title === undefined ? {} : { title: request.payload.title }),
              configuration: resolvedConfiguration,
            },
            signal,
          ),
        ),
      )
    }

    if (request.type === 'session.rename') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      signal.throwIfAborted()
      // The host normalizes the stored title and returns what it accepted; the
      // Webview shows that value so the row never claims a title the session
      // log does not hold.
      return {
        title: await backendService
          .requireBackend()
          .sessions.rename(request.payload.sessionId, request.payload.title, signal),
      }
    }

    if (request.type === 'session.remove') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal, { allowArchived: true })
      return sessionUseCases.remove(request.payload.sessionId, signal)
    }

    if (request.type === 'session.fork') {
      await requireCatalogOwnedSession(
        backendService.requireBackend(),
        request.payload.sessionId,
        await listCurrentWorkspaces(signal),
        currentWorkspaceFolders(),
        signal,
      )
      return publicValue(
        withSessionWorkspaceScope(
          await sessionUseCases.fork(request.payload.sessionId, request.payload.atSeq, signal),
        ),
      )
    }

    if (request.type === 'session.archive') {
      // Restoring is the one archiving direction that must reach an archived
      // session; archiving an archived session stays refused like any other
      // route to it.
      await requireCurrentWorkspaceSession(
        request.payload.sessionId,
        signal,
        request.payload.archived === false ? { allowArchived: true } : {},
      )
      signal.throwIfAborted()
      return sessionUseCases.setArchived(request.payload.sessionId, request.payload.archived, signal)
    }

    if (request.type === 'session.sendPrompt') {
      const session = await requireCurrentWorkspaceSession(request.payload.sessionId, promptRead)
      promptRead.throwIfAborted()
      // A restored/editor-tab session may send before an open/selection event.
      // Prepare optional editor access before the model can issue its first tool.
      await deps.prepareEditorSession?.(session.id, promptRead)
      promptRead.throwIfAborted()
      const attachments = attachmentTokens.resolve(request.payload.attachments)
      const contextRefs = request.payload.contextRefs ?? []
      const contextOwner = contextOwnerForSession(
        session,
        request.payload.contextWorkspaceFolderId,
        contextRefs.length > 0,
      )
      const resolvedContext =
        contextRefs.length === 0
          ? []
          : await editorContextUseCases.resolveForPrompt(
              {
                ...contextOwner,
                ...currentFeatureSessionBinding(request.payload.sessionId),
                contextRefs,
              },
              promptRead,
            )
      // Revocation blocks admission, but must not cancel an already dispatched turn.
      promptRead.throwIfAborted()
      const result = await sessionUseCases.sendPrompt(
        {
          requestId: request.requestId,
          sessionId: request.payload.sessionId,
          text: request.payload.text,
          attachments: [...attachments, ...resolvedContext.map((entry) => entry.attachment)],
        },
        request.payload.mode ?? 'queue',
        signal,
      )
      // The Webview keeps the chips after a failed send so the user can retry;
      // retain their opaque handles on that path as well. Successful admission
      // consumes them exactly once.
      attachmentTokens.release(request.payload.attachments)
      if (contextRefs.length > 0) await editorContextUseCases.release(contextRefs, contextOwner)
      deps.transcript.showLatest(request.payload.sessionId)
      return result
    }

    if (request.type === 'session.cancel') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal, { controlOnly: true })
      return sessionUseCases.cancel(request.payload.sessionId, signal)
    }

    if (request.type === 'session.queue.list') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicList(
        await backendService.requireBackend().sessions.listQueue(request.payload.sessionId, signal),
      )
    }

    if (request.type === 'session.queue.update') {
      await requireOwnedQueuedInput(request.payload.inputId, signal)
      return backendService
        .requireBackend()
        .sessions.updateQueuedInput(request.payload.inputId, request.payload.text, signal)
    }

    if (request.type === 'session.queue.remove') {
      await requireOwnedQueuedInput(request.payload.inputId, signal)
      return backendService.requireBackend().sessions.removeQueuedInput(request.payload.inputId, signal)
    }

    if (request.type === 'session.queue.steer') {
      await requireOwnedQueuedInput(request.payload.inputId, signal)
      return backendService
        .requireBackend()
        .sessions.convertQueuedInputToSteer(request.payload.inputId, signal)
    }

    if (request.type === 'session.configure') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return modelUseCases.setSessionConfiguration(
        request.payload.sessionId,
        request.payload.configuration,
        signal,
      )
    }

    if (request.type === 'session.export') {
      const session = await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const extension =
        request.payload.format === 'markdown' ? 'md' : request.payload.format === 'zip' ? 'zip' : 'json'
      const filterLabel =
        request.payload.format === 'markdown'
          ? 'Markdown'
          : request.payload.format === 'zip'
            ? 'ZIP Archive'
            : 'JSON'
      const baseName = exportFileBaseName(session.title)
      const folderUri = currentWorkspaceFolders()[0]?.uri
      const defaultUri =
        folderUri === undefined ? undefined : vscode.Uri.joinPath(folderUri, `${baseName}.${extension}`)
      const uri = await vscode.window.showSaveDialog({
        saveLabel: 'Export DSH session',
        filters: { [filterLabel]: [extension] },
        ...(defaultUri === undefined ? {} : { defaultUri }),
      })
      if (uri === undefined) return { cancelled: true }
      const destinationExists = await pathExists(uri.fsPath)
      if (destinationExists) {
        const choice = await vscode.window.showWarningMessage(
          'The selected export file already exists. Replace it?',
          { modal: true, detail: 'The existing file will be recoverably replaced only after confirmation.' },
          'Overwrite',
        )
        if (choice !== 'Overwrite') return { cancelled: true }
      }
      const exported = await exportUseCases.exportSession(
        request.payload,
        uri.fsPath,
        signal,
        destinationExists,
      )
      const actionLabel = request.payload.format === 'zip' ? 'Reveal File' : 'Open File'
      void vscode.window.showInformationMessage('DSH session exported.', actionLabel).then((picked) => {
        if (picked !== actionLabel) return
        if (request.payload.format === 'zip') void vscode.commands.executeCommand('revealFileInOS', uri)
        else
          void vscode.workspace
            .openTextDocument(uri)
            .then((document) => vscode.window.showTextDocument(document, { preview: true }))
      })
      return exported
    }
    return unsupportedRequest(request)
  }
}
