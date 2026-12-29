import { mkdtemp, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { BackendEvent } from '@dsh-vscode/domain'

import { AlphaLoopbackApiClient } from '../../packages/dsh-adapter/src/versions/alpha/transport.js'
import { unwrapRpcResultValue } from '../../packages/dsh-adapter/src/versions/rc6/rpc.js'
import { canConnect, LIVE_TIMEOUT_MS, runtimePackageRoot, startManagedRuntime } from './harness.js'
import { dsh040Protocols } from '../dsh-040-versions.js'

const version = process.env.DSH_LIVE_RUNTIME_VERSION ?? ''
const protocols: Readonly<Record<string, string>> = {
  '0.3.0-alpha.1': 'alpha301',
  '0.3.0-rc.1': 'rc301',
  '0.3.0-rc.2': 'rc302',
  '0.3.0-rc.3': 'rc303',
  '0.3.0-rc.4': 'rc304',
  '0.3.0-rc.5': 'rc305',
  ...dsh040Protocols,
}
const enabled = process.env.DSH_LIVE_SMOKE === '1' && protocols[version] !== undefined

function approvalRememberProbe(moduleUrl: (name: string) => string): string {
  return `
import { TypertRemoteService } from ${moduleUrl('@deepseek-ai/dsh-typert-protocol')}
import { z } from ${moduleUrl('zod')}
export const inject = ['typert', 'userQuestions', 'agents']
export function apply(ctx) {
  const calls = new Map()
  class Probe extends TypertRemoteService {
    constructor(ctx) { super(ctx, 'alpha301Probe') }
    async invoke(request) {
      if (request.op === 'approvalRemember') {
        const agent = ctx.agents.get(request.sessionId) ?? (await ctx.agents.resume({ resumeSessionId: request.sessionId })).agent
        const controller = new AbortController()
        const state = { done: false, answer: null, failure: null }
        calls.set(request.callId, state)
        void ctx.userQuestions.ask({
          agent,
          signal: controller.signal,
          questions: [{
            id: 'fixture-remember-access',
            question: 'Allow fixture app?',
            detail: 'Fixture scope detail',
            options: [
              { label: 'Allow once' },
              { label: 'Reject' },
              { label: 'Always allow' },
              { label: 'Always reject' },
            ],
            intent: {
              kind: 'approval',
              approve: 'Allow once',
              reject: 'Reject',
              remember: { approve: 'Always allow', reject: 'Always reject' },
            },
          }],
        }).then(value => { state.answer = value; state.done = true }, error => { state.failure = String(error); state.done = true })
        return { started: true }
      }
      if (request.op === 'status') {
        const state = calls.get(request.callId)
        return { done: state?.done ?? false, answer: state?.answer ?? null, failure: state?.failure ?? null }
      }
      throw new Error('Unknown alpha301 probe operation')
    }
  }
  new Probe(ctx)
  ctx.typert.register({
    package: 'alpha301-live-probe',
    face: 'host',
    schemas: [],
    model: { services: [], events: [], objects: [] },
    invocations: [{
      id: 'alpha301-live-probe#invoke',
      service: 'alpha301Probe',
      namespace: 'alpha301Probe',
      method: 'invoke',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', wire: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: 'Request', create: () => z.record(z.string(), z.unknown()) } }],
      result: { mode: 'strict', typeSymbol: 'Result', create: () => z.record(z.string(), z.unknown()) },
    }],
  })
}
`
}

describe.skipIf(!enabled)('native chat preset and remembered approvals', () => {
  it(
    'discovers the built-in chat preset, reads agentPresetSelectable, and settles a 4-option remember approval',
    async () => {
      const executable = process.env.DSH_LIVE_RUNTIME
      if (executable === undefined) throw new Error('Select the exact DSH CLI entry.')
      const runtimeRequire = createRequire(path.join(runtimePackageRoot(executable), 'package.json'))
      const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-live-alpha301-'))
      let runtime: Awaited<ReturnType<typeof startManagedRuntime>> | undefined
      let transport: AlphaLoopbackApiClient | undefined
      let unsubscribe: (() => void) | undefined
      try {
        const plugin = path.join(home, 'alpha301-probe.mjs')
        const patchFile = path.join(home, 'alpha301.patch.yml')
        await writeFile(
          plugin,
          approvalRememberProbe((name) => JSON.stringify(pathToFileURL(runtimeRequire.resolve(name)).href)),
        )
        await writeFile(
          patchFile,
          `- insert:\n    - id: alpha301-live-probe\n      name: ${JSON.stringify(plugin.replaceAll('\\', '/'))}\n`,
        )
        runtime = await startManagedRuntime({ dshHome: home, patchFile, removeDshHomeOnStop: true })
        const { backend } = runtime
        expect(backend.connection.capabilities.protocolVersion).toBe(protocols[version])

        const roster = await backend.presets.list()
        expect(roster.presets.some((preset) => preset.id === 'chat')).toBe(true)
        if (protocols[version] === 'alpha411') {
          // Web's clean profile hides legacy standard (including its historical
          // cordis alias) and minimal. Display metadata is not a picker entry.
          const ids = roster.presets.map((preset) => preset.id)
          expect(ids).toContain('ptc')
          expect(ids).not.toContain('standard')
          expect(ids).not.toContain('cordis')
          expect(ids).not.toContain('minimal')
        }

        const workspace = await backend.workspaces.create({
          name: 'Alpha 0.3.0 fixture',
          path: runtime.snapshot.workspace,
        })
        const session = await backend.sessions.create({
          workspaceId: workspace.id,
          configuration: {
            preset: '',
            toolMode: 'native',
            permissionPreset: '',
            planMode: false,
            model: { providerId: '', modelId: '' },
          },
        })
        const detail = await backend.sessions.get(session.id)
        expect(detail.projection?.values.agentPresetSelectable).toBe(true)

        const events: BackendEvent[] = []
        unsubscribe = backend.events.subscribe((event) => events.push(event))
        backend.events.watchSession?.(session.id)
        await vi.waitFor(
          () =>
            expect(events).toContainEqual(
              expect.objectContaining({ type: 'session.subscribed', sessionId: session.id }),
            ),
          { timeout: 15_000 },
        )

        if (runtime.launchUrl === undefined) throw new Error('Missing isolated runtime login URL.')
        const login = await fetch(runtime.launchUrl, {
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        })
        const cookie = login.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .find((value) => value?.includes('='))
        if (cookie === undefined) throw new Error('The isolated login returned no credential.')
        transport = new AlphaLoopbackApiClient({
          endpoint: backend.connection.endpoint,
          fetch: globalThis.fetch,
          authCookie: () => cookie,
          requestTimeoutMs: 10_000,
          retryPolicy: { maximumAttempts: 1, baseDelayMs: 0, maximumDelayMs: 0 },
        })
        const callId = randomUUID()
        unwrapRpcResultValue(
          await transport.remoteRequest('alpha301Probe/invoke', {
            request: { op: 'approvalRemember', sessionId: session.id, callId },
          }),
          'alpha301 remember approval start',
        )
        await vi.waitFor(
          () =>
            expect(
              events.some(
                (event) =>
                  event.type === 'question.requested' && event.question.id === 'fixture-remember-access',
              ),
            ).toBe(true),
          { timeout: 10_000 },
        )
        const approval = events.findLast(
          (event): event is Extract<BackendEvent, { type: 'question.requested' }> =>
            event.type === 'question.requested' && event.question.id === 'fixture-remember-access',
        )!.question
        expect(approval.allowFreeText).toBe(false)
        expect(approval.choices?.map((choice) => choice.label)).toEqual([
          'Allow once',
          'Reject',
          'Always allow',
          'Always reject',
        ])
        await backend.interactions.respondToQuestion('fixture-remember-access', ['Always allow'], undefined, {
          sessionId: session.id,
          rpcId: approval.rpcId!,
        })
        await vi.waitFor(
          async () => {
            const status = unwrapRpcResultValue<Record<string, unknown>>(
              await transport!.remoteRequest('alpha301Probe/invoke', {
                request: { op: 'status', callId },
              }),
              'alpha301 remember approval status',
            )
            expect(status.answer).toMatchObject({
              answers: [{ id: 'fixture-remember-access', selected: ['Always allow'] }],
            })
          },
          { timeout: 10_000 },
        )
      } finally {
        unsubscribe?.()
        try {
          await transport?.close()
        } finally {
          if (runtime !== undefined) {
            await runtime.stop()
            expect(await canConnect(runtime.snapshot.port)).toBe(false)
          }
        }
      }
    },
    LIVE_TIMEOUT_MS,
  )
})
