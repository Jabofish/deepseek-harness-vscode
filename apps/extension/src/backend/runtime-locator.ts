import type { RuntimeLocator, RuntimeLookupResult } from '@dsh-vscode/application'
import type { DshRuntime, OperatingSystem } from '@dsh-vscode/domain'
import { AppError } from '@dsh-vscode/domain'
import { isDshPackageVersion, isKnownDshVersion } from '@dsh-vscode/dsh-adapter/contracts'
import path from 'node:path'
import { isIntegrityError, type Evidence } from './runtime-integrity.js'

import { isAbsoluteFilePath, isLocalRuntimePath } from './runtime-paths.js'

export interface RuntimeLocatorDependencies {
  readonly os: OperatingSystem
  readonly configuredPath: () => string | undefined
  readonly pathEntries: () => readonly string[]
  readonly npmGlobalPrefix: (signal?: AbortSignal) => Promise<string | undefined>
  readonly fileExists: (path: string) => Promise<boolean>
  readonly canonicalTarget?: (executable: string) => Promise<string | undefined>
  readonly authorizeProbe?: (
    path: string,
    signal: AbortSignal | undefined,
    interactive: boolean,
    expected?: Evidence,
  ) => Promise<((runtime: DshRuntime) => void) | undefined>
  readonly executeVersion: (executable: string, signal?: AbortSignal) => Promise<string>
  /**
   * Last executable path that produced a supported runtime, persisted by the
   * host across sessions. It only skips the candidate scan; a fresh version
   * probe still runs against it, so an upgraded global install keeps
   * reporting its new version.
   */
  readonly lastKnownRuntimePath?: () => RuntimePathHint | undefined
  readonly rememberRuntimePath?: (hint: RuntimePathHint) => void
  /**
   * Native confirmation for a configured executable path the host has not been
   * told to run before. Returning `false` drops the configured candidate so the
   * ordinary scan never executes an unconfirmed path. Absent for tests and for
   * embedders that do not expose a UI.
   */
  readonly confirmRuntimePath?: (path: string, interactive: boolean, signal?: AbortSignal) => Promise<boolean>
  /**
   * Reports a candidate that exists but cannot report a version, so a broken
   * install stays diagnosable once its failure is classified instead of thrown.
   */
  readonly logProbeFailure?: (failure: RuntimeProbeFailure) => void
}

export interface RuntimePathHint {
  readonly path: string
  readonly source: Exclude<DshRuntime['source'], 'configured' | 'bundled'>
}

export interface RuntimeProbeFailure {
  /** Candidate basename; the full path stays in the Extension Host. */
  readonly name: string
  /** Bounded first line of the process failure. */
  readonly message: string
}

/**
 * Read the hint persisted in `globalState`. Anything that is not an absolute
 * path from a known discovery source is dropped rather than handed to the
 * candidate scan.
 */
export function readStoredRuntimePath(value: unknown): RuntimePathHint | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const storedPath = record.path
  const source = record.source
  if (typeof storedPath !== 'string' || storedPath.trim() === '' || !isAbsoluteFilePath(storedPath))
    return undefined
  if (source !== 'path' && source !== 'npm-global') return undefined
  return { path: storedPath, source }
}

export class DshRuntimeLocator implements RuntimeLocator {
  private cached: RuntimeLookupResult | undefined

  public constructor(private readonly dependencies: RuntimeLocatorDependencies) {}

  /**
   * Forget the memoized lookup result. The host must call this after anything
   * that can move or replace the executable: a runtime setting change, a
   * global reinstall, or a version switch. Failed and unsupported lookups are
   * never memoized, so a missing runtime keeps rescanning until it exists.
   */
  public invalidate(): void {
    this.cached = undefined
  }

  public async locate(signal?: AbortSignal, interactive = true): Promise<RuntimeLookupResult> {
    if (this.cached !== undefined) return this.cached
    if (signal?.aborted === true) throw runtimeDetectionCancelled(signal)
    const locations: string[] = []
    const candidates = this.candidates(undefined)
    let available = this.dependencies.fileExists
    const configured = candidates.find((candidate) => candidate.source === 'configured')
    // An explicit executable is an operator decision.  If it exists but is
    // an incompatible version, surface that fact instead of silently falling
    // back to a different PATH binary.
    if (configured !== undefined && (await this.dependencies.fileExists(configured.path))) {
      const approved =
        this.dependencies.confirmRuntimePath === undefined
          ? true
          : await this.dependencies.confirmRuntimePath(configured.path, interactive, signal)
      if (approved) {
        this.rememberLocation(locations, configured.path)
        const result = {
          runtime: await this.inspect(configured, signal, interactive),
          searchedLocations: [...locations],
        }
        if (result.runtime.supported) this.memoize(result, configured.path, 'configured')
        return result
      }
      // A declined launcher may also appear under another shim or symlink.
      // Keep unrelated PATH fallbacks available without probing that target.
      const canonical = this.dependencies.canonicalTarget
      if (canonical) {
        const rejected = await canonical(configured.path)
        if (rejected) {
          const key = runtimePathKey(rejected, this.dependencies.os)
          available = async (file) => {
            if (!(await this.dependencies.fileExists(file))) return false
            const target = await canonical(file)
            return !!target && runtimePathKey(target, this.dependencies.os) !== key
          }
        }
      }
    }

    // The persisted hint turns the repeated cold-start scan into one
    // fileExists plus one version probe. An unsupported or vanished hint
    // falls through to the ordinary scan below.
    const hint = this.dependencies.lastKnownRuntimePath?.()
    if (
      hint !== undefined &&
      isLocalRuntimePath(hint.path, this.dependencies.os) &&
      (configured === undefined ||
        runtimePathKey(hint.path, this.dependencies.os) !==
          runtimePathKey(configured.path, this.dependencies.os))
    ) {
      const hintPath = pathApi(this.dependencies.os).normalize(hint.path)
      if (await available(hintPath)) {
        this.rememberLocation(locations, hintPath)
        let hinted: DshRuntime | undefined
        try {
          hinted = await this.inspect({ path: hintPath, source: hint.source }, signal, interactive)
        } catch (error) {
          if (signal?.aborted) throw error
          if (isRuntimeProbeTimeout(error) || isIntegrityError(error)) throw error
          // The hint only caches an earlier success. One that can no longer run
          // must fall through to the ordinary scan, exactly like a vanished
          // one; `inspect` already reported the reason to diagnostics.
          hinted = undefined
        }
        if (hinted?.supported === true) {
          const result = { runtime: hinted, searchedLocations: [...locations] }
          this.memoize(result, hintPath, hint.source)
          return result
        }
      }
    }

    const initial = await this.findSupported(
      candidates.filter((candidate) => candidate !== configured),
      available,
      locations,
      signal,
      interactive,
    )
    if (initial.runtime?.supported === true) {
      const result = { runtime: initial.runtime, searchedLocations: [...locations] }
      this.memoize(result, initial.runtime.executable, initial.runtime.source)
      return result
    }

    // Explicit configuration and PATH take precedence over npm discovery.
    // This also avoids spawning npm on the common configured-runtime path.
    let prefix: string | undefined
    try {
      prefix = await this.dependencies.npmGlobalPrefix(signal)
    } catch (error) {
      if (signal?.aborted) throw runtimeDetectionCancelled(signal)
      throw error
    }
    if (signal?.aborted) throw runtimeDetectionCancelled(signal)
    const npmCandidates = this.candidates(prefix).filter(
      (candidate) =>
        !candidates.some(
          (known) =>
            runtimePathKey(known.path, this.dependencies.os) ===
            runtimePathKey(candidate.path, this.dependencies.os),
        ),
    )
    const npmRuntime = await this.findSupported(npmCandidates, available, locations, signal, interactive)
    const runtime =
      npmRuntime.runtime?.supported === true ? npmRuntime.runtime : (initial.runtime ?? npmRuntime.runtime)
    if (runtime === undefined) {
      const timeout = initial.timeout ?? npmRuntime.timeout
      if (timeout !== undefined) throw timeout
    }
    const result: RuntimeLookupResult = {
      ...(runtime === undefined ? {} : { runtime }),
      searchedLocations: [...locations],
    }
    if (runtime?.supported === true) this.memoize(result, runtime.executable, runtime.source)
    return result
  }

  private memoize(result: RuntimeLookupResult, executablePath: string, source: DshRuntime['source']): void {
    // A one-use authorization belongs to this lookup, never to later cache hits.
    this.cached = result.runtime ? { ...result, runtime: { ...result.runtime } } : result
    if (source === 'configured' || source === 'bundled') return
    // A configured path is re-read from settings on every cold locate, so
    // persisting it would keep a removed setting alive; only discovered
    // executables benefit from the cross-session hint.
    void this.dependencies.rememberRuntimePath?.({ path: executablePath, source })
  }

  public async inspectExecutable(executable: string, signal?: AbortSignal): Promise<DshRuntime> {
    if (!isLocalRuntimePath(executable, this.dependencies.os))
      throw new AppError({
        code: 'INVALID_CONFIGURATION',
        message: 'Select an absolute local path to the DSH executable.',
        retryable: false,
      })
    if (!(await this.dependencies.fileExists(executable)))
      throw new AppError({
        code: 'DSH_NOT_FOUND',
        message: 'The selected DSH executable was not found.',
        retryable: false,
      })
    return this.inspect(
      { path: pathApi(this.dependencies.os).normalize(executable), source: 'configured' },
      signal,
    )
  }

  /** Verify the launcher npm installed, even if discovery prefers another executable. */
  public async verifyNpmGlobalRuntime(
    version: string,
    signal?: AbortSignal,
    expected?: Evidence,
  ): Promise<boolean> {
    if (signal?.aborted === true) throw runtimeDetectionCancelled(signal)
    const prefix = await this.dependencies.npmGlobalPrefix(signal)
    if (signal?.aborted) throw runtimeDetectionCancelled(signal)
    const os = this.dependencies.os
    if (prefix === undefined || /[\r\n]/u.test(prefix) || !isLocalRuntimePath(prefix, os)) return false
    const launcher =
      os === 'windows' ? path.win32.join(prefix, 'dsh.cmd') : path.posix.join(prefix, 'bin', 'dsh')
    if (!(await this.dependencies.fileExists(launcher))) return false
    try {
      await this.dependencies.authorizeProbe?.(launcher, signal, false, expected)
      signal?.throwIfAborted()
      const output = await this.dependencies.executeVersion(launcher, signal)
      if (signal?.aborted) throw runtimeDetectionCancelled(signal)
      return reportedDshVersion(output) === version
    } catch (error) {
      if (signal?.aborted) throw runtimeDetectionCancelled(signal)
      this.dependencies.logProbeFailure?.({
        name: pathApi(os).basename(launcher),
        message: probeFailureDetail(error),
      })
      return false
    }
  }

  private async findSupported(
    candidates: readonly Candidate[],
    available: RuntimeLocatorDependencies['fileExists'],
    locations: string[],
    signal?: AbortSignal,
    interactive = true,
  ): Promise<RuntimeSearchResult> {
    let incompatible: DshRuntime | undefined
    let timeout: AppError | undefined
    for (const candidate of candidates) {
      if (signal?.aborted === true) throw runtimeDetectionCancelled(signal)
      if (!(await available(candidate.path))) continue
      // Report only runtime candidates that actually exist. Listing every
      // derived candidate from PATH makes the diagnostic look like a
      // successful search while hiding the one path that matters.
      this.rememberLocation(locations, candidate.path)
      try {
        const runtime = await this.inspect(candidate, signal, interactive)
        if (runtime.supported) return { runtime, timeout }
        incompatible ??= runtime
      } catch (error) {
        if (signal?.aborted) throw error
        if (isIntegrityError(error)) throw error
        if (isRuntimeProbeTimeout(error)) timeout = error
      }
    }
    return { runtime: incompatible, timeout }
  }

  private rememberLocation(locations: string[], candidatePath: string): void {
    const normalized = pathApi(this.dependencies.os).normalize(candidatePath)
    const key = this.dependencies.os === 'windows' ? normalized.toLowerCase() : normalized
    if (
      locations.some((location) => {
        const existing = pathApi(this.dependencies.os).normalize(location)
        const existingKey = this.dependencies.os === 'windows' ? existing.toLowerCase() : existing
        return existingKey === key
      })
    )
      return
    locations.push(normalized)
  }

  private async inspect(candidate: Candidate, signal?: AbortSignal, interactive = true): Promise<DshRuntime> {
    if (signal?.aborted === true)
      throw signal.reason instanceof AppError
        ? signal.reason
        : new AppError({
            code: 'REQUEST_CANCELLED',
            message: 'Runtime detection was cancelled.',
            retryable: true,
          })
    // Native user decisions are not part of the process probe timeout.
    const grant = await this.dependencies.authorizeProbe?.(candidate.path, signal, interactive)
    signal?.throwIfAborted()
    const timeoutAbort = new AbortController()
    const probeSignal =
      signal === undefined ? timeoutAbort.signal : AbortSignal.any([signal, timeoutAbort.signal])
    try {
      const output = await withTimeout(
        this.dependencies.executeVersion(candidate.path, probeSignal),
        3_000,
        signal,
        () => timeoutAbort.abort(new Error('runtime version detection cancelled')),
      )
      const version = reportedDshVersion(output)
      const runtime: DshRuntime = {
        executable: candidate.path,
        version: version ?? firstVersionLine(output).slice(0, 128),
        supported: version !== undefined,
        compatibility: version !== undefined && isKnownDshVersion(version) ? 'known' : 'unknown',
        source: candidate.source,
      }
      grant?.(runtime)
      return runtime
    } catch (error) {
      // A candidate the host cannot even ask for its version — a broken npm
      // shim, a removed package, a permission error — is a fact about that
      // executable, not an unexpected host failure. Classify it so the locate
      // phase always ends in a state the caller can publish, and keep the
      // process' own reason in diagnostics where free text belongs.
      if (error instanceof AppError) throw error
      this.dependencies.logProbeFailure?.({
        name: pathApi(this.dependencies.os).basename(candidate.path),
        message: probeFailureDetail(error),
      })
      throw unusableRuntime(error)
    } finally {
      timeoutAbort.abort()
    }
  }

  private candidates(npmPrefix: string | undefined): readonly Candidate[] {
    const result: Candidate[] = []
    const seen = new Set<string>()
    const pathModule = pathApi(this.dependencies.os)
    const add = (value: string | undefined, source: DshRuntime['source']): void => {
      if (value === undefined || !isLocalRuntimePath(value, this.dependencies.os)) return
      const normalized = pathModule.normalize(value)
      const key = runtimePathKey(normalized, this.dependencies.os)
      if (seen.has(key)) return
      seen.add(key)
      result.push({ path: normalized, source })
    }

    const configured = this.dependencies.configuredPath()
    add(configured, 'configured')
    const executableNames =
      this.dependencies.os === 'windows' ? ['dsh.cmd', 'dsh.bat', 'dsh.exe', 'dsh'] : ['dsh']
    for (const entry of this.dependencies.pathEntries())
      for (const executableName of executableNames) add(pathModule.join(entry, executableName), 'path')
    // npm's global prefix is a directory, not an executable. Keep the lookup
    // platform-specific and never invoke a shell to ask npm for a command.
    if (npmPrefix !== undefined) {
      for (const executableName of executableNames) {
        add(
          this.dependencies.os === 'windows'
            ? pathModule.join(npmPrefix, executableName)
            : pathModule.join(npmPrefix, 'bin', executableName),
          'npm-global',
        )
        add(pathModule.join(npmPrefix, 'node_modules', '.bin', executableName), 'npm-global')
      }
    }
    return result
  }
}

interface Candidate {
  readonly path: string
  readonly source: DshRuntime['source']
}

function pathApi(os: OperatingSystem): typeof path.posix {
  return os === 'windows' ? path.win32 : path.posix
}

export function runtimePathKey(value: string, os: OperatingSystem): string {
  const normalized = pathApi(os).normalize(value)
  return os === 'windows' ? normalized.toLowerCase() : normalized
}

function firstVersionLine(output: string): string {
  return output.trim().split(/\r?\n/u, 1)[0]?.trim() ?? ''
}

/** Read the complete CLI identity, including build metadata used by custom runtimes. */
export function reportedDshVersion(output: string): string | undefined {
  const identity = firstVersionLine(output).replace(/^dsh\s+/u, '')
  return identity.length <= 128 && isDshPackageVersion(identity) ? identity : undefined
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
  cancelUnderlying?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      cancelUnderlying?.()
      finish(undefined, runtimeVersionTimeout())
    }, timeoutMs)
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (value: T | undefined, error?: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      if (error === undefined) resolve(value as T)
      else reject(error instanceof Error ? error : new Error('Runtime version detection failed.'))
    }
    const onAbort = (): void => {
      cancelUnderlying?.()
      finish(
        undefined,
        signal?.reason instanceof AppError
          ? signal.reason
          : new AppError({
              code: 'REQUEST_CANCELLED',
              message: 'Runtime detection was cancelled.',
              retryable: true,
            }),
      )
    }
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(value),
      (error: unknown) => finish(undefined, error),
    )
  })
}

interface RuntimeSearchResult {
  readonly runtime: DshRuntime | undefined
  readonly timeout: AppError | undefined
}

function runtimeVersionTimeout(): AppError {
  return new AppError({
    code: 'BACKEND_UNREACHABLE',
    message: 'Timed out while checking the DSH runtime version.',
    retryable: true,
    context: { operation: 'runtime.version', timedOut: true },
  })
}

/** The executable exists but its version probe could not run to completion. */
function unusableRuntime(cause: unknown): AppError {
  return new AppError({
    code: 'BACKEND_UNREACHABLE',
    message: 'The selected DSH executable could not be run.',
    retryable: true,
    cause,
    context: { operation: 'runtime.version', reason: 'unusable' },
  })
}

/** One bounded line of a process failure; the diagnostics sink redacts it. */
function probeFailureDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const firstLine = raw.split(/\r?\n/u, 1)[0]?.trim() ?? ''
  return firstLine.slice(0, 512)
}

function runtimeDetectionCancelled(signal: AbortSignal): AppError {
  return signal.reason instanceof AppError
    ? signal.reason
    : new AppError({
        code: 'REQUEST_CANCELLED',
        message: 'Runtime detection was cancelled.',
        retryable: true,
        cause: signal.reason,
      })
}

function isRuntimeProbeTimeout(error: unknown): error is AppError {
  return (
    error instanceof AppError &&
    error.code === 'BACKEND_UNREACHABLE' &&
    error.context?.operation === 'runtime.version' &&
    error.context?.timedOut === true
  )
}
