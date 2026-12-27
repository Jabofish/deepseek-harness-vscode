import { randomUUID } from 'node:crypto'
import { AppError } from '@dsh-vscode/domain'
import { cancelled } from '../../transport-errors.js'
import { combineSignals } from '../../transport-internal.js'
import { unavailable } from '../rc6/rpc.js'
import { isPlainRecord, malformedResponse } from '../alpha/remote-mux.js'
import type { AlphaLoopbackApiClient } from '../alpha/transport.js'
import type { LegacyResponse } from '../alpha/transport-support.js'

const endpoint = 'session/searchStream'
const pageSize = 20
const maxSnippetPoints = 4096
const legacySnippetPoints = 240
const fields = new Set(['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result'])
const progressStates = new Set(['indexing', 'settled', 'failed'])

interface SearchHit {
  readonly sessionId: string
  readonly snippet: string
}

function readHit(value: unknown): SearchHit {
  if (
    !isPlainRecord(value) ||
    typeof value.sessionId !== 'string' ||
    value.sessionId.length > 256 ||
    value.sessionId.trim() === '' ||
    (value.title !== undefined && typeof value.title !== 'string') ||
    typeof value.field !== 'string' ||
    !fields.has(value.field) ||
    typeof value.snippet !== 'string' ||
    value.snippet.length > maxSnippetPoints * 2 ||
    !Array.isArray(value.highlights) ||
    value.highlights.length > value.snippet.length
  )
    throw malformedResponse(endpoint)

  // SQLite bounds excerpts in code points, but the highlight offsets refer to
  // UTF-16 units of the full excerpt, not the shorter legacy projection.
  const points = Array.from(value.snippet)
  if (points.length > maxSnippetPoints) throw malformedResponse(endpoint)
  let end = 0
  for (const span of value.highlights) {
    if (
      !isPlainRecord(span) ||
      typeof span.start !== 'number' ||
      !Number.isSafeInteger(span.start) ||
      typeof span.end !== 'number' ||
      !Number.isSafeInteger(span.end) ||
      span.start < end ||
      span.start >= span.end ||
      span.end > value.snippet.length
    )
      throw malformedResponse(endpoint)
    end = span.end
  }
  return { sessionId: value.sessionId, snippet: points.slice(0, legacySnippetPoints).join('') }
}

function finish(frame: Record<string, unknown>, items: SearchHit[]): LegacyResponse {
  const { available, complete, hasMore, progress } = frame
  if (
    typeof available !== 'boolean' ||
    typeof complete !== 'boolean' ||
    typeof hasMore !== 'boolean' ||
    (progress !== undefined &&
      (complete ||
        !isPlainRecord(progress) ||
        typeof progress.state !== 'string' ||
        !progressStates.has(progress.state)))
  )
    throw malformedResponse(endpoint)
  if (!available) {
    if (items.length !== 0 || hasMore || !complete) throw malformedResponse(endpoint)
    // The existing drawer distinguishes unavailable content search from zero hits.
    throw unavailable('session content search')
  }
  // The legacy consumer has one partial-result bit. An incomplete index cannot
  // establish a unique match, even when the first page fits the result limit.
  return { rpcId: randomUUID(), result: { ok: true, value: { items, hasMore: hasMore || !complete } } }
}

/** Collect just the first authorized page for the existing session.search consumer. */
export async function searchSessions(
  transport: Pick<AlphaLoopbackApiClient, 'openRemoteStream'>,
  value: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<LegacyResponse> {
  const query = typeof value.query === 'string' ? value.query.trim() : ''
  if (
    query === '' ||
    query.length > 500 ||
    query.includes('\0') ||
    (value.archived !== undefined && typeof value.archived !== 'boolean')
  ) {
    throw new AppError({
      code: 'INVALID_CONFIGURATION',
      message: 'Invalid DSH session search.',
      retryable: false,
    })
  }
  const request = { query, ...(value.archived === true ? { archived: 'only' } : {}) }
  const items: SearchHit[] = []
  const deadline = new AbortController()
  const read = combineSignals(signal, deadline.signal)
  const timer = setTimeout(
    () => deadline.abort(new DOMException('Search timed out.', 'TimeoutError')),
    timeoutMs,
  )
  try {
    for await (const frame of transport.openRemoteStream(endpoint, { request }, read)) {
      read.throwIfAborted()
      if (!isPlainRecord(frame)) throw malformedResponse(endpoint)
      if (frame.type === 'done') return finish(frame, items)
      if (
        frame.type !== 'matches' ||
        !Array.isArray(frame.items) ||
        frame.items.length === 0 ||
        items.length + frame.items.length > pageSize
      )
        throw malformedResponse(endpoint)
      for (const row of frame.items) {
        const hit = readHit(row)
        if (items.some((item) => item.sessionId === hit.sessionId)) throw malformedResponse(endpoint)
        items.push(hit)
      }
    }
    // The mux ends its iterator on abort as well as on a wire end frame.
    read.throwIfAborted()
    throw malformedResponse(endpoint)
  } catch (error) {
    if (error instanceof AppError) {
      if (error.code === 'REQUEST_CANCELLED') throw cancelled(error)
      if (error.context?.rpcCode === 'remote-access/denied')
        throw new AppError({
          code: 'PERMISSION_DENIED',
          message: error.message,
          context: error.context,
          retryable: false,
        })
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
