import { describe, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ workspace: { isTrusted: true } }))
import {
  AppError,
  type BackendEvent,
  type DshBackend,
  type SessionDetail,
  type SubagentHistoryPage,
} from '@dsh-vscode/domain'
import type { AdvancedAgentUseCases } from '@dsh-vscode/application'
import { featureRequestSchema, featureResponsePayloadSchema } from '@dsh-vscode/webview-protocol'
import {
  AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH,
} from '@dsh-vscode/timeline'
import {
  AGENT_FLOW_CHILD_HISTORY_PAGE_SIZE,
  handleFlowFeatureRequest,
  projectSubagentFlowPage,
  type FlowFeatureDependencies,
} from './flow-feature-handler.js'
import {
  createFeatureRequestHandler,
  type FeatureRequestHandlerDependencies,
} from '../composition/feature-request-handler.js'

const childDetail = {
  id: 'child-1',
  workspaceId: 'workspace-1',
  title: 'Child task',
  blank: false,
  status: 'running',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  parentSessionId: 'parent-session',
  agentPreset: 'standard',
  configuration: {
    preset: 'standard',
    toolMode: 'native',
    permissionPreset: 'workspace-write',
    planMode: false,
    model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
  },
} as unknown as SessionDetail

const historyEvents: readonly { readonly sequence: number; readonly event: BackendEvent }[] = [
  {
    sequence: 1,
    event: { type: 'turn.started', sessionId: 'child-1', turn: 1, time: 1_000 },
  },
  {
    sequence: 2,
    event: {
      type: 'message.completed',
      sessionId: 'child-1',
      messageId: 'message-1',
      markdown: 'SECRET_RESPONSE_BODY',
      modelLabel: 'deepseek-chat',
      turn: 1,
      step: 1,
      time: 1_100,
    },
  },
  {
    sequence: 3,
    event: {
      type: 'tool.updated',
      sessionId: 'child-1',
      tool: {
        id: 'call-1',
        name: 'bash',
        category: 'execution',
        title: 'bash /home/private/secret.txt',
        status: 'completed',
        turn: 1,
        step: 1,
        startedAt: '2026-01-01T00:00:02.000Z',
        completedAt: '2026-01-01T00:00:02.500Z',
        inputSummary: 'SECRET_TOOL_INPUT',
        outputSummary: 'SECRET_TOOL_OUTPUT',
        metadata: { jobId: 'job-1', requestId: 'request-1' },
      },
    },
  },
  {
    sequence: 4,
    event: { type: 'turn.ended', sessionId: 'child-1', turn: 1, reason: 'completed', time: 1_500 },
  },
]

function page(overrides: Partial<SubagentHistoryPage> = {}): SubagentHistoryPage {
  return {
    events: historyEvents as SubagentHistoryPage['events'],
    hasMore: false,
    ...overrides,
  }
}

const payloadHistoryEvents: readonly { readonly sequence: number; readonly event: BackendEvent }[] = [
  { sequence: 1, event: { type: 'turn.started', sessionId: 'child-1', turn: 1, time: 1_000 } },
  {
    sequence: 2,
    event: {
      type: 'message.user',
      sessionId: 'child-1',
      messageId: 'user-1',
      markdown: 'Ask /home/private/secret.txt\r\nsecond line token=abc123',
      source: 'user',
    },
  },
  {
    sequence: 3,
    event: {
      type: 'message.completed',
      sessionId: 'child-1',
      messageId: 'assistant-1',
      markdown: 'Answer /home/private/out.txt\npassword=secret',
      reasoning: 'Reasoning\nline two token=xyz',
      modelLabel: 'deepseek-chat',
      turn: 1,
      step: 1,
      time: 1_100,
    },
  },
  {
    sequence: 4,
    event: {
      type: 'tool.updated',
      sessionId: 'child-1',
      tool: {
        id: 'call-1',
        name: 'read',
        category: 'filesystem',
        title: 'read /home/private/title.txt',
        status: 'failed',
        turn: 1,
        step: 1,
        startedAt: '2026-01-01T00:00:02.000Z',
        completedAt: '2026-01-01T00:00:02.500Z',
        inputSummary: 'INPUT /home/private/in.txt\npassword=abc',
        outputSummary: 'OUTPUT /home/private/out.txt',
        error: 'ERROR /home/private/err.txt',
        locations: [{ path: '/home/private/in.txt', line: 3 }],
        metadata: { jobId: 'job-1', requestId: 'req-1', providerRequestId: 'prov-1' },
      },
    },
  },
  {
    sequence: 5,
    event: {
      type: 'deliverables.presented',
      sessionId: 'child-1',
      turn: 1,
      callId: 'deliver-1',
      files: [],
    },
  },
  {
    sequence: 6,
    event: { type: 'turn.ended', sessionId: 'child-1', turn: 1, reason: 'completed', time: 1_500 },
  },
]

function payloadPage(overrides: Partial<SubagentHistoryPage> = {}): SubagentHistoryPage {
  return { events: payloadHistoryEvents as SubagentHistoryPage['events'], hasMore: false, ...overrides }
}

function payloadRequest(
  sourceId: string,
  requestId = 'flow-payload-1',
): {
  readonly type: 'flow.payload'
  readonly requestId: string
  readonly payload: { readonly sessionId: string; readonly sourceId: string }
} {
  return { type: 'flow.payload', requestId, payload: { sessionId: 'child-1', sourceId } }
}

function dependencies(
  overrides: {
    readonly parentOf?: string | undefined
    readonly history?: AdvancedAgentUseCases['listSubagentHistory']
    readonly requireCurrentWorkspaceSession?: () => Promise<SessionDetail>
  } = {},
): {
  readonly backend: DshBackend
  readonly listSubagentHistory: ReturnType<typeof vi.fn>
  readonly requireCurrentWorkspaceSession: ReturnType<typeof vi.fn>
  readonly deps: FlowFeatureDependencies
} {
  const parentOf = Object.hasOwn(overrides, 'parentOf') ? overrides.parentOf : 'parent-session'
  const backend = {
    subagents: { parentOf: () => parentOf },
  } as unknown as DshBackend
  const listSubagentHistory = vi.fn(overrides.history ?? (() => Promise.resolve(page({ beforeSequence: 1 }))))
  const requireCurrentWorkspaceSession = vi.fn(
    overrides.requireCurrentWorkspaceSession ?? (() => Promise.resolve(childDetail)),
  )
  return {
    backend,
    listSubagentHistory,
    requireCurrentWorkspaceSession,
    deps: {
      advancedUseCases: { listSubagentHistory },
      requireBackend: () => backend,
      requireCurrentWorkspaceSession,
    },
  }
}

describe('flow.read Host handler', () => {
  it('returns a bounded sanitised child projection using the existing reducer and builder', async () => {
    const { deps, listSubagentHistory } = dependencies()
    const request = {
      type: 'flow.read' as const,
      requestId: 'flow-1',
      payload: { sessionId: 'child-1' },
    }
    const result = featureResponsePayloadSchema.parse(
      await handleFlowFeatureRequest(request, new AbortController().signal, deps),
    )
    expect(listSubagentHistory).toHaveBeenCalledWith(
      'child-1',
      { pageSize: AGENT_FLOW_CHILD_HISTORY_PAGE_SIZE },
      expect.any(AbortSignal),
    )
    expect(result).toMatchObject({
      kind: 'agent.flow',
      projection: {
        truncated: false,
        agents: [
          {
            id: 'agent:child-1',
            parentId: 'agent:parent-session',
            name: 'standard',
            label: 'Child task',
            preset: 'standard',
            depth: 0,
            sourceId: 'child-1',
          },
        ],
      },
    })
    if (result.kind !== 'agent.flow') throw new Error('Expected agent flow')
    const projection = result.projection
    expect(projection.nodes.every((node) => node.agentId === 'agent:child-1')).toBe(true)
    expect(projection.nodes.find((node) => node.id === 'agent:child-1')).toMatchObject({
      label: 'Child task',
    })
    expect(projection.nodes.find((node) => node.kind === 'turn')).toMatchObject({
      startedAt: 1_000,
      endedAt: 1_500,
    })
    expect(projection.nodes.some((node) => node.kind === 'model' && node.label === 'deepseek-chat')).toBe(
      true,
    )
    expect(projection.nodes.some((node) => node.kind === 'tool' && node.label === 'bash')).toBe(true)
    const serialized = JSON.stringify(result)
    for (const secret of [
      'SECRET_RESPONSE_BODY',
      'SECRET_TOOL_INPUT',
      'SECRET_TOOL_OUTPUT',
      '/home/private/secret.txt',
      'job-1',
      'request-1',
    ])
      expect(serialized, secret).not.toContain(secret)
  })

  it('rejects an unloaded catalogue child and a foreign/non-descendant session', async () => {
    const missingCatalogue = dependencies({ parentOf: undefined })
    await expect(
      handleFlowFeatureRequest(
        { type: 'flow.read', requestId: 'flow-1', payload: { sessionId: 'foreign' } },
        new AbortController().signal,
        missingCatalogue.deps,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', retryable: true })
    expect(missingCatalogue.listSubagentHistory).not.toHaveBeenCalled()
    expect(missingCatalogue.requireCurrentWorkspaceSession).not.toHaveBeenCalled()

    const foreign = dependencies({
      requireCurrentWorkspaceSession: () =>
        Promise.reject(
          new AppError({ code: 'PERMISSION_DENIED', message: 'Wrong workspace', retryable: false }),
        ),
    })
    await expect(
      handleFlowFeatureRequest(
        { type: 'flow.read', requestId: 'flow-2', payload: { sessionId: 'child-1' } },
        new AbortController().signal,
        foreign.deps,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(foreign.listSubagentHistory).not.toHaveBeenCalled()
  })

  it('propagates malformed pages, unsupported history and cancelled reads as AppErrors', async () => {
    const malformed = dependencies({
      history: () =>
        Promise.resolve(
          page({
            events: [
              { sequence: -1, event: historyEvents[0]!.event },
            ] as unknown as SubagentHistoryPage['events'],
          }),
        ),
    })
    await expect(
      handleFlowFeatureRequest(
        { type: 'flow.read', requestId: 'flow-1', payload: { sessionId: 'child-1' } },
        new AbortController().signal,
        malformed.deps,
      ),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })

    const unavailable = dependencies({
      history: () =>
        Promise.reject(
          new AppError({ code: 'CAPABILITY_UNAVAILABLE', message: 'No history', retryable: false }),
        ),
    })
    await expect(
      handleFlowFeatureRequest(
        { type: 'flow.read', requestId: 'flow-2', payload: { sessionId: 'child-1' } },
        new AbortController().signal,
        unavailable.deps,
      ),
    ).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })

    const aborted = new AbortController()
    aborted.abort()
    await expect(
      handleFlowFeatureRequest(
        { type: 'flow.read', requestId: 'flow-3', payload: { sessionId: 'child-1' } },
        aborted.signal,
        dependencies().deps,
      ),
    ).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
  })

  it('marks truncation when the bounded page has more history', () => {
    const projection = projectSubagentFlowPage(
      'child-1',
      childDetail,
      page({ hasMore: true, beforeSequence: 1 }),
    )
    expect(projection.truncated).toBe(true)
    expect(projection.agents[0]?.id).toBe('agent:child-1')
  })

  it('propagates the structured child preset with a configuration fallback', async () => {
    const configOnlyDetail = {
      id: 'child-1',
      workspaceId: 'workspace-1',
      title: 'Child task',
      blank: false,
      status: 'running',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      parentSessionId: 'parent-session',
      configuration: {
        preset: 'superadmin',
        toolMode: 'native',
        permissionPreset: 'workspace-write',
        planMode: false,
        model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
      },
    } as unknown as SessionDetail
    const { deps } = dependencies({ requireCurrentWorkspaceSession: () => Promise.resolve(configOnlyDetail) })
    const result = featureResponsePayloadSchema.parse(
      await handleFlowFeatureRequest(
        { type: 'flow.read', requestId: 'flow-preset', payload: { sessionId: 'child-1' } },
        new AbortController().signal,
        deps,
      ),
    )
    expect(result).toMatchObject({
      kind: 'agent.flow',
      projection: {
        agents: [{ id: 'agent:child-1', name: 'superadmin', preset: 'superadmin' }],
      },
    })

    const preferred = projectSubagentFlowPage(
      'child-1',
      {
        title: 'Child task',
        agentPreset: 'admin',
        parentSessionId: 'parent-session',
        configuration: { preset: 'superadmin' },
      },
      page(),
    )
    expect(preferred.agents[0]).toMatchObject({ name: 'admin', label: 'Child task', preset: 'admin' })
  })

  it('is wired into the feature request dispatcher', async () => {
    const { deps, listSubagentHistory } = dependencies()
    const handler = createFeatureRequestHandler({
      backendService: { requireBackend: () => deps.requireBackend() },
      requireCurrentWorkspaceSession: deps.requireCurrentWorkspaceSession,
      advancedUseCases: deps.advancedUseCases,
    } as unknown as FeatureRequestHandlerDependencies)
    const result = await handler.handleFeatureRequest(
      featureRequestSchema.parse({
        type: 'flow.read',
        requestId: 'flow-dispatched',
        payload: { sessionId: 'child-1' },
      }),
      new AbortController().signal,
    )
    expect(featureResponsePayloadSchema.parse(result)).toMatchObject({
      kind: 'agent.flow',
      projection: { truncated: false },
    })
    expect(listSubagentHistory).toHaveBeenCalledOnce()
  })
})

describe('flow.payload Host handler', () => {
  it('returns bounded transcript payloads for user, assistant and tool timeline nodes', async () => {
    const { deps, listSubagentHistory } = dependencies({ history: () => Promise.resolve(payloadPage()) })
    const readPayload = async (sourceId: string): Promise<unknown> => {
      const request = payloadRequest(sourceId)
      return featureResponsePayloadSchema.parse(
        await handleFlowFeatureRequest(request, new AbortController().signal, deps),
      )
    }
    expect(await readPayload('user-1')).toEqual({
      kind: 'flow.payload',
      payload: {
        kind: 'message',
        role: 'user',
        markdown: 'Ask /home/private/secret.txt\nsecond line token=abc123',
        truncated: false,
      },
    })
    expect(await readPayload('assistant-1')).toEqual({
      kind: 'flow.payload',
      payload: {
        kind: 'message',
        role: 'assistant',
        markdown: 'Answer /home/private/out.txt\npassword=secret',
        reasoning: 'Reasoning\nline two token=xyz',
        truncated: false,
      },
    })
    expect(await readPayload('call-1')).toEqual({
      kind: 'flow.payload',
      payload: {
        kind: 'tool',
        input: 'INPUT /home/private/in.txt\npassword=abc',
        output: 'OUTPUT /home/private/out.txt',
        error: 'ERROR /home/private/err.txt',
        truncated: false,
      },
    })
    expect(await readPayload('deliverables:deliver-1')).toEqual({ kind: 'flow.payload' })

    const serialized = JSON.stringify([
      await readPayload('user-1'),
      await readPayload('assistant-1'),
      await readPayload('call-1'),
    ])
    for (const content of [
      '/home/private/secret.txt',
      'abc123',
      '/home/private/out.txt',
      'password=secret',
      'token=xyz',
      '/home/private/in.txt',
      'password=abc',
      '/home/private/err.txt',
    ])
      expect(serialized, content).toContain(content)
    for (const secret of [
      '/home/private/title.txt',
      'job-1',
      'req-1',
      'prov-1',
      'locations',
      'metadata',
      'inputSummary',
      'outputSummary',
      'providerRequestId',
    ])
      expect(serialized, secret).not.toContain(secret)
    expect(listSubagentHistory).toHaveBeenCalledWith(
      'child-1',
      { pageSize: AGENT_FLOW_CHILD_HISTORY_PAGE_SIZE },
      expect.any(AbortSignal),
    )
  })

  it('clips oversized payload fields and reports truncation', async () => {
    const longPage = {
      events: [
        {
          sequence: 1,
          event: {
            type: 'message.user',
            sessionId: 'child-1',
            messageId: 'user-long',
            markdown: 'm'.repeat(AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH + 20),
            source: 'user',
          },
        },
        {
          sequence: 2,
          event: {
            type: 'tool.updated',
            sessionId: 'child-1',
            tool: {
              id: 'call-long',
              name: 'bash',
              category: 'execution',
              title: 'bash',
              status: 'completed',
              inputSummary: 'i'.repeat(AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH + 20),
              metadata: {},
            },
          },
        },
      ],
    } as unknown as SubagentHistoryPage
    const { deps } = dependencies({ history: () => Promise.resolve(longPage) })
    const user = featureResponsePayloadSchema.parse(
      await handleFlowFeatureRequest(payloadRequest('user-long'), new AbortController().signal, deps),
    )
    expect(user).toMatchObject({ kind: 'flow.payload', payload: { kind: 'message', truncated: true } })
    if (user.kind !== 'flow.payload' || user.payload?.kind !== 'message')
      throw new Error('Expected message payload')
    expect(user.payload.markdown).toHaveLength(AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH)
    const tool = featureResponsePayloadSchema.parse(
      await handleFlowFeatureRequest(payloadRequest('call-long'), new AbortController().signal, deps),
    )
    expect(tool).toMatchObject({ kind: 'flow.payload', payload: { kind: 'tool', truncated: true } })
    if (tool.kind !== 'flow.payload' || tool.payload?.kind !== 'tool')
      throw new Error('Expected tool payload')
    expect(tool.payload.input).toHaveLength(AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH)
  })

  it('rejects unloaded catalogue children and foreign sessions before reading history', async () => {
    const missingCatalogue = dependencies({
      parentOf: undefined,
      history: () => Promise.resolve(payloadPage()),
    })
    await expect(
      handleFlowFeatureRequest(payloadRequest('user-1'), new AbortController().signal, missingCatalogue.deps),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', retryable: true })
    expect(missingCatalogue.requireCurrentWorkspaceSession).not.toHaveBeenCalled()
    expect(missingCatalogue.listSubagentHistory).not.toHaveBeenCalled()

    const foreign = dependencies({
      history: () => Promise.resolve(payloadPage()),
      requireCurrentWorkspaceSession: () =>
        Promise.reject(
          new AppError({ code: 'PERMISSION_DENIED', message: 'Wrong workspace', retryable: false }),
        ),
    })
    await expect(
      handleFlowFeatureRequest(payloadRequest('user-1'), new AbortController().signal, foreign.deps),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(foreign.listSubagentHistory).not.toHaveBeenCalled()
  })

  it('propagates malformed pages as PROTOCOL_ERROR and missing nodes as retryable errors', async () => {
    const malformed = dependencies({
      history: () =>
        Promise.resolve(
          page({
            events: [
              { sequence: -1, event: historyEvents[0]!.event },
            ] as unknown as SubagentHistoryPage['events'],
          }),
        ),
    })
    await expect(
      handleFlowFeatureRequest(payloadRequest('user-1'), new AbortController().signal, malformed.deps),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })

    const { deps, listSubagentHistory } = dependencies({ history: () => Promise.resolve(payloadPage()) })
    await expect(
      handleFlowFeatureRequest(payloadRequest('missing-node'), new AbortController().signal, deps),
    ).rejects.toMatchObject({ code: 'GENERATION_MISMATCH', retryable: true })
    expect(listSubagentHistory).toHaveBeenCalledOnce()
    expect(listSubagentHistory).toHaveBeenCalledWith(
      'child-1',
      { pageSize: AGENT_FLOW_CHILD_HISTORY_PAGE_SIZE },
      expect.any(AbortSignal),
    )
  })

  it('cancels on immediate abort, async abort/timeout and connection changes', async () => {
    const aborted = new AbortController()
    aborted.abort()
    await expect(
      handleFlowFeatureRequest(payloadRequest('user-1'), aborted.signal, dependencies().deps),
    ).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })

    const detailAbort = dependencies({
      requireCurrentWorkspaceSession: () =>
        Promise.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })),
    })
    await expect(
      handleFlowFeatureRequest(payloadRequest('user-1'), new AbortController().signal, detailAbort.deps),
    ).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })

    const historyTimeout = dependencies({
      history: () => Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })),
    })
    await expect(
      handleFlowFeatureRequest(payloadRequest('user-1'), new AbortController().signal, historyTimeout.deps),
    ).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })

    const base = dependencies({ history: () => Promise.resolve(payloadPage()) })
    let activeBackend = base.backend
    const switchedBackend = { subagents: { parentOf: () => 'parent-session' } } as unknown as DshBackend
    const changed = {
      ...base.deps,
      requireBackend: () => activeBackend,
      requireCurrentWorkspaceSession: () => {
        activeBackend = switchedBackend
        return Promise.resolve(childDetail)
      },
    }
    await expect(
      handleFlowFeatureRequest(payloadRequest('user-1'), new AbortController().signal, changed),
    ).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' })
    expect(base.listSubagentHistory).not.toHaveBeenCalled()
  })

  it('is wired into the feature request dispatcher with workspace trust', async () => {
    const { deps, listSubagentHistory } = dependencies({ history: () => Promise.resolve(payloadPage()) })
    const handler = createFeatureRequestHandler({
      backendService: { requireBackend: () => deps.requireBackend() },
      requireCurrentWorkspaceSession: deps.requireCurrentWorkspaceSession,
      advancedUseCases: deps.advancedUseCases,
    } as unknown as FeatureRequestHandlerDependencies)
    const result = await handler.handleFeatureRequest(
      featureRequestSchema.parse(payloadRequest('user-1', 'flow-payload-dispatched')),
      new AbortController().signal,
    )
    expect(featureResponsePayloadSchema.parse(result)).toEqual({
      kind: 'flow.payload',
      payload: {
        kind: 'message',
        role: 'user',
        markdown: 'Ask /home/private/secret.txt\nsecond line token=abc123',
        truncated: false,
      },
    })
    expect(listSubagentHistory).toHaveBeenCalledOnce()
  })
})
