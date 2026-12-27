import { AppError, type BackendEvent, type GoalRepository, type GoalView } from '@dsh-vscode/domain'

import type { DshTransport } from '../contracts.js'
import { callRpc, unavailable, unwrapOptionalRpcResultValue } from '../versions/rc6/rpc.js'
import { rc6Mapper } from '../versions/rc6/mapper.js'
import { walkHistoryPages } from './shared/guards.js'

/** Match the official web client's 50-message history pages. */
const HISTORY_PAGE_MESSAGES = 50

interface SessionGoalRef {
  readonly sessionId: string
  readonly id: string
  readonly revision: number
}

export class Rc6GoalRepository implements GoalRepository {
  // The single current Goal projection belongs to a session. A fork inherits
  // the source's Goal ID but advances its own revision independently.
  private readonly refs = new Map<string, SessionGoalRef>()
  private readonly goalCache = new Map<string, readonly GoalView[]>()
  private readonly liveEpochs = new Map<string, number>()
  public constructor(
    private readonly transport: DshTransport,
    private readonly liveGoal = false,
  ) {}

  public remember(event: BackendEvent): void {
    if (this.liveGoal && event.type === 'remote.event' && event.name === 'goal/activation-changed') {
      const payload = asRecord(event.args[0])
      if (typeof payload?.sessionId === 'string') {
        const sessionId = payload.sessionId
        this.liveEpochs.set(sessionId, (this.liveEpochs.get(sessionId) ?? 0) + 1)
        const goal = asRecord(payload.goal)
        const ref = this.refs.get(sessionId)
        if (
          ref !== undefined &&
          ref.id === goal?.id &&
          ref.revision === goal?.revision &&
          (goal?.activation === 'armed' || goal?.activation === 'disarmed')
        )
          this.patchCachedGoal(sessionId, ref.id, { activation: goal.activation })
      }
      return
    }
    if (
      'sessionId' in event &&
      (event.type === 'goal.updated' ||
        event.type === 'session.removed' ||
        event.type === 'session.subscribed' ||
        (event.type === 'session.projection' && event.key === 'goal'))
    )
      this.liveEpochs.set(event.sessionId, (this.liveEpochs.get(event.sessionId) ?? 0) + 1)

    if (event.type === 'goal.updated') {
      const ref = this.refs.get(event.sessionId)
      if (ref !== undefined && !event.goals.some((goal) => goal.id === ref.id))
        this.refs.delete(event.sessionId)
      this.goalCache.set(event.sessionId, event.goals)
    } else if (event.type === 'session.projection' && event.key === 'goal') {
      const goals = goalViewsFromProjection(event.value)
      if (goals === undefined) return
      this.goalCache.set(event.sessionId, goals)
      // Projection payloads carry the host-bumped {id, revision} pair; the
      // edit/complete/resume/pause calls are compare-and-swap on that token,
      // so it must stay as fresh as the cached view.
      replaceProjectionRefs(this.refs, event.sessionId, event.value)
    } else if (event.type === 'session.subscribed') {
      if (event.projection === undefined) {
        this.goalCache.delete(event.sessionId)
        this.refs.delete(event.sessionId)
        return
      }
      const goals = goalViewsFromProjection(event.projection.values)
      // Keep the last usable state when a reconnect carries a malformed
      // projection. A bad advisory frame must not erase a valid cache.
      if (goals === undefined) return
      this.goalCache.set(event.sessionId, goals)
      replaceProjectionRefs(this.refs, event.sessionId, event.projection.values)
    } else if (event.type === 'session.removed') {
      this.goalCache.delete(event.sessionId)
      this.refs.delete(event.sessionId)
    }
  }

  public sessionForGoal(goalId: string, sessionId?: string): string | undefined {
    return this.goalRef(goalId, sessionId)?.sessionId
  }

  private goalRef(goalId: string, sessionId?: string): SessionGoalRef | undefined {
    if (sessionId !== undefined) {
      const ref = this.refs.get(sessionId)
      return ref?.id === goalId ? ref : undefined
    }
    let unique: SessionGoalRef | undefined
    for (const ref of this.refs.values()) {
      if (ref.id !== goalId) continue
      if (unique !== undefined) return undefined
      unique = ref
    }
    return unique
  }

  public async list(sessionId: string, signal?: AbortSignal): Promise<readonly GoalView[]> {
    if (this.liveGoal) return this.readLive(sessionId, signal)
    const cached = this.goalCache.get(sessionId)
    if (cached !== undefined) return cached
    const epoch = this.liveEpochs.get(sessionId) ?? 0
    let projection: unknown
    // rc.6 deliberately exposes goal state through the session projection and
    // mux events; use history only until the live stream has supplied a cache.
    const pages = await walkHistoryPages(
      async (beforeSequence) => {
        const value = await callRpc<{ events: unknown[]; hasMore: boolean; projections?: unknown }>(
          this.transport,
          'session.history',
          {
            sessionId,
            maxMessages: HISTORY_PAGE_MESSAGES,
            ...(beforeSequence === undefined ? {} : { beforeSeq: beforeSequence }),
          },
          signal,
        )
        const mapped = rc6Mapper.history(value, sessionId)
        if (
          mapped.projection !== undefined &&
          goalViewsFromProjection(mapped.projection.values) !== undefined
        )
          projection ??= mapped.projection.values
        return mapped
      },
      {
        stopWhen: (page) => goalViewsFromProjection(page.projection?.values) !== undefined,
      },
    )
    let latest: readonly GoalView[] | undefined
    for (const mapped of pages) {
      const projectionGoals = goalViewsFromProjection(mapped.projection?.values)
      if (projectionGoals !== undefined && latest === undefined) latest = projectionGoals
      for (let index = mapped.events.length - 1; index >= 0; index -= 1) {
        const event = mapped.events[index]?.event
        if (event?.type === 'goal.updated' && latest === undefined) latest = event.goals
      }
    }
    const goals = latest ?? []
    signal?.throwIfAborted()
    if (epoch !== (this.liveEpochs.get(sessionId) ?? 0)) {
      const current = this.goalCache.get(sessionId)
      if (current !== undefined) return current
      throw new AppError({
        code: 'REQUEST_CANCELLED',
        message: 'Goal state changed while its history was being read.',
        retryable: true,
      })
    }
    // The mux observer (remember) can populate the cache while this walk is
    // in flight. Delivered event state is newer than anything derived from a
    // walk that started earlier; keep and return it instead of overwriting,
    // or the projection would stay stale until the next goal change.
    if (projection !== undefined) replaceProjectionRefs(this.refs, sessionId, projection)
    this.liveEpochs.set(sessionId, epoch + 1)
    this.goalCache.set(sessionId, goals)
    return this.goalCache.get(sessionId) ?? goals
  }

  private async readLive(sessionId: string, signal?: AbortSignal): Promise<readonly GoalView[]> {
    // Retry a read invalidated by a newer stream edge; never install old CAS refs.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const epoch = this.liveEpochs.get(sessionId) ?? 0
      const value = unwrapOptionalRpcResultValue<unknown>(
        await this.transport.remoteRequest('goals/get', { agentId: sessionId }, signal),
        'goals/get',
      )
      if (epoch !== (this.liveEpochs.get(sessionId) ?? 0)) continue
      const record = asRecord(value)
      if (
        value !== undefined &&
        (record === undefined ||
          positiveSafeInteger(record.revision) === undefined ||
          (record.activation !== 'armed' && record.activation !== 'disarmed'))
      )
        throw malformedGoalResponse('live view')
      const goals = value === undefined ? [] : goalViewsFromProjection({ goal: value })
      if (goals === undefined) throw malformedGoalResponse('live view')
      this.liveEpochs.set(sessionId, epoch + 1)
      replaceProjectionRefs(this.refs, sessionId, { goal: value ?? null })
      this.goalCache.set(sessionId, goals)
      return goals
    }
    throw new AppError({
      code: 'PROTOCOL_ERROR',
      message: 'Goal changed while reading; retry the read.',
      retryable: true,
    })
  }

  public async create(
    sessionId: string,
    title: string,
    signal?: AbortSignal,
    maxGoalRounds?: number,
  ): Promise<GoalView> {
    const epoch = this.liveEpochs.get(sessionId) ?? 0
    const value = assertGoalRefReceipt(
      await callRpc<unknown>(
        this.transport,
        'goal.create',
        { sessionId, objective: title, ...(maxGoalRounds === undefined ? {} : { maxGoalRounds }) },
        signal,
      ),
      'create',
    )
    const goal = {
      id: value.id,
      title,
      status: 'in-progress' as const,
      ...(maxGoalRounds === undefined ? {} : { maxGoalRounds }),
    }
    const cached = this.goalCache.get(sessionId)
    const currentRef = this.refs.get(sessionId)
    // A successful HTTP acknowledgement may arrive after the stream has
    // updated or retired this goal. It cannot roll that authority backwards.
    if (
      epoch !== (this.liveEpochs.get(sessionId) ?? 0) &&
      ((currentRef === undefined && !cached?.some((existing) => existing.id === value.id)) ||
        (currentRef !== undefined && (currentRef.id !== value.id || currentRef.revision >= value.revision)))
    )
      return cached?.find((existing) => existing.id === value.id) ?? goal
    this.refs.set(sessionId, { sessionId, id: value.id, revision: value.revision })
    this.liveEpochs.set(sessionId, (this.liveEpochs.get(sessionId) ?? 0) + 1)
    // The host's goal.updated event can land before the HTTP receipt resolves
    // (mux vs HTTP ordering is not guaranteed); never append a second copy.
    if (cached !== undefined && !cached.some((existing) => existing.id === value.id))
      this.goalCache.set(sessionId, [...cached, goal])
    return goal
  }

  public async update(
    goalId: string,
    update: Partial<Pick<GoalView, 'title' | 'status' | 'maxGoalRounds'>>,
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<void> {
    const currentRef = this.goalRef(goalId, sessionId)
    if (currentRef === undefined) throw unavailable('goal update without a current session revision')
    const ref = { ...currentRef }
    const epoch = this.liveEpochs.get(ref.sessionId) ?? 0
    const editRequested = update.title !== undefined || update.maxGoalRounds !== undefined
    if (editRequested && update.status !== undefined)
      throw unavailable('combined goal title and status edits')
    if (editRequested) {
      const value = assertGoalRefReceipt(
        await callRpc<unknown>(
          this.transport,
          'goal.edit',
          {
            sessionId: ref.sessionId,
            ref: { id: ref.id, revision: ref.revision },
            ...(update.title === undefined ? {} : { objective: update.title }),
            ...(update.maxGoalRounds === undefined ? {} : { maxGoalRounds: update.maxGoalRounds }),
          },
          signal,
        ),
        'edit',
      )
      assertSameGoalRef(ref, value, 'edit')
      this.commitMutation(ref, value, epoch, {
        ...(update.title === undefined ? {} : { title: update.title }),
        ...(update.maxGoalRounds === undefined ? {} : { maxGoalRounds: update.maxGoalRounds }),
      })
    }
    if (update.status === 'completed') {
      const value = assertGoalRefReceipt(
        await callRpc<unknown>(
          this.transport,
          'goal.complete',
          { sessionId: ref.sessionId, ref: { id: ref.id, revision: ref.revision } },
          signal,
        ),
        'complete',
      )
      assertSameGoalRef(ref, value, 'complete')
      this.commitMutation(ref, value, epoch, { status: 'completed' })
    } else if (update.status === 'in-progress') {
      const value = assertGoalRefReceipt(
        await callRpc<unknown>(
          this.transport,
          'goal.resume',
          { sessionId: ref.sessionId, ref: { id: ref.id, revision: ref.revision } },
          signal,
        ),
        'resume',
      )
      assertSameGoalRef(ref, value, 'resume')
      this.commitMutation(ref, value, epoch, { status: 'in-progress' })
    } else if (update.status === 'pending' || update.status === 'blocked') {
      const value = assertGoalRefReceipt(
        await callRpc<unknown>(
          this.transport,
          'goal.pause',
          { sessionId: ref.sessionId, ref: { id: ref.id, revision: ref.revision } },
          signal,
        ),
        'pause',
      )
      assertSameGoalRef(ref, value, 'pause')
      this.commitMutation(ref, value, epoch, { status: update.status })
    }
  }

  public async clear(goalId: string, signal?: AbortSignal, sessionId?: string): Promise<void> {
    const ref = this.goalRef(goalId, sessionId)
    if (ref === undefined) throw unavailable('goal clear without a current session revision')
    const value = asRecord(
      await callRpc<unknown>(
        this.transport,
        'goal.clear',
        { sessionId: ref.sessionId, ref: { id: ref.id, revision: ref.revision } },
        signal,
      ),
    )
    if (value?.cleared !== true) throw malformedGoalResponse('clear receipt')
    const current = this.refs.get(ref.sessionId)
    if (current !== undefined && (current.id !== ref.id || current.revision > ref.revision)) return
    this.liveEpochs.set(ref.sessionId, (this.liveEpochs.get(ref.sessionId) ?? 0) + 1)
    this.refs.delete(ref.sessionId)
    const sessionGoals = this.goalCache.get(ref.sessionId)
    if (sessionGoals !== undefined)
      this.goalCache.set(
        ref.sessionId,
        sessionGoals.filter((goal) => goal.id !== goalId),
      )
  }

  private commitMutation(
    ref: { readonly id: string; readonly sessionId: string },
    receipt: { readonly revision: number },
    epoch: number,
    patch: Partial<GoalView>,
  ): void {
    const current = this.refs.get(ref.sessionId)
    if (current !== undefined && (current.id !== ref.id || current.revision >= receipt.revision)) return
    if (
      current === undefined &&
      epoch !== (this.liveEpochs.get(ref.sessionId) ?? 0) &&
      !this.goalCache.get(ref.sessionId)?.some((goal) => goal.id === ref.id)
    )
      return
    this.refs.set(ref.sessionId, { ...ref, revision: receipt.revision })
    this.liveEpochs.set(ref.sessionId, (this.liveEpochs.get(ref.sessionId) ?? 0) + 1)
    this.patchCachedGoal(ref.sessionId, ref.id, patch)
  }

  private patchCachedGoal(sessionId: string, goalId: string, patch: Partial<GoalView>): void {
    const goals = this.goalCache.get(sessionId)
    if (goals === undefined) return
    this.goalCache.set(
      sessionId,
      goals.map((goal) => (goal.id === goalId ? { ...goal, ...patch } : goal)),
    )
  }
}

function goalViewsFromProjection(value: unknown): readonly GoalView[] | undefined {
  const goal = goalSnapshotFromProjection(value)
  if (goal === null) return []
  if (goal === undefined) return undefined
  const id = typeof goal.id === 'string' ? goal.id : undefined
  const title =
    typeof goal.title === 'string'
      ? goal.title
      : typeof goal.objective === 'string'
        ? goal.objective
        : undefined
  const phase = goal.phase
  const status = goal.status
  const maxGoalRounds = goal.maxGoalRounds === undefined ? undefined : positiveSafeInteger(goal.maxGoalRounds)
  if (id === undefined || id.trim() === '' || title === undefined || title.trim() === '') return undefined
  if (goal.maxGoalRounds !== undefined && maxGoalRounds === undefined) return undefined
  if (
    status !== undefined &&
    status !== 'pending' &&
    status !== 'in-progress' &&
    status !== 'completed' &&
    status !== 'blocked'
  )
    return undefined
  const mappedStatus =
    status ??
    (phase === 'active'
      ? 'in-progress'
      : phase === 'paused'
        ? 'pending'
        : phase === 'blocked'
          ? 'blocked'
          : phase === 'complete'
            ? 'completed'
            : undefined)
  if (mappedStatus === undefined) return undefined
  const blockedReason = goalBlockedReason(goal.blockedReason)
  return [
    {
      id,
      title,
      status: mappedStatus,
      ...(goal.activation === 'armed' || goal.activation === 'disarmed'
        ? { activation: goal.activation }
        : {}),
      ...(maxGoalRounds === undefined ? {} : { maxGoalRounds }),
      ...(blockedReason === undefined ? {} : { blockedReason }),
    },
  ]
}

/** Keep the host's block reason only when both halves are present and usable. */
function goalBlockedReason(value: unknown): { readonly code: string; readonly message: string } | undefined {
  const record = asRecord(value)
  if (record === undefined) return undefined
  const code = typeof record.code === 'string' ? record.code : undefined
  const message = typeof record.message === 'string' ? record.message : undefined
  if (code === undefined || code.trim() === '' || message === undefined || message.trim() === '')
    return undefined
  return { code, message }
}

function positiveSafeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function assertGoalRefReceipt(
  value: unknown,
  operation: string,
): { readonly id: string; readonly revision: number } {
  const record = asRecord(value)
  const ref = asRecord(record?.ref)
  if (
    ref !== undefined &&
    typeof ref.id === 'string' &&
    ref.id.trim() !== '' &&
    Number.isSafeInteger(ref.revision) &&
    (ref.revision as number) > 0
  )
    return { id: ref.id, revision: ref.revision as number }
  throw malformedGoalResponse(`${operation} receipt`)
}

function assertSameGoalRef(
  current: { readonly id: string; readonly revision: number },
  next: { readonly id: string; readonly revision: number },
  operation: string,
): void {
  if (current.id !== next.id || next.revision <= current.revision)
    throw malformedGoalResponse(`${operation} receipt`)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function malformedGoalResponse(part: string): AppError {
  return new AppError({
    code: 'PROTOCOL_ERROR',
    message: `DSH returned a malformed goal ${part}.`,
    retryable: false,
  })
}

function replaceProjectionRefs(refs: Map<string, SessionGoalRef>, sessionId: string, value: unknown): void {
  refs.delete(sessionId)
  const goal = goalSnapshotFromProjection(value)
  if (goal === undefined || goal === null) return
  const revision = goal.revision
  if (
    typeof goal.id === 'string' &&
    typeof revision === 'number' &&
    Number.isInteger(revision) &&
    revision >= 1
  )
    refs.set(sessionId, { sessionId, id: goal.id, revision })
}

function goalSnapshotFromProjection(value: unknown): Record<string, unknown> | null | undefined {
  if (value === null) return null
  const values = asRecord(value)
  if (values === undefined || !Object.prototype.hasOwnProperty.call(values, 'goal')) return undefined
  if (values.goal === null) return null
  const projection = asRecord(values.goal)
  if (projection === undefined) return undefined
  if (!Object.prototype.hasOwnProperty.call(projection, 'goal')) return projection
  if (projection.goal === null) return null
  return asRecord(projection.goal)
}
