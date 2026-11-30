/** dsh-v0.2.3-alpha.3 (841f76d3c51966375ebed9b25512ebce4ac02079), SessionSummary and SessionWireHeader. */
export const alpha233SessionList = {
  items: [
    { sessionId: 'root-fixture', cwd: '/fixture/workspace', updatedAt: 100, running: false, blank: false },
    {
      sessionId: 'side-fixture',
      parentSessionId: 'root-fixture',
      origin: 'side',
      cwd: '/fixture/workspace',
      updatedAt: 101,
      running: false,
      blank: false,
    },
    {
      sessionId: 'subagent-fixture',
      parentSessionId: 'root-fixture',
      origin: 'subagent',
      updatedAt: 102,
      running: false,
      blank: false,
    },
  ],
} as const

export const alpha233SideSnapshot = {
  type: 'snapshot',
  header: {
    version: 4,
    id: 'side-fixture',
    parentSession: 'root-fixture',
    origin: 'side',
    cwd: '/fixture/workspace',
    createdAt: 100,
    isSeeded: true,
  },
  cursor: -1,
  records: [],
  hasMore: false,
  projections: { asOfSeq: -1, values: {} },
} as const
