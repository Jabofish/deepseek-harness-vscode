import { AppError } from '@dsh-vscode/domain'
import type { WebviewRequest } from '@dsh-vscode/webview-protocol'
import { DSH_PACKAGE_NAME } from '@dsh-vscode/dsh-adapter/contracts'
import * as vscode from 'vscode'
import { openSkillDocument, publicSkills } from '../backend/skill-documents.js'
import { resolveLinkTarget } from '../navigation/link-target.js'
import { SIDEBAR_SURFACE_ID, VIEW_ID, DSH_PACKAGE } from '../constants.js'
import { DshWebviewViewProvider } from '../view/dsh-webview-view-provider.js'
import { EditorChatSurfaceManager } from '../view/editor-chat-surface-manager.js'
import { WebviewMessageRouter } from '../view/message-router.js'
import type { WebviewSurface } from '../view/webview-surface.js'
import { publicWorkspaceSummary } from '../view/public-value.js'
import { requestOptionalProviderApiKey, requestProviderSecret } from '../vscode/credential-input.js'
import { createAttachmentRequestHandler, isAttachmentRequest } from './attachment-request-handler.js'
import {
  publicValue as projectPublicValue,
  publicBootConnection,
  publicDiagnosticsSnapshot,
  publicExtensionSettings,
  publicList,
  publicState,
} from './public-projection.js'
import type { RequestGatewayDependencies } from './request-gateway-dependencies.js'
import { questionResponse } from './session-payload.js'
import { createSessionRequestHandler, isSessionRequest } from './session-request-handler.js'
import { requiresTrustedWorkspace } from './workspace-guards.js'
import { createSessionNavigation, type SessionNavigation } from './session-navigation.js'
import { createDiagnosticsTimingReporter, elapsedTimingMs, timingNow } from './session-open-timing.js'
export type { RequestGatewayDependencies } from './request-gateway-dependencies.js'

export interface OpenLinkResult {
  readonly opened: boolean
  readonly message?: string
}

/**
 * Installing DSH is a global npm mutation; the Webview is not sufficient
 * authority for it. Require a native, modal confirmation naming the exact
 * package. Install scripts are disabled (`--ignore-scripts`).
 */
async function confirmRuntimeInstall(spec: string): Promise<boolean> {
  const action = 'Install'
  return (
    (await vscode.window.showWarningMessage(
      `Install ${spec} globally with npm? Package install scripts are disabled.`,
      { modal: true },
      action,
    )) === action
  )
}

export interface RequestGateway {
  readonly sessionNavigation: SessionNavigation
  readonly router: WebviewMessageRouter
  readonly provider: DshWebviewViewProvider
  /** Editor-area chat surfaces; the composition root owns their lifecycle. */
  readonly editorSurfaces: EditorChatSurfaceManager
  readonly openDroppedSession: (
    sessionId: string,
    column: vscode.ViewColumn | undefined,
    signal: AbortSignal,
    title?: string,
  ) => Promise<void>
  readonly moveChatToSidebar: (surfaceId?: string, signal?: AbortSignal) => Promise<void>
  /** Focus and a chime target for a needs-input cue in this session. */
  readonly cueContext: (sessionId: string) => { focused: boolean; surfaceId?: string }
  /** Distinct session ids currently open across all ready sidebar and editor surfaces. */
  readonly openSessionIds: () => readonly string[]
}

function workspaceTrustRequired(): AppError {
  return new AppError({
    code: 'PERMISSION_DENIED',
    message: 'Trust this workspace before running DSH operations that access files or execute tools.',
    retryable: false,
  })
}

/** Editor tab labels come from the Webview: bound them and strip control text. */
function editorTabTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined
  const printable = [...title]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0
      return code < 0x20 || code === 0x7f ? ' ' : character
    })
    .join('')
  const cleaned = printable.replace(/\s+/gu, ' ').trim()
  return cleaned === '' ? undefined : cleaned.slice(0, 120)
}

/** Every Webview request route plus the router and view provider that feed it. */
export function createRequestGateway(deps: RequestGatewayDependencies): RequestGateway {
  const {
    post,
    postTo,
    postEvent,
    postEventTo,
    surfaces,
    handleFeatureRequest,
    diagnostics,
    context,
    currentWorkspaceFolders,
    currentWorkspaceFolder,
    connect,
    reconnect,
    configureConnection,
    runtimeUseCases,
    runtimeLocator,
    coordinator,
    extensionVersion,
    configuration,
    backendService,
    listCurrentWorkspaces,
    listCurrentArchivedSessionIds,
    ensureCurrentWorkspace,
    requireCurrentWorkspaceSession,
    requireSessionNavigation = requireCurrentWorkspaceSession,
    requireCurrentWorkspaceId,
    requireOwnedQueuedInput,
    requireOwnedGoal,
    requireOwnedPermission,
    requireOwnedQuestion,
    workspaceUseCases,
    sessionUseCases,
    modelUseCases,
    interactionUseCases,
    settingsUseCases,
    providerSettingsUseCases,
    advancedUseCases,
    exportUseCases,
    temporaryWorkspaceManager,
    attachmentTokens,
    editorContextUseCases,
    contextOwnerForSession,
    currentFeatureSessionBinding,
    workspaceFolderIdForSession,
    startJobFollow,
    stopJobFollow,
    stopAllJobFollows,
    editorContextProvider,
    sessionWatch,
  } = deps
  const publicValue = (value: unknown): unknown =>
    projectPublicValue(value, [
      ...currentWorkspaceFolders().map((folder) => folder.uri.fsPath),
      ...(temporaryWorkspaceManager.current?.path === undefined
        ? []
        : [temporaryWorkspaceManager.current.path]),
      ...(temporaryWorkspaceManager.reference?.path === undefined
        ? []
        : [temporaryWorkspaceManager.reference.path]),
    ])
  const reportTiming = createDiagnosticsTimingReporter(diagnostics)
  const timeEditorPreopenRead = async <T>(requestType: string, read: () => Promise<T>): Promise<T> => {
    const startedAt = timingNow()
    try {
      return await read()
    } finally {
      reportTiming({
        phase: 'editor-preopen.read',
        durationMs: elapsedTimingMs(startedAt),
        surface: 'editor',
        requestType,
      })
    }
  }
  const openMarkdownLink = async (href: string, revealInFolder = false): Promise<OpenLinkResult> => {
    const target = href.trim()
    const fileUri = target.toLowerCase().startsWith('file:') ? vscode.Uri.parse(target) : undefined
    const roots = [
      ...currentWorkspaceFolders().map((folder) => folder.uri.fsPath),
      ...(temporaryWorkspaceManager.current?.path === undefined
        ? []
        : [temporaryWorkspaceManager.current.path]),
      ...(temporaryWorkspaceManager.reference?.path === undefined
        ? []
        : [temporaryWorkspaceManager.reference.path]),
    ]
    const resolved = resolveLinkTarget({
      href: target,
      roots,
      basePath: currentWorkspaceFolder()?.uri.fsPath ?? roots[0],
      ...(fileUri === undefined ? {} : { fileUrlPath: fileUri.fsPath }),
    })
    if (resolved.kind === 'rejected') return { opened: false, message: resolved.message }
    if (resolved.kind === 'external') {
      const opened = await vscode.env.openExternal(vscode.Uri.parse(resolved.url))
      return opened ? { opened: true } : { opened: false, message: 'Unable to open the external link.' }
    }

    try {
      const candidatePaths = [resolved.path]
      if (fileUri === undefined) {
        for (const root of roots) {
          const fallback = resolveLinkTarget({ href: target, roots: [root], basePath: root })
          if (fallback.kind === 'file' && !candidatePaths.includes(fallback.path))
            candidatePaths.push(fallback.path)
        }
      }
      if (revealInFolder) {
        let lastError: unknown
        for (const candidate of candidatePaths) {
          try {
            await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(candidate))
            return { opened: true }
          } catch (error) {
            lastError = error
          }
        }
        throw lastError
      }
      let document: vscode.TextDocument | undefined
      let lastError: unknown
      for (const candidate of candidatePaths) {
        try {
          document = await vscode.workspace.openTextDocument(vscode.Uri.file(candidate))
          break
        } catch (error) {
          lastError = error
        }
      }
      if (document === undefined) throw lastError
      const showOptions: vscode.TextDocumentShowOptions = { preview: true }
      if (resolved.line !== undefined) {
        const maxLine = Math.max(0, document.lineCount - 1)
        const startLine = Math.max(0, Math.min(resolved.line - 1, maxLine))
        const startChar = Math.max(0, (resolved.column ?? 1) - 1)
        const endLine =
          resolved.endLine === undefined
            ? startLine
            : Math.max(startLine, Math.min(resolved.endLine - 1, maxLine))
        showOptions.selection = new vscode.Range(startLine, startChar, endLine, startChar)
      }
      await vscode.window.showTextDocument(document, showOptions)
      return { opened: true }
    } catch {
      return { opened: false, message: 'The linked workspace file could not be opened.' }
    }
  }
  const sessionRequestFor = (
    surfaceId: string | undefined,
  ): ReturnType<typeof createSessionRequestHandler> => {
    const surfaceKind =
      surfaces.get(surfaceId ?? SIDEBAR_SURFACE_ID)?.kind ?? (surfaceId === undefined ? 'sidebar' : undefined)
    return createSessionRequestHandler({
      ...(deps.prepareEditorSession === undefined ? {} : { prepareEditorSession: deps.prepareEditorSession }),
      transcript: deps.transcript.forSurface(surfaceId ?? SIDEBAR_SURFACE_ID),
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
      listCurrentArchivedSessionIds,
      ensureCurrentWorkspace,
      requireCurrentWorkspaceSession,
      requireCurrentWorkspaceId,
      requireOwnedQueuedInput,
      sessionWatch: deps.sessionWatch,
      publicValue,
      reportOpenTiming: (timing) =>
        reportTiming({ ...timing, ...(surfaceKind === undefined ? {} : { surface: surfaceKind }) }),
    })
  }
  const handleAttachmentRequest = createAttachmentRequestHandler({
    backendService,
    sessionUseCases,
    attachmentTokens,
    editorContextProvider,
    requireCurrentWorkspaceSession,
  })

  // Assigned after the router exists (the manager routes panel messages through
  // it); no request can arrive before the gateway has finished composing.
  const editorChatSurfaces: { current?: EditorChatSurfaceManager } = {}
  const selectionRequests = new Map<string, { readonly read?: AbortController }>()
  const retireSelection = (surfaceId: string): void => {
    selectionRequests.get(surfaceId)?.read?.abort()
    selectionRequests.delete(surfaceId)
  }
  const editorOpenRequests = new Map<string, object>()
  const syncSessionDisplay = (surfaceId: string): void => {
    const surface = surfaces.get(surfaceId)
    sessionWatch.surfaceVisibilityChanged(surfaceId, surface?.visible === true && surface.isReady)
  }
  const selectDisplayedSession = (surfaceId: string, sessionId: string): void => {
    const surface = surfaces.get(surfaceId)
    if (surface === undefined) return
    sessionWatch.surfaceDisplaysSession(surfaceId, sessionId, surface.visible && surface.isReady)
  }
  const surfaceRoutesUnavailable = (): AppError =>
    new AppError({
      code: 'FEATURE_DISABLED',
      message: 'The editor chat surface is not available in this extension build.',
      retryable: false,
    })
  const editorNavigationCancelled = (): AppError =>
    new AppError({
      code: 'REQUEST_CANCELLED',
      message: 'The editor chat changed while the operation was in progress.',
      retryable: false,
    })
  const moveChatToSidebar = async (surfaceId?: string, signal?: AbortSignal): Promise<void> => {
    const manager = editorChatSurfaces.current
    if (manager === undefined) throw surfaceRoutesUnavailable()
    const moveAll = surfaceId === SIDEBAR_SURFACE_ID
    const source =
      surfaceId === undefined || moveAll
        ? (manager.surfacesById.find((surface) => surface.panel.active) ?? manager.mostRecent)
        : manager.surfacesById.find((surface) => surface.surfaceId === surfaceId)
    const moving = (moveAll ? manager.surfacesById : source === undefined ? [] : [source]).map((surface) => ({
      surface,
      sessionId: surface.sessionId,
    }))
    const sessionId = source?.sessionId
    const assertSourceUnchanged = (): void => {
      if (
        signal?.aborted === true ||
        (source !== undefined &&
          (surfaces.get(source.surfaceId) !== source || source.sessionId !== sessionId))
      )
        throw editorNavigationCancelled()
    }
    if (sessionId !== undefined)
      await requireSessionNavigation(sessionId, signal ?? new AbortController().signal)
    assertSourceUnchanged()
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`)
    if (!(await provider.waitUntilReady())) throw surfaceRoutesUnavailable()
    assertSourceUnchanged()
    if (
      sessionId !== undefined &&
      !(await postEventTo(SIDEBAR_SURFACE_ID, 'ui.surface.openInSidebar', { sessionId }))
    )
      throw surfaceRoutesUnavailable()
    assertSourceUnchanged()
    for (const entry of moving) {
      if (
        surfaces.get(entry.surface.surfaceId) === entry.surface &&
        entry.surface.sessionId === entry.sessionId
      )
        manager.close(entry.surface.surfaceId)
    }
  }

  let openingConnection: { readonly abort: AbortController; readonly promise: Promise<unknown> } | undefined
  /**
   * Renderer focus per live Webview. A session can be shown by the sidebar and
   * an editor tab at once, so the receipt's own signal is not enough: a visible
   * chat the user is watching must keep the cue quiet even when another panel
   * renders the same answer first.
   */
  const surfaceFocus = new Map<string, boolean>()
  const cueContext = (sessionId: string): { focused: boolean; surfaceId?: string } => {
    let visible: string | undefined
    let any: string | undefined
    let focused = false
    let reported = false
    for (const surface of surfaces.list()) {
      if (!surface.isReady || !deps.transcript.hasSurface(surface.surfaceId)) continue
      if (deps.transcript.forSurface(surface.surfaceId).activeSessionId() !== sessionId) continue
      any ??= surface.surfaceId
      if (!surface.visible) continue
      visible ??= surface.surfaceId
      if (!surfaceFocus.has(surface.surfaceId)) continue
      reported = true
      if (surfaceFocus.get(surface.surfaceId) === true) focused = true
    }
    // No renderer has reported focus for a visible chat showing this session;
    // fall back to VS Code's window focus.
    if (!reported) focused = vscode.window.state.focused
    const surfaceId = visible ?? any
    return surfaceId === undefined ? { focused } : { focused, surfaceId }
  }
  const openSessionIds = (): readonly string[] => {
    const ids = new Set<string>()
    for (const surface of surfaces.list()) {
      if (!surface.isReady || !deps.transcript.hasSurface(surface.surfaceId)) continue
      const active = deps.transcript.forSurface(surface.surfaceId).activeSessionId()
      if (active !== undefined) ids.add(active)
    }
    return [...ids]
  }
  const anotherFocusedSurface = (senderId: string, sessionId: string): boolean => {
    for (const [id, focused] of surfaceFocus) {
      const surface = surfaces.get(id)
      if (surface === undefined) {
        surfaceFocus.delete(id)
        continue
      }
      if (!focused || id === senderId || !surface.visible) continue
      if (!deps.transcript.hasSurface(id)) continue
      if (deps.transcript.forSurface(id).activeSessionId() === sessionId) return true
    }
    return false
  }
  const handleRequest = async (
    request: WebviewRequest,
    signal: AbortSignal,
    surfaceId: string | undefined,
  ): Promise<unknown> => {
    if (request.type === 'surface.focus') {
      signal.throwIfAborted()
      if (surfaceId !== undefined && surfaces.get(surfaceId) !== undefined)
        surfaceFocus.set(surfaceId, request.payload.focused)
      return {}
    }
    if (request.type === 'surface.responseRendered') {
      signal.throwIfAborted()
      const surface = surfaceId === undefined ? undefined : surfaces.get(surfaceId)
      if (
        !surface?.isReady ||
        !surface.visible ||
        !deps.transcript.hasSurface(surface.surfaceId) ||
        deps.transcript.forSurface(surface.surfaceId).activeSessionId() !== request.payload.sessionId
      )
        return { bell: false }
      const watched = anotherFocusedSurface(surface.surfaceId, request.payload.sessionId)
      return (
        deps.responseRendered?.(
          request.payload.sessionId,
          request.payload.turn,
          watched ? true : request.payload.focused,
        ) ?? { bell: false }
      )
    }
    if (request.type === 'ui.events.ack') {
      if (surfaceId !== undefined) deps.acknowledgeHostEvents?.(surfaceId, request.payload.sequence)
      return {}
    }
    if (request.type === 'surface.titlebarLayout') {
      // Editor tabs have different widths and cannot change the sidebar's chrome.
      if (surfaceId !== SIDEBAR_SURFACE_ID) return { updated: false }
      signal.throwIfAborted()
      await vscode.commands.executeCommand('setContext', 'dsh.chatTitlebarLayout', request.payload.layout)
      return { updated: true }
    }
    if (request.type === 'app.ready') {
      // Keep the renderer focus report: the Webview may have sent it before
      // this handshake, and the next focus change refreshes it.
      if (surfaceId !== undefined) deps.forgetHostSurface?.(surfaceId)
      const opening = openingConnection
      if (request.payload?.snapshotOnly === true) {
        // Delivery recovery rereads authority; it never starts or reconnects DSH.
      } else if (opening !== undefined && !opening.abort.signal.aborted) {
        try {
          await opening.promise
        } finally {
          if (openingConnection === opening) openingConnection = undefined
        }
      } else if (coordinator.getState().kind !== 'connected') await connect(signal)
      signal.throwIfAborted()
      const current = coordinator.getState()
      const surface = surfaceId === undefined ? undefined : surfaces.get(surfaceId)
      if (surface !== undefined) {
        await announceSurface(surface, signal)
      } else {
        await postEvent('connection.snapshot', publicState(current, diagnostics.connectionOutput?.()))
      }
      // Joining a surface must not reattach shared services, stop Job follows
      // or broadcast a connection transition to existing chats.
      if (current.kind === 'connected') {
        for (const event of backendService.replayEvents()) {
          signal.throwIfAborted()
          if (surfaceId === undefined) await postEvent(event.type, publicValue(event))
          else await postEventTo(surfaceId, event.type, publicValue(event))
        }
        signal.throwIfAborted()
        await Promise.all(
          (deps.subagentActivitySnapshots?.() ?? []).map((activity) =>
            surfaceId === undefined
              ? postEvent('subagent.activity', activity)
              : postEventTo(
                  surfaceId,
                  'subagent.activity',
                  activity,
                  () => !signal.aborted && surfaces.get(surfaceId) === surface,
                ),
          ),
        )
      }
      return { connected: current.kind === 'connected' }
    }
    if (request.type === 'connection.configure') {
      openingConnection?.abort.abort()
      openingConnection = undefined
      return configureConnection(request.payload, signal)
    }
    if (request.type === 'connection.retry') {
      openingConnection?.abort.abort()
      openingConnection = undefined
      return reconnect(signal)
    }
    if (request.type === 'view.openLink') return openMarkdownLink(request.payload.href)
    if (request.type === 'view.showInFolder') return openMarkdownLink(request.payload.href, true)
    if (request.type === 'runtime.action') {
      if (request.payload.action === 'install' && !(await confirmRuntimeInstall(DSH_PACKAGE)))
        return undefined
      await runtimeUseCases.execute(request.payload.action)
      if (request.payload.action === 'install' || request.payload.action === 'select') {
        // Install or select may move or replace the executable; the memoized
        // lookup and its persisted hint must not outlive that change.
        runtimeLocator.invalidate()
        return connect(signal)
      }
      return undefined
    }
    if (request.type === 'runtime.update.check')
      return publicValue(await runtimeUseCases.checkForUpdates(request.payload.force === true, signal))
    if (request.type === 'runtime.update.install') {
      if (!(await confirmRuntimeInstall(`${DSH_PACKAGE_NAME}@${request.payload.version}`)))
        return publicValue(await runtimeUseCases.checkForUpdates(false, signal))
      const snapshot = await runtimeUseCases.installVersion(request.payload.version, signal)
      // The global install replaced the executable behind the same path; drop
      // the memoized version so the next connection reports the new one.
      runtimeLocator.invalidate()
      return publicValue(snapshot)
    }
    if (request.type === 'diagnostics.show') {
      diagnostics.show()
      return { shown: true }
    }
    if (request.type === 'diagnostics.snapshot')
      return publicValue(
        publicDiagnosticsSnapshot(
          coordinator.getState(),
          extensionVersion,
          diagnostics.recentEvents(),
          configuration.read().connection.mode,
        ),
      )
    if (request.type === 'diagnostics.timing') {
      const surface = surfaceId === undefined ? undefined : surfaces.get(surfaceId)?.kind
      reportTiming({
        phase: request.payload.phase,
        durationMs: request.payload.durationMs,
        ...(surface === undefined ? {} : { surface }),
        requestType: 'diagnostics.timing',
      })
      return { reported: true }
    }
    const isTemporarySessionCreate =
      request.type === 'session.create' && currentWorkspaceFolders().length === 0
    if (
      !vscode.workspace.isTrusted &&
      requiresTrustedWorkspace(request.type) &&
      !isTemporarySessionCreate &&
      request.type !== 'interaction.permission.respond'
    )
      throw workspaceTrustRequired()
    if (request.type === 'surface.openInEditor') {
      const { sessionId, title, replaceCurrent } = request.payload
      const manager = editorChatSurfaces.current
      if (manager === undefined) throw surfaceRoutesUnavailable()
      const source = surfaceId === undefined ? undefined : surfaces.get(surfaceId)
      const editor = source?.kind === 'editor' ? source : undefined
      if (replaceCurrent === true && editor === undefined) throw surfaceRoutesUnavailable()
      const navigation = {}
      if (editor !== undefined) editorOpenRequests.set(editor.surfaceId, navigation)
      try {
        await timeEditorPreopenRead<unknown>('surface.openInEditor', () =>
          requireSessionNavigation(sessionId, signal),
        )
        if (
          signal.aborted ||
          (editor !== undefined && editorOpenRequests.get(editor.surfaceId) !== navigation)
        )
          throw editorNavigationCancelled()
        if (replaceCurrent === true && editor !== undefined) {
          const previousSessionId = editor.sessionId
          const surface = manager.bind(editor.surfaceId, sessionId, editorTabTitle(title))
          const rebound = surface === editor
          if (rebound && previousSessionId !== sessionId) retireSelection(editor.surfaceId)
          selectDisplayedSession(surface.surfaceId, sessionId)
          sessionNavigation.select(sessionId)
          return { surface: 'editor' as const, rebound }
        }
        const surface = manager.open(sessionId, editorTabTitle(title))
        selectDisplayedSession(surface.surfaceId, sessionId)
        return { surface: 'editor' as const }
      } finally {
        if (editor !== undefined && editorOpenRequests.get(editor.surfaceId) === navigation)
          editorOpenRequests.delete(editor.surfaceId)
      }
    }
    if (request.type === 'surface.moveToSidebar') {
      await moveChatToSidebar(surfaceId, signal)
      return { surface: 'sidebar' as const }
    }
    if (isSessionRequest(request)) {
      const targetSurface = surfaceId ?? SIDEBAR_SURFACE_ID
      const editor = surfaces.get(targetSurface)?.kind === 'editor'
      const selection =
        request.type === 'session.open'
          ? { read: new AbortController() }
          : !editor && (request.type === 'session.create' || request.type === 'session.fork')
            ? {}
            : undefined
      if (selection !== undefined) {
        retireSelection(targetSurface)
        selectionRequests.set(targetSurface, selection)
      }
      const requestSignal =
        selection?.read === undefined ? signal : AbortSignal.any([signal, selection.read.signal])
      const currentSelection = (): boolean =>
        selection !== undefined &&
        selectionRequests.get(targetSurface) === selection &&
        !signal.aborted &&
        surfaces.get(targetSurface) !== undefined
      const assertOpenCurrent = (sessionId: string): void => {
        const binding = editor ? surfaces.get(targetSurface)?.sessionId : undefined
        if (!currentSelection() || (binding !== undefined && binding !== sessionId))
          throw editorNavigationCancelled()
      }
      const result = await sessionRequestFor(surfaceId)(request, requestSignal, assertOpenCurrent)
      // A rename is the one session mutation that changes a tab label while the
      // tab is open; the Host applies the accepted title so a second Webview
      // (the editor tab) does not have to observe the catalog change.
      if (request.type === 'session.rename') {
        const title = (result as { readonly title?: unknown } | undefined)?.title
        const accepted = typeof title === 'string' ? editorTabTitle(title) : undefined
        if (accepted !== undefined) {
          editorChatSurfaces.current?.retitle(request.payload.sessionId, accepted)
        }
        if (typeof title === 'string')
          void postEvent('session.title', { sessionId: request.payload.sessionId, title })
      }
      // Only an accepted current selection owns display demand; an obsolete
      // open reply must not replace the session a rapid switch already chose.
      if (request.type === 'session.open' && currentSelection()) {
        selectDisplayedSession(targetSurface, request.payload.sessionId)
        sessionNavigation.select(request.payload.sessionId)
      }
      if (
        (request.type === 'session.create' || request.type === 'session.fork') &&
        typeof result === 'object' &&
        result !== null &&
        'id' in result &&
        typeof result.id === 'string' &&
        currentSelection()
      ) {
        selectDisplayedSession(targetSurface, result.id)
        sessionNavigation.select(result.id)
      }
      if (
        [
          'session.create',
          'session.fork',
          'session.archive',
          'session.remove',
          'session.move',
          'session.rename',
        ].includes(request.type)
      )
        sessionNavigation.invalidate()
      return result
    }
    if (isAttachmentRequest(request)) return handleAttachmentRequest(request, signal)

    if (request.type === 'workspace.list') {
      const workspaces = await listCurrentWorkspaces(signal, 'directory')
      const archivedSessionIds = await listCurrentArchivedSessionIds(workspaces, signal)
      return publicValue({ items: workspaces.map(publicWorkspaceSummary), archivedSessionIds })
    }
    if (request.type === 'workspace.addFolder') {
      signal.throwIfAborted()
      // VS Code owns directory selection, workspace trust, remote URIs and
      // persistence. Its folder-change event refreshes the DSH registration.
      await vscode.commands.executeCommand('workbench.action.addRootFolder')
      return { opened: true }
    }
    if (request.type === 'workspace.rename') {
      await requireCurrentWorkspaceId(request.payload.workspaceId, signal)
      return workspaceUseCases.rename(request.payload.workspaceId, request.payload.name, signal)
    }
    if (request.type === 'workspace.remove') {
      await requireCurrentWorkspaceId(request.payload.workspaceId, signal)
      const removesTemporaryWorkspace =
        request.payload.workspaceId === temporaryWorkspaceManager.current?.id ||
        request.payload.workspaceId === temporaryWorkspaceManager.reference?.id
      const result = await workspaceUseCases.remove(request.payload.workspaceId, signal)
      if (removesTemporaryWorkspace) await temporaryWorkspaceManager.forget(true)
      return result
    }
    if (request.type === 'workspace.move') {
      await requireCurrentWorkspaceId(request.payload.workspaceId, signal)
      return workspaceUseCases.insertBefore(
        request.payload.workspaceId,
        request.payload.beforeWorkspaceId,
        signal,
      )
    }
    if (request.type === 'reference.list') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const backend = backendService.requireBackend()
      const files = backend.references.listFiles(request.payload.sessionId, request.payload.query, signal)
      const sessions =
        request.payload.quoted === true
          ? Promise.resolve([])
          : backend.references.listSessions(request.payload.sessionId, request.payload.query, signal)
      const [fileCandidates, sessionCandidates] = await Promise.all([files, sessions])
      return publicValue({ files: fileCandidates, sessions: sessionCandidates })
    }
    if (request.type === 'feedback.list') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicList(
        await backendService.requireBackend().feedback.list(request.payload.sessionId, signal),
      )
    }
    if (request.type === 'feedback.toggle') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicValue(
        await backendService
          .requireBackend()
          .feedback.put(
            request.payload.sessionId,
            request.payload.messageId,
            request.payload.rating,
            request.payload.note,
            request.payload.category,
            signal,
          ),
      )
    }
    if (request.type === 'feedback.note') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicValue(
        await backendService
          .requireBackend()
          .feedback.put(
            request.payload.sessionId,
            request.payload.messageId,
            request.payload.rating,
            request.payload.note,
            request.payload.category,
            signal,
          ),
      )
    }
    if (request.type === 'feedback.remove') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return backendService
        .requireBackend()
        .feedback.remove(request.payload.sessionId, request.payload.messageId, signal)
    }
    if (request.type === 'models.list')
      return publicList(await modelUseCases.listModels(request.payload.providerId, signal))
    if (request.type === 'models.session.list') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicValue(await modelUseCases.listSessionModels(request.payload.sessionId, signal))
    }
    if (request.type === 'models.discover')
      return publicList(
        await modelUseCases.discoverModels(
          {
            settingsNamespace: request.payload.settingsNamespace,
            ...(request.payload.providerId === undefined ? {} : { providerId: request.payload.providerId }),
            ...(request.payload.baseUrl === undefined ? {} : { baseUrl: request.payload.baseUrl }),
            ...(request.payload.api === undefined ? {} : { api: request.payload.api }),
          },
          signal,
        ),
      )
    if (request.type === 'models.discover.custom') {
      backendService.requireBackend()
      const apiKey = await requestOptionalProviderApiKey(
        vscode.window,
        request.payload.providerId ?? 'custom provider',
      )
      return publicList(
        await modelUseCases.discoverModels(
          {
            settingsNamespace: request.payload.settingsNamespace,
            ...(request.payload.providerId === undefined ? {} : { providerId: request.payload.providerId }),
            ...(request.payload.baseUrl === undefined ? {} : { baseUrl: request.payload.baseUrl }),
            ...(request.payload.api === undefined ? {} : { api: request.payload.api }),
            ...(apiKey === undefined ? {} : { apiKey }),
          },
          signal,
        ),
      )
    }
    if (request.type === 'permissions.presets.list')
      return publicValue(await modelUseCases.readPermissionCatalog(signal))
    if (request.type === 'providers.list') return publicList(await modelUseCases.listProviders(signal))
    if (request.type === 'provider.secret.configure') {
      const backend = backendService.requireBackend()
      const value = await requestProviderSecret(
        vscode.window,
        request.payload.providerId,
        request.payload.field,
      )
      if (value === undefined) return { configured: false, cancelled: true }
      await backend.credentials.setSecret(request.payload.providerId, request.payload.field, value, signal)
      return { configured: true }
    }
    if (request.type === 'provider.secret.remove')
      return backendService
        .requireBackend()
        .credentials.removeSecret(request.payload.providerId, request.payload.field, signal)
    if (request.type === 'provider.custom.create') {
      backendService.requireBackend()
      const apiKey = await requestOptionalProviderApiKey(vscode.window, request.payload.providerId)
      return publicValue(
        await providerSettingsUseCases.createCustomProvider(
          {
            settingsNamespace: request.payload.settingsNamespace,
            collectionPath: request.payload.collectionPath,
            providerId: request.payload.providerId,
            ...(request.payload.displayName === undefined
              ? {}
              : { displayName: request.payload.displayName }),
            api: request.payload.api,
            baseUrl: request.payload.baseUrl,
            models: request.payload.models,
            expectedRevision: request.payload.expectedRevision,
          },
          apiKey,
          signal,
        ),
      )
    }
    if (request.type === 'plugin.credential.configure') {
      const value = await requestProviderSecret(vscode.window, 'plugin', request.payload.ref)
      if (value === undefined) return { configured: false, cancelled: true }
      await backendService.requireBackend().credentials.setReference(request.payload.ref, value, signal)
      return { configured: true }
    }
    if (request.type === 'plugin.credential.remove')
      return backendService.requireBackend().credentials.unsetReference(request.payload.ref, signal)
    if (request.type === 'interaction.permission.respond') {
      await requireOwnedPermission(request.payload.interactionId, signal)
      if (
        !vscode.workspace.isTrusted &&
        backendService
          .requireBackend()
          .interactions.permissionOptionKind?.(request.payload.interactionId, request.payload.optionId) !==
          'deny'
      )
        throw workspaceTrustRequired()
      return interactionUseCases.respondToPermission(
        request.payload.interactionId,
        request.payload.optionId,
        signal,
      )
    }
    if (request.type === 'interaction.question.respond') {
      const backend = backendService.requireBackend()
      await requireOwnedQuestion(request.payload.questionId, signal, request.payload.identity)
      if (backendService.requireBackend().interactions !== backend.interactions)
        throw new AppError({
          code: 'STALE_INTERACTION',
          message: 'The DSH question connection changed.',
          retryable: true,
        })
      return interactionUseCases.respondToQuestion(
        request.payload.questionId,
        questionResponse(request.payload.response),
        signal,
        request.payload.identity,
      )
    }
    if (request.type === 'interaction.question.cancel') {
      const backend = backendService.requireBackend()
      await requireOwnedQuestion(request.payload.questionId, signal, request.payload.identity)
      if (backendService.requireBackend().interactions !== backend.interactions)
        throw new AppError({
          code: 'STALE_INTERACTION',
          message: 'The DSH question connection changed.',
          retryable: true,
        })
      return interactionUseCases.cancelQuestion(request.payload.questionId, signal, request.payload.identity)
    }
    if (request.type === 'settings.read') return publicValue(await settingsUseCases.read(signal))
    if (request.type === 'settings.openDocument') return settingsUseCases.openDocument(signal)
    if (request.type === 'settings.openKeyboardShortcuts') {
      await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings')
      return undefined
    }
    if (request.type === 'settings.openExtensionSettings') {
      const section = request.payload?.section
      const query =
        section === 'checkpoints'
          ? 'dsh.checkpoints'
          : section === 'connection'
            ? 'dsh.connection'
            : section === 'completionCue'
              ? 'dsh.completionCue'
              : section === 'runtime'
                ? 'dsh.runtime'
                : section === 'webUi'
                  ? 'dsh.webUi'
                  : section === 'editor'
                    ? 'dsh.editor'
                    : '@ext:jabofish.jabodsh'
      await vscode.commands.executeCommand('workbench.action.openSettings', query)
      return undefined
    }
    if (request.type === 'connection.clearCredentials') {
      await vscode.commands.executeCommand('dsh.clearExternalCredentials')
      return undefined
    }
    if (request.type === 'extensionSettings.read')
      return publicExtensionSettings(configuration.read(), extensionVersion)
    if (request.type === 'settings.update')
      return settingsUseCases.update(
        request.payload.path,
        request.payload.value,
        request.payload.expectedRevision,
        signal,
      )
    if (request.type === 'settings.unset')
      return settingsUseCases.unset(request.payload.path, request.payload.expectedRevision, signal)
    if (request.type === 'settings.mutate')
      return settingsUseCases.mutate(
        request.payload.namespace,
        request.payload.operations,
        request.payload.expectedRevision,
        signal,
      )
    if (request.type === 'goal.list') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicList(await advancedUseCases.listGoals(request.payload.sessionId, signal))
    }
    if (request.type === 'goal.update') {
      await requireOwnedGoal(request.payload.goalId, signal)
      return backendService.requireBackend().goals.update(
        request.payload.goalId,
        {
          ...(request.payload.title === undefined ? {} : { title: request.payload.title }),
          ...(request.payload.status === undefined ? {} : { status: request.payload.status }),
          ...(request.payload.maxGoalRounds === undefined
            ? {}
            : { maxGoalRounds: request.payload.maxGoalRounds }),
        },
        signal,
      )
    }
    if (request.type === 'goal.clear') {
      await requireOwnedGoal(request.payload.goalId, signal)
      return advancedUseCases.clearGoal(request.payload.goalId, signal)
    }
    if (request.type === 'job.list') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicList(await advancedUseCases.listJobs(request.payload.sessionId, signal))
    }
    if (request.type === 'job.kill') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const currentJobs = await advancedUseCases.listJobs(request.payload.sessionId, signal)
      if (!currentJobs.some((job) => job.id === request.payload.jobId))
        throw new AppError({
          code: 'DSH_NOT_FOUND',
          message: 'This job is no longer visible in the selected session.',
          retryable: false,
        })
      return {
        outcome: await advancedUseCases.killJob(request.payload.sessionId, request.payload.jobId, signal),
      }
    }
    if (request.type === 'job.follow.start')
      return startJobFollow(
        request.payload.sessionId,
        request.payload.jobId,
        request.payload.followId,
        request.payload.from,
        signal,
      )
    if (request.type === 'job.follow.stop') {
      // Start already validated session ownership. Stop only closes the exact
      // Host-owned observer; rechecking workspace membership could strand it
      // after the session has been removed from the current workspace.
      return {
        stopped: stopJobFollow(request.payload.sessionId, request.payload.jobId, request.payload.followId),
      }
    }
    if (request.type === 'subagent.list') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const catalog = await advancedUseCases.listSubagents(request.payload.sessionId, signal)
      signal.throwIfAborted()
      deps.markSubagents?.(
        catalog.entries
          .filter((entry) => entry.kind === 'child' && entry.mode !== 'external')
          .map((entry) => entry.id),
      )
      return publicValue(catalog)
    }
    if (request.type === 'subagent.history') {
      const detail = await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const surfaceTranscript = deps.transcript.forSurface(surfaceId ?? SIDEBAR_SURFACE_ID)
      const generation = surfaceTranscript.begin(request.payload.sessionId, true)
      try {
        const page = await advancedUseCases.listSubagentHistory(request.payload.sessionId, {}, signal)
        const transcript = surfaceTranscript.installPage(
          request.payload.sessionId,
          page,
          generation,
          detail.cwd,
        )
        return publicValue({
          transcript,
          ...(page.projection === undefined ? {} : { projection: page.projection }),
        })
      } finally {
        surfaceTranscript.cancel(generation)
      }
    }
    if (request.type === 'subagent.send') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const attachments = attachmentTokens.resolve(request.payload.attachments ?? [])
      const result = await advancedUseCases.execute(
        'subagent.send',
        { ...request.payload, attachments },
        signal,
      )
      attachmentTokens.release(request.payload.attachments ?? [])
      return result
    }
    if (request.type === 'subagent.interrupt') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return advancedUseCases.execute('subagent.interrupt', request.payload, signal)
    }
    if (request.type === 'skill.list') {
      if (request.payload.sessionId !== undefined)
        await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicList(publicSkills(await advancedUseCases.listSkills(request.payload.sessionId, signal)))
    }
    if (request.type === 'skill.openDocument') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const documentPath = await advancedUseCases.skillDocumentPath(
        request.payload.sessionId,
        request.payload.skillId,
        signal,
      )
      await openSkillDocument(
        documentPath,
        async (target, lifetime) => {
          const document = await vscode.workspace.openTextDocument(vscode.Uri.file(target))
          lifetime.throwIfAborted()
          await vscode.window.showTextDocument(document, {
            preview: true,
            viewColumn: vscode.ViewColumn.Beside,
          })
        },
        signal,
      )
      return { opened: true }
    }
    if (request.type === 'command.list') {
      if (request.payload.sessionId !== undefined)
        await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      return publicList(await advancedUseCases.listCommands(request.payload.sessionId, signal))
    }
    if (request.type === 'command.execute') {
      await requireCurrentWorkspaceSession(request.payload.sessionId, signal)
      const attachments = attachmentTokens.resolve(request.payload.attachments ?? [])
      const result = await advancedUseCases.execute(
        'command.execute',
        { ...request.payload, attachments },
        signal,
      )
      // Keep attachment chips available for retry after a failed command, but
      // consume the opaque Host handles once command admission succeeds.
      attachmentTokens.release(request.payload.attachments ?? [])
      return publicValue(result)
    }
    if (request.type === 'plugin.inventory')
      return publicValue(await advancedUseCases.pluginInventory(signal))
    if (request.type === 'preset.list') return publicValue(await advancedUseCases.listPresets(signal))
    if (request.type === 'preset.read')
      return publicValue(await advancedUseCases.readPreset(request.payload.presetId, signal))
    if (request.type === 'preset.copy')
      return advancedUseCases.copyPreset(
        request.payload.from,
        request.payload.presetId,
        request.payload.name,
        signal,
      )
    if (request.type === 'preset.openDocument')
      return advancedUseCases.openPresetDocument(request.payload.presetId, signal)
    if (request.type === 'preset.remove')
      return advancedUseCases.removePreset(request.payload.presetId, signal)
    // Every declared route returns above, so this branch is unreachable while
    // the protocol and the host agree. A request the host cannot dispatch must
    // still fail: an invented success would hide the drift from the user.
    throw new AppError({
      code: 'FEATURE_DISABLED',
      message: 'The Webview request has no host route in this extension build.',
      retryable: false,
    })
  }
  const router = new WebviewMessageRouter({
    // One router serves every surface: answers go back to the surface that
    // asked, and only a caller without surface identity is broadcast.
    postMessage: (message, targetSurfaceId) =>
      targetSurfaceId === undefined ? post(message) : postTo(targetSurfaceId, message),
    handleRequest,
    handleFeatureRequest,
    // Unexpected (non-AppError) handler failures must stay diagnosable: the
    // Webview only sees a generic INTERNAL_ERROR, so keep the redacted cause
    // in the output channel the error message points users at.
    logUnexpectedError: (entry) => diagnostics.log('error', 'request-unexpected', { ...entry }),
  })
  const logWebviewMessageError = (error: unknown): void => {
    diagnostics.log('error', 'webview-message-unhandled', {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
  }
  // Shared teardown is decided by readiness, not by whichever surface happened
  // to disappear: as long as one surface can still receive messages, another
  // surface's job follows and editor context must survive its sibling closing.
  const runSharedSurfaceTeardownIfIdle = (): void => {
    if (surfaces.list().some((surface) => surface.isReady)) return
    stopAllJobFollows()
    editorContextProvider.dispose()
  }
  const onSurfaceWorkCancelled = (disposedSurfaceId: string): void => {
    retireSelection(disposedSurfaceId)
    editorOpenRequests.delete(disposedSurfaceId)
    surfaceFocus.delete(disposedSurfaceId)
    sessionWatch.surfaceReleased(disposedSurfaceId)
    deps.forgetHostSurface?.(disposedSurfaceId)
    deps.transcript.remove(disposedSurfaceId)
    router.cancelSurface(disposedSurfaceId)
    runSharedSurfaceTeardownIfIdle()
    sessionNavigation.surfacesChanged()
  }
  // A surface that becomes ready after a handoff broadcast never saw it, so the
  // current editor-tab count is re-announced together with the surface identity.
  const editorParentSessionId = (sessionId: string): string | undefined => {
    try {
      return backendService.requireBackend().subagents?.parentOf?.(sessionId)
    } catch {
      return undefined
    }
  }
  // Retained editor iframes can report document.visible while their tab is hidden.
  const publishEditorVisibility = (surface: WebviewSurface): Promise<boolean> => {
    const visible = surface.visible
    return postEventTo(
      surface.surfaceId,
      'ui.surface.visibility',
      { visible },
      () => surfaces.get(surface.surfaceId) === surface && surface.visible === visible,
    )
  }
  const announceSurface = async (surface: WebviewSurface, signal: AbortSignal): Promise<void> => {
    const { surfaceId, kind } = surface
    const isCurrent = (): boolean => !signal.aborted && surfaces.get(surfaceId) === surface
    // Send the existing connection before the assignment starts session.open.
    // A new editor should immediately show its chat instead of startup UI.
    let snapshotDelivered = await postEventTo(
      surfaceId,
      'connection.snapshot',
      publicState(coordinator.getState(), diagnostics.connectionOutput?.()),
      isCurrent,
    )
    // The surface just completed its ready handshake, so a dropped control frame
    // must not silently strand the indicator: retry the authoritative snapshot
    // once before giving up, re-reading state so the payload stays fresh.
    if (!snapshotDelivered) {
      snapshotDelivered = await postEventTo(
        surfaceId,
        'connection.snapshot',
        publicState(coordinator.getState(), diagnostics.connectionOutput?.()),
        isCurrent,
      )
    }
    if (kind === 'editor' && isCurrent()) await publishEditorVisibility(surface)
    const { sessionId } = surface
    const parentSessionId =
      kind === 'editor' && sessionId !== undefined ? editorParentSessionId(sessionId) : undefined
    await postEventTo(
      surfaceId,
      'ui.surface.assigned',
      {
        kind,
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(parentSessionId === undefined ? {} : { parentSessionId }),
      },
      () => isCurrent() && surface.sessionId === sessionId,
    )
    await postEventTo(surfaceId, 'ui.surface.handoff', { editorChats: surfaces.editorCount }, isCurrent)
  }
  const provider = new DshWebviewViewProvider({
    extensionUri: context.extensionUri,
    onMessage: (message) => router.handle(message, SIDEBAR_SURFACE_ID),
    onViewOpened: () => {
      if (
        openingConnection !== undefined ||
        !['idle', 'failed', 'runtime-missing', 'port-conflict'].includes(coordinator.getState().kind)
      )
        return
      const abort = new AbortController()
      const promise = connect(abort.signal)
      openingConnection = { abort, promise }
      void promise.catch(() => undefined)
    },
    onBecameReady: () => {
      deps.transcript.setVisible(SIDEBAR_SURFACE_ID, provider.visible)
      syncSessionDisplay(SIDEBAR_SURFACE_ID)
    },
    onViewDisposed: () => {
      openingConnection?.abort.abort()
      openingConnection = undefined
      onSurfaceWorkCancelled(SIDEBAR_SURFACE_ID)
    },
    onSurfaceClosed: () => {
      surfaces.unregister(SIDEBAR_SURFACE_ID)
      sessionWatch.surfaceReleased(SIDEBAR_SURFACE_ID)
    },
    onVisibilityChanged: (visible) => {
      deps.transcript.setVisible(SIDEBAR_SURFACE_ID, visible)
      syncSessionDisplay(SIDEBAR_SURFACE_ID)
    },
    onMessageError: logWebviewMessageError,
  })
  const editorSurfaceManager = new EditorChatSurfaceManager({
    surfaces,
    extensionUri: context.extensionUri,
    bootState: (sessionId) => {
      const parentSessionId = editorParentSessionId(sessionId)
      return {
        ...(parentSessionId === undefined ? {} : { parentSessionId }),
        connection: publicBootConnection(coordinator.getState()),
      }
    },
    onMessage: (surfaceId, message) => router.handle(message, surfaceId),
    onMessageError: logWebviewMessageError,
    onBecameReady: (surface) => {
      deps.transcript.setVisible(surface.surfaceId, surface.visible)
      syncSessionDisplay(surface.surfaceId)
    },
    onDisposed: (surface) => onSurfaceWorkCancelled(surface.surfaceId),
    onVisibilityChanged: (surface) => {
      if (surface.isReady) void publishEditorVisibility(surface).catch(logWebviewMessageError)
      deps.transcript.setVisible(surface.surfaceId, surface.visible && surface.isReady)
      syncSessionDisplay(surface.surfaceId)
    },
    onCountChanged: (count) => {
      // Tab counts are advisory and never take over sidebar navigation.
      void postEvent('ui.surface.handoff', { editorChats: count })
    },
  })
  editorChatSurfaces.current = editorSurfaceManager
  surfaces.register(provider)
  const openDroppedSession = async (
    sessionId: string,
    column: vscode.ViewColumn | undefined,
    signal: AbortSignal,
    title?: string,
  ): Promise<void> => {
    if (!vscode.workspace.isTrusted) throw workspaceTrustRequired()
    if (coordinator.getState().kind !== 'connected') await connect(signal)
    await timeEditorPreopenRead('editor.openDroppedSession', async () => {
      if (title === undefined) title = (await requireCurrentWorkspaceSession(sessionId, signal)).title
      else await requireSessionNavigation(sessionId, signal)
    })
    if (signal.aborted) return
    const surface = editorSurfaceManager.open(sessionId, editorTabTitle(title), column)
    selectDisplayedSession(surface.surfaceId, sessionId)
  }
  const sessionNavigation = createSessionNavigation(
    {
      ...deps,
      retitleEditorTab: (sessionId, title) => {
        const accepted = editorTabTitle(title)
        if (accepted !== undefined) editorSurfaceManager.retitle(sessionId, accepted)
      },
    },
    provider,
    (request, signal) => handleRequest(request, signal, undefined),
    openDroppedSession,
  )
  return {
    router,
    provider,
    editorSurfaces: editorSurfaceManager,
    moveChatToSidebar,
    openDroppedSession,
    sessionNavigation,
    cueContext,
    openSessionIds,
  }
}
