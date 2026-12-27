import type { AlphaV4SessionProfile } from '../alpha171/session-wire.js'

import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'

import { AppError, type BackendEndpoint } from '@dsh-vscode/domain'

import type { RetryPolicy } from '../../contracts.js'
import { cancelled, normalizeTransportError } from '../../transport-errors.js'
import {
  closedConnectionError as closedError,
  disposeWebSocket,
  signalIsAborted,
} from '../../transport-internal.js'
import { unwrapRpcResultValue } from '../rc6/rpc.js'
import type { SubagentAddressRegistry } from '../../repositories/shared/subagent-addresses.js'

/** The small subset of the `ws`/browser WebSocket surface used by the adapter. */
export interface AlphaWebSocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: unknown) => void, options?: AddEventListenerOptions): void
  removeEventListener(type: string, listener: (event: unknown) => void): void
}

export interface AlphaWebSocketConstructor {
  new (
    url: string,
    options?: {
      readonly headers?: Readonly<Record<string, string>>
      readonly allowSynchronousEvents?: boolean
    },
  ): AlphaWebSocket
}

/** Normalize one upstream alpha Remote code into the local compatibility vocabulary. */
export type AlphaErrorCodeNormalizer = (code: string, details: Readonly<Record<string, unknown>>) => string

export type AlphaSessionWireVersion = 'v0' | 'v2' | 'v3' | 'v4'
export type AlphaSessionControlWireVersion = 'queue-v1' | 'inbox-v1' | 'projection-v2'
export type AlphaWorkspaceWireVersion = 'archive-v1' | 'pinned-v2' | 'pinned-replace-v3'
export type AlphaPresetWireVersion = 'legacy-v1' | 'registry-v2'

export interface AlphaLoopbackApiClientOptions {
  /** Commit-scoped subagent controls address the child directly. */
  readonly subagentControlWire?: 'user-v2'
  readonly cordisClientBoundary?: boolean
  readonly fileUploads?: boolean
  readonly endpoint: BackendEndpoint
  readonly requestTimeoutMs: number
  readonly retryPolicy: RetryPolicy
  readonly fetch: typeof globalThis.fetch
  /** The Extension Host owns the browser-auth cookie; the Webview never sees it. */
  readonly authCookie?: (endpoint: BackendEndpoint) => string | undefined
  readonly webSocket?: AlphaWebSocketConstructor
  /** Optional version-specific Remote error compatibility profile. */
  readonly normalizeErrorCode?: AlphaErrorCodeNormalizer
  /** Exact Alpha.2+ contract for structured Auto Review denial errors. */
  readonly autoReviewDenialContract?: boolean
  /** Session Controller wire profile; old alpha uses v0, alpha13 uses v2, and alpha151+ uses v3. */
  readonly sessionWireVersion?: AlphaSessionWireVersion
  readonly sessionWireProfile?: AlphaV4SessionProfile
  /** The exact Host profile requires its registered durable model-selection projection. */
  readonly requireModelSelectionProjection?: boolean
  /** Alpha.4 moves these methods out of the Session Controller. */
  readonly hostRemotes?: {
    readonly modelCatalog: 'models/catalog'
    readonly initializeDefaultModel: 'models/initializeDefaultModel'
    readonly openDesktopPath: 'desktopFiles/open'
  }
  /** Version-specific queue projection for Session/follow opening snapshots. */
  readonly normalizeSessionQueueProjection?: (sessionId: string, projection: unknown) => unknown
  readonly createQuestionReplyObserver?: (sessionId: string) => {
    snapshot(
      projection: unknown,
      events: readonly Record<string, unknown>[],
    ): readonly Record<string, unknown>[]
    accept(event: Record<string, unknown>): readonly Record<string, unknown>[]
  }
  /** Session Controller control profile; alpha.2 replaces queue snapshots with Inbox projections. */
  readonly controlWireVersion?: AlphaSessionControlWireVersion
  /** Exact newer Session Controller frame codec; absence retains historical validation. */
  readonly normalizeControlFrame?: (value: unknown) => readonly unknown[] | undefined
  /** Workspace follow profile; alpha171 adds a registry-global pinned-session set. */
  readonly workspaceWireVersion?: AlphaWorkspaceWireVersion
  /** Check and reduce environment-aware workspace frames before any consumer reads them. */
  readonly projectWorkspaceFrame?: (frame: unknown) => unknown
  /** Preset roster profile; alpha171's registry has no user-root authoring fields. */
  readonly presetWireVersion?: AlphaPresetWireVersion
  /** Alpha.2, rc.1, and rc.2 add the Session Controller turnWindow request field. */
  readonly sessionHistoryTurnWindow?: boolean
  /** Exact profile supports passive pages with an omitted throughSeq and sequenced projections. */
  readonly sessionPassiveReads?: boolean
  /** This Session Controller replaces unary session/search with session/searchStream. */
  readonly sessionSearchStream?: boolean
  /** Newer controllers removed the deprecated page alias. */
  readonly sessionHistoryRemote?: 'session/events'
  /** Exact newer hosts make follow passive unless activation is requested. */
  readonly activateSessionFollow?: boolean
  /**
   * Child-session routing committed by the subagent catalog. The Session
   * Controller refuses a session-kind address for a subagent-origin Session,
   * so every session-addressed read has to reuse the descriptor the catalog
   * published for that child.
   */
  readonly subagentAddresses?: SubagentAddressRegistry
  /**
   * Observes the optional assistant preview channel. `rebased` means the
   * transport re-opened the follow stream to recover a protocol discontinuity;
   * `disabled` is the terminal fallback that keeps the durable stream usable.
   */
  readonly onAssistantPreview?: (state: AssistantPreviewState) => void
}

/** Which follow step lost the transient assistant preview. */
export interface AssistantPreviewState {
  readonly status: 'rebased' | 'disabled'
  readonly phase: 'baseline' | 'frame' | 'settlement'
}

interface AlphaMuxStream {
  readonly endpoint: string
  readonly queue: AsyncQueue<unknown>
  readonly release: () => boolean
  socket?: AlphaWebSocket
  openSent: boolean
}

/**
 * Keep one physical alpha Gateway connection per backend and multiplex the
 * independently cancellable logical streams required by `remote.mux`.
 */
export class AlphaRemoteMux {
  private socket: AlphaWebSocket | undefined
  private connectingSocket: AlphaWebSocket | undefined
  private readonly socketCleanups = new Map<AlphaWebSocket, () => void>()
  private connecting: Promise<AlphaWebSocket> | undefined
  private cancelConnecting: (() => void) | undefined
  private readonly streams = new Map<string, AlphaMuxStream>()
  private closed = false

  public constructor(private readonly options: AlphaLoopbackApiClientOptions) {}

  public async *open(
    endpoint: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): AsyncGenerator<unknown> {
    if (this.closed) throw closedError()
    if (signal?.aborted === true) return

    const streamId = randomUUID()
    let firstFrameTimer: ReturnType<typeof setTimeout> | undefined
    const state: AlphaMuxStream = {
      endpoint,
      openSent: false,
      queue: new AsyncQueue<unknown>(
        endpoint === 'session/follow' ? SESSION_RECEIVE_QUEUE_LIMIT : RECEIVE_QUEUE_LIMIT,
      ),
      // A consumer paused at yield may never re-enter the generator. Retire
      // routing and listeners at the terminal event, not on its next read.
      release: () => {
        if (!this.streams.delete(streamId)) return false
        clearTimeout(firstFrameTimer)
        signal?.removeEventListener('abort', handleAbort)
        return true
      },
    }
    this.streams.set(streamId, state)
    const handleAbort = (): void => {
      if (!state.release()) return
      this.sendCancel(streamId, state)
      state.queue.cancel()
      // A short-lived search may be the only reason a handshake was
      // started. Never tear down a shared handshake or an open carrier.
      if (
        endpoint === 'session/searchStream' &&
        this.streams.size === 0 &&
        state.socket === this.connectingSocket &&
        this.cancelConnecting !== undefined
      ) {
        this.connecting = undefined
        this.cancelConnecting()
      }
    }
    signal?.addEventListener('abort', handleAbort, { once: true })

    try {
      let socket: AlphaWebSocket
      try {
        socket = await this.ensureSocket(state, signal)
      } catch (error) {
        if (error instanceof AppError && error.code === 'REQUEST_CANCELLED') return
        throw error
      }
      if (this.closed || signalIsAborted(signal)) return
      // The socket can fail after 'open' but before this await resumes. Read the
      // queued failure without sending a logical open or arming its deadline.
      if (this.streams.has(streamId)) {
        // An immediate terminal response must be able to clear this deadline.
        if (
          ['job/list', 'job/follow', 'session/follow', 'session/control', 'workspace/follow'].includes(
            endpoint,
          )
        ) {
          firstFrameTimer = setTimeout(() => {
            if (!state.release()) return
            this.sendCancel(streamId, state)
            state.queue.fail(
              new AppError({
                code: 'BACKEND_UNREACHABLE',
                message: 'DSH did not send the stream baseline before the deadline.',
                retryable: true,
                context: { method: endpoint, timedOut: true },
              }),
            )
          }, this.options.requestTimeoutMs)
        }
        state.openSent = true
        this.send(socket, {
          type: 'open',
          streamId,
          endpoint,
          payload: { args },
        })
      }
      for await (const item of state.queue) {
        if (this.closed || signalIsAborted(signal)) return
        clearTimeout(firstFrameTimer)
        firstFrameTimer = undefined
        yield item
      }
    } finally {
      handleAbort()
    }
  }

  public close(): Promise<void> {
    this.closed = true
    this.cancelConnecting?.()
    for (const state of this.streams.values()) {
      state.release()
      state.queue.cancel()
    }

    this.socket = undefined
    this.connectingSocket = undefined
    // A previous carrier may still be closing after its replacement opened.
    for (const [socket, cleanup] of this.socketCleanups) {
      cleanup()
      disposeWebSocket(socket)
    }
    return Promise.resolve()
  }

  private async ensureSocket(state: AlphaMuxStream, signal?: AbortSignal): Promise<AlphaWebSocket> {
    if (this.closed) throw closedError()
    if (this.socket?.readyState === 1) {
      state.socket = this.socket
      return this.socket
    }
    const pending =
      this.connecting ??
      (() => {
        const connection = this.connect()
        this.connecting = connection
        void connection.then(
          () => {
            if (this.connecting === connection) this.connecting = undefined
          },
          () => {
            if (this.connecting === connection) this.connecting = undefined
          },
        )
        return connection
      })()
    // Bind before awaiting: failure can follow the physical open in the same
    // tick, before any logical open has been sent.
    if (this.connectingSocket !== undefined) state.socket = this.connectingSocket
    return this.waitFor(pending, signal)
  }

  private async connect(): Promise<AlphaWebSocket> {
    const WebSocketConstructor = this.options.webSocket ?? WebSocket
    if (typeof WebSocketConstructor !== 'function')
      throw new AppError({
        code: 'BACKEND_UNREACHABLE',
        message: 'The Extension Host does not provide WebSocket transport.',
        retryable: true,
      })

    const target = new URL('/api/remote.mux', this.options.endpoint.baseUrl)
    target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
    const cookie = this.options.authCookie?.(this.options.endpoint)
    // ws otherwise drains every frame in one socket read synchronously. Let
    // async consumers and Host delivery run between frames instead of filling
    // the receive queue before its iterator gets a turn. This adds no timer.
    const socket = new WebSocketConstructor(target.toString(), {
      allowSynchronousEvents: false,
      ...(cookie === undefined || cookie.trim() === '' ? {} : { headers: { Cookie: cookie } }),
    })
    this.connectingSocket = socket

    return new Promise<AlphaWebSocket>((resolve, reject) => {
      let settled = false
      let opened = false
      const timerState: { timer?: ReturnType<typeof setTimeout> } = {}
      let removed = false
      const removeListeners = (): void => {
        if (removed) return
        removed = true
        if (timerState.timer !== undefined) clearTimeout(timerState.timer)
        socket.removeEventListener('open', handleOpen)
        socket.removeEventListener('message', handleMessage)
        socket.removeEventListener('error', handleError)
        socket.removeEventListener('close', handleClose)
        this.socketCleanups.delete(socket)
        if (this.cancelConnecting === cancelConnecting) this.cancelConnecting = undefined
      }
      const failBeforeOpen = (error: unknown): void => {
        if (settled) return
        settled = true
        if (this.connectingSocket === socket) this.connectingSocket = undefined
        removeListeners()
        disposeWebSocket(socket)
        reject(
          error instanceof Error ? error : new Error('The alpha DSH handshake failed.', { cause: error }),
        )
      }
      const cancelConnecting = (): void => failBeforeOpen(closedError())
      this.cancelConnecting = cancelConnecting
      const handleOpen = (): void => {
        if (settled) return
        if (this.closed) {
          failBeforeOpen(closedError())
          return
        }
        settled = true
        opened = true
        if (this.connectingSocket === socket) this.connectingSocket = undefined
        if (timerState.timer !== undefined) clearTimeout(timerState.timer)
        this.socket = socket
        if (this.cancelConnecting === cancelConnecting) this.cancelConnecting = undefined
        this.socketCleanups.set(socket, removeListeners)
        resolve(socket)
      }
      const handleMessage = (event: unknown): void => {
        if (!opened) {
          failBeforeOpen(malformedResponse('remote.mux'))
          return
        }
        this.dispatch(socket, event, removeListeners)
      }
      const handleError = (event: unknown): void => {
        const error = normalizeTransportError('remote.mux', socketError(event))
        if (!opened) failBeforeOpen(error)
        else this.failSocket(socket, error, removeListeners)
      }
      const handleClose = (event: unknown): void => {
        const closeCode = socketCloseCode(event)
        const error = new AppError({
          code: 'BACKEND_UNREACHABLE',
          message: opened
            ? 'The alpha DSH multiplexed stream closed unexpectedly.'
            : 'The alpha DSH multiplexed stream closed before it became ready.',
          retryable: true,
          ...(closeCode === undefined ? {} : { context: { closeCode } }),
        })
        if (!opened) failBeforeOpen(error)
        else this.failSocket(socket, error, removeListeners)
      }

      socket.addEventListener('open', handleOpen)
      socket.addEventListener('message', handleMessage)
      socket.addEventListener('error', handleError)
      socket.addEventListener('close', handleClose)
      timerState.timer = setTimeout(
        () =>
          failBeforeOpen(
            new AppError({
              code: 'BACKEND_UNREACHABLE',
              message: 'The alpha DSH multiplexed stream timed out before it became ready.',
              retryable: true,
              context: { method: 'remote.mux', timedOut: true },
            }),
          ),
        this.options.requestTimeoutMs,
      )
      if (socket.readyState === 1) queueMicrotask(handleOpen)
      else if (socket.readyState === 3) queueMicrotask(() => handleClose(undefined))
    })
  }

  private dispatch(socket: AlphaWebSocket, event: unknown, cleanup: () => void): void {
    let frame: Record<string, unknown>
    let chars: number
    try {
      const text = textOfSocketData(event)
      chars = text.length
      if (chars > RECEIVE_QUEUE_MAX_CHARS) throw new Error('frame too large')
      const decoded: unknown = JSON.parse(text)
      if (!isPlainRecord(decoded)) throw new Error('frame is not an object')
      frame = decoded
    } catch (cause) {
      this.failSocket(socket, malformedResponse('remote.mux', cause), cleanup)
      return
    }

    const streamId = frame.streamId
    if (typeof streamId !== 'string' || streamId.trim() === '') {
      this.failSocket(socket, malformedResponse('remote.mux'), cleanup)
      return
    }
    const state = this.streams.get(streamId)
    // A late frame for a cancelled logical stream cannot break its siblings.
    if (state?.socket !== socket || !state.openSent) return
    switch (frame.type) {
      case 'item':
        if (!state.queue.push(frame.value, chars)) {
          state.release()
          this.sendCancel(streamId, state)
        }
        return
      case 'end':
        state.release()
        state.queue.end()
        return
      case 'error':
        if (!validAlphaStreamError(frame.error)) {
          this.failStream(streamId, state, malformedResponse('remote.mux stream error'))
          return
        }
        state.release()
        state.queue.fail(alphaStreamError(frame.error, this.options.normalizeErrorCode))
        return
      default:
        this.failStream(streamId, state, malformedResponse('remote.mux stream frame'))
    }
  }

  private failStream(streamId: string, state: AlphaMuxStream, error: unknown): void {
    state.release()
    this.sendCancel(streamId, state)
    state.queue.fail(error)
  }

  private failSocket(socket: AlphaWebSocket, error: unknown, cleanup: () => void): void {
    cleanup()
    if (this.socket === socket) this.socket = undefined
    for (const state of this.streams.values()) {
      if (state.socket !== socket) continue
      state.release()
      state.queue.fail(error)
    }
    disposeWebSocket(socket)
  }

  private send(socket: AlphaWebSocket, message: Record<string, unknown>): void {
    if (socket.readyState !== 1)
      throw normalizeTransportError('remote.mux', new Error('The alpha DSH stream is not open.'))
    try {
      socket.send(JSON.stringify(message))
    } catch (cause) {
      throw normalizeTransportError('remote.mux', cause)
    }
  }

  private sendCancel(streamId: string, state: AlphaMuxStream): void {
    const socket = state.socket
    if (!state.openSent || socket === undefined || socket.readyState !== 1) return
    try {
      socket.send(JSON.stringify({ type: 'cancel', streamId }))
    } catch {
      /* cancellation is best effort; the physical socket remains shared */
    }
  }

  private async waitFor<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal === undefined) return promise
    if (signal.aborted) throw cancelled(signal.reason)
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const handleAbort = (): void => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', handleAbort)
        reject(cancelled(signal.reason))
      }
      signal.addEventListener('abort', handleAbort, { once: true })
      void promise.then(
        (value) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', handleAbort)
          resolve(value)
        },
        (error) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', handleAbort)
          reject(error instanceof Error ? error : new Error('The alpha DSH stream failed.', { cause: error }))
        },
      )
    })
  }
}

/** Matches the rc.6 transport's per-stream receive queue bound. */
const RECEIVE_QUEUE_LIMIT = 256
// Token frames are tiny and a single WebSocket read may deliver many before
// the async iterator runs. Bound their bytes as well as their count instead of
// dropping them every 256 frames and repeatedly rereading the same history.
const SESSION_RECEIVE_QUEUE_LIMIT = 4_096
const RECEIVE_QUEUE_MAX_CHARS = 8 * 1024 * 1024

class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly values: { readonly value: T; readonly chars: number }[] = []
  private chars = 0
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<T>) => void
    reject: (error: unknown) => void
  }> = []
  private finished = false
  private failure: unknown

  public constructor(private readonly capacity: number) {}

  public push(value: T, chars: number): boolean {
    if (this.finished) return false
    const waiter = this.waiters.shift()
    if (waiter === undefined) {
      if (this.values.length >= this.capacity || this.chars + chars > RECEIVE_QUEUE_MAX_CHARS) {
        // Session/follow includes transient frames that history cannot heal.
        // Losing even one requires a fresh authoritative baseline. Fail only
        // this logical stream; never silently discard part of an attempt.
        this.values.length = 0
        this.chars = 0
        this.fail(
          new AppError({
            code: 'PROTOCOL_ERROR',
            message: 'The DSH logical stream exceeded its receive queue limit.',
            retryable: true,
          }),
        )
        return false
      }
      this.values.push({ value, chars })
      this.chars += chars
      return true
    }
    waiter.resolve({ value, done: false })
    return true
  }

  public cancel(): void {
    this.values.length = 0
    this.chars = 0
    this.end()
  }

  public end(): void {
    if (this.finished) return
    this.finished = true
    for (const waiter of this.waiters.splice(0)) waiter.resolve({ value: undefined as T, done: true })
  }

  public fail(error: unknown): void {
    if (this.finished) return
    this.failure = error
    this.finished = true
    for (const waiter of this.waiters.splice(0)) waiter.reject(error)
  }

  public [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const entry = this.values.shift()
        if (entry !== undefined) {
          this.chars -= entry.chars
          return Promise.resolve({ value: entry.value, done: false })
        }
        if (this.finished) {
          if (this.failure === undefined) return Promise.resolve({ value: undefined as T, done: true })
          return Promise.reject(
            this.failure instanceof Error ? this.failure : new Error('The alpha DSH stream failed.'),
          )
        }
        return new Promise<IteratorResult<T>>((resolve, reject) => this.waiters.push({ resolve, reject }))
      },
    }
  }
}

export function malformedResponse(method: string, cause?: unknown): AppError {
  return new AppError({
    code: 'PROTOCOL_ERROR',
    message: `DSH returned a malformed alpha response for ${method}.`,
    retryable: false,
    ...(cause === undefined ? {} : { cause }),
  })
}

export function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const ownKeys = Reflect.ownKeys(value)
  return ownKeys.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

export function isNonEmptyStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(isNonEmptyString)
}

export function isSafeAlphaCursor(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= -1
}

export function isSafeAlphaSequence(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

export function isJsonLike(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      if (
        Reflect.getPrototypeOf(value) !== Array.prototype ||
        Reflect.ownKeys(value).length !== value.length + 1
      )
        return false
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index) || !isJsonLike(value[index], seen)) return false
      }
      return true
    }
    const prototype = Reflect.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) return false
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') return false
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor?.enumerable !== true || !isJsonLike(Reflect.get(value, key), seen)) return false
    }
    return true
  } finally {
    seen.delete(value)
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function recordOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value : undefined
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Reflect.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function validAlphaStreamError(value: unknown): value is Record<string, unknown> {
  const error = recordOrUndefined(value)
  return (
    error !== undefined &&
    hasExactKeys(error, ['code', 'message', 'details']) &&
    typeof error.code === 'string' &&
    typeof error.message === 'string' &&
    isPlainRecord(error.details)
  )
}

function alphaStreamError(value: unknown, normalizeErrorCode?: AlphaErrorCodeNormalizer): AppError {
  const error = recordOrUndefined(value) ?? {}
  if (typeof error.code === 'string' && typeof error.message === 'string' && isPlainRecord(error.details)) {
    const code = normalizeErrorCode?.(error.code, error.details) ?? error.code
    try {
      unwrapRpcResultValue(
        { ok: false, error: { code, message: error.message, details: error.details } },
        'alpha stream',
      )
    } catch (cause) {
      if (cause instanceof AppError) return cause
    }
  }
  return new AppError({
    code: 'BACKEND_UNREACHABLE',
    message: 'The alpha DSH stream failed.',
    retryable: true,
    context: {
      rpcCode:
        typeof error.code === 'string'
          ? (normalizeErrorCode?.(error.code, isPlainRecord(error.details) ? error.details : {}) ??
            error.code)
          : 'internal',
    },
  })
}

function textOfSocketData(event: unknown): string {
  const data = asRecord(event)?.data ?? event
  if (typeof data === 'string') return data
  if (data instanceof Uint8Array) return new TextDecoder().decode(data)
  throw new Error('alpha DSH stream message is not text')
}

function socketError(event: unknown): Error {
  const error = asRecord(event)?.error
  return error instanceof Error ? error : new Error('The alpha DSH WebSocket failed.')
}

function socketCloseCode(event: unknown): number | undefined {
  const code = asRecord(event)?.code
  return typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined
}
