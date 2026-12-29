import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { DshBackend } from '@dsh-vscode/domain'
import { AccountLifecycleUseCases } from '../../packages/application/src/use-cases/account-lifecycle-use-cases.js'
import { scopedSchedule } from '../../apps/extension/src/schedules/schedule-scope.js'
import { dsh040Protocols, isDsh040 } from '../dsh-040-versions.js'
import { canConnect, LIVE_TIMEOUT_MS, startManagedRuntime } from './harness.js'
import { AlphaLoopbackApiClient } from '../../packages/dsh-adapter/src/versions/alpha/transport.js'
import { unwrapRpcResultValue } from '../../packages/dsh-adapter/src/versions/rc6/rpc.js'

const version = process.env.DSH_LIVE_RUNTIME_VERSION ?? ''
const protocol = isDsh040(version) ? dsh040Protocols[version] : undefined
const enabled = process.env.DSH_LIVE_SMOKE === '1' && protocol !== undefined
const search = 'lighthouse'
const title = 'Fixture lighthouse review'

// packages/account/{deepseek-account,deepseek-account-notifications}/src/index.ts
// on the pinned releases below: signed-out calls never contact the account API.
async function checkSignedOutNotifications(backend: DshBackend, namespace: string): Promise<void> {
  if (!backend.account) throw new Error('Missing account lifecycle repository')
  const account = new AccountLifecycleUseCases(backend.account)
  expect(account.supportsNotifications).toBe(true)
  expect(await account.getState()).toMatchObject({ status: 'signed-out' })
  const client = { version, locale: 'en', timezoneOffsetSeconds: 0 }
  const requests = vi.spyOn(AlphaLoopbackApiClient.prototype, 'remoteRequest')
  try {
    expect(await account.readNotifications(client)).toBeNull()
    expect(await account.reportNotificationEvent('fixture-notice', 'displayed', client)).toBe(false)
    expect(
      requests.mock.calls.map(([method]) => method).filter((method) => method.includes('Notification')),
    ).toEqual([`${namespace}/getNotifications`, `${namespace}/reportNotificationEvent`])
  } finally {
    requests.mockRestore()
  }
}

/**
 * packages/api/session-controller/src/{index,types,list}.ts: searchStream,
 * SessionSearchStreamRequest and SessionSearchFrame. Releases with title hits:
 * dsh-v0.4.0-alpha.2 22f5e5ba5fe4990824a6d5101e75d752763d9ac0
 * dsh-v0.4.0-alpha.3 aea4633933c8dbe57e6f1dec92d368e28f117ce4
 * dsh-v0.4.0-rc.1    a27af8b2726eccfcbdbffc1c79b5100248bb81bc
 * dsh-v0.4.0-rc.2    29eacede0b60be1d4943f53ab40854d55a207ffd
 * dsh-v0.4.1-alpha.1 c66d0951286d8351e85186dc50d660ae2703ba4c
 */
async function checkStreamedSearch(
  backend: DshBackend,
  raw: AlphaLoopbackApiClient,
  sessionId: string,
  workspaceId: string,
): Promise<void> {
  // Wait for the disposable SQLite index to cover the persisted title. A
  // disabled provider, a refusal or an empty result must not pass as a hit.
  const active = { search, archived: false, workspaceId }
  await vi.waitFor(
    async () => {
      const page = await backend.sessions.list(active)
      expect(page.items.map((item) => item.id)).toEqual([sessionId])
      expect(page.searchHasMore).toBe(false)
    },
    { timeout: 15_000, interval: 250 },
  )
  const frames: unknown[] = []
  for await (const frame of raw.openRemoteStream(
    'session/searchStream',
    { request: { query: search } },
    AbortSignal.timeout(10_000),
  )) {
    expect(frames.length).toBeLessThan(2)
    frames.push(frame)
  }
  expect(frames).toMatchObject([
    { type: 'matches', items: [{ sessionId, field: 'title', snippet: title }] },
    { type: 'done', available: true, complete: true, hasMore: false },
  ])
  expect(await backend.sessions.list({ ...active, search: 'nonexistentfixture' })).toMatchObject({
    items: [],
    searchHasMore: false,
  })
  await backend.sessions.setArchived(sessionId, true)
  try {
    expect((await backend.sessions.list({ search, archived: false })).items).toEqual([])
    const archived = await backend.sessions.list({ search, archived: true })
    expect(archived.items.map((item) => item.id)).toEqual([sessionId])
  } finally {
    await backend.sessions.setArchived(sessionId, false)
  }
}

it.skipIf(!enabled)(
  'reads session/events and follows an environment without exposing secondary directories',
  async () => {
    const runtime = await startManagedRuntime()
    const { backend } = runtime
    let raw: AlphaLoopbackApiClient | undefined
    let unsubscribe: (() => void) | undefined
    try {
      expect(backend.connection.capabilities).toMatchObject({
        dshVersion: version,
        adapterId: `dsh-${version}`,
        protocolVersion: protocol,
        compatibilityMode: 'exact',
      })
      if (protocol === 'rc402' || protocol === 'alpha411')
        await checkSignedOutNotifications(
          backend,
          protocol === 'alpha411' ? 'accountNotifications' : 'account',
        )
      const settings = await backend.settings.readSnapshot()
      expect(settings.schema.namespaces.length).toBeGreaterThan(0)
      const primary = runtime.snapshot.workspace
      const secondary = path.join(primary, 'secondary-fixture')
      await mkdir(secondary)
      const workspace = await backend.workspaces.create({ name: 'Environment fixture', path: primary })
      if (!runtime.launchUrl) throw new Error('Missing isolated login URL')
      const login = await fetch(runtime.launchUrl, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
      const cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .find((value) => value?.includes('='))
      await login.body?.cancel()
      if (!cookie) throw new Error('Missing isolated login cookie')
      raw = new AlphaLoopbackApiClient({
        endpoint: backend.connection.endpoint,
        authCookie: () => cookie,
        requestTimeoutMs: 10000,
        fetch: globalThis.fetch,
        retryPolicy: { maximumAttempts: 1, baseDelayMs: 0, maximumDelayMs: 0 },
      })
      let environmentId: string | undefined
      for await (const frame of raw.openRemoteStream('workspace/follow', {}, AbortSignal.timeout(10000))) {
        const baseline = frame as {
          value: { items: { workspaceId: string; defaultEnvironmentId: string }[] }
        }
        environmentId = baseline.value.items.find(
          (row) => row.workspaceId === workspace.id,
        )?.defaultEnvironmentId
        break
      }
      if (!environmentId) throw new Error('Missing workspace environment')
      let changed = 0
      unsubscribe = backend.events.subscribe((event) => {
        if (event.type === 'workspace.changed') changed++
      })
      await vi.waitFor(() => expect(changed).toBeGreaterThan(0), { timeout: 15000 })
      const initial = changed
      const setDirectories = async (paths: string[]): Promise<void> => {
        const result = await raw!.remoteRequest('workspace/updateEnvironment', {
          request: { environmentId, resources: paths.map((path) => ({ kind: 'dir', path })) },
        })
        unwrapRpcResultValue(result, 'updateEnvironment')
      }
      await setDirectories([primary, secondary])
      await vi.waitFor(() => expect(changed).toBeGreaterThan(initial), { timeout: 15000 })
      const list = await backend.workspaces.list()
      expect(list.find((row) => row.id === workspace.id)?.path).toBe(workspace.path)
      expect(JSON.stringify(list)).not.toContain('secondary-fixture')
      const session = await backend.sessions.create({
        workspaceId: workspace.id,
        title,
        configuration: {
          preset: '',
          toolMode: 'native',
          permissionPreset: '',
          planMode: false,
          model: { providerId: '', modelId: '' },
        },
      })
      const page = await backend.sessions.history(session.id, undefined, undefined, {
        pagePurpose: 'changes',
      })
      expect(page.coveredSequenceRanges?.length).toBeGreaterThan(0)
      expect(JSON.stringify(page.events)).not.toContain(environmentId)
      const earlier = await backend.sessions.history(session.id, 1)
      expect(earlier.events.every((row) => row.sequence < 1)).toBe(true)
      const transcript = await backend.sessions.history(session.id)
      expect(JSON.stringify(transcript.events)).not.toContain(environmentId)
      const titleRow = page.events.find(
        (row) => row.event.type === 'session.title' && row.event.title === title,
      )
      expect(titleRow?.event).toMatchObject({ type: 'session.title', sessionId: session.id, title })
      expect(transcript.events).toContainEqual(titleRow)
      if (protocol !== 'alpha401') await checkStreamedSearch(backend, raw, session.id, workspace.id)
      const schedules = backend.schedules
      if (!schedules?.create) throw new Error('Missing project schedules')
      const task = await schedules.create({
        title: 'Environment scope',
        prompt: 'Review fixture',
        timing: { kind: 'after', seconds: 3600 },
        targetMode: 'new_once',
        workspaceId: workspace.id,
        workingDirectory: primary,
      })
      try {
        await setDirectories([secondary, primary])
        const moved = (await backend.workspaces.list()).find((row) => row.id === workspace.id)
        if (!moved) throw new Error('Missing moved workspace')
        expect(moved.path).toContain('secondary-fixture')
        const other = await backend.workspaces.create({ name: 'Replacement project', path: primary })
        expect(other.id).not.toBe(workspace.id)
        if (protocol !== 'alpha401') {
          const matches = await backend.sessions.list({ search, workspaceId: workspace.id })
          expect(matches.items.map((item) => item.id)).toEqual([session.id])
          expect((await backend.sessions.list({ search, workspaceId: other.id })).items).toEqual([])
        }
        const entry = (await schedules.catalog()).find((item) => item.id === task.id)
        if (!entry) throw new Error('Missing project schedule')
        expect(scopedSchedule(entry, [other])).toBeUndefined()
        expect(scopedSchedule(entry, [other, moved])?.workspaceId).toBe(workspace.id)
      } finally {
        await schedules.delete(undefined, task.id, undefined, task.updatedAt ?? null)
      }
    } finally {
      unsubscribe?.()
      try {
        await raw?.close()
      } finally {
        await runtime.stop()
        expect(await canConnect(runtime.snapshot.port)).toBe(false)
      }
    }
  },
  LIVE_TIMEOUT_MS,
)
