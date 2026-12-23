/**
 * Sanitised timestamp fixtures for the shared rc.6-family Session event mapper.
 *
 * Sources:
 * - Turn envelopes: DSH `0.1.0-rc.6`, pinned Host API commit
 *   `47f943859bef60e4160492346772ded9b24f765a`
 *   (`packages/host/apiproxy/src/api/events.ts`, `session/event` rows with
 *   `{ type, seq, time, data }`).
 * - Workflow records: `@deepseek-ai/dsh-tool-workflow` recorder shapes copied
 *   from the installed `0.1.6-alpha.1` host (`tool-workflow/run-start`,
 *   `agent-start`, `agent-end`, `run-end`; see `workflow-wire.spec.ts`).
 * - Agent Team records: `0.1.0-rc.8` Agent Teams event family
 *   (`team/member`, `team/task`, `team/message/queued`,
 *   `team/message/delivered`, envelope versions 1 and 2).
 * - PTC dispatch records: sanitized `tool/ptc-dispatch-start` /
 *   `tool/ptc-dispatch` and legacy `tool/code-dispatch*` shapes carrying
 *   `subCallId`, `parentCallId` and `name` with optional envelope `time`.
 *
 * Every id, label, time and message body below is invented and safe to share.
 */
export interface TimestampFixtureCase {
  readonly name: string
  readonly value: Record<string, unknown>
  readonly time: number
}

export const AGENT_FLOW_TIMESTAMP_EVENTS: readonly TimestampFixtureCase[] = [
  {
    name: 'turn/start',
    value: { sessionId: 'session-1', time: 1_000, data: { turn: 1 } },
    time: 1_000,
  },
  {
    name: 'turn/end',
    value: {
      sessionId: 'session-1',
      time: 2_000,
      data: { turn: 1, reason: { kind: 'completed' } },
    },
    time: 2_000,
  },
  {
    name: 'tool-workflow/run-start',
    value: { sessionId: 'session-1', time: 3_000, data: { runId: 'run-1', name: 'audit' } },
    time: 3_000,
  },
  {
    name: 'tool-workflow/agent-start',
    value: {
      sessionId: 'session-1',
      time: 3_100,
      data: {
        runId: 'run-1',
        seq: 1,
        label: 'check adapter',
        phase: 'scan',
        childId: 'child-1',
      },
    },
    time: 3_100,
  },
  {
    name: 'tool-workflow/agent-end',
    value: {
      sessionId: 'session-1',
      time: 3_200,
      data: { runId: 'run-1', seq: 1, outcome: 'completed' },
    },
    time: 3_200,
  },
  {
    name: 'tool-workflow/run-end',
    value: {
      sessionId: 'session-1',
      time: 3_300,
      data: { runId: 'run-1', stopReason: 'completed' },
    },
    time: 3_300,
  },
  {
    name: 'team/member',
    value: {
      sessionId: 'session-1',
      time: 4_000,
      data: {
        version: 1,
        teamId: 'team-1',
        member: { id: 'member-1', name: 'Planner', phase: 'active' },
      },
    },
    time: 4_000,
  },
  {
    name: 'team/task',
    value: {
      sessionId: 'session-1',
      time: 4_100,
      data: {
        version: 1,
        teamId: 'team-1',
        task: {
          id: 'task-1',
          subject: 'Verify timestamp mapping',
          status: 'in_progress',
          ownerId: 'member-1',
          blockedBy: [],
          writeScopes: [],
        },
      },
    },
    time: 4_100,
  },
  {
    name: 'team/message/queued',
    value: {
      sessionId: 'session-1',
      time: 4_200,
      data: {
        version: 1,
        teamId: 'team-1',
        message: {
          id: 'message-1',
          senderName: 'Planner',
          targetId: 'member-1',
          delivery: 'wakeup',
          content: [{ type: 'text', text: 'Fixture peer message' }],
        },
      },
    },
    time: 4_200,
  },
  {
    name: 'team/message/delivered',
    value: {
      sessionId: 'session-1',
      time: 4_300,
      data: { version: 1, teamId: 'team-1', messageId: 'message-1', targetId: 'member-1' },
    },
    time: 4_300,
  },
]

export const AGENT_FLOW_TIMELESS_EVENTS: readonly {
  readonly name: string
  readonly value: Record<string, unknown>
}[] = [
  { name: 'turn/start', value: { sessionId: 'session-1', data: { turn: 1 } } },
  {
    name: 'turn/end',
    value: { sessionId: 'session-1', data: { turn: 1, reason: { kind: 'completed' } } },
  },
  { name: 'turn/start', value: { sessionId: 'session-1', time: -1, data: { turn: 1 } } },
  { name: 'turn/start', value: { sessionId: 'session-1', time: 1.5, data: { turn: 1 } } },
  {
    name: 'turn/end',
    value: { sessionId: 'session-1', time: 'not-a-time', data: { turn: 1, reason: { kind: 'completed' } } },
  },
  {
    name: 'tool-workflow/run-start',
    value: { sessionId: 'session-1', data: { runId: 'run-1', name: 'audit' } },
  },
  {
    name: 'tool-workflow/agent-start',
    value: {
      sessionId: 'session-1',
      time: 1.5,
      data: { runId: 'run-1', seq: 1, label: 'check adapter', childId: 'child-1' },
    },
  },
  {
    name: 'tool-workflow/run-end',
    value: { sessionId: 'session-1', time: 'not-a-time', data: { runId: 'run-1', stopReason: 'completed' } },
  },
  {
    name: 'team/member',
    value: {
      sessionId: 'session-1',
      data: {
        version: 1,
        teamId: 'team-1',
        member: { id: 'member-1', name: 'Planner', phase: 'active' },
      },
    },
  },
]

export const AGENT_FLOW_HISTORY_FIXTURE = {
  events: [
    { event: { type: 'turn/start', seq: 1, time: 1_000, data: { turn: 1 } } },
    {
      event: {
        type: 'tool-workflow/run-start',
        seq: 2,
        time: 3_000,
        data: { runId: 'run-1', name: 'audit' },
      },
    },
    {
      event: {
        type: 'team/member',
        seq: 3,
        time: 4_000,
        data: {
          version: 1,
          teamId: 'team-1',
          member: { id: 'member-1', name: 'Planner', phase: 'active' },
        },
      },
    },
  ],
  hasMore: false,
} as const

export interface PtcToolTimestampFixtureCase {
  readonly name: string
  readonly value: Record<string, unknown>
  readonly time: number
  readonly field: 'startedAt' | 'completedAt'
}

export const AGENT_FLOW_PTC_TOOL_TIMESTAMP_EVENTS: readonly PtcToolTimestampFixtureCase[] = [
  {
    name: 'tool/ptc-dispatch-start',
    value: {
      sessionId: 'session-1',
      time: 5_000,
      data: {
        subCallId: 'call-parent:ptc:1',
        parentCallId: 'call-parent',
        name: 'bash',
      },
    },
    time: 5_000,
    field: 'startedAt',
  },
  {
    name: 'tool/ptc-dispatch',
    value: {
      sessionId: 'session-1',
      time: 5_200,
      data: {
        subCallId: 'call-parent:ptc:1',
        parentCallId: 'call-parent',
        name: 'bash',
      },
    },
    time: 5_200,
    field: 'completedAt',
  },
  {
    name: 'tool/code-dispatch-start',
    value: {
      sessionId: 'session-1',
      time: 5_400,
      data: {
        subCallId: 'call-parent:ptc:2',
        parentCallId: 'call-parent',
        name: 'grep',
      },
    },
    time: 5_400,
    field: 'startedAt',
  },
  {
    name: 'tool/code-dispatch',
    value: {
      sessionId: 'session-1',
      time: 5_600,
      data: {
        subCallId: 'call-parent:ptc:2',
        parentCallId: 'call-parent',
        name: 'grep',
      },
    },
    time: 5_600,
    field: 'completedAt',
  },
]

export const AGENT_FLOW_PTC_TOOL_TIMELESS_EVENTS: readonly {
  readonly name: string
  readonly value: Record<string, unknown>
  readonly field: 'startedAt' | 'completedAt'
}[] = [
  {
    name: 'tool/ptc-dispatch-start',
    value: {
      sessionId: 'session-1',
      data: { subCallId: 'call-parent:ptc:1', parentCallId: 'call-parent', name: 'bash' },
    },
    field: 'startedAt',
  },
  {
    name: 'tool/ptc-dispatch',
    value: {
      sessionId: 'session-1',
      time: 'not-a-time',
      data: { subCallId: 'call-parent:ptc:1', parentCallId: 'call-parent', name: 'bash' },
    },
    field: 'completedAt',
  },
  {
    name: 'tool/code-dispatch-start',
    value: {
      sessionId: 'session-1',
      time: 1.5,
      data: { subCallId: 'call-parent:ptc:2', parentCallId: 'call-parent', name: 'grep' },
    },
    field: 'startedAt',
  },
  {
    name: 'tool/code-dispatch',
    value: {
      sessionId: 'session-1',
      data: { subCallId: 'call-parent:ptc:2', parentCallId: 'call-parent', name: 'grep' },
    },
    field: 'completedAt',
  },
]
