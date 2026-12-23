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
