import { describe, expect, it, vi } from 'vitest'
import { validAlpha171SessionEvent } from '../src/versions/alpha171/session-wire.js'
import { alpha301SessionProfile } from '../src/versions/alpha301/session-wire.js'
import { AlphaLoopbackApiClient } from '../src/versions/alpha/transport.js'
import { endpoint, transportOptions } from './support/contract-harness.js'
import { FakeWebSocket } from './support/fake-web-socket.js'
import { Alpha401VersionAdapter, alpha401SessionProfile } from '../src/versions/alpha401/adapter.js'
import { projectWorkspaceFrame } from '../src/versions/alpha401/workspace-wire.js'
import { baseline, changed, environment, workspace } from './fixtures/alpha401-contract.js'

describe('alpha401 workspace environments', () => {
  it('admits the new durable reference only on the new profile and hides the identity', () => {
    expect(validAlpha171SessionEvent(changed, alpha401SessionProfile)).toBe(true)
    expect(validAlpha171SessionEvent(changed, alpha301SessionProfile)).toBe(false)
    expect(alpha401SessionProfile.normalizeEvent?.(changed)).toEqual({
      type: 'system/message',
      seq: 1,
      time: 100,
      data: {},
    })
    for (const data of [{ id: ' ' }, { id: 1 }, { id: 'a', path: '/other' }])
      expect(validAlpha171SessionEvent({ ...changed, data }, alpha401SessionProfile)).toBe(false)
  })
  it.each(['baseline', 'replace'])('binds the main directory and drops secondary paths from %s', (type) => {
    const frame = projectWorkspaceFrame({ type, value: baseline })
    expect(frame).toMatchObject({ type, value: { items: [{ path: '/project' }] } })
    expect(JSON.stringify(frame)).not.toContain('/secondary')
    const other = { ...workspace, workspaceId: 'project-b', defaultEnvironmentId: 'env-b', path: '/other' }
    const second = { ...environment, environmentId: 'env-b', resources: [{ kind: 'dir', path: '/other' }] }
    const pair = { ...baseline, items: [workspace, other], environments: [environment, second] }
    expect(projectWorkspaceFrame({ type, value: pair })).toMatchObject({ value: { items: pair.items } })
    for (const value of [
      { ...pair, items: [workspace, { ...other, workspaceId: workspace.workspaceId }] },
      { ...pair, environments: [second, environment] },
      {
        ...pair,
        items: [workspace, { ...workspace, workspaceId: other.workspaceId }],
        environments: [environment, environment],
      },
    ])
      expect(() => projectWorkspaceFrame({ type, value })).toThrow(
        expect.objectContaining({ code: 'PROTOCOL_ERROR' }),
      )
    for (const environments of [
      [],
      [null],
      [{ ...environment, environmentId: 'other' }],
      [{ ...environment, resources: [] }],
      [{ ...environment, resources: [...environment.resources].reverse() }],
      [{ ...environment, resources: [...environment.resources, { kind: 'dir', path: 'relative' }] }],
    ])
      expect(() => projectWorkspaceFrame({ type, value: { ...baseline, environments } })).toThrow(
        expect.objectContaining({ code: 'PROTOCOL_ERROR' }),
      )
  })
  it('turns registry changes into invalidations without exposing directory resources', () => {
    expect(projectWorkspaceFrame({ type: 'environment', environment })).toEqual({ type: 'environment' })
    expect(projectWorkspaceFrame({ type: 'environmentRemoved', environmentId: 'env-a' })).toEqual({
      type: 'environmentRemoved',
    })
    expect(projectWorkspaceFrame({ type: 'upsert', workspace })).toEqual({
      type: 'upsert',
      workspace: { workspaceId: 'project-a' },
    })
    expect(() =>
      projectWorkspaceFrame({ type: 'upsert', workspace: { ...workspace, workspaceId: ' ' } }),
    ).toThrow()
    expect(() => projectWorkspaceFrame({ type: 'environmentRemoved' })).toThrow()
  })
})

it('keeps pins and archives in sync through environment changes and access replacements', async () => {
  const transport = new Alpha401VersionAdapter({
    ...transportOptions(globalThis.fetch),
    webSocket: FakeWebSocket,
  }).createTransport(endpoint)
  if (!(transport instanceof AlphaLoopbackApiClient)) throw new Error('Expected alpha transport')
  const controller = new AbortController()
  try {
    const iterator = transport.openWorkspaceStream(controller.signal)[Symbol.asyncIterator]()
    const first = iterator.next()
    const socket = FakeWebSocket.instances.at(-1)!
    socket.open()
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(0))
    const { streamId } = JSON.parse(socket.sent[0]!) as { streamId: string }
    const send = (value: unknown): void => socket.message({ type: 'item', streamId, value })
    send({ type: 'baseline', value: baseline })
    expect((await first).value).toEqual({ type: 'host/workspace-changed' })
    expect((await iterator.next()).value).toEqual({ type: 'host/archived-sessions-changed', sessionIds: [] })
    expect((await iterator.next()).value).toEqual({ type: 'host/pinned-sessions-changed', sessionIds: [] })
    send({ type: 'environment', environment })
    expect((await iterator.next()).value).toEqual({ type: 'host/workspace-changed' })
    send({ type: 'pinned', pinnedSessionIds: ['old'] })
    expect((await iterator.next()).value).toEqual({
      type: 'host/pinned-sessions-changed',
      sessionIds: ['old'],
    })
    send({ type: 'replace', value: { ...baseline, archivedSessionIds: ['old'], pinnedSessionIds: ['new'] } })
    expect((await iterator.next()).value).toEqual({ type: 'host/workspace-changed' })
    expect((await iterator.next()).value).toEqual({
      type: 'host/archived-sessions-changed',
      sessionIds: ['old'],
    })
    expect((await iterator.next()).value).toEqual({
      type: 'host/pinned-sessions-changed',
      sessionIds: ['new'],
    })
    send({ type: 'replace', value: { ...baseline, environments: [] } })
    await expect(iterator.next()).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
  } finally {
    controller.abort()
    await transport.close()
  }
})
