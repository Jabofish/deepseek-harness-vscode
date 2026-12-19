import type { RedactedDiagnostics } from '../backend/diagnostics.js'

/**
 * Safe, bounded per-phase timings for one `session.open`. The phases cover the
 * Host handler, the workspace-scope pre-read, the Adapter history read and the
 * Webview boot/paint report. Records never carry session ids, titles, paths,
 * prompts or endpoints; only allowlisted diagnostic fields are emitted.
 */
export type SessionOpenTimingPhase =
  | 'session-open.total'
  | 'session-open.scope-read'
  | 'session-open.retry-loop'
  | 'session-open.transcript-install'
  | 'session-open.workspace-discovery'
  | 'session-open.archive-lookup'
  | 'session-open.session-read'
  | 'session-open.ownership-check'
  | 'session-open.history-rpc'
  | 'session-open.history-decode'
  | 'session-open.history-compact'
  | 'session-open.rebaseline'
  | 'editor-preopen.read'
  | 'webview-boot-to-open'
  | 'webview-open-to-paint'
  | 'webview-boot-to-paint'

export type SessionOpenTimingSurface = 'sidebar' | 'editor'

export interface SessionOpenTimingRecord {
  readonly phase: SessionOpenTimingPhase
  readonly durationMs: number
  readonly count?: number
  readonly surface?: SessionOpenTimingSurface
  readonly requestType?: string
}

export type SessionOpenTimingReporter = (timing: SessionOpenTimingRecord) => void

/** Milliseconds since the time origin; a timing fault must never escape. */
export function timingNow(): number {
  try {
    return performance.now()
  } catch {
    return 0
  }
}

export function elapsedTimingMs(startedAt: number): number {
  const elapsed = timingNow() - startedAt
  return Number.isFinite(elapsed) ? Math.max(0, Math.round(elapsed)) : 0
}

function normalizedDuration(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function normalizedCount(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined
  return Math.max(0, Math.floor(value))
}

/**
 * Wrap a reporter so a thrown error or malformed value can never change the
 * open flow. Every timing emitter in the Host and Webview uses this boundary.
 */
export function safeTimingReporter(
  reporter: SessionOpenTimingReporter | undefined,
): SessionOpenTimingReporter {
  return (timing) => {
    if (reporter === undefined) return
    try {
      const count = normalizedCount(timing.count)
      reporter({
        phase: timing.phase,
        durationMs: normalizedDuration(timing.durationMs),
        ...(count === undefined ? {} : { count }),
        ...(timing.surface === undefined ? {} : { surface: timing.surface }),
        ...(timing.requestType === undefined ? {} : { requestType: timing.requestType.slice(0, 128) }),
      })
    } catch {
      // Timing is observability only; swallow any reporter failure.
    }
  }
}

/** Emit `session-open-timing` at `info` so an ordinary Output capture includes it. */
export function createDiagnosticsTimingReporter(
  diagnostics: Pick<RedactedDiagnostics, 'log'>,
): SessionOpenTimingReporter {
  return safeTimingReporter((timing) => {
    diagnostics.log('info', 'session-open-timing', {
      phase: timing.phase,
      durationMs: timing.durationMs,
      ...(timing.count === undefined ? {} : { count: timing.count }),
      ...(timing.surface === undefined ? {} : { surface: timing.surface }),
      ...(timing.requestType === undefined ? {} : { requestType: timing.requestType }),
    })
  })
}
