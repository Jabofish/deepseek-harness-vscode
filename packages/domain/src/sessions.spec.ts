import { describe, expect, it } from 'vitest'
import { resolveSessionTreeActivity, type SessionActivitySummary } from './sessions.js'

function row(id: string, overrides: Partial<SessionActivitySummary> = {}): SessionActivitySummary {
  return {
    id,
    status: 'idle',
    ...overrides,
  }
}

describe('resolveSessionTreeActivity', () => {
  it('rolls up running descendant subagents across multiple levels without leaking forked sessions', () => {
    const sessions: readonly SessionActivitySummary[] = [
      row('root-active', { status: 'idle' }),
      row('child-idle', { origin: 'subagent', parentSessionId: 'root-active', status: 'idle' }),
      row('grandchild-running', {
        origin: 'subagent',
        parentSessionId: 'child-idle',
        status: 'running',
      }),
      row('forked-sibling', { parentSessionId: 'root-idle', status: 'running' }),
      row('root-idle', { status: 'idle' }),
    ]

    const activity = resolveSessionTreeActivity(sessions)

    expect(activity.get('root-active')).toEqual({
      status: 'running',
      activeDescendants: 1,
      hasRunningJobs: false,
    })
    expect(activity.get('root-idle')).toEqual({
      status: 'idle',
      activeDescendants: 0,
      hasRunningJobs: false,
    })
    expect(activity.get('forked-sibling')).toEqual({
      status: 'running',
      activeDescendants: 0,
      hasRunningJobs: false,
    })
  })

  it('rolls up running background jobs and prioritizes pending interactions across subagents', () => {
    const sessions: readonly SessionActivitySummary[] = [
      row('root-jobs', { status: 'completed', hasRunningJobs: true }),
      row('root-child-jobs', { status: 'idle' }),
      row('child-with-job', {
        origin: 'subagent',
        parentSessionId: 'root-child-jobs',
        status: 'idle',
        hasRunningJobs: true,
      }),
      row('root-waiting', { status: 'idle' }),
      row('child-question', { origin: 'subagent', parentSessionId: 'root-waiting', status: 'running' }),
      row('child-approval', { origin: 'subagent', parentSessionId: 'root-waiting', status: 'running' }),
    ]

    const activity = resolveSessionTreeActivity(sessions, {
      questions: [
        { sessionId: 'child-question', intent: { kind: 'plan-review' } },
        { sessionId: 'root-waiting' },
      ],
      permissions: [{ sessionId: 'child-approval' }],
    })

    expect(activity.get('root-jobs')).toEqual({
      status: 'running',
      activeDescendants: 0,
      hasRunningJobs: true,
    })
    expect(activity.get('root-child-jobs')).toEqual({
      status: 'running',
      activeDescendants: 1,
      hasRunningJobs: true,
    })
    expect(activity.get('root-waiting')).toEqual({
      status: 'running',
      waiting: 'approval',
      activeDescendants: 2,
      hasRunningJobs: false,
    })
  })

  it('terminates cleanly when parentSessionId references form a cycle', () => {
    const sessions: readonly SessionActivitySummary[] = [
      row('a', { origin: 'subagent', parentSessionId: 'b', status: 'running' }),
      row('b', { origin: 'subagent', parentSessionId: 'a', status: 'idle' }),
    ]

    const activity = resolveSessionTreeActivity(sessions)
    expect(activity.get('a')?.status).toBe('running')
    expect(activity.get('b')?.status).toBe('running')
  })
})
