import { describe, expect, it } from 'vitest'
import { Alpha232VersionAdapter } from '../src/versions/alpha232/adapter.js'
import { alpha231SessionProfile } from '../src/versions/alpha231/session-wire.js'
import { Alpha233VersionAdapter } from '../src/versions/alpha233/adapter.js'
import { alpha233SessionProfile } from '../src/versions/alpha233/session-wire.js'
import { readAlphaWireSnapshot } from '../src/versions/alpha/session-wire.js'
import { callRpc } from '../src/versions/rc6/rpc.js'
import { alpha233SessionList, alpha233SideSnapshot } from './fixtures/alpha233-contract.js'
import { endpoint, transportOptions, wrappedResponse } from './support/contract-harness.js'

describe('published DSH 0.2.3-alpha.3 Session contract', () => {
  it('excludes Sidechat forks from the normal catalogue only on the new release', async () => {
    const options = transportOptions((_input, init) =>
      Promise.resolve(wrappedResponse(init, alpha233SessionList)),
    )
    const current = new Alpha233VersionAdapter(options).createTransport(endpoint)
    const previous = new Alpha232VersionAdapter(options).createTransport(endpoint)
    try {
      await expect(callRpc(current, 'session.list', {})).resolves.toMatchObject({
        items: [
          { sessionId: 'root-fixture', title: 'workspace' },
          { sessionId: 'subagent-fixture', origin: 'subagent' },
        ],
      })
      await expect(callRpc(previous, 'session.list', {})).resolves.toMatchObject({
        items: alpha233SessionList.items,
      })
    } finally {
      await Promise.all([current.close(), previous.close()])
    }
  })

  it('validates the V4 side header only in the new profile', () => {
    expect(readAlphaWireSnapshot(alpha233SideSnapshot, 'v4', alpha233SessionProfile)).toEqual(
      alpha233SideSnapshot,
    )
    expect(readAlphaWireSnapshot(alpha233SideSnapshot, 'v4', alpha231SessionProfile)).toBeUndefined()
    const invalid = { ...alpha233SideSnapshot, header: { ...alpha233SideSnapshot.header, origin: 'other' } }
    expect(readAlphaWireSnapshot(invalid, 'v4', alpha233SessionProfile)).toBeUndefined()
    const invalidParent = {
      ...alpha233SideSnapshot,
      header: { ...alpha233SideSnapshot.header, parentSession: 2 },
    }
    expect(readAlphaWireSnapshot(invalidParent, 'v4', alpha233SessionProfile)).toBeUndefined()
  })
})
