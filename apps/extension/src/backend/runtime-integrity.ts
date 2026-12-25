import { createHash } from 'node:crypto'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { list } from 'tar'
import { AppError } from '@dsh-vscode/domain'
import { DSH_PACKAGE_NAME, isDshPackageVersion } from '@dsh-vscode/dsh-adapter/contracts'
import pins from './runtime-pins.json' with { type: 'json' }

export type IntegrityPolicy = 'permissive' | 'standard' | 'strict'
export type IntegrityStatus = 'verified' | 'unknown' | 'mismatch' | 'unavailable'
export interface Evidence {
  readonly version: string
  readonly tree: string
  readonly archive?: string
  readonly entry: string
}
export interface Assessment {
  readonly status: IntegrityStatus
  readonly evidence?: Evidence
  readonly expected?: { archive: string; tree: string }
}

const limit = 64 * 1024 * 1024
const maxFiles = 4096
const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')
const fingerprint = (files: Map<string, string>): string =>
  sha(JSON.stringify([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))

export function integrityError(message: string): AppError {
  return new AppError({
    code: 'PROCESS_FAILED',
    message,
    retryable: true,
    context: { operation: 'runtime.install', reason: 'integrity' },
  })
}
export function isIntegrityError(error: unknown): boolean {
  return error instanceof AppError && error.context?.reason === 'integrity'
}

export function assess(evidence?: Evidence): Assessment {
  if (!evidence) return { status: 'unavailable' }
  const expected = Object.hasOwn(pins, evidence.version)
    ? pins[evidence.version as keyof typeof pins]
    : undefined
  if (!expected) return { status: 'unknown', evidence }
  const matches =
    evidence.tree === expected.tree &&
    (evidence.archive === undefined || evidence.archive === expected.archive)
  return { status: matches ? 'verified' : 'mismatch', expected, evidence }
}

function metadata(data: Uint8Array): { version: string; entry: string } {
  const pkg: unknown = JSON.parse(Buffer.from(data).toString('utf8'))
  if (
    !pkg ||
    typeof pkg !== 'object' ||
    !('name' in pkg) ||
    pkg.name !== DSH_PACKAGE_NAME ||
    !('version' in pkg) ||
    typeof pkg.version !== 'string' ||
    pkg.version.length > 128 ||
    !isDshPackageVersion(pkg.version) ||
    !('bin' in pkg)
  )
    throw new Error('Invalid DSH package.')
  const entry =
    typeof pkg.bin === 'string'
      ? pkg.bin
      : pkg.bin && typeof pkg.bin === 'object' && 'dsh' in pkg.bin
        ? pkg.bin.dsh
        : undefined
  if (typeof entry !== 'string') throw new Error('Missing DSH entry.')
  return { version: pkg.version, entry: entry.replace(/^\.\//u, '') }
}

async function readBounded(file: string, maximum: number, reserve?: (size: number) => void): Promise<Buffer> {
  if (!(await lstat(file)).isFile()) throw new Error('Expected a regular file.')
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maximum) throw new Error('Runtime exceeds inspection limits.')
    reserve?.(stat.size)
    const data = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, null)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stat.size) throw new Error('Runtime changed during inspection.')
    return data.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

// Parse in memory only. npm installs the same compressed bytes after authorization.
export async function inspectArchive(file: string, version: string): Promise<Evidence> {
  const bytes = await readBounded(file, limit)
  const input = await promisify(gunzip)(bytes, { maxOutputLength: limit })
  const files = new Map<string, string>()
  const seen = new Set<string>()
  let manifest: Uint8Array | undefined
  await list({
    input,
    strict: true,
    onEntry: async (item) => {
      const directory = item.type === 'Directory'
      if (directory && item.path === 'package/') return
      const name = item.path.slice('package/'.length).replace(/\/$/u, '')
      if (
        (!directory && item.type !== 'File') ||
        !item.path.startsWith('package/') ||
        name.includes('\\') ||
        name.includes(':') ||
        name.split('/').some((part) => !part || part === '.' || part === '..' || part === 'node_modules') ||
        seen.has(name.toLowerCase()) ||
        seen.size >= maxFiles ||
        item.size > limit
      )
        throw new Error('Invalid DSH archive entry.')
      seen.add(name.toLowerCase())
      if (directory) return
      const data = await item.bytes()
      if (name === 'package.json') manifest = data
      files.set(name, sha(data))
    },
  })
  if (!manifest) throw new Error('Missing manifest.')
  const pkg = metadata(manifest)
  if (pkg.version !== version || !files.has(pkg.entry)) throw new Error('Incorrect DSH artifact.')
  return { ...pkg, tree: fingerprint(files), archive: sha(bytes) }
}

// Only binds a single probe/launch pair. A wrapper hash is never a package pin.
export async function launcherDigest(target: string): Promise<string | undefined> {
  try {
    return sha(await readBounded(target, limit))
  } catch {
    return undefined
  }
}

// Match the actual npm entry (a POSIX symlink or the resolved Windows shim
// target). No execution, no npm dependency traversal, no following interior links.
export async function inspectInstalled(target: string, signal?: AbortSignal): Promise<Evidence | undefined> {
  try {
    const actual = await realpath(target)
    let root = path.dirname(actual)
    for (let depth = 0; depth < 6; depth++) {
      const manifest = path.join(root, 'package.json')
      const stat = await lstat(manifest).catch(() => undefined)
      if (stat) {
        const meta = await readBounded(manifest, 1024 * 1024)
        const pkg = metadata(meta)
        if (path.relative(root, actual).split(path.sep).join('/') !== pkg.entry) return undefined
        const names: string[] = []
        let remaining = limit
        let count = 0
        // Bound enumeration itself, including directories with many non-package files.
        const directories = [root]
        for (const directory of directories) {
          signal?.throwIfAborted()
          for await (const item of await opendir(directory)) {
            signal?.throwIfAborted()
            if (directory === root && item.name === 'node_modules') continue
            if (++count > maxFiles) throw new Error('Too many files.')
            const file = path.join(directory, item.name)
            if (item.isDirectory()) directories.push(file)
            else if (item.isFile()) names.push(file)
            else throw new Error('Unexpected runtime file.')
          }
        }
        const files = new Map<string, string>()
        for (let i = 0; i < names.length; i += 12) {
          signal?.throwIfAborted()
          await Promise.all(
            names.slice(i, i + 12).map(async (file) => {
              const data = await readBounded(file, limit, (size) => {
                if (size > remaining) throw new Error('Runtime exceeds inspection limits.')
                remaining -= size
              })
              files.set(path.relative(root, file).split(path.sep).join('/'), sha(data))
            }),
          )
        }
        if (files.get('package.json') !== sha(meta) || !files.has(pkg.entry)) return undefined
        return { ...pkg, tree: fingerprint(files) }
      }
      if (path.dirname(root) === root) break
      root = path.dirname(root)
    }
  } catch {
    signal?.throwIfAborted()
  }
  return undefined
}
