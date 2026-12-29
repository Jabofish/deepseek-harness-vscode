import { describe, expect, it, vi } from 'vitest'
import type { DshTransport } from '../src/contracts.js'
import {
  readPermissionCatalog,
  readPermissionCatalogSnapshot,
} from '../src/versions/alpha161/permission-catalog.js'

describe('alpha161 permission catalog contract', () => {
  function fixture(value: unknown): { remoteRequest: ReturnType<typeof vi.fn>; transport: DshTransport } {
    const remoteRequest = vi.fn().mockResolvedValue({ ok: true, value })
    return { remoteRequest, transport: { remoteRequest } as unknown as DshTransport }
  }
  it('reads the process Remote with no session argument and preserves dynamic IDs', async () => {
    const { transport, remoteRequest } = fixture({
      options: [
        { value: 'organization-safe', name: 'Safe', description: 'Restricted' },
        { value: 'auto', name: 'Auto' },
        { value: 'custom', name: 'Custom' },
      ],
    })
    const signal = new AbortController().signal
    expect(await readPermissionCatalog(transport, signal)).toEqual(['organization-safe', 'auto'])
    expect(remoteRequest).toHaveBeenCalledWith('permissionPresets/catalog', {}, signal)
  })
  it.each([
    null,
    {},
    { options: [null] },
    { options: [{ value: 'auto' }] },
    { options: [{ value: 'auto', name: 'Auto', description: 2 }] },
  ])('rejects a malformed catalog %j', async (value) => {
    await expect(readPermissionCatalog(fixture(value).transport)).rejects.toMatchObject({
      code: 'PROTOCOL_ERROR',
    })
  })

  it.each(['missing', '', 'custom', null, 1])(
    'rejects an invalid native default %j',
    async (defaultPreset) => {
      await expect(
        readPermissionCatalogSnapshot(
          fixture({ options: [{ value: 'safe', name: 'Safe' }], defaultPreset }).transport,
        ),
      ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
    },
  )

  it('keeps the rc.5 new-session default choices separate from session choices', async () => {
    const { transport } = fixture({
      options: [
        { value: 'read-only', name: 'read-only' },
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'auto', name: 'Auto' },
      ],
      defaultOptions: [
        { value: 'read-only', name: 'read-only' },
        { value: 'workspace-write', name: 'workspace-write' },
      ],
      defaultPreset: 'workspace-write',
    })
    expect(await readPermissionCatalogSnapshot(transport)).toEqual({
      items: ['read-only', 'workspace-write', 'auto'],
      defaultPreset: 'workspace-write',
      defaultOptions: ['read-only', 'workspace-write'],
    })
  })

  it('offers live Auto as a default but withholds gated choices without a matching warning', async () => {
    // dsh-v0.4.1-alpha.1 (c66d0951286d8351e85186dc50d660ae2703ba4c)
    // packages/interaction/permission-presets/src/types.ts: PermissionCatalog, PresetOption
    const options = [
      { value: 'organization-safe', name: 'Safe' },
      { value: 'auto', name: 'auto', requiresConfirmation: true },
      { value: 'danger-full-access', name: 'danger-full-access' },
    ]
    const { transport } = fixture({
      options,
      defaultOptions: [...options, { value: 'unknown', name: 'Unknown', requiresConfirmation: true }],
      defaultPreset: 'auto',
    })
    expect(await readPermissionCatalogSnapshot(transport)).toEqual({
      items: ['organization-safe', 'auto', 'danger-full-access'],
      defaultPreset: 'auto',
      defaultOptions: ['organization-safe', 'auto', 'danger-full-access'],
    })
  })

  it('propagates a catalog RPC failure instead of inventing default choices', async () => {
    const { transport, remoteRequest } = fixture(undefined)
    remoteRequest.mockResolvedValueOnce({ ok: false, error: { code: 'cancelled' } })
    await expect(readPermissionCatalogSnapshot(transport)).rejects.toMatchObject({
      context: { rpcMethod: 'permissionPresets/catalog', rpcCode: 'cancelled' },
    })
  })

  it.each([
    null,
    [null],
    [{ value: 'auto' }],
    [{ value: 'auto', name: 'Auto', requiresConfirmation: 'true' }],
  ])('rejects malformed defaultOptions %j', async (defaultOptions) => {
    await expect(
      readPermissionCatalogSnapshot(
        fixture({ options: [{ value: 'safe', name: 'Safe' }], defaultOptions }).transport,
      ),
    ).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' })
  })
})
