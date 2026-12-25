import { diagnosticsSnapshotSchema } from '@dsh-vscode/webview-protocol'
import type { ProtocolClient } from '../protocol-client.js'
import { requestId } from './ids.js'
import type { createDshUpdateActions } from './dsh-update.js'
import type { AppActions, AppState } from './types.js'

type DshUpdateActions = ReturnType<typeof createDshUpdateActions>

export interface AppLifecycleActionDependencies {
  readonly attemptStartupRestore: () => Promise<void>
  readonly checkDshUpdates: DshUpdateActions['checkDshUpdates']
  readonly client: ProtocolClient
  readonly getState: () => AppState
  /** True when the Host assigned this Webview the editor surface. */
  readonly isEditorSurface: () => boolean
  readonly invalidateFeedback: () => void
  readonly markStartupRestoreArmed: () => void
  readonly refreshStartup: () => Promise<void>
  readonly refresh: () => Promise<void>
}

export function createAppLifecycleActions(
  deps: AppLifecycleActionDependencies,
): Pick<AppActions, 'initialize' | 'reconnect' | 'readDiagnostics' | 'showDiagnostics'> {
  const {
    attemptStartupRestore,
    checkDshUpdates,
    client,
    getState,
    isEditorSurface,
    invalidateFeedback,
    markStartupRestoreArmed,
    refresh,
  } = deps

  return {
    initialize: async () => {
      try {
        const ready = await client.request<{ connected?: boolean } | undefined>({
          type: 'app.ready',
          requestId: requestId(),
        })
        // The request/response channel is not subject to the control-frame drop
        // that can strand `connection.snapshot`. If the Host already reports
        // connected but the authoritative snapshot never arrived, re-ask for it
        // so the indicator is not left on "Connecting…". `snapshotOnly` never
        // starts or reconnects DSH.
        if (ready?.connected === true && getState().backend.kind !== 'connected') {
          await client
            .request({ type: 'app.ready', requestId: requestId(), payload: { snapshotOnly: true } })
            .catch(() => undefined)
        }
        // The connected UI's settings read also applies busy Enter. Keep the
        // queue default until that read succeeds, without delaying restore.
        markStartupRestoreArmed()
        await deps.refreshStartup()
        // An editor surface is bound to its own session, which the surface
        // assignment opens; the side bar's remembered/last-session restore would
        // otherwise load a different conversation into the tab. The Host posts
        // `ui.surface.assigned` before it answers `app.ready`, so the assignment
        // is already in state here; the reverse order is covered by the same
        // guard inside `attemptStartupRestore`.
        if (!isEditorSurface()) await attemptStartupRestore()
      } finally {
        // Runtime/npm inspection competes with connection and session reads.
        // Start it after startup settles, including when connection failed.
        void checkDshUpdates(false).catch(() => undefined)
      }
    },
    reconnect: async () => {
      invalidateFeedback()
      await client.request<unknown>({ type: 'connection.retry', requestId: requestId() })
      await refresh()
    },
    readDiagnostics: async () => {
      const parsed = diagnosticsSnapshotSchema.safeParse(
        await client.request<unknown>({ type: 'diagnostics.snapshot', requestId: requestId() }),
      )
      if (!parsed.success) return undefined
      return {
        extensionVersion: parsed.data.extensionVersion,
        ...(parsed.data.dshVersion === undefined ? {} : { dshVersion: parsed.data.dshVersion }),
        state: parsed.data.state,
        ...(parsed.data.endpointKind === undefined ? {} : { endpointKind: parsed.data.endpointKind }),
        canReconnect: parsed.data.canReconnect,
        recentEvents: parsed.data.recentEvents,
      }
    },
    showDiagnostics: async () => {
      await client.request<unknown>({ type: 'diagnostics.show', requestId: requestId() })
    },
  }
}
