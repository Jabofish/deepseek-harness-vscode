import { describe, expect, it, vi } from 'vitest'
import type { ProtocolClient } from '../protocol-client.js'
import { createSettingsActions } from './settings-actions.js'
import type { AppState, StateSetter } from './types.js'

function harness(initial: Partial<AppState>): {
  readonly actions: ReturnType<typeof createSettingsActions>
  readonly request: ReturnType<typeof vi.fn>
  readonly state: () => AppState
  readonly setState: StateSetter
  readonly applyBusyEnter: ReturnType<typeof vi.fn>
} {
  let state = initial as AppState
  const setState: StateSetter = (next) => {
    state = typeof next === 'function' ? next(state) : next
  }
  const request = vi.fn().mockResolvedValue({})
  const applyBusyEnter = vi.fn()
  const actions = createSettingsActions({
    client: { request } as unknown as ProtocolClient,
    getState: () => state,
    setState,
    refreshModelCatalog: () => Promise.resolve(),
    applyBusyEnter,
    nextPresetRosterGeneration: () => 0,
    isPresetRosterCurrent: () => true,
  })
  return { actions, request, state: () => state, setState, applyBusyEnter }
}

describe('settings preference reads', () => {
  const snapshot = (busyEnter: 'queue' | 'steer'): unknown => ({
    schema: { version: '1', writable: true, hasDocument: true, fields: [], namespaces: [] },
    values: { 'ui-conversation': { busyEnter } },
  })

  it('does not apply an older busy-Enter preference after a newer read or connection', async () => {
    const { actions, request, applyBusyEnter, setState } = harness({
      backend: { kind: 'connected' },
      connectionEpoch: 1,
    })
    let finish!: (value: unknown) => void
    request
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(snapshot('steer'))
    const older = actions.readDshSettings()
    await actions.readDshSettings()
    finish(snapshot('queue'))
    await older
    expect(applyBusyEnter).toHaveBeenCalledExactlyOnceWith({ 'ui-conversation': { busyEnter: 'steer' } })

    request.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const previousConnection = actions.readDshSettings()
    setState((current) => ({ ...current, connectionEpoch: 2 }))
    finish(snapshot('queue'))
    await previousConnection
    expect(applyBusyEnter).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    'isolates a new connection from a previous write (write finishes first: %s)',
    async (writeFirst) => {
      const { actions, request, applyBusyEnter, setState } = harness({
        backend: { kind: 'connected' },
        connectionEpoch: 1,
      })
      let finishWrite!: () => void
      let finishRead!: (value: unknown) => void
      request
        .mockReturnValueOnce(
          new Promise<void>((resolve) => {
            finishWrite = resolve
          }),
        )
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finishRead = resolve
          }),
        )
      const write = actions.updateDshSetting('ui-conversation.busyEnter', 'queue', 1)
      setState((current) => ({ ...current, connectionEpoch: 2 }))
      const read = actions.readDshSettings()
      if (writeFirst) {
        finishWrite()
        await write
      }
      finishRead(snapshot('steer'))
      await read
      if (!writeFirst) {
        finishWrite()
        await write
      }
      expect(applyBusyEnter).toHaveBeenCalledExactlyOnceWith({ 'ui-conversation': { busyEnter: 'steer' } })
    },
  )

  it('does not apply a settings read made before or during a write', async () => {
    const { actions, request, applyBusyEnter } = harness({
      backend: { kind: 'connected' },
      connectionEpoch: 1,
    })
    let finishRead!: (value: unknown) => void
    let finishWrite!: () => void
    request
      .mockReturnValueOnce(new Promise((resolve) => (finishRead = resolve)))
      .mockReturnValueOnce(new Promise<void>((resolve) => (finishWrite = resolve)))
      .mockResolvedValueOnce(snapshot('queue'))
    const oldRead = actions.readDshSettings()
    const write = actions.updateDshSetting('ui-conversation.busyEnter', 'steer', 1)
    await actions.readDshSettings()
    finishWrite()
    await write
    finishRead(snapshot('queue'))
    await oldRead
    expect(applyBusyEnter).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(snapshot('steer'))
    await actions.readDshSettings()
    expect(applyBusyEnter).toHaveBeenCalledExactlyOnceWith({ 'ui-conversation': { busyEnter: 'steer' } })
  })
})

describe('permission default write', () => {
  it('makes an accepted permission.defaultPreset the new-session default', async () => {
    const { actions, state } = harness({
      newSessionPermissionPresets: ['read-only', 'workspace-write', 'auto'],
      newSessionPermissionDefault: 'workspace-write',
      newSessionPermissionDefaultOptions: ['read-only', 'workspace-write'],
    })
    await actions.updateDshSetting('permission.defaultPreset', 'read-only', 3)
    expect(state().newSessionPermissionDefault).toBe('read-only')
  })

  it('keeps the default when the write fails or names an unoffered preset', async () => {
    const failing = harness({
      newSessionPermissionDefault: 'workspace-write',
      newSessionPermissionDefaultOptions: ['read-only', 'workspace-write'],
    })
    failing.request.mockRejectedValueOnce(new Error('conflict'))
    await expect(
      failing.actions.updateDshSetting('permission.defaultPreset', 'read-only', 3),
    ).rejects.toThrow()
    expect(failing.state().newSessionPermissionDefault).toBe('workspace-write')
    const unoffered = harness({
      newSessionPermissionDefault: 'workspace-write',
      newSessionPermissionDefaultOptions: ['read-only', 'workspace-write'],
    })
    await unoffered.actions.updateDshSetting('permission.defaultPreset', 'auto', 3)
    expect(unoffered.state().newSessionPermissionDefault).toBe('workspace-write')
  })

  it('ignores a permission write completed by a previous connection', async () => {
    const { actions, request, state, setState } = harness({
      connectionEpoch: 1,
      newSessionPermissionDefault: 'workspace-write',
      newSessionPermissionDefaultOptions: ['read-only', 'workspace-write'],
    })
    let finish!: () => void
    request.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)))
    const save = actions.updateDshSetting('permission.defaultPreset', 'read-only', 3)
    setState((current) => ({ ...current, connectionEpoch: 2 }))
    finish()
    await save
    expect(state().newSessionPermissionDefault).toBe('workspace-write')
  })
})
