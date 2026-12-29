import { expect, it } from 'vitest'
import { Rc6SessionRepository } from '../src/repositories/session-repository.js'
import { Rc6WorkspaceRepository } from '../src/repositories/workspace-repository.js'
import { Alpha411VersionAdapter } from '../src/versions/alpha411/adapter.js'
import { Rc402VersionAdapter } from '../src/versions/rc402/adapter.js'
import type { Alpha402VersionAdapter } from '../src/versions/alpha402/adapter.js'
import { AlphaLoopbackApiClient } from '../src/versions/alpha/transport.js'
import {
  bodyText,
  endpoint,
  failureResponse,
  transportOptions,
  wrappedResponse,
} from './support/contract-harness.js'

// packages/account/{deepseek-account,deepseek-account-notifications}/src/index.ts
it.each([
  [Rc402VersionAdapter, 'account'],
  [Alpha411VersionAdapter, 'accountNotifications'],
] as const)('routes notification reads and writes without replay on %s', async (Version, service) => {
  const Base: typeof Alpha402VersionAdapter = Version
  class Adapter extends Base {
    public readonly accounts = this.createAccountLifecycleRepository.bind(this)
  }
  const client = { version: 'fixture', locale: 'en', timezoneOffsetSeconds: 0 }
  const requests: unknown[] = []
  const adapter = new Adapter(
    transportOptions((_url, init) => {
      requests.push(JSON.parse(bodyText(init)))
      if (requests.length > 2) return Promise.resolve(failureResponse(init, 'remote-access/denied'))
      return Promise.resolve(wrappedResponse(init, requests.length === 1 ? null : true))
    }),
  )
  const transport = adapter.createTransport(endpoint)
  try {
    if (!(transport instanceof AlphaLoopbackApiClient)) throw new Error('Expected an Alpha transport')
    const notices = adapter.accounts(transport).notifications
    await expect(notices.getNotifications(client)).resolves.toBeNull()
    await expect(notices.reportNotificationEvent('notice', 'displayed', client)).resolves.toBe(true)
    await expect(notices.reportNotificationEvent('notice', 'dismissed', client)).rejects.toMatchObject({
      retryable: false,
    })
    expect(requests).toMatchObject([
      { method: service + '/getNotifications', payload: { args: { client } } },
      ...['displayed', 'dismissed'].map((event) => ({
        method: service + '/reportNotificationEvent',
        payload: { args: { id: 'notice', event, client } },
      })),
    ])
  } finally {
    await transport.close()
  }
})

// dsh-v0.4.1-alpha.1 / c66d0951286d8351e85186dc50d660ae2703ba4c
// packages/api/{session,workspace}-controller/src/{types,commands}.ts
it('accepts direct step admission without requiring a queued identity or resending', async () => {
  const requests: unknown[] = []
  const transport = new Alpha411VersionAdapter(
    transportOptions((_url, init) => {
      requests.push(JSON.parse(bodyText(init)))
      return Promise.resolve(wrappedResponse(init, { accepted: true, admitted: true }))
    }),
  ).createTransport(endpoint)
  try {
    const sessions = new Rc6SessionRepository(transport, new Rc6WorkspaceRepository(transport))
    await sessions.sendPrompt(
      { sessionId: 'session-a', text: 'fixture', attachments: [], requestId: 'prompt-a' },
      'steer',
    )
    expect(requests).toMatchObject([
      { method: 'session/prompt', payload: { args: { request: { mode: 'steer', requestId: 'prompt-a' } } } },
    ])
  } finally {
    await transport.close()
  }
})

it('does not opt in to installation directory writes or expose a refused path', async () => {
  const requests: unknown[] = []
  const transport = new Alpha411VersionAdapter(
    transportOptions((_url, init) => {
      requests.push(JSON.parse(bodyText(init)))
      return Promise.resolve(
        failureResponse(init, 'workspace/installation-directory', 'private-host-path', {
          path: 'private-host-path',
        }),
      )
    }),
  ).createTransport(endpoint)
  try {
    const workspaces = new Rc6WorkspaceRepository(transport)
    const result = workspaces.create({ name: 'fixture', path: '/fixture' })
    await expect(result).rejects.toMatchObject({
      retryable: false,
      message: 'DSH updates replace files in the installation directory. Choose another workspace directory.',
    })
    expect(requests).toMatchObject([
      { method: 'workspace/create', payload: { args: { request: { path: '/fixture' } } } },
    ])
    expect(JSON.stringify(requests)).not.toContain('acceptInstallationDirectory')
  } finally {
    await transport.close()
  }
})
