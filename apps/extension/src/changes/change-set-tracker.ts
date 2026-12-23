import path from 'node:path'
import { createHash } from 'node:crypto'

import {
  AppError,
  CHANGE_LIMITS,
  changeDiffsBytes,
  changeDiffsDelta,
  changeDiffsStatus,
  changeEvidenceRank,
  isCanonicalWorkspaceRelativePath,
  isChangeDiff,
  type BackendEvent,
  type ChangeDetail,
  type ChangeDiff,
  type ChangeListQuery,
  type ChangeObservation,
  type ChangeReviewState,
  type ChangeSetFile,
  type ConnectedBackend,
  type DshBackend,
  type FeatureEventIdentity,
  type SessionHistoryPage,
  type ToolCallView,
  type ToolLocationView,
} from '@dsh-vscode/domain'

const MAX_HISTORY_CURSORS = 32
const MAX_HISTORY_PAGES = 100
const HISTORY_PAGE_MESSAGES = 50
// Keep the original scan's maximum requested history volume even when pages grow.
const MAX_HISTORY_MESSAGES = MAX_HISTORY_PAGES * HISTORY_PAGE_MESSAGES
const MAX_HISTORY_PAGE_MESSAGES = 500
const TARGET_HISTORY_PAGE_WEIGHT = 512 * 1024
const MAX_HISTORY_EVENT_WEIGHT = 16 * 1024
const MAX_HISTORY_WEIGHT_NODES = 65_536

const HASH_PATTERN = /^[a-f0-9]{64}$/u

/**
 * Host-only observation of a change path; no bytes cross this callback boundary.
 * `absent` is a positive statement that no file exists there, which is the only
 * evidence a deletion can produce: no hash can match a path that is gone.
 */
export type ChangePathObservation =
  { readonly kind: 'hash'; readonly hash: string } | { readonly kind: 'absent' }

export interface ChangeSetTrackerOptions {
  readonly now?: () => number
  readonly observeChangePath?: (
    workspaceFolderId: string,
    relativePath: string,
  ) => Promise<ChangePathObservation | undefined>
  /**
   * Fit a path the host stated to the workspace it belongs to. A real host
   * states `meta.diffs[].path`, argument-derived paths, and rename sources as
   * absolute host paths, while every consumer of a change row keys it by a
   * canonical workspace-relative path. Fitting has to happen in the Host, where
   * the workspace folders still exist; the answer is validated before use, so a
   * hook cannot widen the boundary it exists to enforce.
   */
  readonly toWorkspaceRelativePath?: (workspaceFolderId: string, path: string) => string | undefined
  /** Resolve the authoritative workspace for a session before accepting events. */
  readonly resolveSessionWorkspaceFolderId?: (
    backend: DshBackend,
    sessionId: string,
  ) => Promise<string | undefined>
  readonly onInvalidate?: (sessionId: string) => void
  readonly onChange?: (change: ChangeSetFile) => void
}

/**
 * Host-owned change projection. It consumes only structured tool presentation
 * and explicit mutation metadata; ordinary assistant text and generic tool
 * output never create a change row.
 */
export class ChangeSetTracker {
  private readonly localTurns = new Map<string, number>()
  private readonly turnCuts = new Map<string, number>()
  private readonly upstream = new Map<
    string,
    { backend: DshBackend; sessionId: string; sequence: number; index: number }
  >()
  private readonly entries = new Map<string, ChangeSetFile>()
  private readonly historyCursors = new Map<string, { readonly head: number; readonly complete: boolean }>()
  private historyCursorGeneration = 0
  private readonly seenEvents = new Set<string>()
  private readonly sessionWorkspaceResolutions = new Map<string, Promise<string | undefined>>()
  private readonly now: () => number
  private readonly observeChangePath: ChangeSetTrackerOptions['observeChangePath']
  private readonly toWorkspaceRelativePath: ChangeSetTrackerOptions['toWorkspaceRelativePath']
  private readonly resolveSessionWorkspaceFolderId: ChangeSetTrackerOptions['resolveSessionWorkspaceFolderId']
  private readonly onInvalidate: ChangeSetTrackerOptions['onInvalidate']
  private readonly onChange: ChangeSetTrackerOptions['onChange']
  private unsubscribe: (() => void) | undefined
  private backend: ConnectedBackend | undefined
  private workspaceFolderId: (() => string | undefined) | undefined
  private localSequence = 0
  private attachmentGeneration = 0

  public constructor(options: ChangeSetTrackerOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.observeChangePath = options.observeChangePath
    this.toWorkspaceRelativePath = options.toWorkspaceRelativePath
    this.resolveSessionWorkspaceFolderId = options.resolveSessionWorkspaceFolderId
    this.onChange = options.onChange
    this.onInvalidate = options.onInvalidate
  }

  public attach(backend: DshBackend, workspaceFolderId: () => string | undefined): void {
    this.detach()
    this.localTurns.clear()
    this.turnCuts.clear()
    this.upstream.clear()
    this.entries.clear()
    this.seenEvents.clear()
    this.sessionWorkspaceResolutions.clear()
    this.localSequence = 0
    this.backend = backend.connection
    this.workspaceFolderId = workspaceFolderId
    const attachmentGeneration = ++this.attachmentGeneration
    const connection = backend.connection
    this.unsubscribe = backend.events.subscribe((event) => {
      void this.observeBackendEvent(event, attachmentGeneration, connection, backend).catch(() => undefined)
    })
  }

  public detach(): void {
    this.attachmentGeneration += 1
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.backend = undefined
    this.workspaceFolderId = undefined
    this.localTurns.clear()
    this.turnCuts.clear()
    this.upstream.clear()
    this.entries.clear()
    this.seenEvents.clear()
    this.sessionWorkspaceResolutions.clear()
    this.invalidateHistoryCursors()
    this.localSequence = 0
  }

  public dispose(): void {
    this.detach()
    this.localTurns.clear()
    this.turnCuts.clear()
    this.upstream.clear()
    this.entries.clear()
    this.seenEvents.clear()
  }

  public observe(observation: ChangeObservation): void {
    void this.observeNow(observation)
  }

  /** Exposed for deterministic contract tests and controlled Host callers. */
  public async observeNow(observation: ChangeObservation): Promise<void> {
    await this.observeNowIfActive(observation, () => true)
  }

  private async observeNowIfActive(observation: ChangeObservation, isActive: () => boolean): Promise<void> {
    if (!isActive()) return
    if (observation.tool.id.trim() === '') return
    const eventKey = observationEventKey(observation)
    if (this.seenEvents.has(eventKey)) return
    this.seenEvents.add(eventKey)
    while (this.seenEvents.size > CHANGE_LIMITS.maxFiles * 8)
      this.seenEvents.delete(this.seenEvents.values().next().value as string)

    const fitPath = this.pathFitter(observation.workspaceFolderId)
    const candidates = changeCandidates(observation.tool, fitPath)
    if (candidates.length === 0) return
    for (const candidate of candidates) {
      if (!isActive()) return
      const changeId = stableChangeId(observation, candidate.relativePath)
      const incoming = this.toChange(observation, candidate, changeId, fitPath)
      const current = this.entries.get(changeId)
      const next = current === undefined ? incoming : mergeChange(current, incoming)
      if (!isActive()) return
      if (observation.tool.turn !== undefined) this.localTurns.set(changeId, observation.tool.turn)
      this.entries.set(changeId, next)
      this.onChange?.(next)
      if (
        incoming.evidence === 'structuredToolSuccess' &&
        this.observeChangePath !== undefined &&
        (incoming.proposalNewHash !== undefined || isDeletionProposal(incoming))
      )
        await this.observeAppliedHash(changeId, incoming, isActive)
    }
    if (!isActive()) return
    this.trim()
  }

  /** Recover authoritative turn summaries from durable announcements. */
  public async refreshAuthoritative(
    backend: DshBackend,
    sessionId: string,
    workspaceFolderId: string,
    signal?: AbortSignal,
    ownedSession?: { readonly cwd?: string },
  ): Promise<boolean> {
    if (backend.workspaceChanges === undefined) return false
    try {
      const generation = this.attachmentGeneration
      const cursorGeneration = this.historyCursorGeneration
      const scan = { invalidations: 0 }
      // Only the Changes list reuses a successful scan. Callers such as
      // checkpoint creation retain their independent full recovery.
      const reuseHistory = ownedSession !== undefined && backend.connection === this.backend
      const cacheKey = JSON.stringify([workspaceFolderId, sessionId])
      const cached = reuseHistory ? this.historyCursors.get(cacheKey) : undefined
      let knownThrough = cached?.complete === true ? cached.head : undefined
      const session = ownedSession ?? (await backend.sessions.get(sessionId, signal))
      let before: number | undefined
      let head: number | undefined
      let summariesRead = true
      let complete = false
      let exhaustedBudget = false
      let requests = 0
      let remainingMessages = MAX_HISTORY_MESSAGES
      let nextPageSize = HISTORY_PAGE_MESSAGES
      let useLargerPages = true
      while (requests < MAX_HISTORY_PAGES && remainingMessages > 0) {
        throwIfAborted(signal)
        if (generation !== this.attachmentGeneration) return false
        const pageSize = Math.min(nextPageSize, remainingMessages)
        requests += 1
        remainingMessages -= pageSize
        let page: SessionHistoryPage
        try {
          page = await backend.sessions.history(sessionId, before, signal, {
            pagePurpose: 'changes',
            ...(pageSize === HISTORY_PAGE_MESSAGES ? {} : { pageSize }),
          })
        } catch (error) {
          throwIfAborted(signal)
          // An older host may reject a larger window. Retry that same cursor once
          // at the standard size, within both original scan budgets.
          if (
            pageSize > HISTORY_PAGE_MESSAGES &&
            error instanceof AppError &&
            ['INVALID_CONFIGURATION', 'PROTOCOL_ERROR', 'CONTEXT_LIMIT'].includes(error.code)
          ) {
            // This failed probe is the sole extra request. Keep the effective
            // window budget intact and use standard pages for the rest.
            requests -= 1
            remainingMessages += pageSize
            useLargerPages = false
            nextPageSize = HISTORY_PAGE_MESSAGES
            continue
          }
          throw error
        }
        throwIfAborted(signal)
        if (generation !== this.attachmentGeneration) return false
        const hasAnnouncements = page.events.some(
          ({ event, sequence }) =>
            (knownThrough === undefined || sequence > knownThrough) &&
            event.type === 'unknown' &&
            event.name === 'workspace/changes',
        )
        if (
          pageSize > HISTORY_PAGE_MESSAGES &&
          (hasAnnouncements || (page.hasMore && historyMessageCount(page) < pageSize))
        ) {
          // Message-aligned cuts can refer to source sequences absent from this
          // DTO, and older hosts may cap the window. Re-read once at the
          // standard size, then keep the original window for this scan.
          requests -= 1
          remainingMessages += pageSize
          useLargerPages = false
          nextPageSize = HISTORY_PAGE_MESSAGES
          continue
        }
        if (hasAnnouncements) useLargerPages = false
        if (before === undefined) {
          head = page.coveredSequenceRanges?.at(-1)?.to ?? page.events.at(-1)?.sequence
          if (cached !== undefined && (head === undefined || head < cached.head)) {
            this.historyCursors.delete(cacheKey)
            knownThrough = undefined
          } else if (
            cached?.complete === false &&
            head === cached.head &&
            cursorGeneration === this.historyCursorGeneration
          ) {
            // The same durable cut produces the same bounded window.
            return true
          }
        }
        for (const entry of page.events) {
          if (
            (knownThrough === undefined || entry.sequence > knownThrough) &&
            entry.event.type === 'unknown' &&
            entry.event.name === 'workspace/changes'
          ) {
            const read = await this.readSummary(
              backend,
              sessionId,
              workspaceFolderId,
              session.cwd,
              entry.sequence,
              generation,
              scan,
              signal,
            )
            summariesRead &&= read
          }
        }
        const next = page.beforeSequence ?? page.events[0]?.sequence
        if (!page.hasMore || (knownThrough !== undefined && next !== undefined && next <= knownThrough)) {
          complete = true
          break
        }
        if (next === undefined || (before !== undefined && next >= before)) break
        before = next
        exhaustedBudget = requests === MAX_HISTORY_PAGES || remainingMessages === 0
        if (useLargerPages && requests >= 2) nextPageSize = nextHistoryPageSize(page, pageSize)
      }
      const latest = this.historyCursors.get(cacheKey)
      // Eviction can discard part of this scan's projection. Reuse its durable
      // head only while unchanged, then recover from scratch after an append.
      const cacheComplete = complete && scan.invalidations === 0
      if (
        reuseHistory &&
        (complete || exhaustedBudget) &&
        summariesRead &&
        head !== undefined &&
        (latest === undefined || head > latest.head || (head === latest.head && cacheComplete)) &&
        generation === this.attachmentGeneration &&
        cursorGeneration + scan.invalidations === this.historyCursorGeneration
      ) {
        this.historyCursors.delete(cacheKey)
        this.historyCursors.set(cacheKey, { head, complete: cacheComplete })
        while (this.historyCursors.size > MAX_HISTORY_CURSORS)
          this.historyCursors.delete(this.historyCursors.keys().next().value!)
      }
      return true
    } catch (error) {
      if (
        signal?.aborted === true ||
        (error instanceof AppError &&
          ['REQUEST_CANCELLED', 'PERMISSION_DENIED', 'RESOURCE_NOT_OWNED'].includes(error.code))
      )
        throw error
      // Refresh is advisory; keep the last observed rows and let the caller
      // report that this list could not be brought up to date.
      return false
    }
  }

  private async readSummary(
    backend: DshBackend,
    sessionId: string,
    workspaceFolderId: string,
    cwd: string | undefined,
    sequence: number,
    generation: number,
    scan?: { invalidations: number },
    signal?: AbortSignal,
  ): Promise<boolean> {
    const summary = await backend.workspaceChanges?.summary(sessionId, sequence, signal)
    throwIfAborted(signal)
    if (summary === undefined || generation !== this.attachmentGeneration) return false
    const identity = backend.connection
    if (identity.backendInstanceId === undefined || identity.connectionGeneration === undefined) return false
    const turnKey = `${sessionId}:${summary.turn}`
    if ((this.turnCuts.get(turnKey) ?? -1) >= sequence) return true
    this.turnCuts.set(turnKey, sequence)
    for (const [id, source] of this.upstream) {
      if (id.startsWith(`upstream:${sessionId}:${summary.turn}:`) && source.sequence < sequence) {
        this.upstream.delete(id)
        this.entries.delete(id)
      }
    }
    const fit = this.pathFitter(workspaceFolderId)
    for (const [index, file] of summary.files.entries()) {
      const relativePath = fit(
        cwd === undefined || path.isAbsolute(file.path) ? file.path : path.resolve(cwd, file.path),
      )
      if (relativePath === undefined) continue
      const changeId = `upstream:${sessionId}:${summary.turn}:${index}`
      const previous = this.entries.get(changeId)
      const existing = this.upstream.get(changeId)
      if (existing !== undefined && existing.sequence > sequence) continue
      const now = this.now()
      const change: ChangeSetFile = {
        changeId,
        sessionId,
        workspaceFolderId,
        relativePath,
        status: 'unknown',
        additions: file.additions,
        deletions: file.deletions,
        diffAvailable: file.diffAvailable,
        locations: [],
        evidence: 'filesystemObserved',
        applicationState: 'appliedObserved',
        reviewState: previous?.reviewState ?? 'unreviewed',
        sourceIds: [`workspace/changes:${sequence}`],
        sourceInteractionIds: [],
        sourceToolCallIds: [],
        firstSeenAt: previous?.firstSeenAt ?? now,
        lastSeenAt: now,
        identity: {
          stream: 'mux',
          sessionId,
          serverSeq: sequence,
          backendInstanceId: identity.backendInstanceId,
          connectionGeneration: identity.connectionGeneration,
        },
      }
      this.upstream.set(changeId, { backend, sessionId, sequence, index })
      this.entries.set(changeId, change)
      this.onChange?.(change)
    }
    this.trim(scan)
    for (const id of this.upstream.keys()) if (!this.entries.has(id)) this.upstream.delete(id)
    while (this.turnCuts.size > CHANGE_LIMITS.maxFiles * 2) {
      this.turnCuts.delete(this.turnCuts.keys().next().value as string)
      this.invalidateHistoryCursors(scan)
    }
    // A new cut may only remove rows or suppress local evidence. Invalidate
    // after committing the whole snapshot even when no file survived filtering.
    this.onInvalidate?.(sessionId)
    return true
  }

  public list(query: ChangeListQuery = {}, signal?: AbortSignal): Promise<readonly ChangeSetFile[]> {
    return Promise.resolve().then(() => {
      throwIfAborted(signal)
      const offset = parseCursor(query.cursor)
      const limit = Math.min(Math.max(query.limit ?? CHANGE_LIMITS.maxFiles, 1), CHANGE_LIMITS.maxFiles)
      const authoritativePaths = new Set(
        [...this.entries.values()]
          .filter((change) => this.upstream.has(change.changeId))
          .map((change) => `${change.sessionId}\u0000${change.relativePath}`),
      )
      const filtered = [...this.entries.values()]
        .filter(
          (change) =>
            this.upstream.has(change.changeId) ||
            (!authoritativePaths.has(`${change.sessionId}\u0000${change.relativePath}`) &&
              !this.turnCuts.has(`${change.sessionId}:${this.localTurns.get(change.changeId)}`)),
        )
        .filter(
          (change) =>
            (query.workspaceFolderId === undefined || change.workspaceFolderId === query.workspaceFolderId) &&
            (query.sessionId === undefined || change.sessionId === query.sessionId) &&
            (query.status === undefined || change.status === query.status),
        )
        .sort(
          (left, right) => right.lastSeenAt - left.lastSeenAt || left.changeId.localeCompare(right.changeId),
        )
      return filtered.slice(offset, offset + limit)
    })
  }

  public get(changeId: string, signal?: AbortSignal): Promise<ChangeDetail> {
    return Promise.resolve().then(async () => {
      throwIfAborted(signal)
      const change = this.entries.get(changeId)
      if (change === undefined) throw changeUnavailable()
      const source = this.upstream.get(changeId)
      const diffText =
        source === undefined
          ? change.diffs === undefined
            ? undefined
            : formatDiff(change.diffs)
          : await source.backend.workspaceChanges?.diff(
              source.sessionId,
              source.sequence,
              source.index,
              signal,
            )
      if (source !== undefined && this.upstream.get(changeId) !== source) throw changeUnavailable()
      const diffTruncated = diffText !== undefined && byteLength(diffText) > CHANGE_LIMITS.maxDiffBytes
      return {
        ...change,
        ...(diffText === undefined
          ? {}
          : { redactedDiff: diffTruncated ? truncateUtf8(diffText, CHANGE_LIMITS.maxDiffBytes) : diffText }),
        diffTruncated,
      }
    })
  }

  public markReviewed(
    changeId: string,
    reviewState: ChangeReviewState,
    signal?: AbortSignal,
  ): Promise<ChangeSetFile> {
    return Promise.resolve().then(() => {
      throwIfAborted(signal)
      const current = this.entries.get(changeId)
      if (current === undefined) throw changeUnavailable()
      const next = { ...current, reviewState }
      this.entries.set(changeId, next)
      this.onChange?.(next)
      return next
    })
  }

  public get size(): number {
    return this.entries.size
  }

  private async observeBackendEvent(
    event: BackendEvent,
    attachmentGeneration: number,
    connection: ConnectedBackend,
    backend: DshBackend,
  ): Promise<void> {
    if (
      event.type === 'unknown' &&
      event.name === 'workspace/changes' &&
      event.sessionId !== undefined &&
      event.sequence !== undefined &&
      backend.workspaceChanges !== undefined
    ) {
      const session = await backend.sessions.get(event.sessionId)
      const folder =
        this.resolveSessionWorkspaceFolderId === undefined
          ? this.workspaceFolderId?.()
          : await this.resolveSessionWorkspace(backend, event.sessionId)
      if (folder !== undefined)
        await this.readSummary(
          backend,
          event.sessionId,
          folder,
          session.cwd,
          event.sequence,
          attachmentGeneration,
        )
      return
    }
    if (event.type !== 'tool.updated') return
    const isActive = (): boolean =>
      this.attachmentGeneration === attachmentGeneration && this.backend === connection
    if (!isActive()) return
    const currentWorkspaceFolderId = this.workspaceFolderId?.()
    if (currentWorkspaceFolderId === undefined) return
    const eventWorkspaceFolderId =
      this.resolveSessionWorkspaceFolderId === undefined
        ? currentWorkspaceFolderId
        : await this.resolveSessionWorkspace(backend, event.sessionId)
    if (
      !isActive() ||
      eventWorkspaceFolderId === undefined ||
      eventWorkspaceFolderId !== currentWorkspaceFolderId
    )
      return
    const identity = this.identity(event, connection)
    await this.observeNowIfActive(
      {
        sessionId: event.sessionId,
        workspaceFolderId: eventWorkspaceFolderId,
        identity,
        tool: event.tool,
        observedAt: this.now(),
      },
      isActive,
    )
  }

  /**
   * The session-to-workspace mapping is stable for one backend attachment,
   * and every tool event needs it before the seen-events dedupe. Cache the
   * resolution per attachment (cleared in attach/detach) so an active turn's
   * tool stream costs one lookup per session instead of a full
   * session.list + session.history round trip per event. Unsettled outcomes
   * (unattributable session, transient failure) are retried on the next event.
   */
  private resolveSessionWorkspace(backend: DshBackend, sessionId: string): Promise<string | undefined> {
    const cached = this.sessionWorkspaceResolutions.get(sessionId)
    if (cached !== undefined) return cached
    const resolution = this.resolveSessionWorkspaceFolderId?.(backend, sessionId).then(
      (value) => {
        if (value === undefined) this.sessionWorkspaceResolutions.delete(sessionId)
        return value
      },
      () => {
        this.sessionWorkspaceResolutions.delete(sessionId)
        return undefined
      },
    )
    if (resolution === undefined) return Promise.resolve(undefined)
    this.sessionWorkspaceResolutions.set(sessionId, resolution)
    return resolution
  }

  /**
   * A path stated by the host is either already workspace-relative (the shape
   * the feature protocol defines) or has to be fitted to the workspace the
   * observation belongs to. Anything else — an unfittable host path, an answer
   * outside the workspace, a traversal segment — is dropped rather than stored.
   */
  private pathFitter(workspaceFolderId: string): (path: string) => string | undefined {
    const toWorkspaceRelativePath = this.toWorkspaceRelativePath
    return (value) => {
      if (isCanonicalWorkspaceRelativePath(value)) return value
      const fitted = toWorkspaceRelativePath?.(workspaceFolderId, value)
      return fitted !== undefined && isCanonicalWorkspaceRelativePath(fitted) ? fitted : undefined
    }
  }

  private identity(
    event: Extract<BackendEvent, { readonly type: 'tool.updated' }>,
    backend: ConnectedBackend,
  ): FeatureEventIdentity {
    if (
      backend === undefined ||
      backend.backendInstanceId === undefined ||
      backend.connectionGeneration === undefined
    )
      throw new AppError({
        code: 'GENERATION_MISMATCH',
        message: 'The DSH connection identity is not ready for change tracking.',
        retryable: true,
      })
    const common = {
      backendInstanceId: backend.backendInstanceId,
      connectionGeneration: backend.connectionGeneration,
      toolCallId: event.tool.id,
    }
    if (event.sequence !== undefined && Number.isSafeInteger(event.sequence) && event.sequence >= 0)
      return { ...common, stream: 'mux', sessionId: event.sessionId, serverSeq: event.sequence }
    return { ...common, stream: 'host', sessionId: event.sessionId, localSeq: ++this.localSequence }
  }

  private toChange(
    observation: ChangeObservation,
    candidate: ChangeCandidate,
    changeId: string,
    fitPath: (path: string) => string | undefined,
  ): ChangeSetFile {
    const tool = observation.tool
    const diffs = candidate.diffs
    const failed = tool.status === 'failed' || tool.status === 'cancelled'
    const successful = tool.status === 'completed' && tool.presentation?.phase === 'result'
    const evidence = failed
      ? 'failed'
      : diffs !== undefined
        ? successful
          ? 'structuredToolSuccess'
          : 'structuredProposal'
        : candidate.locations.length > 0
          ? 'structuredLocationOnly'
          : 'incomplete'
    const delta = diffs === undefined ? undefined : changeDiffsDelta(diffs)
    const metadata = tool.metadata
    const proposalOldHash = hashMetadata(metadata, ['proposalOldHash', 'oldHash'])
    const proposalNewHash = hashMetadata(metadata, ['proposalNewHash', 'newHash'])
    const previousRelativePath = metadataPath(metadata, ['previousRelativePath', 'renameFrom'], fitPath)
    const status = previousRelativePath === undefined ? candidate.status : 'renamed'
    const firstSeenAt = parseTime(tool.startedAt) ?? observation.observedAt
    const lastSeenAt = parseTime(tool.completedAt) ?? observation.observedAt
    const sourceInteractionIds = stringMetadata(metadata, ['interactionId', 'rpcId'])
    return {
      changeId,
      sessionId: observation.sessionId,
      workspaceFolderId: observation.workspaceFolderId,
      relativePath: candidate.relativePath,
      ...(previousRelativePath === undefined ? {} : { previousRelativePath }),
      status,
      ...(delta === undefined ? {} : { additions: delta.additions, deletions: delta.deletions }),
      ...(proposalOldHash === undefined ? {} : { proposalOldHash }),
      ...(proposalNewHash === undefined ? {} : { proposalNewHash }),
      ...(diffs === undefined ? {} : { diffs }),
      locations: candidate.locations,
      evidence,
      applicationState: failed ? 'failed' : diffs === undefined ? 'unknown' : 'proposed',
      reviewState: 'unreviewed',
      sourceIds: [tool.id],
      sourceInteractionIds,
      sourceToolCallIds: [tool.id],
      firstSeenAt,
      lastSeenAt: Math.max(firstSeenAt, lastSeenAt),
      identity: observation.identity,
      diffAvailable: diffs !== undefined,
    }
  }

  private async observeAppliedHash(
    changeId: string,
    incoming: ChangeSetFile,
    isActive: () => boolean,
  ): Promise<void> {
    const observeChangePath = this.observeChangePath
    if (observeChangePath === undefined) return
    const observation = await observeChangePath(incoming.workspaceFolderId, incoming.relativePath).catch(
      () => undefined,
    )
    if (observation === undefined || !isActive()) return
    const current = this.entries.get(changeId)
    if (current === undefined) return
    if (observation.kind === 'absent') {
      // A deletion is verified by the file being gone; any other proposal whose
      // path is missing was not confirmed by this observation.
      if (!isDeletionProposal(current)) return
      this.entries.set(changeId, {
        ...current,
        evidence: 'structuredToolSuccess',
        applicationState: 'appliedObserved',
      })
      this.onChange?.(this.entries.get(changeId)!)
      return
    }
    if (!HASH_PATTERN.test(observation.hash)) return
    if (incoming.proposalNewHash === undefined) return
    if (current.proposalNewHash !== incoming.proposalNewHash) return
    if (observation.hash !== incoming.proposalNewHash) return
    if (!isActive()) return
    this.entries.set(changeId, {
      ...current,
      evidence: 'structuredToolSuccess',
      applicationState: 'appliedObserved',
      observedHash: observation.hash,
    })
    this.onChange?.(this.entries.get(changeId)!)
  }

  private invalidateHistoryCursors(scan?: { invalidations: number }): void {
    this.historyCursors.clear()
    this.historyCursorGeneration += 1
    if (scan !== undefined) scan.invalidations += 1
  }

  private trim(scan?: { invalidations: number }): void {
    let totalBytes = 0
    const entries = [...this.entries.values()].sort((left, right) => right.lastSeenAt - left.lastSeenAt)
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index]!
      totalBytes += entry.diffs === undefined ? 0 : changeDiffsBytes(entry.diffs)
      if (index >= CHANGE_LIMITS.maxFiles || totalBytes > CHANGE_LIMITS.maxTotalBytes) {
        this.entries.delete(entry.changeId)
        if (this.upstream.has(entry.changeId)) this.invalidateHistoryCursors(scan)
      }
    }
  }
}

/**
 * Estimate the decoded page without serializing its potentially large tool and
 * Markdown payloads. Unknown or deeply nested values keep the standard window.
 * The estimate controls only subsequent requests and cannot bound the response
 * already in flight.
 */
function nextHistoryPageSize(page: SessionHistoryPage, currentSize: number): number {
  if (
    historyMessageCount(page) < Math.ceil(currentSize * 0.8) ||
    (currentSize >= MAX_HISTORY_PAGE_MESSAGES && !page.hasMore)
  )
    return HISTORY_PAGE_MESSAGES

  let weight = 0
  let nodes = 0
  let eventWeight = 0
  const measure = (value: unknown, depth: number): boolean => {
    nodes += 1
    eventWeight += 16
    if (typeof value === 'string') eventWeight += value.length
    if (
      nodes > MAX_HISTORY_WEIGHT_NODES ||
      eventWeight > MAX_HISTORY_EVENT_WEIGHT ||
      weight + eventWeight > TARGET_HISTORY_PAGE_WEIGHT ||
      depth > 8
    )
      return false
    if (Array.isArray(value)) {
      for (const item of value) if (!measure(item, depth + 1)) return false
    } else if (value !== null && typeof value === 'object') {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue
        eventWeight += key.length
        if (!measure((value as Record<string, unknown>)[key], depth + 1)) return false
      }
    }
    return true
  }
  for (const entry of page.events) {
    eventWeight = 48
    if (!measure(entry.event, 0)) return HISTORY_PAGE_MESSAGES
    weight += eventWeight
  }
  if (weight === 0) return HISTORY_PAGE_MESSAGES
  const byWeight = Math.floor((TARGET_HISTORY_PAGE_WEIGHT * currentSize) / weight / HISTORY_PAGE_MESSAGES)
  return Math.max(
    HISTORY_PAGE_MESSAGES,
    Math.min(MAX_HISTORY_PAGE_MESSAGES, currentSize * 2, byWeight * HISTORY_PAGE_MESSAGES),
  )
}

/** The upstream message limit counts surface messages, including their surrounding events. */
function historyMessageCount(page: SessionHistoryPage): number {
  let count = 0
  for (const { event } of page.events) {
    if (event.type === 'message.user' || event.type === 'message.completed') count += 1
  }
  return count
}

interface ChangeCandidate {
  readonly relativePath: string
  readonly status: ChangeSetFile['status']
  readonly diffs?: readonly ChangeDiff[]
  readonly locations: readonly ToolLocationView[]
}

function changeCandidates(
  tool: ToolCallView,
  fitPath: (path: string) => string | undefined,
): readonly ChangeCandidate[] {
  const presentation = tool.presentation
  // Every hunk the host sent: `computeHunkDiffs` caps the list nowhere, and a
  // dropped tail here would vanish from the review with nothing on screen
  // naming the loss. The wire budget and `CHANGE_LIMITS` bound what is kept.
  const diffEntries =
    presentation?.card === 'diff' && 'diffs' in presentation ? presentation.diffs.filter(isChangeDiff) : []
  const locations = safeLocations(
    tool.locations ??
      (presentation !== undefined && 'locations' in presentation ? presentation.locations : undefined),
    fitPath,
  )
  const hunksByPath = new Map<string, ChangeDiff[]>()
  for (const diff of diffEntries) {
    const relativePath = fitPath(diff.path)
    if (relativePath === undefined) continue
    const hunks = hunksByPath.get(relativePath)
    if (hunks === undefined) hunksByPath.set(relativePath, [{ oldText: diff.oldText, newText: diff.newText }])
    else hunks.push({ oldText: diff.oldText, newText: diff.newText })
  }
  const candidates: ChangeCandidate[] = []
  for (const [relativePath, hunks] of hunksByPath)
    candidates.push({
      relativePath,
      status: changeDiffsStatus(hunks),
      diffs: hunks,
      locations: locationsForPath(locations, relativePath),
    })
  if (isMutationTool(tool)) {
    for (const location of locations) {
      if (hunksByPath.has(location.path)) continue
      candidates.push({
        relativePath: location.path,
        status: 'unknown',
        locations: [location],
      })
    }
  }
  return candidates.slice(0, CHANGE_LIMITS.maxFiles)
}

function isMutationTool(tool: ToolCallView): boolean {
  const metadata = tool.metadata
  return (
    tool.category === 'diff' ||
    tool.category === 'edit' ||
    metadata.card === 'diff' ||
    metadata.kind === 'edit' ||
    metadata.mutation === true
  )
}

function safeLocations(
  value: readonly ToolLocationView[] | undefined,
  fitPath: (path: string) => string | undefined,
): readonly ToolLocationView[] {
  if (value === undefined) return []
  const locations: ToolLocationView[] = []
  for (const location of value) {
    const relativePath = fitPath(location.path)
    if (relativePath === undefined) continue
    if (
      location.line !== undefined &&
      (!Number.isSafeInteger(location.line) || location.line < 0 || location.line > 1_000_000)
    )
      continue
    locations.push(relativePath === location.path ? location : { ...location, path: relativePath })
    if (locations.length >= 32) break
  }
  return locations
}

function locationsForPath(
  locations: readonly ToolLocationView[],
  relativePath: string,
): readonly ToolLocationView[] {
  const matching = locations.filter((location) => location.path === relativePath)
  return matching.length === 0 ? [{ path: relativePath }] : matching
}

/** Only a deletion proposal has a verifiable post-state of absence. */
function isDeletionProposal(change: ChangeSetFile): boolean {
  return change.diffs !== undefined && changeDiffsStatus(change.diffs) === 'deleted'
}

function mergeChange(current: ChangeSetFile, incoming: ChangeSetFile): ChangeSetFile {
  const currentRank = changeEvidenceRank(current.evidence)
  const incomingRank = changeEvidenceRank(incoming.evidence)
  const keepCurrent = incomingRank < currentRank
  const sourceIds = uniqueBounded([...current.sourceIds, ...incoming.sourceIds], 16)
  const sourceInteractionIds = uniqueBounded(
    [...current.sourceInteractionIds, ...incoming.sourceInteractionIds],
    16,
  )
  const sourceToolCallIds = uniqueBounded([...current.sourceToolCallIds, ...incoming.sourceToolCallIds], 16)
  const locations = uniqueLocations([...current.locations, ...incoming.locations])
  const preferred = keepCurrent ? current : incoming
  // `appliedObserved` comes from verifying the file, not from the observation
  // being merged. A same-rank duplicate of the same tool event (for example the
  // host-local frame and the sequenced mux frame of one call) carries a fresh
  // `proposed` state and no observed hash, so preferring it would silently
  // un-verify a change. Only strictly stronger evidence replaces the
  // verification.
  const verified =
    current.applicationState === 'appliedObserved' && incomingRank <= currentRank
      ? {
          applicationState: current.applicationState,
          ...(current.observedHash === undefined ? {} : { observedHash: current.observedHash }),
        }
      : {}
  return {
    ...preferred,
    ...verified,
    sourceIds,
    sourceInteractionIds,
    sourceToolCallIds,
    locations,
    firstSeenAt: Math.min(current.firstSeenAt, incoming.firstSeenAt),
    lastSeenAt: Math.max(current.lastSeenAt, incoming.lastSeenAt),
    reviewState: current.reviewState,
    ...(preferred.diffs === undefined && current.diffs !== undefined
      ? { diffs: current.diffs, diffAvailable: true }
      : {}),
    ...(preferred.proposalOldHash === undefined && current.proposalOldHash === undefined
      ? {}
      : { proposalOldHash: preferred.proposalOldHash ?? current.proposalOldHash }),
    ...(preferred.proposalNewHash === undefined && current.proposalNewHash === undefined
      ? {}
      : { proposalNewHash: preferred.proposalNewHash ?? current.proposalNewHash }),
  }
}

function uniqueLocations(locations: readonly ToolLocationView[]): readonly ToolLocationView[] {
  const seen = new Set<string>()
  const result: ToolLocationView[] = []
  for (const location of locations) {
    const key = `${location.path}:${location.line ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(location)
    if (result.length >= 32) break
  }
  return result
}

function uniqueBounded(values: readonly string[], limit: number): readonly string[] {
  return [...new Set(values.filter((value) => value.trim() !== ''))].slice(0, limit)
}

function stableChangeId(observation: ChangeObservation, relativePath: string): string {
  return createHash('sha256')
    .update(
      `${observation.identity.backendInstanceId}:${observation.identity.connectionGeneration}:${observation.sessionId}:${observation.tool.id}:${relativePath}`,
    )
    .digest('hex')
    .slice(0, 40)
}

function observationEventKey(observation: ChangeObservation): string {
  const identity = observation.identity
  const sequence = identity.stream === 'mux' ? identity.serverSeq : identity.localSeq
  return `${identity.backendInstanceId}:${identity.connectionGeneration}:${identity.stream}:${identity.sessionId ?? ''}:${sequence}:${identity.eventId ?? ''}:${identity.rpcId ?? ''}:${identity.toolCallId ?? observation.tool.id}:${observation.tool.status}:${observation.tool.presentation?.phase ?? ''}`
}

function parseTime(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function hashMetadata(
  metadata: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === 'string' && HASH_PATTERN.test(value)) return value
  }
  return undefined
}

function metadataPath(
  metadata: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  fitPath: (path: string) => string | undefined,
): string | undefined {
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value !== 'string') continue
    const relativePath = fitPath(value)
    if (relativePath !== undefined) return relativePath
  }
  return undefined
}

function stringMetadata(
  metadata: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): readonly string[] {
  return uniqueBounded(
    keys.flatMap((key) => {
      const value = metadata[key]
      return typeof value === 'string' && value.length <= 256 ? [value] : []
    }),
    16,
  )
}

/**
 * The change review's diff text: every hunk's removed lines then its added
 * lines, with the reference card's `⋯` between two hunks of the same file — so
 * a reader sees the whole change and can tell a scattered edit from a
 * contiguous one. Context lines ride along on both sides, exactly as the tool
 * card drew them.
 */
function formatDiff(diffs: readonly ChangeDiff[]): string {
  const rows: string[] = []
  for (const diff of diffs) {
    if (rows.length > 0) rows.push('⋯')
    for (const line of diffContentLines(diff.oldText)) rows.push(`- ${line}`)
    for (const line of diffContentLines(diff.newText)) rows.push(`+ ${line}`)
  }
  return rows.join('\n')
}

/** The reference card's line rule: an empty side is no lines, one trailing newline is a terminator. */
function diffContentLines(text: string | null): readonly string[] {
  if (text === null || text.length === 0) return []
  const body = text.endsWith('\n') ? text.slice(0, -1) : text
  return body.split('\n')
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (byteLength(value) <= maxBytes) return value
  let result = ''
  for (const character of value) {
    if (byteLength(result + character) > maxBytes) break
    result += character
  }
  return result
}

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined || cursor === '') return 0
  const parsed = Number(cursor)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true)
    throw new AppError({
      code: 'REQUEST_CANCELLED',
      message: 'The change request was cancelled.',
      retryable: true,
    })
}

function changeUnavailable(): AppError {
  return new AppError({
    code: 'CAPABILITY_UNAVAILABLE',
    message: 'The requested structured change is no longer available.',
    retryable: false,
  })
}
