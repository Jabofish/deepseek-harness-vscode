/**
 * dsh-v0.4.0-alpha.2 / 22f5e5ba5fe4990824a6d5101e75d752763d9ac0
 * dsh-v0.4.0-alpha.3 / aea4633933c8dbe57e6f1dec92d368e28f117ce4
 * dsh-v0.4.0-rc.1 / a27af8b2726eccfcbdbffc1c79b5100248bb81bc
 * dsh-v0.4.0-rc.2 / 29eacede0b60be1d4943f53ab40854d55a207ffd
 * dsh-v0.4.1-alpha.1 / c66d0951286d8351e85186dc50d660ae2703ba4c
 * packages/api/session-controller/src/{index,list,types}.ts:
 * SessionController.searchStream, SessionSearchStreamRequest, SessionSearchFrame.
 * packages/session-search/session-search/src/types.ts: SessionSearchHighlightSpan.
 * Synthetic sessions and excerpts only.
 */
export const searchRequest = { query: 'test' }
export const firstHit = {
  sessionId: 'session-a',
  title: 'Example',
  field: 'prompt',
  snippet: '🔎 test',
  highlights: [{ start: 3, end: 7 }],
}
export const secondHit = {
  sessionId: 'session-b',
  field: 'response',
  snippet: 'test result',
  highlights: [{ start: 0, end: 4 }],
}
export const done = { type: 'done', hasMore: false, available: true, complete: true }
export const incomplete = { ...done, complete: false, progress: { state: 'indexing' } }
export const disabled = { ...done, available: false }
