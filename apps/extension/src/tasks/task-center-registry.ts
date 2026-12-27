import {
  AppError,
  isTaskTerminal,
  matchesQuestionResolution,
  type BackendEvent,
  type DshBackend,
  type GoalView,
  type JobView,
  type TaskListScope,
  type TaskListSnapshot,
  type SessionSummary,
  type SubagentCatalog,
  type TaskListQuery,
  type TaskRepository,
  type TaskSummary,
  type TaskSummaryStatus,
} from '@dsh-vscode/domain'

const MAX_TASKS = 200
const MAX_WORKSPACE_SESSIONS = 64
const SESSION_READ_CONCURRENCY = 4
/** How long a session whose ownership lookup failed counts as another window's. */
const OWNERSHIP_RETRY_MS = 30_000

export interface TaskCenterRegistryOptions {
  readonly now?: () => number
  /** Recheck trust at dispatch, after any asynchronous task lookup. */
  readonly workspaceTrusted?: () => boolean
  /** Called with a session id after a structured source event arrives. */
  readonly onChange?: (sessionId: string) => void
  /** Resolve a DSH session summary to an open VS Code workspace folder. */
  readonly resolveSessionWorkspaceFolderId?: (session: SessionSummary) => string | undefined
  /** Return all currently open VS Code workspace folder ids. */
  readonly workspaceFolderIds?: () => readonly string[]
  /** Check that a task's workspace folder is still open before control actions. */
  readonly isWorkspaceFolderOpen?: (workspaceFolderId: string) => boolean
}

type ProjectedTask = Omit<TaskSummary, 'taskRevision'>

// A page is a Host capability. Two tabs can show the same underlying run,
// but neither a list refresh nor a row token belongs to the other tab.
class TaskPage {
  readonly entries = new Map<string, TaskSummary>()
  generation = 0
  sessionId: string | undefined
  scope: TaskListScope = 'current-session'
  workspacePage = false
  released = false

  constructor(private readonly selection?: () => string | undefined) {
    this.sessionId = selection?.()
  }

  get current(): boolean {
    return (
      !this.released &&
      (this.selection === undefined || (this.sessionId !== undefined && this.selection() === this.sessionId))
    )
  }

  assertCurrent(sessionId?: string): void {
    if (
      !this.current ||
      (this.selection !== undefined && sessionId !== undefined && sessionId !== this.sessionId)
    )
      throw taskNotOwned()
  }
}

interface SurfaceTasks {
  readonly repository: TaskRepository
  readonly assertCurrent: (sessionId?: string) => void
  readonly getTaskSessionId: () => string | undefined
  readonly setTaskSessionId: (id: string | undefined) => void
  readonly setTaskListScope: (scope: TaskListScope) => void
}

interface SessionTaskData {
  readonly session: SessionSummary
  readonly workspaceFolderId: string
  readonly jobs: readonly JobView[]
  readonly goals: readonly GoalView[]
  readonly subagents: SubagentCatalog
}

interface PendingInteraction {
  readonly taskId: string
  readonly interactionId: string
  /** Request identity the host echoes back when the interaction resolves. */
  readonly rpcId?: string
  readonly items?: readonly { readonly id: string }[]
  readonly callId?: string
  readonly sessionId: string
  readonly kind: 'approval' | 'question'
  readonly title: string
}

/**
 * Task-center projection.
 *
 * The pinned DSH contract does not prove a global task seed/replay/ownership
 * API. Workspace scope therefore composes only the authoritative session,
 * goal, job, and subagent repositories already owned by the active backend.
 * It is deliberately reported as a partial `workspace-composed` source.
 * Session cancel is the only control the pinned contract can prove, so it is
 * the only control action this projection exposes.
 */
export class TaskCenterRegistry implements TaskRepository {
  private readonly primary = new TaskPage()
  private readonly surfaces = new Map<string, TaskPage>()
  // Revision tokens outlive a connection, but only a still-visible row can
  // retain its token. Eviction must not keep task metadata alive indefinitely.
  private nextRevision = 0
  private readonly fingerprints = new WeakMap<TaskSummary, string>()
  private readonly stopping = new Map<string, TaskSummary>()
  private readonly interactions = new Map<string, PendingInteraction>()
  private nextDelivery = 0
  private readonly now: () => number
  private readonly workspaceTrusted: TaskCenterRegistryOptions['workspaceTrusted']
  private readonly onChange: TaskCenterRegistryOptions['onChange']
  private readonly resolveSessionWorkspaceFolderId: TaskCenterRegistryOptions['resolveSessionWorkspaceFolderId']
  private readonly workspaceFolderIds: TaskCenterRegistryOptions['workspaceFolderIds']
  private readonly isWorkspaceFolderOpen: TaskCenterRegistryOptions['isWorkspaceFolderOpen']
  private backend: DshBackend | undefined
  private workspaceFolderId: (() => string | undefined) | undefined
  private unsubscribe: (() => void) | undefined
  private attachmentGeneration = 0
  private readonly pendingListeners = new Set<(count: number) => void>()
  private announcedPending = 0
  private pendingGeneration = 0
  /** Share an ownership read while this session has pending badge entries. */
  private readonly sessionOwnership = new Map<string, Promise<boolean>>()
  private readonly sessionOwnershipFailedAt = new Map<string, number>()

  public constructor(options: TaskCenterRegistryOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.workspaceTrusted = options.workspaceTrusted
    this.onChange = options.onChange
    this.resolveSessionWorkspaceFolderId = options.resolveSessionWorkspaceFolderId
    this.workspaceFolderIds = options.workspaceFolderIds
    this.isWorkspaceFolderOpen = options.isWorkspaceFolderOpen
  }

  public attach(backend: DshBackend, workspaceFolderId: () => string | undefined): void {
    this.detach()
    this.backend = backend
    this.workspaceFolderId = workspaceFolderId
    const attachmentGeneration = ++this.attachmentGeneration
    this.unsubscribe = backend.events.subscribe((event) => {
      if (attachmentGeneration !== this.attachmentGeneration) return
      this.rememberEvent(event)
    })
  }

  public detach(): void {
    this.attachmentGeneration += 1
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.backend = undefined
    this.workspaceFolderId = undefined
    this.primary.sessionId = undefined
    this.primary.entries.clear()
    this.primary.workspacePage = false
    for (const id of this.surfaces.keys()) this.releaseSurface(id)
    this.stopping.clear()
    for (const taskId of this.interactions.keys()) this.retireInteraction(taskId)
    this.sessionOwnership.clear()
    this.sessionOwnershipFailedAt.clear()
    this.announcePending()
  }

  /** Approvals and questions the registry has seen waiting, in any session. */
  public get pendingInteractionCount(): number {
    return this.interactions.size
  }

  /**
   * Called whenever the number of approvals/questions waiting in sessions this
   * window owns changes. A shared DSH also reports other windows' requests,
   * which this window can neither show nor answer.
   */
  public onPendingInteractionsChanged(listener: (count: number) => void): () => void {
    this.pendingListeners.add(listener)
    return () => {
      this.pendingListeners.delete(listener)
    }
  }

  /** Folders opened or closed: which sessions belong to this window may have changed. */
  public workspaceFoldersChanged(): void {
    this.sessionOwnership.clear()
    this.sessionOwnershipFailedAt.clear()
    this.announcePending()
  }

  private announcePending(): void {
    const generation = ++this.pendingGeneration
    const sessionIds = [...this.interactions.values()].map((interaction) => interaction.sessionId)
    const pending = new Set(sessionIds)
    for (const id of this.sessionOwnership.keys()) {
      if (pending.has(id)) continue
      this.sessionOwnership.delete(id)
      this.sessionOwnershipFailedAt.delete(id)
    }
    void Promise.all(sessionIds.map((sessionId) => this.ownsSession(sessionId))).then((owned) => {
      if (generation !== this.pendingGeneration) return
      const count = owned.filter(Boolean).length
      if (count === this.announcedPending) return
      this.announcedPending = count
      for (const listener of this.pendingListeners) listener(count)
    })
  }

  private ownershipRetryDue(): boolean {
    if (this.sessionOwnershipFailedAt.size === 0) return false
    const now = this.now()
    for (const failedAt of this.sessionOwnershipFailedAt.values())
      if (now - failedAt >= OWNERSHIP_RETRY_MS) return true
    return false
  }

  private ownsSession(sessionId: string): Promise<boolean> {
    const backend = this.backend
    const resolve = this.resolveSessionWorkspaceFolderId
    if (backend === undefined || resolve === undefined) return Promise.resolve(true)
    const cached = this.sessionOwnership.get(sessionId)
    const failedAt = this.sessionOwnershipFailedAt.get(sessionId)
    if (cached !== undefined && (failedAt === undefined || this.now() - failedAt < OWNERSHIP_RETRY_MS))
      return cached
    const folders = this.workspaceFolderIds?.() ?? []
    // Without folder information (tests, a folderless window) every request
    // the backend routes here is this window's to answer.
    if (folders.length === 0) return Promise.resolve(true)
    this.sessionOwnershipFailedAt.delete(sessionId)
    const summary = backend.sessions.observedSummary?.(sessionId)
    const sessionRead =
      summary?.cwd === undefined ? backend.sessions.get(sessionId) : Promise.resolve(summary)
    const owned = sessionRead
      .then((session) => {
        const folder = resolve(session)
        return folder !== undefined && (this.isWorkspaceFolderOpen?.(folder) ?? folders.includes(folder))
      })
      .catch(() => {
        if (this.sessionOwnership.get(sessionId) === owned)
          this.sessionOwnershipFailedAt.set(sessionId, this.now())
        return false
      })
    this.sessionOwnership.set(sessionId, owned)
    return owned
  }

  public dispose(): void {
    this.detach()
  }

  public setCurrentSession(sessionId: string | undefined): void {
    this.primary.sessionId = sessionId
  }

  public forSurface(surfaceId?: string, selection?: () => string | undefined): SurfaceTasks {
    if (surfaceId !== undefined && this.surfaces.get(surfaceId)?.current === false)
      this.releaseSurface(surfaceId)
    const page =
      surfaceId === undefined ? this.primary : (this.surfaces.get(surfaceId) ?? new TaskPage(selection))
    page.assertCurrent()
    if (surfaceId !== undefined) this.surfaces.set(surfaceId, page)
    return {
      repository: {
        list: async (query, signal) => (await this.listSnapshot(query, signal, page)).items,
        listSnapshot: (query, signal) => this.listSnapshot(query, signal, page),
        get: (id, signal) => this.get(id, signal, page),
        stop: (id, revision, signal) => this.stop(id, revision, signal, page),
        answer: (id, interactionId, answer, signal) => this.answer(id, interactionId, answer, signal, page),
      },
      assertCurrent: (id) => page.assertCurrent(id),
      getTaskSessionId: () => page.sessionId,
      setTaskSessionId: (id) => {
        page.assertCurrent(id)
        page.sessionId = id
      },
      setTaskListScope: (scope) => {
        page.scope = scope
      },
    }
  }

  public surfacesForSession(sessionId: string): string[] {
    const ids: string[] = []
    for (const [id, page] of this.surfaces)
      if (page.current && (page.scope === 'workspace' || page.sessionId === sessionId)) ids.push(id)
    return ids
  }

  public releaseSurface(surfaceId: string): void {
    const page = this.surfaces.get(surfaceId)
    if (page === undefined) return
    page.released = true
    page.entries.clear()
    this.surfaces.delete(surfaceId)
  }

  public async list(query: TaskListQuery = {}, signal?: AbortSignal): Promise<readonly TaskSummary[]> {
    return (await this.listSnapshot(query, signal)).items
  }

  public async listSnapshot(
    query: TaskListQuery = {},
    signal?: AbortSignal,
    page = this.primary,
  ): Promise<TaskListSnapshot> {
    throwIfAborted(signal)
    page.assertCurrent(query.sessionId)
    const generation = ++page.generation
    if (query.scope === 'workspace') return this.listWorkspace(query, page, generation, signal)
    return this.listCurrentSession(query, page, generation, signal)
  }

  private async listCurrentSession(
    query: TaskListQuery,
    page: TaskPage,
    generation: number | undefined,
    signal?: AbortSignal,
  ): Promise<TaskListSnapshot> {
    throwIfAborted(signal)
    const backend = this.requireBackend()
    const attachmentGeneration = this.attachmentGeneration
    const workspaceFolderId = query.workspaceFolderId ?? this.workspaceFolderId?.()
    if (workspaceFolderId === undefined) throw unavailable('the current workspace folder')
    const sessionId = query.sessionId ?? page.sessionId
    if (sessionId === undefined) throw unavailable('the current session')

    const observed = backend.sessions.observedSummary?.(sessionId)
    const [loaded, jobs, goals, subagents] = await Promise.all([
      observed === undefined ? backend.sessions.get(sessionId, signal) : undefined,
      backend.jobs.list(sessionId, signal),
      backend.goals.list(sessionId, signal),
      backend.subagents.list(sessionId, signal),
    ])
    throwIfAborted(signal)
    if (!this.isCurrentAttachment(backend, attachmentGeneration))
      throw unavailable('the current DSH connection')

    // A live status/title update can replace the cached row while lists load.
    // Only hydrate history if the row was missing or has since been evicted.
    const session =
      backend.sessions.observedSummary?.(sessionId) ??
      loaded ??
      (await backend.sessions.get(sessionId, signal))
    throwIfAborted(signal)
    if (!this.isCurrentAttachment(backend, attachmentGeneration))
      throw unavailable('the current DSH connection')

    const tasks = this.projectSessionTasks({ session, workspaceFolderId, jobs, goals, subagents }, this.now())
    return {
      scope: 'current-session',
      source: 'current-session',
      items: this.taskPage(tasks, query, page, generation),
      complete: true,
      omittedSessions: 0,
    }
  }

  private async listWorkspace(
    query: TaskListQuery,
    page: TaskPage,
    generation: number,
    signal?: AbortSignal,
  ): Promise<TaskListSnapshot> {
    throwIfAborted(signal)
    const backend = this.requireBackend()
    const attachmentGeneration = this.attachmentGeneration
    const requestedWorkspaceFolderId = query.workspaceFolderId
    const workspaceFolderIds =
      requestedWorkspaceFolderId === undefined ? this.openWorkspaceFolderIds() : [requestedWorkspaceFolderId]
    if (workspaceFolderIds.length === 0) throw unavailable('an open workspace folder')

    const [sessionPage, archivedSessionIds] = await Promise.all([
      backend.sessions.list({}, signal),
      this.listArchivedSessionIds(backend, signal),
    ])
    throwIfAborted(signal)
    if (!this.isCurrentAttachment(backend, attachmentGeneration))
      throw unavailable('the current DSH connection')

    const sessions = sessionPage.items.filter((session) => !archivedSessionIds.has(session.id))
    const resolved = sessions
      .map((session) => ({
        session,
        workspaceFolderId: this.resolveSessionWorkspaceFolderId?.(session),
      }))
      .filter(
        (candidate): candidate is { readonly session: SessionSummary; readonly workspaceFolderId: string } =>
          candidate.workspaceFolderId !== undefined &&
          workspaceFolderIds.includes(candidate.workspaceFolderId),
      )
    const bounded = resolved.slice(0, MAX_WORKSPACE_SESSIONS)
    const observedAtStart = new Set<string>()
    for (const { session } of bounded)
      if (backend.sessions.observedSummary?.(session.id) !== undefined) observedAtStart.add(session.id)
    let omittedSessions = Math.max(0, resolved.length - bounded.length)
    if (sessionPage.nextCursor !== undefined)
      omittedSessions = Math.min(MAX_WORKSPACE_SESSIONS, omittedSessions + 1)
    const groups: SessionTaskData[] = []
    for (let offset = 0; offset < bounded.length; offset += SESSION_READ_CONCURRENCY) {
      throwIfAborted(signal)
      const batch = bounded.slice(offset, offset + SESSION_READ_CONCURRENCY)
      const results = await Promise.all(
        batch.map(async ({ session, workspaceFolderId }): Promise<SessionTaskData | undefined> => {
          try {
            return await this.readSessionTasks(backend, session, workspaceFolderId, signal)
          } catch (error) {
            if (signal?.aborted === true) throw error
            return undefined
          }
        }),
      )
      throwIfAborted(signal)
      if (!this.isCurrentAttachment(backend, attachmentGeneration))
        throw unavailable('the current DSH connection')
      for (const result of results) {
        if (result !== undefined) groups.push(result)
        else omittedSessions += 1
      }
    }

    // Untimed rows must tie across sessions so clock ticks cannot reorder pages.
    const fallbackTime = this.now()
    // A run can finish while later batches load. Refresh display metadata
    // without opening history; it must never expand the original folder grant.
    const tasks = groups.flatMap((group) => {
      const live = backend.sessions.observedSummary?.(group.session.id)
      const session = live ?? group.session
      if (
        (live === undefined && observedAtStart.has(group.session.id)) ||
        session.id !== group.session.id ||
        this.resolveSessionWorkspaceFolderId?.(session) !== group.workspaceFolderId
      ) {
        omittedSessions += 1
        return []
      }
      return this.projectSessionTasks({ ...group, session }, fallbackTime)
    })
    return {
      scope: 'workspace',
      source: 'workspace-composed',
      items: this.taskPage(tasks, query, page, generation),
      // A session list plus per-session repositories cannot prove global
      // interaction replay/ownership, even when every bounded read succeeds.
      complete: false,
      omittedSessions: Math.min(MAX_WORKSPACE_SESSIONS, omittedSessions),
    }
  }

  private openWorkspaceFolderIds(): readonly string[] {
    const ids = this.workspaceFolderIds?.() ?? [this.workspaceFolderId?.()].filter(isString)
    return [...new Set(ids.filter((id) => id.trim() !== ''))]
  }

  private async listArchivedSessionIds(
    backend: DshBackend,
    signal?: AbortSignal,
  ): Promise<ReadonlySet<string>> {
    if (typeof backend.workspaces.listArchivedSessionIds !== 'function')
      throw unavailable('archived session state')
    return new Set(await backend.workspaces.listArchivedSessionIds(signal))
  }

  private async readSessionTasks(
    backend: DshBackend,
    session: SessionSummary,
    workspaceFolderId: string,
    signal?: AbortSignal,
  ): Promise<SessionTaskData> {
    // Directory summaries already carry every session field used below. A full
    // get also opens a durable follow stream and replays history on alpha+;
    // viewing workspace tasks must not follow every historical conversation.
    const [jobs, goals, subagents] = await Promise.all([
      backend.jobs.list(session.id, signal),
      backend.goals.list(session.id, signal),
      backend.subagents.list(session.id, signal),
    ])
    return { session, workspaceFolderId, jobs, goals, subagents }
  }

  private projectSessionTasks(data: SessionTaskData, fallbackTime: number): ProjectedTask[] {
    const { session, workspaceFolderId, jobs, goals, subagents } = data
    return [
      this.sessionTask(session, workspaceFolderId, subagents, fallbackTime),
      ...goals.map((goal) => this.goalTask(goal, session, workspaceFolderId, fallbackTime)),
      ...jobs.map((job) => this.jobTask(job, session, workspaceFolderId)),
      ...this.subagentTasks(subagents, session, workspaceFolderId, fallbackTime),
      ...this.interactionTasks(session, workspaceFolderId, fallbackTime),
    ]
  }

  private taskPage(
    tasks: readonly ProjectedTask[],
    query: TaskListQuery,
    page: TaskPage,
    generation: number | undefined,
  ): readonly TaskSummary[] {
    page.assertCurrent(query.sessionId)
    const offset = parseCursor(query.cursor)
    const limit = Math.min(Math.max(query.limit ?? MAX_TASKS, 1), MAX_TASKS)
    const items = tasks
      .filter((task) => query.includeCompleted === true || !isTaskTerminal(task.status))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.taskId.localeCompare(right.taskId))
      .slice(offset, offset + limit)
      .map((task) => this.withRevision(task, page))
    // The action cache belongs to the latest explicit page, not every
    // session ever visited, a late response, or an incidental get().
    if (generation !== page.generation) return items
    page.entries.clear()
    page.workspacePage = query.scope === 'workspace'
    for (const task of items) page.entries.set(task.taskId, task)
    return items
  }

  public async get(taskId: string, signal?: AbortSignal, page = this.primary): Promise<TaskSummary> {
    throwIfAborted(signal)
    page.assertCurrent()
    const known = page.entries.get(taskId)
    if (known !== undefined) {
      // Current-session reads remain isolated. A task from another session is
      // actionable only after an explicit workspace-scoped list loaded it and
      // the folder is still open; the Extension route performs a second
      // session ownership check before any DSH side effect.
      if (!this.isInCurrentSessionScope(known, page) && !this.isInCurrentWorkspaceScope(known, page))
        throw taskNotOwned()
      return known
    }
    // A Webview can only use its own published rows. The standalone
    // repository can still resolve a current-session id without an open UI.
    if (page === this.primary && page.sessionId !== undefined) {
      const { items } = await this.listCurrentSession(
        { sessionId: page.sessionId, includeCompleted: true },
        page,
        undefined,
        signal,
      )
      const task = items.find((candidate) => candidate.taskId === taskId)
      if (task !== undefined && this.isInCurrentSessionScope(task, page)) return task
    }
    throw taskUnavailable()
  }

  private isInCurrentSessionScope(task: TaskSummary, page: TaskPage): boolean {
    return (
      page.sessionId !== undefined &&
      (task.sessionId === page.sessionId || task.parentTaskId === `session:${page.sessionId}`)
    )
  }

  private isInCurrentWorkspaceScope(task: TaskSummary, page: TaskPage): boolean {
    return (
      page.workspacePage &&
      page.entries.get(task.taskId)?.taskRevision === task.taskRevision &&
      (this.isWorkspaceFolderOpen?.(task.workspaceFolderId) ??
        task.workspaceFolderId === this.workspaceFolderId?.())
    )
  }

  public async stop(
    taskId: string,
    taskRevision: number,
    signal?: AbortSignal,
    page = this.primary,
  ): Promise<TaskSummary> {
    throwIfAborted(signal)
    const backend = this.requireBackend()
    const attachmentGeneration = this.attachmentGeneration
    const task = await this.get(taskId, signal, page)
    throwIfAborted(signal)
    if (
      !this.isCurrentAttachment(backend, attachmentGeneration) ||
      task.taskRevision !== taskRevision ||
      page.entries.get(taskId)?.taskRevision !== taskRevision ||
      this.stopping.has(taskId)
    )
      throw taskStateStale()
    if (!task.canSessionCancel || !this.canControl(task, page)) throw taskNotOwned()
    const targets = [this.primary, ...this.surfaces.values()].map((owner) => ({
      owner,
      revision: owner.entries.get(taskId)?.taskRevision,
    }))
    this.stopping.set(taskId, task)
    try {
      if (task.kind === 'subagent') await backend.subagents.interrupt(task.sourceId, signal)
      else {
        if (task.sessionId === undefined) throw taskNotOwned()
        await backend.sessions.cancel(task.sessionId, signal)
      }
    } finally {
      if (this.stopping.get(taskId) === task) this.stopping.delete(taskId)
    }
    const next: TaskSummary = {
      ...task,
      status: 'cancelled',
      canSessionCancel: false,
      needsUserAction: false,
      updatedAt: this.now(),
      taskRevision: ++this.nextRevision,
    }
    if (this.isCurrentAttachment(backend, attachmentGeneration)) {
      for (const { owner, revision } of targets) {
        if (revision === undefined || owner.entries.get(taskId)?.taskRevision !== revision) continue
        owner.entries.set(taskId, owner === page ? next : { ...next, taskRevision: ++this.nextRevision })
      }
    }
    return next
  }

  public async answer(
    taskId: string,
    requestedInteractionId: string,
    answer: string,
    signal?: AbortSignal,
    page = this.primary,
  ): Promise<TaskSummary> {
    throwIfAborted(signal)
    const interaction = this.interactions.get(taskId)
    const task = await this.get(taskId, signal, page)
    throwIfAborted(signal)
    if (
      interaction === undefined ||
      this.interactions.get(taskId) !== interaction ||
      interaction.sessionId !== task.sessionId ||
      interaction.interactionId !== requestedInteractionId ||
      task.interactionId !== requestedInteractionId ||
      !task.canAnswer
    )
      throw taskStateStale()
    if (answer.length > 100_000)
      throw new AppError({ code: 'CONTEXT_LIMIT', message: 'The answer is too large.', retryable: false })
    if (!this.canControl(task, page)) throw taskNotOwned()
    if (this.workspaceTrusted?.() === false)
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: 'Trust the workspace before responding to DSH interactions.',
        retryable: false,
      })
    if (interaction.kind === 'approval')
      await this.requireBackend().interactions.respondToPermission(interaction.interactionId, answer, signal)
    else
      await this.requireBackend().interactions.respondToQuestion(
        interaction.interactionId,
        answer,
        signal,
        interaction.rpcId === undefined
          ? undefined
          : { sessionId: interaction.sessionId, rpcId: interaction.rpcId },
      )
    // A local settlement may already have retired this row, and another
    // request can be pending by the time the receipt arrives.
    if (this.interactions.get(taskId) === interaction) {
      this.retireInteraction(taskId)
      this.announcePending()
    }
    const { interactionId, ...taskWithoutInteraction } = task
    void interactionId
    const next: TaskSummary = {
      ...taskWithoutInteraction,
      status: 'completed',
      needsUserAction: false,
      actionKind: 'none',
      canAnswer: false,
      updatedAt: this.now(),
      taskRevision: ++this.nextRevision,
    }
    return next
  }

  private sessionTask(
    session: SessionSummary,
    workspaceFolderId: string,
    subagents: SubagentCatalog,
    fallbackTime: number,
  ): ProjectedTask {
    const status = sessionStatus(session.status)
    return {
      taskId: `session:${session.id}`,
      sourceId: session.id,
      sessionId: session.id,
      workspaceFolderId,
      kind: 'session',
      title: boundedLabel(session.title || session.id),
      status,
      needsUserAction: status === 'needs-input',
      ...(status === 'needs-input' ? { actionKind: 'none' as const } : {}),
      ...(boundedOptional(session.modelLabel) === undefined
        ? {}
        : { modelLabel: boundedOptional(session.modelLabel) as string }),
      startedAt: parseTime(session.createdAt, fallbackTime),
      updatedAt: parseTime(session.updatedAt, fallbackTime),
      childCount: subagents.entries.filter((entry) => entry.kind === 'child').length,
      canOpen: true,
      canAnswer: false,
      canSessionCancel: status === 'running' || status === 'needs-input',
      ownerKind: 'unknown',
      ...this.connectionFields(),
    }
  }

  private goalTask(
    goal: GoalView,
    session: SessionSummary,
    workspaceFolderId: string,
    fallbackTime: number,
  ): ProjectedTask {
    const status: TaskSummaryStatus =
      goal.status === 'in-progress'
        ? 'running'
        : goal.status === 'completed'
          ? 'completed'
          : goal.status === 'blocked'
            ? 'blocked'
            : 'idle'
    return {
      // A fork inherits the durable Goal ID from its source session.
      taskId: `goal:${session.id}:${goal.id}`,
      sourceId: goal.id,
      sessionId: session.id,
      parentTaskId: `session:${session.id}`,
      workspaceFolderId,
      kind: 'goal',
      title: boundedLabel(goal.title),
      sessionTitle: boundedLabel(session.title || session.id),
      status,
      needsUserAction: status === 'blocked',
      ...(status === 'blocked' ? { actionKind: 'none' as const } : {}),
      startedAt: 0,
      updatedAt: fallbackTime,
      childCount: 0,
      canOpen: true,
      canAnswer: false,
      canSessionCancel: false,
      ownerKind: 'unknown',
      ...this.connectionFields(),
    }
  }

  private jobTask(job: JobView, session: SessionSummary, workspaceFolderId: string): ProjectedTask {
    const status: TaskSummaryStatus =
      job.status === 'running'
        ? 'running'
        : job.status === 'stopping'
          ? 'cancelled'
          : job.status === 'completed'
            ? 'completed'
            : job.status === 'failed'
              ? 'failed'
              : 'cancelled'
    return {
      taskId: `job:${session.id}:${job.id}`,
      sourceId: job.id,
      sessionId: session.id,
      parentTaskId: `session:${session.id}`,
      workspaceFolderId,
      kind: 'job',
      title: boundedLabel(job.label || job.kind),
      sessionTitle: boundedLabel(session.title || session.id),
      status,
      needsUserAction: false,
      ...(job.detail === undefined ? {} : { actionKind: 'none' as const }),
      startedAt: job.startedAt,
      updatedAt: job.finishedAt ?? job.startedAt,
      childCount: 0,
      canOpen: false,
      canAnswer: false,
      canSessionCancel: false,
      ownerKind: 'unknown',
      ...this.connectionFields(),
    }
  }

  private subagentTasks(
    catalog: SubagentCatalog,
    session: SessionSummary,
    workspaceFolderId: string,
    fallbackTime: number,
  ): readonly ProjectedTask[] {
    return catalog.entries.map((entry): ProjectedTask => {
      if (entry.kind === 'diagnostic')
        return {
          taskId: `subagent:${session.id}:${entry.id}`,
          sourceId: entry.id,
          sessionId: session.id,
          parentTaskId: `session:${session.id}`,
          workspaceFolderId,
          kind: 'subagent',
          title: 'Unavailable subagent',
          sessionTitle: boundedLabel(session.title || session.id),
          status: 'unknown',
          needsUserAction: false,
          startedAt: 0,
          updatedAt: fallbackTime,
          childCount: 0,
          canOpen: false,
          canAnswer: false,
          canSessionCancel: false,
          ownerKind: 'unknown',
          ...this.connectionFields(),
        }
      const status: TaskSummaryStatus = entry.activity === 'running' ? 'running' : 'idle'
      return {
        taskId: `subagent:${session.id}:${entry.id}`,
        sourceId: entry.id,
        sessionId: session.id,
        parentTaskId: `session:${session.id}`,
        workspaceFolderId,
        kind: 'subagent',
        title: boundedLabel(
          entry.name === undefined
            ? (entry.label ?? entry.id)
            : [entry.name, entry.label].filter(Boolean).join(' · '),
        ),
        sessionTitle: boundedLabel(session.title || session.id),
        status,
        needsUserAction: false,
        startedAt: 0,
        updatedAt: fallbackTime,
        childCount: entry.hasChildren ? 1 : 0,
        canOpen: true,
        canAnswer: false,
        canSessionCancel: status === 'running' && entry.mode === 'continuable',
        ownerKind: 'unknown',
        ...this.connectionFields(),
      }
    })
  }

  private interactionTasks(
    session: SessionSummary,
    workspaceFolderId: string,
    fallbackTime: number,
  ): readonly ProjectedTask[] {
    const values: ProjectedTask[] = []
    for (const interaction of this.interactions.values()) {
      if (interaction.sessionId !== session.id) continue
      values.push({
        taskId: interaction.taskId,
        sourceId: interaction.interactionId,
        sessionId: session.id,
        parentTaskId: `session:${session.id}`,
        workspaceFolderId,
        kind: 'interaction',
        title: boundedLabel(interaction.title),
        sessionTitle: boundedLabel(session.title || session.id),
        status: 'needs-input',
        needsUserAction: true,
        actionKind: interaction.kind,
        interactionId: interaction.interactionId,
        startedAt: 0,
        updatedAt: fallbackTime,
        childCount: 0,
        canOpen: true,
        canAnswer: true,
        canSessionCancel: false,
        ownerKind: 'unknown',
        ...this.connectionFields(),
      })
    }
    return values
  }

  private withRevision(task: ProjectedTask, page: TaskPage): TaskSummary {
    const fingerprint = JSON.stringify({
      ...task,
      updatedAt: undefined,
      taskRevision: undefined,
    })
    const previous = page.entries.get(task.taskId)
    const taskRevision =
      previous !== undefined && this.fingerprints.get(previous) === fingerprint
        ? previous.taskRevision
        : ++this.nextRevision
    const row = { ...task, taskRevision }
    this.fingerprints.set(row, fingerprint)
    return row
  }

  private connectionFields(): Pick<TaskSummary, 'backendInstanceId' | 'connectionGeneration'> {
    const connection = this.backend?.connection
    return {
      ...(connection?.backendInstanceId === undefined
        ? {}
        : { backendInstanceId: connection.backendInstanceId }),
      ...(connection?.connectionGeneration === undefined
        ? {}
        : { connectionGeneration: connection.connectionGeneration }),
    }
  }

  private rememberEvent(event: BackendEvent): void {
    const sessionId = eventSessionId(event)
    const previousCount = this.interactions.size
    // Two runs can have identical projected fields. A live run boundary
    // retires the stop button even when no list was read between the runs.
    if (event.type === 'connection.lost') {
      for (const page of [this.primary, ...this.surfaces.values()]) page.entries.clear()
    } else if (
      event.replayed !== true &&
      (event.type === 'turn.started' ||
        event.type === 'turn.ended' ||
        event.type === 'session.removed' ||
        event.type === 'session.gap' ||
        (event.type === 'session.status' && event.status !== 'running' && event.status !== 'awaiting-input'))
    ) {
      for (const page of [this.primary, ...this.surfaces.values()]) {
        for (const [taskId, task] of page.entries) {
          // A child row belongs to its parent, but controls the child's run.
          if (
            (task.canSessionCancel && task.sourceId === event.sessionId) ||
            (event.type === 'session.removed' && task.sessionId === event.sessionId)
          ) {
            page.entries.delete(taskId)
          }
        }
      }
    }
    if (event.type === 'permission.requested') {
      const interaction = event.request
      const taskId = this.deliveryTaskId('approval', interaction)
      this.interactions.set(taskId, {
        taskId,
        interactionId: interaction.id,
        sessionId: interaction.sessionId,
        kind: 'approval',
        title: interaction.title,
      })
    } else if (event.type === 'question.requested') {
      const interaction = event.question
      const taskId = this.deliveryTaskId('question', interaction)
      this.interactions.set(taskId, {
        taskId,
        interactionId: interaction.id,
        ...(interaction.rpcId === undefined ? {} : { rpcId: interaction.rpcId }),
        ...(interaction.callId === undefined ? {} : { callId: interaction.callId }),
        ...(interaction.items === undefined ? {} : { items: interaction.items.map(({ id }) => ({ id })) }),
        sessionId: interaction.sessionId,
        kind: 'question',
        title: interaction.header ?? interaction.prompt,
      })
    } else if (event.type === 'permission.resolved') {
      for (const [taskId, pending] of this.interactions)
        if (
          pending.kind === 'approval' &&
          pending.sessionId === event.sessionId &&
          pending.interactionId === event.requestId
        )
          this.retireInteraction(taskId)
    } else if (event.type === 'question.resolved') {
      for (const [taskId, pending] of this.interactions) {
        if (pending.kind !== 'question' || pending.sessionId !== event.sessionId) continue
        if (
          matchesQuestionResolution({ ...pending, id: pending.interactionId }, event) ||
          (event.settledCallId !== undefined && pending.callId === event.settledCallId) ||
          (event.questionId === undefined &&
            event.questionRpcId === undefined &&
            event.settledCallId === undefined)
        )
          this.retireInteraction(taskId)
      }
    } else if (
      event.type === 'session.removed' ||
      (event.type === 'session.subscribed' && event.controlBaseline !== false)
    ) {
      for (const [taskId, pending] of this.interactions)
        if (pending.sessionId === event.sessionId) this.retireInteraction(taskId)
    } else if (event.type === 'connection.lost') {
      const affected = new Set<string>()
      for (const [taskId, pending] of this.interactions) {
        affected.add(pending.sessionId)
        this.retireInteraction(taskId)
      }
      for (const id of affected) this.onChange?.(id)
    }
    // A token can arrive thousands of times while ownership is unchanged.
    // Preserve the existing event-driven retry after a failed lookup.
    if (
      event.type === 'permission.requested' ||
      event.type === 'question.requested' ||
      previousCount !== this.interactions.size ||
      this.ownershipRetryDue()
    )
      this.announcePending()
    // Transcript chunks do not change a task's status, ownership or actions.
    // Re-reading every repository here turns a token stream into a task/list
    // and session/history request storm, followed by another Webview reread.
    if (sessionId !== undefined && event.replayed !== true && changesTaskSummary(event))
      this.onChange?.(sessionId)
  }

  private retireInteraction(taskId: string): void {
    this.interactions.delete(taskId)
    for (const page of [this.primary, ...this.surfaces.values()]) page.entries.delete(taskId)
  }

  /** Keep RPCs host-side and never reuse a retired row for a new delivery. */
  private deliveryTaskId(
    kind: PendingInteraction['kind'],
    request: { readonly id: string; readonly sessionId: string; readonly rpcId?: string },
  ): string {
    if (request.rpcId === undefined)
      return `interaction:${kind === 'approval' ? 'permission' : 'question'}:${request.id}`
    for (const [taskId, pending] of this.interactions) {
      if (pending.kind !== kind) continue
      if (
        kind === 'approval'
          ? pending.interactionId === request.id
          : pending.sessionId === request.sessionId && pending.rpcId === request.rpcId
      )
        this.retireInteraction(taskId)
    }
    return `interaction:delivery:${++this.nextDelivery}`
  }

  private canControl(task: TaskSummary, page: TaskPage): boolean {
    if (!page.current) return false
    if (page !== this.primary && page.entries.get(task.taskId)?.taskRevision !== task.taskRevision)
      return false
    return this.isInCurrentSessionScope(task, page)
      ? this.isWorkspaceFolderOpen?.(task.workspaceFolderId) !== false
      : this.isInCurrentWorkspaceScope(task, page)
  }

  private requireBackend(): DshBackend {
    if (this.backend !== undefined) return this.backend
    throw new AppError({ code: 'BACKEND_UNREACHABLE', message: 'Connect to DSH first.', retryable: true })
  }

  private isCurrentAttachment(backend: DshBackend, attachmentGeneration: number): boolean {
    return this.backend === backend && this.attachmentGeneration === attachmentGeneration
  }
}

function changesTaskSummary(event: BackendEvent): boolean {
  switch (event.type) {
    case 'session.status':
    case 'session.activity':
    case 'session.title':
    case 'session.configuration':
    case 'session.added':
    case 'session.removed':
    case 'session.subscribed':
    case 'session.gap':
    case 'turn.started':
    case 'turn.ended':
    case 'permission.requested':
    case 'permission.resolved':
    case 'question.requested':
    case 'question.resolved':
    case 'goal.updated':
    case 'jobs.updated':
    case 'subagent.catalog.updated':
      return true
    case 'session.projection':
      return ['title', 'sessionListMetadata', 'agentPreset', 'goal'].includes(event.key)
    default:
      return false
  }
}

function eventSessionId(event: BackendEvent): string | undefined {
  if ('sessionId' in event && typeof event.sessionId === 'string') return event.sessionId
  if (event.type === 'permission.requested') return event.request.sessionId
  if (event.type === 'question.requested') return event.question.sessionId
  return undefined
}

function sessionStatus(status: SessionSummary['status']): TaskSummaryStatus {
  switch (status) {
    case 'running':
      return 'running'
    case 'awaiting-input':
      return 'needs-input'
    case 'failed':
      return 'failed'
    case 'completed':
      return 'completed'
    case 'idle':
      return 'idle'
  }
}

function parseTime(value: string, fallback: number): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function parseCursor(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 0
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0
}

function isString(value: string | undefined): value is string {
  return value !== undefined
}

function boundedLabel(value: string): string {
  const trimmed = value.trim()
  return (trimmed === '' ? 'Untitled task' : trimmed).slice(0, 512)
}

function boundedOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, 256)
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true)
    throw new AppError({
      code: 'REQUEST_CANCELLED',
      message: 'The task request was cancelled.',
      retryable: true,
    })
}

function unavailable(subject: string): AppError {
  return new AppError({
    code: 'CAPABILITY_UNAVAILABLE',
    message: `Unable to resolve ${subject}.`,
    retryable: false,
  })
}

function taskUnavailable(): AppError {
  return new AppError({
    code: 'TASK_NOT_OWNED',
    message: 'The task is not owned by the current session.',
    retryable: false,
  })
}

function taskNotOwned(): AppError {
  return new AppError({
    code: 'TASK_NOT_OWNED',
    message: 'This task cannot be controlled by the extension.',
    retryable: false,
  })
}

function taskStateStale(): AppError {
  return new AppError({
    code: 'TASK_STATE_STALE',
    message: 'The task changed before the action was applied.',
    retryable: true,
  })
}
