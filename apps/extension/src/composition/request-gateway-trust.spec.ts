import { transcriptWindowFixture, sessionWatchFixture } from '../view/transcript-window.fixture.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError, type BackendEvent, type InteractionRepository } from '@dsh-vscode/domain'

// Exercise the real Adapter's remembered options without making the Extension
// TypeScript project import implementation files from another project.
const { Rc6InteractionRepository } = await vi.importActual<{
  Rc6InteractionRepository: new (transport: unknown) => InteractionRepository & {
    remember(event: BackendEvent): void
  }
}>('../../../../packages/dsh-adapter/src/repositories/interaction-repository.js')

const host = vi.hoisted(() => ({ isTrusted: true, commands: [] as string[], args: [] as unknown[][] }))

vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return host.isTrusted
    },
  },
  commands: {
    executeCommand: (command: string, ...args: unknown[]) => {
      host.commands.push(command)
      host.args.push(args)
      return Promise.resolve(undefined)
    },
  },
}))

import { createRequestGateway } from './request-handler.js'
import { WebviewSurfaceRegistry } from '../view/webview-surface-registry.js'

type Sent = {
  readonly type: string
  readonly requestId: string
  readonly ok: boolean
  readonly error?: { readonly code?: string }
}

function buildGateway(isTrusted: boolean): {
  gateway: ReturnType<typeof createRequestGateway>
  sent: Sent[]
  retries: number[]
  controls: string[]
  permissionOwnership: ReturnType<typeof vi.fn<() => Promise<void>>>
  questionOwnership: ReturnType<typeof vi.fn<() => Promise<void>>>
  goalOwnership: ReturnType<typeof vi.fn<() => Promise<string>>>
  replaceGoals: () => void
  replaceInteractionRepository: () => void
  reassignPermission: () => void
  reissuePermission: () => void
  replaceQuestion: () => void
} {
  host.isTrusted = isTrusted
  host.commands = []
  host.args = []
  const sent: Sent[] = []
  const retries: number[] = []
  const controls: string[] = []
  const permissionOwnership = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const questionOwnership = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const goalOwnership = vi.fn<() => Promise<string>>().mockResolvedValue('s1')
  let goals = {
    sessionForGoal: () => 's1',
    update: (_id: string, _update: unknown, _signal: AbortSignal, owner: string) => {
      controls.push('edit:' + owner)
      return Promise.resolve()
    },
  }
  const interactions = new Rc6InteractionRepository({})
  let currentInteractions = interactions
  const permission = (sessionId: string, rpcId: string): BackendEvent => ({
    type: 'permission.requested',
    request: {
      id: 'permission-owned',
      rpcId,
      sessionId,
      title: 'Run fixture tool',
      description: 'Pending fixture operation',
      risk: 'unknown',
      options: [
        { id: 'opaque-stop', label: 'Allow', kind: 'deny' },
        { id: 'deny', label: 'Deny', kind: 'allow-once' },
      ],
    },
  })
  interactions.remember(permission('s1', 'permission-wire'))
  const question = (rpcId: string): BackendEvent => ({
    type: 'question.requested',
    question: { id: 'q1', sessionId: 's1', rpcId, prompt: 'Fixture question', allowFreeText: true },
  })
  interactions.remember(question('first'))
  const gateway = createRequestGateway({
    postTo: (_surfaceId: string, message: unknown) => {
      sent.push(message as Sent)
      return Promise.resolve(true)
    },
    postEvent: () => Promise.resolve(true),
    postEventTo: () => Promise.resolve(true),
    surfaces: new WebviewSurfaceRegistry(),
    transcript: transcriptWindowFixture(),
    sessionWatch: sessionWatchFixture(),
    post: (message: unknown) => {
      sent.push(message as Sent)
      return Promise.resolve(true)
    },
    diagnostics: { log: () => {}, show: () => {}, recentEvents: () => [] },
    context: {
      extensionUri: { fsPath: '/extension' },
      subscriptions: [],
      workspaceState: { update: () => Promise.resolve() },
    },
    currentWorkspaceFolders: () => [{ uri: { fsPath: '/project' }, name: 'project', index: 0 }],
    reconnect: (signal?: AbortSignal) => {
      retries.push(signal === undefined ? 0 : 1)
      return Promise.resolve({ connected: true })
    },
    requireCurrentWorkspaceSession: () => Promise.resolve({ id: 's1' }),
    requireOwnedQuestion: questionOwnership,
    requireOwnedPermission: permissionOwnership,
    requireOwnedGoal: goalOwnership,
    backendService: { requireBackend: () => ({ interactions: currentInteractions, goals }) },
    advancedUseCases: {
      clearGoal: (_id: string, _signal: AbortSignal, owner: string) => {
        controls.push('clear:' + owner)
        return Promise.resolve()
      },
    },
    sessionUseCases: {
      cancel: (id: string) => {
        controls.push(`cancel:${id}`)
        return Promise.resolve()
      },
    },
    interactionUseCases: {
      respondToPermission: (id: string, optionId: string) => {
        controls.push(`permission:${id}:${optionId}`)
        return Promise.resolve()
      },
      respondToQuestion: (id: string) => {
        controls.push(`answer:${id}`)
        return Promise.resolve()
      },
      cancelQuestion: (id: string) => {
        controls.push(`question:${id}`)
        return Promise.resolve()
      },
    },
  } as never)
  return {
    gateway,
    sent,
    retries,
    controls,
    permissionOwnership,
    questionOwnership,
    goalOwnership,
    replaceGoals: () => {
      goals = { ...goals }
    },
    replaceInteractionRepository: () => {
      currentInteractions = new Rc6InteractionRepository({})
      currentInteractions.remember(permission('s1', 'new-connection'))
    },
    reassignPermission: () => currentInteractions.remember(permission('s2', 'new-session')),
    reissuePermission: () => {
      currentInteractions.remember({ type: 'connection.lost', reason: 'Fixture reconnect' })
      currentInteractions.remember(permission('s1', 'permission-wire'))
    },
    replaceQuestion: () => {
      currentInteractions.remember({ type: 'question.resolved', sessionId: 's1', questionRpcId: 'first' })
      currentInteractions.remember(question('replacement'))
    },
  }
}

const envelope = (type: string, requestId: string): unknown => ({
  protocolVersion: 1,
  message: { type, requestId },
})

describe('request gateway workspace trust refusal', () => {
  let context: ReturnType<typeof buildGateway>

  beforeEach(() => {
    context = buildGateway(false)
  })

  it('refuses a trust-required route in an untrusted workspace without running the editor command', async () => {
    await context.gateway.router.handle(envelope('settings.openKeyboardShortcuts', 'r1'))

    expect(context.sent).toHaveLength(1)
    expect(context.sent[0]?.ok).toBe(false)
    expect(context.sent[0]?.error?.code).toBe('PERMISSION_DENIED')
    expect(host.commands).toEqual([])
  })

  it('still lets an untrusted workspace retry a connection so it can attach to a running host', async () => {
    await context.gateway.router.handle(envelope('connection.retry', 'r2'))

    expect(context.retries).toEqual([1])
    expect(context.sent[0]?.ok).toBe(true)
    expect(context.sent[0]?.error).toBeUndefined()
  })

  it('runs the same trust-required route once the workspace is trusted', async () => {
    const trusted = buildGateway(true)
    await trusted.gateway.router.handle(envelope('settings.openKeyboardShortcuts', 'r3'))

    expect(host.commands).toEqual(['workbench.action.openGlobalKeybindings'])
    expect(trusted.sent[0]?.ok).toBe(true)
  })

  it('opens VS Code settings filtered to the requested extension section', async () => {
    const trusted = buildGateway(true)
    await trusted.gateway.router.handle({
      protocolVersion: 1,
      message: {
        type: 'settings.openExtensionSettings',
        requestId: 'r4',
        payload: { section: 'checkpoints' },
      },
    })
    await trusted.gateway.router.handle(envelope('settings.openExtensionSettings', 'r5'))

    expect(host.commands).toEqual(['workbench.action.openSettings', 'workbench.action.openSettings'])
    expect(host.args).toEqual([['dsh.checkpoints'], ['@ext:jabofish.jabodsh']])
    expect(trusted.sent.every((message) => message.ok === true)).toBe(true)
  })

  it.each(['goal.update', 'goal.clear'] as const)(
    'keeps %s bound to the initiating view after asynchronous checks',
    async (type) => {
      const trusted = buildGateway(true)
      const { sessionNavigation } = trusted.gateway
      sessionNavigation.select('s1', 'editor')
      const submit = (requestId: string): Promise<void> =>
        trusted.gateway.router.handle(
          {
            protocolVersion: 1,
            message: {
              type,
              requestId,
              payload: {
                goalId: 'shared',
                sessionId: 's1',
                ...(type === 'goal.update' ? { title: 'Only original' } : {}),
              },
            },
          },
          'editor',
        )
      trusted.goalOwnership.mockImplementationOnce(() => {
        sessionNavigation.select('fork', 'editor')
        return Promise.resolve('s1')
      })
      await submit('moved')
      trusted.goalOwnership.mockImplementationOnce(() => {
        sessionNavigation.select('s1', 'editor')
        return Promise.resolve('s1')
      })
      await submit('not-selected-at-start')
      trusted.goalOwnership.mockImplementationOnce(() => {
        trusted.replaceGoals()
        return Promise.resolve('s1')
      })
      await submit('reconnected')
      trusted.goalOwnership.mockImplementationOnce(() => {
        host.isTrusted = false
        return Promise.resolve('s1')
      })
      await submit('revoked')
      expect(trusted.controls).toEqual([])
      expect(trusted.sent.map((reply) => reply.error?.code)).toEqual([
        'RESOURCE_NOT_OWNED',
        'RESOURCE_NOT_OWNED',
        'RESOURCE_NOT_OWNED',
        'PERMISSION_DENIED',
      ])
      host.isTrusted = true
      await submit('current')
      expect(trusted.goalOwnership).toHaveBeenLastCalledWith('shared', expect.any(AbortSignal), 's1')
      expect(trusted.controls).toEqual([type === 'goal.update' ? 'edit:s1' : 'clear:s1'])
      expect(trusted.sent.at(-1)?.ok).toBe(true)
    },
  )

  it('rejects a question mutation if its repository is replaced during ownership validation', async () => {
    context.questionOwnership.mockImplementationOnce(() => {
      context.replaceInteractionRepository()
      return Promise.resolve()
    })
    const identity = { sessionId: 's1', rpcId: 'rpc-old' }
    await context.gateway.router.handle({
      protocolVersion: 1,
      message: {
        type: 'interaction.question.cancel',
        requestId: 'stale',
        payload: { questionId: 'same', identity },
      },
    })
    expect(context.questionOwnership).toHaveBeenCalledWith('same', expect.any(AbortSignal), identity)
    expect(context.sent[0]?.error?.code).toBe('STALE_INTERACTION')
    expect(context.controls).toEqual([])
  })

  it('rechecks trust for an answer after ownership validation and leaves cancellation available', async () => {
    const trusted = buildGateway(true)
    trusted.questionOwnership.mockImplementationOnce(() => {
      host.isTrusted = false
      return Promise.resolve()
    })
    const payload = { questionId: 'q1', identity: { sessionId: 's1', rpcId: 'first' } }
    await trusted.gateway.router.handle({
      protocolVersion: 1,
      message: {
        type: 'interaction.question.respond',
        requestId: 'answer',
        payload: { ...payload, response: 'proceed' },
      },
    })
    await trusted.gateway.router.handle({
      protocolVersion: 1,
      message: { type: 'interaction.question.cancel', requestId: 'cancel', payload },
    })
    expect(trusted.sent[0]?.error?.code).toBe('PERMISSION_DENIED')
    expect(trusted.sent[1]?.ok).toBe(true)
    expect(trusted.controls).toEqual(['question:q1'])
  })

  it('forwards explicit stop and question cancellation after workspace trust is revoked', async () => {
    for (const [type, payload] of [
      ['session.cancel', { sessionId: 's1' }],
      ['interaction.question.cancel', { questionId: 'q1' }],
    ] as const)
      await context.gateway.router.handle({
        protocolVersion: 1,
        message: { type, requestId: type, payload },
      })
    expect(context.controls).toEqual(['cancel:s1', 'question:q1'])
    expect(context.sent.map((entry) => entry.ok)).toEqual([true, true])
  })

  const permissionResponse = (optionId: string): unknown => ({
    protocolVersion: 1,
    message: {
      type: 'interaction.permission.respond',
      requestId: `permission-${optionId}`,
      payload: { interactionId: 'permission-owned', optionId },
    },
  })

  it.each(['replaceInteractionRepository', 'reassignPermission', 'reissuePermission'] as const)(
    'does not pass a previous permission choice across %s during ownership validation',
    async (change) => {
      const trusted = buildGateway(true)
      trusted.permissionOwnership.mockImplementationOnce(() => {
        trusted[change]()
        return Promise.resolve()
      })
      await trusted.gateway.router.handle(permissionResponse('deny'))
      expect(trusted.sent[0]?.error?.code).toBe('STALE_INTERACTION')
      expect(trusted.controls).toEqual([])
    },
  )

  it.each(['interaction.question.respond', 'interaction.question.cancel'] as const)(
    'does not apply an item-only %s to a different live batch',
    async (type) => {
      const trusted = buildGateway(true)
      trusted.questionOwnership.mockImplementationOnce(() => {
        trusted.replaceQuestion()
        return Promise.resolve()
      })
      await trusted.gateway.router.handle({
        protocolVersion: 1,
        message: {
          type,
          requestId: 'old-card',
          payload: {
            questionId: 'q1',
            ...(type === 'interaction.question.respond' ? { response: 'answer' } : {}),
          },
        },
      })
      expect(trusted.sent[0]?.error?.code).toBe('STALE_INTERACTION')
      expect(trusted.controls).toEqual([])
    },
  )

  it('admits an explicit denial after trust revocation using the actual Adapter option kind', async () => {
    await context.gateway.router.handle(permissionResponse('opaque-stop'))
    expect(context.sent[0]?.ok).toBe(true)
    expect(context.controls).toEqual(['permission:permission-owned:opaque-stop'])
  })

  it.each(['deny', 'missing'])(
    'refuses an allowance or unknown option %s despite a deny label or ID',
    async (optionId) => {
      await context.gateway.router.handle(permissionResponse(optionId))
      expect(context.sent[0]?.error?.code).toBe('PERMISSION_DENIED')
      expect(context.controls).toEqual([])
    },
  )

  it('retains ownership validation before sending a denial', async () => {
    context.permissionOwnership.mockRejectedValueOnce(
      new AppError({
        code: 'PERMISSION_DENIED',
        message: 'Not owned by this workspace.',
        retryable: false,
      }),
    )
    await context.gateway.router.handle(permissionResponse('opaque-stop'))
    expect(context.sent[0]?.error?.code).toBe('PERMISSION_DENIED')
    expect(context.controls).toEqual([])
  })

  it('allows the selected allowance in a trusted workspace', async () => {
    const trusted = buildGateway(true)
    await trusted.gateway.router.handle(permissionResponse('deny'))
    expect(trusted.sent[0]?.ok).toBe(true)
    expect(trusted.controls).toEqual(['permission:permission-owned:deny'])
  })

  it('rechecks trust after the asynchronous ownership lookup', async () => {
    const trusted = buildGateway(true)
    trusted.permissionOwnership.mockImplementationOnce(() => {
      host.isTrusted = false
      return Promise.resolve()
    })
    await trusted.gateway.router.handle(permissionResponse('deny'))
    expect(trusted.sent[0]?.error?.code).toBe('PERMISSION_DENIED')
    expect(trusted.controls).toEqual([])
  })
})
