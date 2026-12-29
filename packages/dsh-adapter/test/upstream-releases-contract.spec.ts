import { describe, expect, it } from 'vitest'
import type { DshTransport } from '../src/contracts.js'
import type { Alpha1VersionAdapter } from '../src/versions/alpha/adapter.js'
import { Alpha222VersionAdapter } from '../src/versions/alpha222/adapter.js'
import { Alpha223VersionAdapter } from '../src/versions/alpha223/adapter.js'
import { Rc214VersionAdapter } from '../src/versions/rc214/adapter.js'
import { Rc215VersionAdapter } from '../src/versions/rc215/adapter.js'
import { Rc221VersionAdapter } from '../src/versions/rc221/adapter.js'
import { Rc222VersionAdapter } from '../src/versions/rc222/adapter.js'
import { Rc223VersionAdapter } from '../src/versions/rc223/adapter.js'
import { Rc224VersionAdapter } from '../src/versions/rc224/adapter.js'
import { Rc225VersionAdapter } from '../src/versions/rc225/adapter.js'
import { Alpha231VersionAdapter } from '../src/versions/alpha231/adapter.js'
import { Alpha232VersionAdapter } from '../src/versions/alpha232/adapter.js'
import { Alpha233VersionAdapter } from '../src/versions/alpha233/adapter.js'
import { Alpha234VersionAdapter } from '../src/versions/alpha234/adapter.js'
import { Alpha301VersionAdapter } from '../src/versions/alpha301/adapter.js'
import { Rc301VersionAdapter } from '../src/versions/rc301/adapter.js'
import { Rc302VersionAdapter } from '../src/versions/rc302/adapter.js'
import { Rc303VersionAdapter } from '../src/versions/rc303/adapter.js'
import { Rc304VersionAdapter } from '../src/versions/rc304/adapter.js'
import { Rc305VersionAdapter } from '../src/versions/rc305/adapter.js'
import { Alpha401VersionAdapter } from '../src/versions/alpha401/adapter.js'
import { Alpha402VersionAdapter } from '../src/versions/alpha402/adapter.js'
import { Alpha403VersionAdapter } from '../src/versions/alpha403/adapter.js'
import { Rc401VersionAdapter } from '../src/versions/rc401/adapter.js'
import { Rc402VersionAdapter } from '../src/versions/rc402/adapter.js'
import { Alpha411VersionAdapter } from '../src/versions/alpha411/adapter.js'
import {
  candidate,
  endpoint,
  transportOptions,
  wrappedResponse,
  bodyText,
} from './support/contract-harness.js'
import { ProbeFixtureTransport } from './support/probe-fixture.js'
import { callRpc } from '../src/versions/rc6/rpc.js'
import { namedBlank } from './fixtures/rc215-contract.js'

const releases: readonly {
  readonly AdapterBase: typeof Alpha1VersionAdapter
  readonly version: string
  readonly protocol: string
}[] = [
  { AdapterBase: Rc304VersionAdapter, version: '0.3.0-rc.4', protocol: 'rc304' },
  { AdapterBase: Rc305VersionAdapter, version: '0.3.0-rc.5', protocol: 'rc305' },
  { AdapterBase: Alpha401VersionAdapter, version: '0.4.0-alpha.1', protocol: 'alpha401' },
  { AdapterBase: Alpha402VersionAdapter, version: '0.4.0-alpha.2', protocol: 'alpha402' },
  { AdapterBase: Alpha403VersionAdapter, version: '0.4.0-alpha.3', protocol: 'alpha403' },
  { AdapterBase: Rc401VersionAdapter, version: '0.4.0-rc.1', protocol: 'rc401' },
  { AdapterBase: Rc402VersionAdapter, version: '0.4.0-rc.2', protocol: 'rc402' },
  { AdapterBase: Alpha411VersionAdapter, version: '0.4.1-alpha.1', protocol: 'alpha411' },
  { AdapterBase: Rc303VersionAdapter, version: '0.3.0-rc.3', protocol: 'rc303' },
  { AdapterBase: Rc302VersionAdapter, version: '0.3.0-rc.2', protocol: 'rc302' },
  { AdapterBase: Rc301VersionAdapter, version: '0.3.0-rc.1', protocol: 'rc301' },
  { AdapterBase: Alpha301VersionAdapter, version: '0.3.0-alpha.1', protocol: 'alpha301' },
  { AdapterBase: Alpha234VersionAdapter, version: '0.2.3-alpha.4', protocol: 'alpha234' },
  { AdapterBase: Alpha233VersionAdapter, version: '0.2.3-alpha.3', protocol: 'alpha233' },
  { AdapterBase: Alpha232VersionAdapter, version: '0.2.3-alpha.2', protocol: 'alpha232' },
  { AdapterBase: Alpha231VersionAdapter, version: '0.2.3-alpha.1', protocol: 'alpha231' },
  { AdapterBase: Rc225VersionAdapter, version: '0.2.2-rc.5', protocol: 'rc225' },
  { AdapterBase: Rc224VersionAdapter, version: '0.2.2-rc.4', protocol: 'rc224' },
  { AdapterBase: Rc223VersionAdapter, version: '0.2.2-rc.3', protocol: 'rc223' },
  { AdapterBase: Rc222VersionAdapter, version: '0.2.2-rc.2', protocol: 'rc222' },
  { AdapterBase: Rc221VersionAdapter, version: '0.2.2-rc.1', protocol: 'rc221' },
  { AdapterBase: Alpha223VersionAdapter, version: '0.2.2-alpha.3', protocol: 'alpha223' },
  { AdapterBase: Rc214VersionAdapter, version: '0.2.1-rc.4', protocol: 'rc214' },
  { AdapterBase: Rc215VersionAdapter, version: '0.2.1-rc.5', protocol: 'rc215' },
  { AdapterBase: Alpha222VersionAdapter, version: '0.2.2-alpha.2', protocol: 'alpha222' },
]

describe.each(releases)('published upstream $version', ({ AdapterBase, version: release, protocol }) => {
  it('admits the release independently, rejects adjacent versions and closes every probe transport', async () => {
    const fixture = new ProbeFixtureTransport()
    class Adapter extends AdapterBase {
      public override createTransport(): DshTransport {
        return fixture
      }
    }
    const adapter = new Adapter(transportOptions(globalThis.fetch))
    expect(await adapter.probe(candidate(release))).toMatchObject({
      adapterId: `dsh-${release}`,
      protocolVersion: protocol,
      blankSessionReuse: true,
    })
    expect(fixture.closeCalls).toBe(1)
    for (const version of [
      '0.2.1-rc.3',
      ...[
        '0.2.1-rc.4',
        '0.2.1-rc.5',
        '0.2.1-rc.6',
        '0.2.2-alpha.2',
        '0.2.2-alpha.3',
        '0.2.2-rc.1',
        '0.2.2-rc.2',
        '0.2.2-rc.3',
        '0.2.2-rc.4',
        '0.2.2-rc.5',
        '0.2.2-rc.6',
        '0.2.3-alpha.1',
        '0.2.3-alpha.2',
        '0.2.3-alpha.3',
        '0.2.3-alpha.4',
        '0.2.3-alpha.5',
        '0.3.0-alpha.1',
        '0.3.0-alpha.2',
        '0.3.0-rc.1',
        '0.3.0-rc.2',
        '0.3.0-rc.3',
        '0.3.0-rc.4',
        '0.3.0-rc.5',
        '0.4.0-alpha.1',
        '0.4.0-alpha.2',
        '0.4.0-alpha.3',
        '0.4.0-rc.1',
        '0.4.0-rc.2',
        '0.4.0-rc.3',
        '0.4.1-alpha.1',
        '0.4.1-alpha.2',
        '0.4.0',
        '0.3.0-rc.6',
      ].filter((v) => v !== release),
      `${release}+unverified`,
      '',
    ])
      expect(await adapter.probe(candidate(version))).toBeUndefined()
    expect(await adapter.probeCompatibility(candidate(release))).toBeUndefined()
    expect(fixture.closeCalls).toBe(1)
  })

  it.each(['malformed', 'business-error', 'protocol-error', 'timeout'] as const)(
    'rejects %s probe replies and releases the transport',
    async (mode) => {
      const fixture = new ProbeFixtureTransport(mode)
      class Adapter extends AdapterBase {
        public override createTransport(): DshTransport {
          return fixture
        }
      }
      const adapter = new Adapter(transportOptions(globalThis.fetch))
      expect(await adapter.probe(candidate(release))).toBeUndefined()
      expect(fixture.closeCalls).toBe(1)
    },
  )

  it('propagates cancellation and closes the probe transport', async () => {
    const fixture = new ProbeFixtureTransport()
    class Adapter extends AdapterBase {
      public override createTransport(): DshTransport {
        return fixture
      }
    }
    const abort = new AbortController()
    abort.abort()
    await expect(
      new Adapter(transportOptions(globalThis.fetch)).probe(candidate(release), abort.signal),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(fixture.closeCalls).toBe(1)
  })

  it('retains the audited named-blank request on the exact release', async () => {
    const requests: unknown[] = []
    const transport = new AdapterBase(
      transportOptions((_input, init) => {
        requests.push(JSON.parse(bodyText(init)))
        return Promise.resolve(wrappedResponse(init, { sessionId: namedBlank.sessionId }))
      }),
    ).createTransport(endpoint)
    try {
      await expect(callRpc(transport, 'session.create', namedBlank)).resolves.toMatchObject({
        sessionId: namedBlank.sessionId,
      })
      expect(requests).toMatchObject([
        { method: 'session/create', payload: { args: { request: namedBlank } } },
      ])
    } finally {
      await transport.close()
    }
  })
})
