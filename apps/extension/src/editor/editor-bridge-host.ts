import { randomUUID } from 'node:crypto'
import path from 'node:path'
import * as vscode from 'vscode'
import {
  EditorBridgeService,
  EditorCompanionService,
  type BackendService,
  type DshConnectionCoordinator,
} from '@dsh-vscode/application'
import {
  AppError,
  EditorCompanionError,
  isLoopbackEndpoint,
  type DshBackend,
  type EditorCompanionCapability,
  type EditorCompanionDescription,
  type EditorIntegrationStatus,
  type EditorIntegrationPreferences,
} from '@dsh-vscode/domain'
import type { RequestGateway } from '../composition/request-handler.js'
import { isPathWithin } from '../backend/path-safety.js'
import { EditorStateProvider } from './editor-state-provider.js'
import { workspaceFolderId } from './workspace-path-guard.js'
import { EditorCompanionProvider } from './editor-companion-provider.js'
import { EditorCompanionManagement } from './editor-companion-management.js'
import type { Applied } from './companion-edit-proposals.js'
import { verifyCompanionHost } from './companion-host-proof.js'
import { EditLedger, revertEdit } from './edit-ledger.js'
import { readEditorPreferences, saveEditorPreferences } from './editor-integration-settings.js'
import { EditorWorkspaceAccess } from './editor-workspace-access.js'
import { companionNeedsUpdate } from './companion-update.js'
import {
  checkCompanionPackageManager,
  prepareCompanionPackageManager,
  PNPM_INSTALL_COMMAND,
  PNPM_INSTALL_GUIDE,
} from './companion-prerequisites.js'
import { cleanupLegacyCompanion } from './legacy-companion-cleanup.js'

interface Dependencies {
  readonly backendService: BackendService
  readonly requestTimeoutMs?: (() => number) | undefined
  readonly coordinator: DshConnectionCoordinator
  readonly sessionNavigation: RequestGateway['sessionNavigation']
  readonly readSessionCwd?: (sessionId: string, signal: AbortSignal) => Promise<string | undefined>
  readonly openSessionIds?: () => readonly string[]
  readonly context?: Pick<vscode.ExtensionContext, 'extensionUri' | 'globalStorageUri'>
  readonly reconnect?: (signal?: AbortSignal) => Promise<unknown>
}

interface CompanionSessionBinding {
  readonly backend: DshBackend
  readonly sessionId: string
  readonly service: EditorCompanionService
  provider?: EditorCompanionProvider | undefined
}

const MAX_CONCURRENT_COMPANION_SESSIONS = 16

/**
 * Trusted workspaces share automatically according to persistent editor preferences.
 * Settings owns access and setup controls; native Undo remains available for direct edits.
 */
export class EditorBridgeHost {
  private readonly service: EditorBridgeService
  private readonly companions = new Map<string, CompanionSessionBinding>()
  private readonly management: EditorCompanionManagement
  private readonly checkedUpdates = new WeakSet<DshBackend>()
  private automaticUpdatesSuppressed = false
  private preparing: AbortController | undefined
  private reconnectingPrerequisites: AbortController | undefined
  private prerequisiteOutcome: EditorIntegrationStatus['installation']
  private readonly ledger = new EditLedger()
  private readonly workspaceAccess = new EditorWorkspaceAccess(
    () => !this.disposed && !this.suppressed && readEditorPreferences().enabled,
  )
  private capabilities: readonly EditorCompanionCapability[] = []
  private status: vscode.StatusBarItem | undefined
  private editStatus: vscode.StatusBarItem | undefined
  private decoration: vscode.TextEditorDecorationType | undefined
  private editTimer: ReturnType<typeof setTimeout> | undefined
  private readonly flashTimers = new Set<ReturnType<typeof setTimeout>>()
  private recovery: ReturnType<typeof setTimeout> | undefined
  private recoveryAttempts = 0
  private phase: EditorIntegrationStatus['phase'] = 'waiting'
  private reason: EditorIntegrationStatus['reason'] = 'disconnected'
  private version: string | undefined
  private syncOperation: Promise<void> | undefined
  private syncRequested = false
  private scope: { readonly backend: DshBackend; readonly sessionId: string } | undefined
  private starting: AbortController | undefined
  private suppressed = false
  private disposed = false
  private readonly subscriptions: { dispose(): unknown }[]

  public constructor(private readonly deps: Dependencies) {
    const legacyStopped = (reason: 'requested' | 'ended' = 'requested'): void => {
      const wasActive = this.scope !== undefined
      this.scope = undefined
      if (!this.companionActive) {
        this.capabilities = []
        this.status?.hide()
      }
      if (reason === 'ended' && wasActive && !this.companionActive) {
        this.phase = 'limited'
        this.reason = 'connection'
      }
      if (reason === 'ended' && wasActive && !this.disposed) this.scheduleRecovery()
    }
    this.service = new EditorBridgeService(legacyStopped)
    this.management = new EditorCompanionManagement({
      backend: () => deps.backendService.requireBackend(),
      current: (backend) => this.currentBackend(backend),
      requestTimeoutMs: deps.requestTimeoutMs,
      extensionUri: deps.context?.extensionUri,
      storageUri: deps.context?.globalStorageUri,
      reconnect: deps.reconnect,
      enable: () => this.enable(),
      stop: () => this.stopByUser(),
      halt: () => this.stop(),
      active: () => this.service.active || this.companionActive,
      undo: () => this.undoLastEdit(),
      checkPackageManager: checkCompanionPackageManager,
    })
    if (deps.context?.globalStorageUri !== undefined)
      void cleanupLegacyCompanion(deps.context.globalStorageUri.fsPath).catch(() => undefined)
    this.subscriptions = [
      {
        dispose: deps.coordinator.subscribe((state) => {
          if (state.kind !== 'connected') {
            if (this.preparing !== this.reconnectingPrerequisites) this.preparing?.abort()
            this.management.resetStatus()
            this.management.cancel()
            void this.stop()
            this.phase = 'waiting'
            this.reason = 'disconnected'
          } else void this.reconcile()
        }),
      },
      deps.sessionNavigation.onDidChange((change) => {
        if (change === 'selection') {
          this.starting?.abort()
          void this.reconcile()
        }
        // Coordinator readiness precedes BackendService attachment. The later
        // navigation connection event is the authoritative point to retry.
        if (change === 'connection' || change === 'workspace') void this.reconcile()
        // A closed editor tab no longer displays its session; release its tools.
        if (change === 'surfaces') void this.reconcile()
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.workspaceAccess.reset()
        this.starting?.abort()
        void this.stop().then(() => this.reconcile())
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('dsh.editor')) {
          this.suppressed = !readEditorPreferences().enabled
          this.starting?.abort()
          void this.stop().then(() => this.reconcile())
        }
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        this.workspaceAccess.reset()
        if (this.companionActive) {
          this.reason = this.workspaceAccess.reason()
          this.phase = this.reason === undefined ? 'ready' : 'waiting'
        }
        void this.reconcile()
      }),
    ]
  }

  private get companionActive(): boolean {
    for (const binding of this.companions.values()) {
      if (binding.service.active) return true
    }
    return false
  }

  private desiredSessionIds(): readonly string[] {
    const ids: string[] = []
    const active = this.deps.sessionNavigation.activeSessionId
    if (active !== undefined) ids.push(active)
    for (const id of this.deps.openSessionIds?.() ?? []) {
      if (!ids.includes(id)) ids.push(id)
      if (ids.length >= MAX_CONCURRENT_COMPANION_SESSIONS) break
    }
    return ids
  }

  private async stopCompanionSession(sessionId: string): Promise<void> {
    const binding = this.companions.get(sessionId)
    if (binding === undefined) return
    this.companions.delete(sessionId)
    binding.provider?.dispose()
    await binding.service.stop()
  }

  public async enable(options: { silent?: boolean } = {}): Promise<boolean> {
    if (this.disposed || this.starting !== undefined || this.management.busy) return false
    if (this.management.needsRestart) {
      this.phase = 'needs-restart'
      this.reason = 'restart'
      return false
    }
    if (this.management.sharingBlocked) {
      this.phase = 'limited'
      this.reason = 'setup-failed'
      return false
    }
    if (!options.silent && !readEditorPreferences().enabled) await saveEditorPreferences({ enabled: true })
    if (!readEditorPreferences().enabled || (options.silent && this.suppressed)) {
      this.phase = 'off'
      this.reason = undefined
      return false
    }
    this.suppressed = false
    const desired = this.desiredSessionIds()
    if (
      this.service.active ||
      (desired.length > 0 && desired.every((id) => this.companions.get(id)?.service.active === true))
    )
      return true
    const controller = new AbortController()
    this.starting = controller
    // Sessions this attempt binds; a failure releases only these, never the
    // tools other sessions already have.
    const started: string[] = []
    let startedLegacy = false
    try {
      const backend = this.deps.backendService.requireBackend()
      const sessionId = desired[0]
      if (sessionId === undefined) {
        this.phase = 'waiting'
        this.reason = 'session'
        return false
      }
      if (!isLoopbackEndpoint(backend.connection.endpoint) || backend.editorBridge === undefined) {
        this.phase = 'limited'
        this.reason = 'unsupported'
        return false
      }
      this.phase = 'connecting'
      this.reason = undefined
      const companion = backend.editorBridge.companion
      let description: EditorCompanionDescription | undefined
      if (companion !== undefined) {
        try {
          description = await companion.describe(controller.signal)
        } catch (error) {
          if (!(error instanceof AppError && error.code === 'CAPABILITY_UNAVAILABLE')) throw error
        }
      }
      if (companion !== undefined && description !== undefined) {
        await verifyCompanionHost(companion, controller.signal)
        controller.signal.throwIfAborted()
        if (!this.currentBackend(backend)) throw new EditorCompanionError('cancelled')
        // Persisted workspace preferences control access without a per-session permission picker.
        this.version = description.packageVersion
        this.capabilities = description.capabilities.filter(
          (capability) => capability !== 'edit' || readEditorPreferences().allowEdits,
        )
        const capabilities = this.capabilities
        for (const targetSessionId of desired) {
          // A tab can close during the challenge or an earlier attach. Its
          // original presence in the batch is not authority to bind it now.
          controller.signal.throwIfAborted()
          if (!this.desiredSessionIds().includes(targetSessionId)) continue
          if (this.companions.get(targetSessionId)?.service.active === true) continue
          const binding: CompanionSessionBinding = {
            backend,
            sessionId: targetSessionId,
            service: new EditorCompanionService((reason) => {
              const currentBinding = this.companions.get(targetSessionId)
              if (currentBinding !== binding) return
              this.companions.delete(targetSessionId)
              binding.provider?.dispose()
              binding.provider = undefined
              if (!this.companionActive && !this.service.active) {
                this.capabilities = []
                this.status?.hide()
                if (reason === 'ended') {
                  this.phase = 'limited'
                  this.reason = 'connection'
                }
              }
              if (reason === 'ended' && !this.disposed) this.scheduleRecovery()
            }),
          }
          this.companions.set(targetSessionId, binding)
          started.push(targetSessionId)
          const bindingCurrent = (): boolean =>
            this.companions.get(targetSessionId) === binding &&
            this.currentBackend(backend) &&
            this.desiredSessionIds().includes(targetSessionId)
          // Bind before workspace access is available so the first tool can ask for it.
          // File access is still checked by the provider against this window's trusted roots.
          await binding.service.start(companion, targetSessionId, randomUUID(), capabilities, {
            execute: async (request, signal) => {
              if (!bindingCurrent()) throw new EditorCompanionError('cancelled')
              await this.workspaceAccess.request(signal)
              if (!bindingCurrent() || !readEditorPreferences().enabled || this.suppressed)
                throw new EditorCompanionError('cancelled')
              binding.provider ??= new EditorCompanionProvider(
                this.workspaceAccess.folders(),
                capabilities,
                bindingCurrent,
                this.ledger,
                (applied) => this.showEditIndicator(applied),
              )
              this.phase = 'ready'
              this.reason = undefined
              return binding.provider.execute(request, signal)
            },
          })
        }
      } else {
        startedLegacy = true
        this.scope = { backend, sessionId }
        const current = (): boolean =>
          this.scope?.backend === backend &&
          this.scope.sessionId === sessionId &&
          this.currentBackend(backend) &&
          this.deps.sessionNavigation.activeSessionId === sessionId
        const blocked = this.workspaceAccess.reason()
        if (blocked !== undefined) {
          this.phase = 'waiting'
          this.reason = blocked
          this.scope = undefined
          return false
        }
        // Legacy sharing is limited to a managed runtime and one folder.
        // Reject ineligible surfaces before opening history just to find cwd.
        if (backend.connection.ownership !== 'managed' || this.workspaceAccess.folders().length !== 1) {
          this.phase = 'limited'
          this.reason = 'missing'
          this.scope = undefined
          return false
        }
        // Share the scoped open's metadata instead of hydrating history again.
        const cwd =
          this.deps.readSessionCwd === undefined
            ? (await backend.sessions.get(sessionId, controller.signal)).cwd
            : await this.deps.readSessionCwd(sessionId, controller.signal)
        controller.signal.throwIfAborted()
        const primary = this.folderFor(cwd)
        const folders = this.workspaceAccess.folders()
        if (!current()) throw new EditorCompanionError('cancelled')
        if (
          backend.connection.ownership !== 'managed' ||
          folders.length !== 1 ||
          primary === undefined ||
          primary.uri.scheme !== 'file'
        ) {
          this.phase = 'limited'
          this.reason = 'missing'
          this.scope = undefined
          return false
        }
        await this.service.start(
          backend.editorBridge,
          sessionId,
          randomUUID(),
          new EditorStateProvider(workspaceFolderId(primary), current),
        )
      }
      controller.signal.throwIfAborted()
      if (!this.service.active && !this.companionActive) return false
      this.status ??= vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 10)
      this.updateStatus()
      this.recoveryAttempts = 0
      this.reason = this.companionActive ? this.workspaceAccess.reason() : 'missing'
      this.phase = this.companionActive ? (this.reason === undefined ? 'ready' : 'waiting') : 'limited'
      return true
    } catch (error) {
      await Promise.all(started.map((id) => this.stopCompanionSession(id)))
      if (startedLegacy) {
        this.scope = undefined
        await this.service.stop()
      }
      if (!this.companionActive && !this.service.active) {
        this.capabilities = []
        this.status?.hide()
      }
      if (!controller.signal.aborted && !this.disposed) {
        this.phase = 'limited'
        this.reason =
          error instanceof AppError && error.code === 'CAPABILITY_UNAVAILABLE'
            ? 'missing'
            : error instanceof AppError && error.code === 'BACKEND_BUSY'
              ? 'busy'
              : 'connection'
        if (!options.silent)
          void vscode.window.showInformationMessage(
            'Editor tools are temporarily unavailable. Your chat remains available. Open Settings → General → Editor integration to retry or repair.',
          )
      }
      return false
    } finally {
      if (this.starting === controller) this.starting = undefined
    }
  }

  public stop(): Promise<void> {
    this.starting?.abort()
    this.scope = undefined
    const bindings = [...this.companions.values()]
    this.companions.clear()
    for (const binding of bindings) binding.provider?.dispose()
    return Promise.all([this.service.stop(), ...bindings.map((binding) => binding.service.stop())]).then(
      () => undefined,
    )
  }
  /** A user-initiated stop also suppresses automatic sharing until they turn it back on. */
  public stopByUser(): Promise<void> {
    this.suppressed = true
    this.phase = 'off'
    this.reason = undefined
    return this.stop().then(() => saveEditorPreferences({ enabled: false }))
  }
  public manage(): Promise<void> {
    return Promise.resolve(vscode.commands.executeCommand('dsh.openSettings')).then(() => undefined)
  }
  public async install(): Promise<EditorIntegrationStatus> {
    if (!this.snapshot().canInstall) {
      void vscode.window.showWarningMessage(
        'Companion installation is unavailable. Connect an extension-managed DSH and open editor integration settings to check its status.',
      )
      return this.snapshot()
    }
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Installing DSH editor companion',
        cancellable: true,
      },
      async (_progress, token) => {
        const controller = new AbortController()
        const cancellation = token.onCancellationRequested(() => controller.abort())
        if (token.isCancellationRequested) controller.abort()
        try {
          await this.action('setup', controller.signal)
          await this.management.refreshStatus(true)
          const status = this.snapshot()
          if (status.installation === 'cancelled')
            void vscode.window.showInformationMessage('Editor companion installation was cancelled.')
          else if (status.installation === 'unknown')
            void vscode.window.showWarningMessage(
              'The companion installation result is not confirmed. Retry in editor integration settings before installing again.',
            )
          else if (status.reason === 'setup-failed' || status.installation === 'failed')
            void vscode.window.showErrorMessage(
              `Editor companion installation failed (${status.installationFailureKind ?? status.installationErrorCode ?? 'operation-error'}). Open editor integration settings to retry or repair.`,
            )
          else if (status.phase === 'needs-restart')
            void vscode.window.showInformationMessage(
              'Editor companion installed. Restart DSH to activate it.',
            )
          else if (status.installed === true)
            void vscode.window.showInformationMessage(
              'Editor companion installed. Editor tools connect when you select a session.',
            )
          return status
        } finally {
          cancellation.dispose()
        }
      },
    )
  }
  public async undoLastEdit(): Promise<void> {
    const entry = this.ledger.lastApplied()
    if (entry === undefined) {
      void vscode.window.showInformationMessage('No applied editor edit to undo.')
      return
    }
    const outcome = await revertEdit(entry, () => {
      if (!vscode.workspace.isTrusted) throw new Error('untrusted')
      const folders = vscode.workspace.workspaceFolders ?? []
      if (!folders.some((folder) => samePath(folder.uri.fsPath, entry.folderPath)))
        throw new Error('not-shared')
    })
    if (outcome === 'reverted') {
      this.ledger.settle(entry, 'reverted')
      this.editStatus?.hide()
    }
    void vscode.window.showInformationMessage(
      outcome === 'reverted'
        ? `Reverted edits to ${entry.relativePath}.`
        : outcome === 'unavailable'
          ? `Open the folder that contains ${entry.relativePath}, then undo again.`
          : `The file changed since the edit was applied. Use Ctrl+Z in the editor.`,
    )
  }
  public async dispose(): Promise<void> {
    this.preparing?.abort()
    this.disposed = true
    clearTimeout(this.editTimer)
    clearTimeout(this.recovery)
    for (const timer of this.flashTimers) clearTimeout(timer)
    this.flashTimers.clear()
    await this.stop()
    await this.syncOperation
    this.ledger.clear()
    await this.management.dispose()
    for (const subscription of this.subscriptions) subscription.dispose()
    this.status?.dispose()
    this.editStatus?.dispose()
    this.decoration?.dispose()
  }
  public prepareSession(sessionId: string, signal: AbortSignal, surfaceId: string): Promise<void> {
    if (signal.aborted)
      return Promise.reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException('The operation was aborted', 'AbortError'),
      )
    this.deps.sessionNavigation.select(sessionId, surfaceId)
    // Editor tools already wait for their own binding and carry exec.signal.
    // Optional companion setup must not hold an ordinary prompt admission.
    if (readEditorPreferences().enabled && !this.disposed) void this.reconcile()
    return Promise.resolve()
  }
  public snapshot(): EditorIntegrationStatus {
    let backend: DshBackend | undefined
    try {
      backend = this.deps.backendService.requireBackend()
    } catch {
      /* Disconnected status stays available. */
    }
    const preferences = readEditorPreferences()
    const managed =
      backend !== undefined && this.currentBackend(backend) && backend.connection.ownership === 'managed'
    return {
      kind: 'editor.companion',
      preferences,
      phase:
        !preferences.enabled || this.suppressed
          ? 'off'
          : this.management.needsRestart
            ? 'needs-restart'
            : this.phase,
      ...(this.management.needsRestart
        ? { reason: 'restart' as const }
        : this.reason === undefined
          ? {}
          : { reason: this.reason }),
      ...(this.version === undefined ? {} : { version: this.version }),
      capabilities: this.capabilities,
      canInstall:
        managed &&
        vscode.workspace.isTrusted &&
        this.deps.context !== undefined &&
        this.deps.reconnect !== undefined &&
        !this.management.busy &&
        this.preparing === undefined,
      canRestart: managed,
      canUndo: this.ledger.lastApplied() !== undefined,
      ...(this.management.installationState === undefined
        ? {}
        : { installation: this.management.installationState }),
      canCancelInstall: this.preparing !== undefined || this.management.canCancelInstall,
      ...this.management.installationFailure,
      ...this.management.installationStatus,
      ...(this.preparing === undefined
        ? this.prerequisiteOutcome === undefined
          ? {}
          : { installation: this.prerequisiteOutcome }
        : { installation: 'preparing-dependencies' as const }),
    }
  }
  public async configure(change: Partial<EditorIntegrationPreferences>): Promise<EditorIntegrationStatus> {
    await saveEditorPreferences(change)
    this.suppressed = !readEditorPreferences().enabled
    await this.stop()
    await this.reconcile()
    return this.snapshot()
  }
  public async action(
    action:
      | 'retry'
      | 'setup'
      | 'restore'
      | 'cancel-install'
      | 'restart'
      | 'undo'
      | 'start-managed'
      | 'check-dependencies'
      | 'copy-pnpm-command'
      | 'open-pnpm-guide'
      | 'prepare-pnpm',
    signal?: AbortSignal,
  ): Promise<EditorIntegrationStatus> {
    if (action === 'prepare-pnpm') {
      if (!this.snapshot().canInstall || !vscode.workspace.isTrusted) return this.snapshot()
      const backend = this.deps.backendService.requireBackend()
      const controller = new AbortController()
      this.preparing = controller
      this.prerequisiteOutcome = undefined
      try {
        await prepareCompanionPackageManager(controller.signal)
        controller.signal.throwIfAborted()
        if (!this.currentBackend(backend)) throw new DOMException('Connection changed', 'AbortError')
        this.reconnectingPrerequisites = controller
        try {
          await this.deps.reconnect?.(controller.signal)
        } finally {
          if (this.reconnectingPrerequisites === controller) this.reconnectingPrerequisites = undefined
        }
        controller.signal.throwIfAborted()
        await this.management.refreshStatus(true)
      } catch {
        this.prerequisiteOutcome = controller.signal.aborted ? 'cancelled' : 'dependencies-failed'
      } finally {
        if (this.preparing === controller) this.preparing = undefined
      }
      return this.snapshot()
    }
    if (action === 'copy-pnpm-command') {
      await vscode.env.clipboard.writeText(PNPM_INSTALL_COMMAND)
      return this.snapshot()
    }
    if (action === 'open-pnpm-guide') {
      await vscode.env.openExternal(vscode.Uri.parse(PNPM_INSTALL_GUIDE))
      return this.snapshot()
    }
    if (action === 'check-dependencies') {
      await this.management.recoverInstallation()
      await this.management.refreshStatus(true)
      if (this.management.installationStatus.packageManager === 'ready') this.prerequisiteOutcome = undefined
      return this.snapshot()
    }
    if (action === 'cancel-install') {
      this.preparing?.abort()
      await this.management.cancelInstallation()
      return this.snapshot()
    }
    if (action === 'restore') {
      if (this.snapshot().canInstall) {
        this.prerequisiteOutcome = undefined
        const previous = this.automaticUpdatesSuppressed
        this.automaticUpdatesSuppressed = true
        const restored = await this.management.restoreCached()
        if (restored === true) await saveEditorPreferences({ autoSetup: false })
        else if (restored === undefined) this.automaticUpdatesSuppressed = previous
        await this.reconcile()
      }
    } else if (action === 'undo') await this.undoLastEdit()
    else if (action === 'start-managed') {
      if (vscode.workspace.isTrusted) {
        await vscode.workspace
          .getConfiguration('dsh.connection')
          .update('mode', 'new-isolated', vscode.ConfigurationTarget.Global)
        await this.deps.reconnect?.()
      }
    } else if (action === 'restart') {
      if (this.snapshot().canRestart) await this.deps.reconnect?.()
    } else {
      if (action === 'retry') await this.management.recoverInstallation()
      if (action === 'retry' && this.workspaceAccess.reason() !== undefined) {
        this.workspaceAccess.reset()
        await this.workspaceAccess.request(AbortSignal.timeout(60_000)).catch((error: unknown) => {
          if (!(error instanceof EditorCompanionError)) throw error
        })
      }
      if (action === 'setup' && this.snapshot().canInstall) {
        this.prerequisiteOutcome = undefined
        this.automaticUpdatesSuppressed = true
        this.phase = 'setup'
        this.reason = undefined
        try {
          // Explicit consent installs the shipped package through DSH's standard manager.
          await saveEditorPreferences({ autoSetup: true, enabled: true })
          this.suppressed = false
          await this.stop()
          signal?.throwIfAborted()
          if (
            !(await this.management.installBundled({
              silent: true,
              ...(signal === undefined ? {} : { signal }),
            }))
          ) {
            this.phase = this.management.installationState === 'installed' ? 'needs-restart' : 'limited'
            this.reason = this.management.installationState === 'installed' ? 'restart' : 'setup-failed'
            return this.snapshot()
          }
          this.automaticUpdatesSuppressed = false
        } catch {
          if (signal?.aborted === true) this.prerequisiteOutcome = 'cancelled'
          this.phase = 'limited'
          this.reason = 'setup-failed'
          return this.snapshot()
        }
      }
      await this.reconcile()
    }
    return this.snapshot()
  }
  public async readStatus(): Promise<EditorIntegrationStatus> {
    await this.management.refreshStatus()
    return this.snapshot()
  }
  /** Serialize teardown/start across rapid selection changes and late installation acknowledgements. */
  private reconcile(): Promise<void> {
    this.syncRequested = true
    if (this.syncOperation !== undefined) return this.syncOperation
    const operation = Promise.resolve()
      .then(async () => {
        do {
          this.syncRequested = false
          if (this.disposed) break
          const desired = this.desiredSessionIds()
          const desiredSet = new Set(desired)
          const activeSessionId = this.deps.sessionNavigation.activeSessionId
          if (this.scope !== undefined && this.scope.sessionId !== activeSessionId) {
            this.scope = undefined
            await this.service.stop()
          }
          for (const boundSessionId of [...this.companions.keys()]) {
            if (!desiredSet.has(boundSessionId)) await this.stopCompanionSession(boundSessionId)
          }
          // A deliberate unbind bypasses the per-binding stop callback, so clear
          // the shared status once no session keeps editor tools on.
          if (!this.companionActive && !this.service.active) {
            this.capabilities = []
            this.status?.hide()
          }
          await this.autoShare()
        } while (this.syncRequested)
      })
      .catch(() => {
        if (!this.disposed) {
          this.phase = 'limited'
          this.reason = 'connection'
        }
      })
    this.syncOperation = operation
    void operation.finally(() => {
      if (this.syncOperation === operation) this.syncOperation = undefined
    })
    return operation
  }
  private async autoShare(): Promise<void> {
    const preferences = readEditorPreferences()
    if (!preferences.enabled || this.suppressed || this.disposed) {
      this.phase = 'off'
      this.reason = undefined
      return
    }
    const desired = this.desiredSessionIds()
    if (
      this.starting !== undefined ||
      this.management.busy ||
      this.service.active ||
      (desired.length > 0 && desired.every((id) => this.companions.get(id)?.service.active === true))
    )
      return
    let backend: DshBackend
    try {
      backend = this.deps.backendService.requireBackend()
    } catch {
      this.phase = 'waiting'
      this.reason = 'disconnected'
      return
    }
    if (
      preferences.autoSetup &&
      !this.automaticUpdatesSuppressed &&
      backend.connection.ownership === 'managed' &&
      vscode.workspace.isTrusted &&
      this.deps.context?.extensionUri !== undefined &&
      !this.checkedUpdates.has(backend) &&
      typeof backend.pluginBundles?.listBundles === 'function'
    ) {
      this.checkedUpdates.add(backend)
      // Only an already installed bundle is updated automatically. Missing packages
      // retain the explicit Install action, including migration from old --patch loading.
      const bundles = await backend.pluginBundles.listBundles(AbortSignal.timeout(10_000))
      if (!this.currentBackend(backend)) return
      if (
        bundles.some((bundle) => bundle.name === '@dsh-vscode/editor-bridge' && bundle.installed) &&
        (await companionNeedsUpdate(
          backend,
          vscode.Uri.joinPath(this.deps.context.extensionUri, 'resources').fsPath,
        ))
      ) {
        if (!this.currentBackend(backend)) return
        this.phase = 'setup'
        // A recovery may reconnect before installation returns. Do not turn
        // that new connection into an automatic retry of the failed update.
        this.automaticUpdatesSuppressed = true
        if (!(await this.management.installBundled({ silent: true }))) {
          this.phase = this.management.installationState === 'installed' ? 'needs-restart' : 'limited'
          this.reason = this.management.installationState === 'installed' ? 'restart' : 'setup-failed'
          if (this.management.installationState !== 'installed') await this.enable({ silent: true })
          return
        }
        this.automaticUpdatesSuppressed = false
      }
    }
    if (this.deps.sessionNavigation.activeSessionId === undefined) {
      this.phase = 'waiting'
      this.reason = 'session'
      return
    }
    await this.enable({ silent: true })
  }
  /** A status entry replaces the per-edit notification: visible when wanted, never modal. */
  private showEditIndicator(applied: Applied): void {
    this.editStatus ??= vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 9)
    this.editStatus.text = `${applied.saved === false ? '$(warning)' : '$(check)'} DSH edited ${applied.relativePath}${applied.saved === false ? ' · not saved' : ''} · Undo`
    this.editStatus.tooltip =
      applied.saved === false
        ? 'The edit applied, but saving failed. Use VS Code Save to retry saving; do not repeat the edit. Undo remains available.'
        : 'Undo the last agent edit'
    this.editStatus.command = 'dsh.undoEditorEdit'
    this.editStatus.show()
    this.flash(applied)
    clearTimeout(this.editTimer)
    // Collapse instead of vanishing, so Undo stays discoverable minutes later.
    this.editTimer = setTimeout(() => {
      if (this.editStatus === undefined) return
      this.editStatus.text =
        applied.saved === false ? '$(warning) DSH: save failed · Undo' : '$(history) DSH: undo last edit'
      if (applied.saved !== false) this.editStatus.tooltip = `Undo the edit to ${applied.relativePath}`
    }, 8_000)
  }
  /** A two-second wash over the touched lines, only where the file is already on screen. */
  private flash(applied: Applied): void {
    const editor = vscode.window.visibleTextEditors.find(
      (candidate) => candidate.document.uri.toString() === applied.uri.toString(),
    )
    if (editor === undefined) return
    this.decoration ??= vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    })
    const decoration = this.decoration
    const ranges = applied.lines.map(
      ([start, end]) => new vscode.Range(start - 1, 0, Math.max(start, end) - 1, 0),
    )
    editor.setDecorations(decoration, ranges)
    const timer = setTimeout(() => {
      this.flashTimers.delete(timer)
      if (!this.disposed) editor.setDecorations(decoration, [])
    }, 2_000)
    this.flashTimers.add(timer)
  }
  /** An interrupted grant heals itself; the status bar carries the state instead of a dialog. */
  private scheduleRecovery(): void {
    if (this.disposed || this.suppressed || this.recoveryAttempts >= 3) return
    clearTimeout(this.recovery)
    const wait = 2_000 * (this.recoveryAttempts + 1)
    this.recoveryAttempts += 1
    this.recovery = setTimeout(() => {
      try {
        if (this.deps.coordinator.getState().kind === 'connected') void this.reconcile()
      } catch {
        return
      }
    }, wait)
  }
  /** Exact root, a session in a subfolder, or a session above the root all stay shareable. */
  private folderFor(cwd: string | undefined): vscode.WorkspaceFolder | undefined {
    if (cwd === undefined) return undefined
    const folders = vscode.workspace.workspaceFolders ?? []
    const exact = folders.find((folder) => samePath(folder.uri.fsPath, cwd))
    if (exact !== undefined) return exact
    const related = folders
      .filter((folder) => isPathWithin(folder.uri.fsPath, cwd) || isPathWithin(cwd, folder.uri.fsPath))
      .sort((left, right) => right.uri.fsPath.length - left.uri.fsPath.length)
    return related[0]
  }
  private updateStatus(): void {
    if (this.status === undefined) return
    if (!this.service.active && !this.companionActive) {
      this.status.hide()
      return
    }
    this.status.text = this.companionActive
      ? '$(broadcast) DSH: Editor tools on'
      : '$(broadcast) DSH: Editor metadata on'
    this.status.tooltip = this.companionActive
      ? `Editor tools on: ${this.capabilities.join(', ')}. Edits are undoable. Click to open editor integration settings.`
      : 'Editor metadata is on. Click to open editor integration settings.'
    this.status.command = 'dsh.manageEditorCompanion'
    this.status.show()
  }
  private currentBackend(backend: DshBackend): boolean {
    try {
      const state = this.deps.coordinator.getState()
      return (
        !this.disposed &&
        this.deps.backendService.requireBackend() === backend &&
        state.kind === 'connected' &&
        state.backend === backend.connection
      )
    } catch {
      return false
    }
  }
}
function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
  return normalize(left) === normalize(right)
}
