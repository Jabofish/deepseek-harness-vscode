import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DSH_PACKAGE_NAME, isDshPackageVersion } from '@dsh-vscode/dsh-adapter/contracts'
import {
  assess,
  inspectArchive,
  inspectInstalled,
  integrityError,
  type Evidence,
} from '../backend/runtime-integrity.js'
import type { RuntimeTrust } from './runtime-trust.js'

export async function verifyInstalledPackage(target: string, expected: Evidence): Promise<void> {
  const actual = await inspectInstalled(target)
  if (actual?.tree !== expected.tree || actual.version !== expected.version)
    throw integrityError('The installed DSH files do not match the selected archive. Retry installation.')
}

export async function withRuntimeArchive<T>(
  args: readonly string[],
  trust: Pick<RuntimeTrust, 'authorize'>,
  pack: (args: readonly string[]) => Promise<unknown>,
  install: (args: readonly string[], evidence: Evidence) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const spec = args.find((arg) => arg.startsWith(DSH_PACKAGE_NAME + '@'))
  const version = spec?.slice(DSH_PACKAGE_NAME.length + 1)
  if (!spec || !version || !isDshPackageVersion(version)) throw integrityError('Select an exact DSH version.')
  signal?.throwIfAborted()
  const dir = await mkdtemp(path.join(tmpdir(), 'jabodsh-pack-'))
  try {
    await pack(['pack', spec, '--ignore-scripts', '--pack-destination', dir, '--loglevel=error'])
    signal?.throwIfAborted()
    const files = await readdir(dir)
    const name = files[0]
    if (files.length !== 1 || !name?.endsWith('.tgz'))
      throw integrityError('npm did not return one DSH archive.')
    const file = path.join(dir, name)
    const invalid = (): never => {
      throw integrityError('Invalid DSH package or version. Check the registry and retry.')
    }
    const evidence = await inspectArchive(file, version).catch(invalid)
    await trust.authorize(assess(evidence), true, signal)
    signal?.throwIfAborted()
    if ((await inspectArchive(file, version).catch(invalid)).archive !== evidence.archive)
      throw integrityError('The DSH archive changed during authorization. Retry installation.')
    signal?.throwIfAborted()
    return await install(
      args.map((arg) => (arg === spec ? file : arg)),
      evidence,
    )
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
