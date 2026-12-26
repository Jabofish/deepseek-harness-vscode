import { AppError, type BackendState } from '@dsh-vscode/domain'

interface Startup {
  readonly abort: AbortController
  readonly result: Promise<unknown>
  readonly waiters: Set<() => void>
  sidebar: 'loading' | 'visible' | undefined
  settled: boolean
}

/** Only automatic opens share this lifetime. Retry and configuration still replace it. */
export class SurfaceStartup {
  private opening: Startup | undefined

  public constructor(
    private readonly connect: (signal: AbortSignal) => Promise<unknown>,
    private readonly state: () => BackendState['kind'],
  ) {}

  public get needed(): boolean {
    return this.opening !== undefined || this.state() !== 'connected'
  }

  public warmSidebar(ready: boolean): void {
    if (!this.opening && !['idle', 'failed', 'runtime-missing', 'port-conflict'].includes(this.state()))
      return
    // Keep the result until the sidebar's ready request, even on failure.
    // A declined runtime prompt must not be repeated when its assets finish loading.
    const opening = this.start()
    opening.sidebar = ready ? 'visible' : 'loading'
    if (opening.settled) this.releaseIfIdle(opening)
  }

  public closeSidebar(): void {
    const opening = this.opening
    if (opening?.sidebar === undefined) return
    opening.sidebar = undefined
    this.releaseIfIdle(opening)
  }

  public cancel(): void {
    this.opening?.abort.abort()
    this.opening = undefined
  }

  public wait(signal: AbortSignal, sidebar = false): Promise<unknown> {
    signal.throwIfAborted()
    const opening = this.start()
    if (sidebar) opening.sidebar = undefined
    if (opening.settled) {
      this.releaseIfIdle(opening)
      return opening.result
    }
    // A trust prompt can stay pending indefinitely. Unlike attaching .then()
    // per tab, a removable waiter lets closed surfaces go immediately.
    return new Promise((resolve, reject) => {
      const waiting = AbortSignal.any([signal, opening.abort.signal])
      const complete = (): void => {
        waiting.removeEventListener('abort', cancel)
        resolve(opening.result)
      }
      const cancel = (): void => {
        opening.waiters.delete(complete)
        this.releaseIfIdle(opening)
        reject(
          new AppError({
            code: 'REQUEST_CANCELLED',
            message: 'The chat connection request was cancelled.',
            retryable: true,
          }),
        )
      }
      if (waiting.aborted) return cancel()
      opening.waiters.add(complete)
      waiting.addEventListener('abort', cancel, { once: true })
    })
  }

  private start(): Startup {
    const previous = this.opening
    if (previous && !previous.abort.signal.aborted) return previous
    const abort = new AbortController()
    const connect = (): Promise<unknown> => {
      abort.signal.throwIfAborted()
      return this.connect(abort.signal)
    }
    // A re-resolved view must not join the coordinator's still-draining cancelled operation.
    const result = previous ? previous.result.then(connect, connect) : connect()
    const opening: Startup = { abort, result, waiters: new Set(), sidebar: undefined, settled: false }
    this.opening = opening
    const finish = (): void => {
      opening.settled = true
      for (const complete of opening.waiters) complete()
      opening.waiters.clear()
      this.releaseIfIdle(opening)
    }
    void result.then(finish, finish)
    return opening
  }

  private releaseIfIdle(opening: Startup): void {
    if (this.opening !== opening || opening.waiters.size > 0 || opening.sidebar === 'loading') return
    if (opening.settled) this.opening = undefined
    else if (opening.sidebar !== 'visible') opening.abort.abort()
  }
}
