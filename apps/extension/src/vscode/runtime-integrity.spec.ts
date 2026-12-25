import { mkdtemp, rm, writeFile, mkdir, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { Header } from 'tar'
import { describe, it, expect, vi, afterEach } from 'vitest'
import type * as vscode from 'vscode'
import { DEFAULT_INSTALL_DSH_VERSION, LATEST_PUBLISHED_DSH_VERSION } from '@dsh-vscode/dsh-adapter/contracts'
import {
  assess,
  inspectArchive,
  inspectInstalled,
  type IntegrityPolicy,
} from '../backend/runtime-integrity.js'
import pins from '../backend/runtime-pins.json' with { type: 'json' }
import { DshRuntimeLocator } from '../backend/runtime-locator.js'
import { RuntimeTrust, manageTrustedPackages } from './runtime-trust.js'
import { verifyInstalledPackage, withRuntimeArchive } from './runtime-archive.js'

const version = '0.9.0-alpha.1'
const spec = '@deepseek-ai/dsh@' + version
const data = {
  'package.json': JSON.stringify({ name: '@deepseek-ai/dsh', version, bin: { dsh: 'lib/bin.js' } }),
  'lib/bin.js': 'entry',
  'lib/logic.js': 'code',
}
function archive(entries: Record<string, string> = data): Buffer {
  const blocks: Buffer[] = []
  for (const [file, body] of Object.entries(entries)) {
    const buf = Buffer.from(body)
    const header = Buffer.alloc(512)
    new Header({ type: 'File', path: 'package/' + file, size: buf.length, mode: 420 }).encode(header)
    blocks.push(header, buf, Buffer.alloc((512 - (buf.length % 512)) % 512))
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}
const roots: string[] = []
async function fixture(): Promise<{ root: string; target: string; file: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'runtime-integrity-'))
  roots.push(root)
  const dir = path.join(root, 'dsh')
  await mkdir(path.join(dir, 'lib'), { recursive: true })
  for (const [name, body] of Object.entries(data)) await writeFile(path.join(dir, name), body)
  const file = path.join(root, 'dsh.tgz')
  await writeFile(file, archive())
  return { root: dir, target: path.join(dir, 'lib/bin.js'), file }
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

type Dialog = ReturnType<typeof vi.fn<() => Promise<string | undefined>>>
function setup(policy: IntegrityPolicy = 'standard'): {
  trust: RuntimeTrust
  storage: vscode.Memento
  window: typeof vscode.window
  warning: Dialog
  error: Dialog
  state: Map<string, unknown>
} {
  const state = new Map<string, unknown>()
  const storage = {
    keys: (): readonly string[] => [...state.keys()],
    get: <T>(k: string, fallback?: T): T | undefined => (state.get(k) as T | undefined) ?? fallback,
    update: async (k: string, value: unknown) => {
      state.set(k, value)
      await Promise.resolve()
    },
  } as vscode.Memento
  const warning = vi.fn<() => Promise<string | undefined>>().mockResolvedValue(undefined)
  const error = vi.fn<() => Promise<string | undefined>>().mockResolvedValue(undefined)
  const window = {
    showWarningMessage: warning,
    showErrorMessage: error,
    showQuickPick: (items: unknown[]) => Promise.resolve(items[0]),
  } as unknown as typeof vscode.window
  const trust = new RuntimeTrust(storage, window, () => policy, false)
  return { trust, storage, window, warning, error, state }
}

describe('DSH runtime integrity', () => {
  it('requires project pins for both release pointers', () => {
    for (const v of [DEFAULT_INSTALL_DSH_VERSION, LATEST_PUBLISHED_DSH_VERSION]) {
      const pin = (pins as Record<string, { tree: string; archive: string }>)[v]!
      expect(pin.archive).toMatch(/^[a-f0-9]{64}$/u)
      expect(pin.tree).toMatch(/^[a-f0-9]{64}$/u)
      const evidence = { version: v, entry: 'lib/bin.js', ...pin }
      expect(assess(evidence).status).toBe('verified')
      expect(assess({ ...evidence, archive: '0'.repeat(64) }).status).toBe('mismatch')
      expect(assess({ ...evidence, tree: '0'.repeat(64) }).status).toBe('mismatch')
    }
  })
  it('matches a package across extraction and detects changes outside the entry', async () => {
    const { root, target, file } = await fixture()
    const evidence = await inspectArchive(file, version)
    await verifyInstalledPackage(target, evidence)
    expect(await inspectInstalled(path.join(root, 'lib/logic.js'))).toBeUndefined()
    await writeFile(path.join(root, 'lib/logic.js'), 'replacement')
    await expect(verifyInstalledPackage(target, evidence)).rejects.toThrow(/do not match/)
  })
  it('rejects ambiguous archive paths, wrong identities and oversized version labels', async () => {
    const { file } = await fixture()
    await writeFile(file, archive({ ...data, 'lib/BIN.js': 'another entry' }))
    await expect(inspectArchive(file, version)).rejects.toThrow()
    for (const [name, label] of [
      ['other-package', version],
      ['@deepseek-ai/dsh', '1.0.0-' + 'x'.repeat(128)],
    ] as const) {
      await writeFile(
        file,
        archive({ ...data, 'package.json': JSON.stringify({ name, version: label, bin: 'lib/bin.js' }) }),
      )
      await expect(inspectArchive(file, label)).rejects.toThrow()
    }
  })
  it('asks before the first probe and stops discovery on refusal, including cached hints', async () => {
    const { trust, warning } = setup()
    const executeVersion = vi.fn(() => Promise.resolve(version))
    const locator = new DshRuntimeLocator({
      os: 'linux',
      pathEntries: () => ['/one', '/two'],
      configuredPath: () => undefined,
      lastKnownRuntimePath: () => ({ path: '/hint/dsh', source: 'path' }),
      npmGlobalPrefix: () => Promise.resolve('/global'),
      fileExists: () => Promise.resolve(true),
      executeVersion,
      authorizeProbe: (target, signal, interactive) => trust.beforeProbe(target, signal, interactive),
    })
    await expect(locator.locate()).rejects.toThrow(/Stopped/)
    expect(warning).toHaveBeenCalledTimes(1)
    expect(await locator.verifyNpmGlobalRuntime(version)).toBe(false)
    expect(executeVersion).not.toHaveBeenCalled()
  })
  it('skips aliases of a declined executable in hints, PATH and npm while allowing other targets', async () => {
    const executeVersion = vi.fn(() => Promise.resolve(version))
    const locator = new DshRuntimeLocator({
      os: 'linux',
      configuredPath: () => '/configured/dsh',
      pathEntries: () => ['/alias'],
      lastKnownRuntimePath: () => ({ path: '/hint/dsh', source: 'path' }),
      fileExists: () => Promise.resolve(true),
      npmGlobalPrefix: () => Promise.resolve('/global'),
      canonicalTarget: (file) =>
        Promise.resolve(file === '/global/node_modules/.bin/dsh' ? '/different/dsh' : '/declined/dsh'),
      confirmRuntimePath: () => Promise.resolve(false),
      executeVersion,
    })
    await expect(locator.locate()).resolves.toMatchObject({
      runtime: { executable: '/global/node_modules/.bin/dsh' },
    })
    expect(executeVersion).toHaveBeenCalledExactlyOnceWith(
      '/global/node_modules/.bin/dsh',
      expect.any(AbortSignal),
    )
  })
  it('discards a late configured path approval after the lookup is cancelled', async () => {
    const { trust, warning } = setup()
    const controller = new AbortController()
    const remember = vi.fn(() => Promise.resolve())
    const executeVersion = vi.fn(() => Promise.resolve(version))
    let answer!: (choice: string) => void
    warning.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        answer = resolve
      }),
    )
    const locator = new DshRuntimeLocator({
      os: 'linux',
      configuredPath: () => '/configured/dsh',
      pathEntries: () => [],
      fileExists: () => Promise.resolve(true),
      npmGlobalPrefix: () => Promise.resolve(undefined),
      confirmRuntimePath: (file, _interactive, signal) => trust.confirmPath(file, remember, signal),
      executeVersion,
    })
    const pending = locator.locate(controller.signal)
    await Promise.resolve()
    expect(warning).toHaveBeenCalledOnce()
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    answer('Run DSH executable')
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(remember).not.toHaveBeenCalled()
    expect(executeVersion).not.toHaveBeenCalled()
  })
  it.each(['unknown', 'mismatch'])(
    'cancels a pending %s prompt before a late trust decision',
    async (status) => {
      const { trust, warning, error, state } = setup()
      const controller = new AbortController()
      const { signal } = controller
      const remove = vi.spyOn(signal, 'removeEventListener')
      const dialog = status === 'unknown' ? warning : error
      let answer!: (value: string) => void
      dialog.mockReturnValueOnce(
        new Promise<string>((resolve) => {
          answer = resolve
        }),
      )
      const reason = new Error('Disconnected')
      const proceed = vi.fn<() => void>()
      const operation = trust
        .authorize(
          assess({
            version: status === 'unknown' ? version : DEFAULT_INSTALL_DSH_VERSION,
            tree: '0'.repeat(64),
            entry: 'lib/bin.js',
          }),
          true,
          signal,
        )
        .then(proceed, (err: unknown) => err)
      expect(dialog).toHaveBeenCalledOnce()
      controller.abort(reason)
      const outcome = await Promise.race([
        operation,
        new Promise((resolve) => setImmediate(() => resolve('pending'))),
      ])
      answer('Trust this package')
      await operation
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(outcome).toBe(reason)
      expect(proceed).not.toHaveBeenCalled()
      expect(state.size).toBe(0)
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    },
  )
  it('rejects a replacement while the native prompt is open', async () => {
    const { target } = await fixture()
    const { trust, warning } = setup()
    warning.mockImplementationOnce(async () => {
      await writeFile(target, 'changed')
      return 'Allow once'
    })
    await expect(trust.beforeProbe(target)).rejects.toThrow(/changed/)
  })
  it('never carries an unused approval to a later cached lookup', async () => {
    const { target } = await fixture()
    const { trust, warning } = setup()
    const locator = new DshRuntimeLocator({
      os: process.platform === 'win32' ? 'windows' : 'linux',
      configuredPath: () => target,
      pathEntries: () => [],
      npmGlobalPrefix: () => Promise.resolve(undefined),
      fileExists: () => Promise.resolve(true),
      executeVersion: () => Promise.resolve(version),
      authorizeProbe: (file, signal, interactive) => trust.beforeProbe(file, signal, interactive),
    })
    await expect(locator.locate(undefined, false)).rejects.toThrow(/Stopped/)
    expect(warning).not.toHaveBeenCalled()
    warning.mockResolvedValueOnce('Allow once')
    await locator.locate()
    const { runtime } = await locator.locate()
    await expect(trust.beforeLaunch(runtime!, target, new AbortController().signal)).rejects.toThrow(
      /Stopped/,
    )
  })
  it('binds a custom launcher to one connection without saving package trust', async () => {
    const { root } = await fixture()
    const target = path.join(root, 'wrapper')
    await writeFile(target, 'custom')
    const { trust, warning, state } = setup()
    const runtime = { executable: target, source: 'path' as const, supported: true, version }
    const signal = new AbortController().signal
    warning.mockResolvedValueOnce('Allow once')
    const grant = await trust.beforeProbe(target)
    grant(runtime)
    await trust.beforeLaunch(runtime, target, signal)
    expect(warning).toHaveBeenCalledOnce()
    expect(state.size).toBe(0)
    warning.mockResolvedValueOnce('Allow once')
    const next = await trust.beforeProbe(target)
    next(runtime)
    await writeFile(target, 'replacement')
    await expect(trust.beforeLaunch(runtime, target, signal)).rejects.toThrow(/Stopped/)
  })
  it('allows one probe and its launch without granting the next launch', async () => {
    const { target } = await fixture()
    const { trust, warning, state } = setup()
    warning.mockResolvedValueOnce('View details').mockResolvedValueOnce('Allow once')
    const runtime = { executable: target, source: 'path' as const, supported: true, version }
    const grant = await trust.beforeProbe(target)
    grant(runtime)
    await trust.beforeLaunch(runtime, target, new AbortController().signal)
    expect(state.size).toBe(0)
    await expect(trust.beforeLaunch(runtime, target, new AbortController().signal)).rejects.toThrow(/Stopped/)
  })
  it('revokes saved trust and never carries it across a digest change or strict mode', async () => {
    const { file } = await fixture()
    const { trust, warning, storage, window } = setup()
    const evidence = await inspectArchive(file, version)
    warning.mockResolvedValueOnce('Trust this package')
    await trust.authorize(assess(evidence), true)
    await trust.authorize(assess(evidence), false)
    await expect(trust.authorize(assess({ ...evidence, tree: '1'.repeat(64) }), false)).rejects.toThrow()
    await expect(
      new RuntimeTrust(storage, window, () => 'strict', false).authorize(assess(evidence), false),
    ).rejects.toThrow()
    warning.mockResolvedValueOnce('Revoke trust')
    await manageTrustedPackages(storage, window, false)
    await expect(trust.authorize(assess(evidence), false)).rejects.toThrow()
  })
  it('warns without blocking only for unpinned versions in permissive mode', async () => {
    const { trust, warning, error } = setup('permissive')
    const { target } = await fixture()
    const evidence = (await inspectInstalled(target))!
    await trust.authorize(assess(evidence), true)
    expect(warning).toHaveBeenCalledTimes(1)
    const mismatch = assess({ ...evidence, version: DEFAULT_INSTALL_DSH_VERSION })
    await expect(trust.authorize(mismatch, true)).rejects.toThrow(/integrity/)
    error.mockResolvedValueOnce('Allow once')
    await trust.authorize(mismatch, true)
    await expect(trust.authorize(assess(), true)).rejects.toThrow(/Stopped/)
  })
  it('blocks strict mismatches and permits only matching pins', async () => {
    const { trust, error } = setup('strict')
    const evidence = {
      version: DEFAULT_INSTALL_DSH_VERSION,
      entry: 'lib/bin.js',
      ...pins[DEFAULT_INSTALL_DSH_VERSION],
    }
    await trust.authorize(assess(evidence), true)
    await expect(trust.authorize(assess({ ...evidence, tree: 'bad' }), true)).rejects.toThrow()
    expect(error).toHaveBeenCalledOnce()
    await expect(trust.authorize(assess(), false)).rejects.toThrow()
  })
  it.each(['cancel', 'mutate', 'accept', 'invalid', 'abort'])(
    'checks the local archive before mutation and cleans up on %s',
    async (action) => {
      let file = ''
      const { trust, warning } = setup()
      const controller = new AbortController()
      const pack = async (args: readonly string[]): Promise<void> => {
        expect(args).toContain('--ignore-scripts')
        file = path.join(args[args.indexOf('--pack-destination') + 1]!, 'package.tgz')
        await writeFile(file, action === 'invalid' ? archive({ ...data, '../outside': 'x' }) : archive())
      }
      warning.mockImplementationOnce(async () => {
        if (action === 'mutate') await writeFile(file, archive({ ...data, other: 'change' }))
        if (action === 'abort') controller.abort()
        return action === 'cancel' ? undefined : 'Allow once'
      })
      const install = vi.fn((args: readonly string[]) => Promise.resolve(args))
      const result = withRuntimeArchive(
        ['install', '--global', spec, '--ignore-scripts'],
        trust,
        pack,
        install,
        controller.signal,
      )
      if (action === 'accept') {
        const args = await result
        expect(args).toEqual(['install', '--global', file, '--ignore-scripts'])
      } else {
        await expect(result).rejects.toThrow()
        expect(install).not.toHaveBeenCalled()
      }
      await expect(access(path.dirname(file))).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )
})
