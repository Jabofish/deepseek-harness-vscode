/**
 * Sanitised upstream contract fixtures pinned to tag `dsh-v0.3.0-alpha.1`,
 * commit `741a7ae1a55f760398cf93ae3fd9dbd97cb07e90`:
 * - `packages/core/session/src/types.ts` (`SessionOrigin`, `SessionHeader`)
 * - `packages/session/session-format-v3-to-v4/src/codec.ts` (`splitV4Origin`)
 * - `packages/api/session-controller/src/list.ts` (`SessionSummary`)
 * - `packages/session/working-directory/src/index.ts` (`workspace-root/change`)
 * - `packages/context/latest-reminder/src/index.ts` (`latest-reminder` `UserMessage`)
 * - `packages/interaction/user-questions/src/types.ts` (`AskUserQuestionIntent`)
 */

export const alpha301SessionList = {
  items: [
    {
      sessionId: 'root-fixture',
      cwd: '/fixture/workspace',
      updatedAt: 100,
      running: false,
      blank: false,
      agentAvailable: true,
    },
    {
      sessionId: 'rewind-fixture',
      parentSessionId: 'root-fixture',
      origin: 'rewind',
      cwd: '/fixture/workspace',
      updatedAt: 103,
      running: false,
      blank: false,
      agentAvailable: true,
    },
    {
      sessionId: 'side-fixture',
      parentSessionId: 'root-fixture',
      origin: 'side',
      cwd: '/fixture/workspace',
      updatedAt: 101,
      running: false,
      blank: false,
      agentAvailable: true,
    },
    {
      sessionId: 'subagent-fixture',
      parentSessionId: 'root-fixture',
      origin: 'subagent',
      updatedAt: 102,
      running: false,
      blank: false,
      agentAvailable: true,
    },
  ],
} as const

export const alpha301RewindSnapshot = {
  type: 'snapshot',
  header: {
    version: 4,
    id: 'rewind-fixture',
    parentSession: 'root-fixture',
    origin: 'rewind',
    cwd: '/fixture/workspace',
    createdAt: 103,
    isSeeded: true,
  },
  cursor: 1,
  records: [
    {
      type: 'event',
      event: {
        type: 'workspace-root/change',
        seq: 0,
        time: 104,
        data: {
          cwd: '/fixture/workspace/subdir',
          host: { id: 'fixture-host', cwd: '/remote/fixture/workdir' },
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'user/message',
        seq: 1,
        time: 105,
        surfaceOp: 'append',
        data: {
          id: 'msg-reminder',
          role: 'user',
          content: [{ type: 'text', text: '<system-reminder>\n2026-12-12\n</system-reminder>' }],
          source: {
            kind: 'latest-reminder',
            form: 'snapshot',
            sections: [{ name: 'latest-reminder', text: '2026-12-12' }],
          },
        },
      },
    },
  ],
  hasMore: false,
  projections: {
    asOfSeq: 1,
    values: {
      workingDirectory: '/fixture/workspace/subdir',
      workingDirectoryHost: { id: 'fixture-host', cwd: '/remote/fixture/workdir' },
      agentPresetSelectable: true,
    },
  },
} as const

export const alpha301BlockingApprovalRememberFrame = {
  type: 'question/requested',
  sessionId: 'rewind-fixture',
  rpcId: 'approval-remember-1',
  questions: [
    {
      id: 'cua-app-access',
      question: 'Allow application access?',
      detail: 'Control fixture application',
      options: [
        { label: 'Allow for this session' },
        { label: 'Deny' },
        { label: 'Always allow' },
        { label: 'Always deny' },
      ],
      intent: {
        kind: 'approval',
        approve: 'Allow for this session',
        reject: 'Deny',
        remember: { approve: 'Always allow', reject: 'Always deny' },
        subject: { name: 'FixtureApp', icon: 'https://private.invalid/icon.png' },
        display: {
          question: { en: 'Allow FixtureApp?' },
          detail: { en: 'Fixture detail' },
          approve: { en: 'Allow once' },
        },
      },
    },
  ],
} as const
