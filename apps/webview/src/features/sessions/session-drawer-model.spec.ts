import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@dsh-vscode/domain'
import {
  filterWorkspaceSessions,
  indexWorkspaceSessions,
  projectSessionLists,
  readOrderDrag,
  sortSessions,
  workspaceSessionsFor,
  type SessionListProjectionInput,
} from './session-drawer-model.js'

describe('order drag payload', () => {
  const transfer = (value: string): DataTransfer => ({ getData: () => value }) as unknown as DataTransfer

  it('rejects the empty workspace id a non-reorderable row writes', () => {
    // Even a malformed transfer cannot reorder across an unknown workspace.
    expect(
      readOrderDrag(transfer(JSON.stringify({ kind: 'session', workspaceId: '', itemId: 's1' }))),
    ).toBeUndefined()
    expect(
      readOrderDrag(transfer(JSON.stringify({ kind: 'session', workspaceId: 'w1', itemId: 's1' }))),
    ).toEqual({ kind: 'session', workspaceId: 'w1', itemId: 's1' })
  })
})

describe('workspace membership projection', () => {
  const session = (id: string, workspaceId = 'other'): SessionSummary => ({
    id,
    workspaceId,
    title: id,
    blank: false,
    status: 'idle' as const,
    createdAt: '2026-10-18T00:00:00Z',
    updatedAt: '2026-10-18T00:00:00Z',
  })
  const workspace = {
    id: 'w',
    name: 'Workspace',
    sessionIds: ['s2', 's1', 's2', 'missing'],
    createdAt: '2026-10-18T00:00:00Z',
    updatedAt: '2026-10-18T00:00:00Z',
    sessionCount: 3,
  }
  const input: SessionListProjectionInput = {
    sessions: [
      session('s1'),
      session('s2'),
      session('s3', 'w'),
      session('outside'),
      { ...session('hidden-blank', 'w'), blank: true },
      { ...session('current-blank', 'w'), blank: true },
      { ...session('child', 'w'), origin: 'subagent' },
    ],
    archivedSessions: [],
    visibleWorkspaces: [workspace],
    selectedWorkspace: workspace,
    activeSessionId: 'current-blank',
    contentMatches: [],
    query: '',
    sorting: 'manual',
    archiveFilter: 'hide',
    workspaceDisplay: 'grouped',
    t: (key) => key,
  }

  it('retains explicit membership, direct ownership, manual order and the current blank', () => {
    expect(projectSessionLists(input).grouped[0]?.sessions.map(({ id }) => id)).toEqual([
      'current-blank',
      's1',
      's2',
      's3',
    ])
  })

  it('scopes archived rows using membership when a summary has a stale workspace', () => {
    const result = projectSessionLists({
      ...input,
      archiveFilter: 'archived',
      workspaceDisplay: 'current',
      query: 's2',
      archivedSessions: input.sessions.slice(0, 4),
    })
    expect(result.archivedInScope.map(({ id }) => id)).toEqual(['s1', 's2', 's3'])
    expect(result.archived.map(({ id }) => id)).toEqual(['s2'])
  })

  it('indexes direct and explicit membership once per workspace in source order', () => {
    const second = { ...workspace, id: 'other', sessionIds: ['s2', 's2', 'child'] }
    const inputWithMembership: SessionListProjectionInput = {
      ...input,
      visibleWorkspaces: [workspace, second],
      archivedSessions: [
        session('s2', 'stale'),
        session('s3', 'w'),
        { ...session('child', 'other'), origin: 'subagent' },
        { ...session('hidden-blank', 'other'), blank: true },
      ],
    }
    const index = indexWorkspaceSessions(inputWithMembership)
    expect(index.get(workspace)?.sessions).toEqual(workspaceSessionsFor(inputWithMembership, workspace))
    expect(index.get(second)?.sessions).toEqual(workspaceSessionsFor(inputWithMembership, second))
    expect(index.get(workspace)?.sessions.map(({ id }) => id)).toEqual(['s1', 's2', 's3', 'current-blank'])
    expect(index.get(second)?.sessions.map(({ id }) => id)).toEqual(['s1', 's2', 'outside'])
    expect(index.get(workspace)?.archived.map(({ id }) => id)).toEqual(['s2', 's3'])
    expect(index.get(second)?.archived.map(({ id }) => id)).toEqual(['s2', 'child', 'hidden-blank'])
    // The selected workspace may be absent from the visible workspace list.
    const selectedOnly = indexWorkspaceSessions({ ...inputWithMembership, visibleWorkspaces: [second] })
    expect(selectedOnly.get(workspace)).toEqual(index.get(workspace))
  })

  it('keeps grouping, title search, sorting, archive scope and content matches consistent', () => {
    const second = { ...workspace, id: 'other', sessionIds: ['s2', 's2', 'child'] }
    const archivedSessions = [session('s2', 'stale'), session('s3', 'w'), session('outside', 'other')]
    for (const query of ['', 's', 'missing'])
      for (const sorting of ['manual', 'updated'] as const)
        for (const workspaceDisplay of ['current', 'grouped'] as const)
          for (const archiveFilter of ['hide', 'all', 'archived'] as const) {
            const variant: SessionListProjectionInput = {
              ...input,
              visibleWorkspaces: [workspace, second],
              archivedSessions,
              contentMatches: [
                session('s2'),
                session('external'),
                { ...session('child'), origin: 'subagent' },
              ],
              query,
              sorting,
              workspaceDisplay,
              archiveFilter,
            }
            const index = indexWorkspaceSessions(variant)
            const result = projectSessionLists(variant, index)
            const current =
              archiveFilter !== 'archived' && workspaceDisplay === 'current'
                ? filterWorkspaceSessions(variant, workspace)
                : []
            const grouped =
              archiveFilter !== 'archived' && workspaceDisplay === 'grouped'
                ? [workspace, second].map((item) => ({
                    workspace: item,
                    sessions: filterWorkspaceSessions(variant, item),
                  }))
                : []
            const visible = new Set(
              [...current, ...grouped.flatMap((group) => group.sessions)].map(({ id }) => id),
            )
            const matches =
              archiveFilter === 'archived'
                ? []
                : sortSessions(
                    variant.contentMatches.filter(
                      (item) => !visible.has(item.id) && item.origin !== 'subagent' && !item.blank,
                    ),
                    sorting,
                  )
            const archived =
              workspaceDisplay === 'current' && archiveFilter !== 'hide'
                ? archivedSessions.filter(
                    (item) => item.workspaceId === workspace.id || workspace.sessionIds.includes(item.id),
                  )
                : archivedSessions
            expect(result.current).toEqual(current)
            expect(result.grouped).toEqual(grouped)
            expect(result.contentMatches).toEqual(matches)
            expect(result.archivedInScope).toEqual(archived)
            expect(result.archived).toEqual(
              archived.filter((item) => query === '' || item.title.toLowerCase().includes(query)),
            )
          }
  })
})
