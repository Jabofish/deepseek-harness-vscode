import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { scopedSchedule } from '../../apps/extension/src/schedules/schedule-scope.js'
import { canConnect, LIVE_TIMEOUT_MS, startManagedRuntime } from './harness.js'
import { AlphaLoopbackApiClient } from '../../packages/dsh-adapter/src/versions/alpha/transport.js'
import { unwrapRpcResultValue } from '../../packages/dsh-adapter/src/versions/rc6/rpc.js'

const enabled = process.env.DSH_LIVE_SMOKE === '1' && process.env.DSH_LIVE_RUNTIME_VERSION === '0.4.0-alpha.1'

it.skipIf(!enabled)(
  'reads session/events and follows an environment without exposing secondary directories',
  async () => {
    const runtime = await startManagedRuntime()
    const { backend } = runtime
    let raw: AlphaLoopbackApiClient | undefined
    let unsubscribe: (() => void) | undefined
    try {
      expect(backend.connection.capabilities.protocolVersion).toBe('alpha401')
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
