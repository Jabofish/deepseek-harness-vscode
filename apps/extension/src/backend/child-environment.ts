import path from 'node:path'

/**
 * Variable names that carry credentials. A child process spawned for a
 * package-manager install (or a read-only system diagnostic) must never
 * receive these, because a compromised install binary — or any npm-spawned
 * descendant such as `git` or a lifecycle script — would otherwise inherit
 * every secret in the Extension Host environment.
 */
const SECRET_NAME_PATTERN =
  /token|secret|password|passwd|passphrase|credential|_auth|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|session[_-]?key/iu

/**
 * Provider credentials DSH legitimately reads from its own environment.
 * Upstream's credential convention is `<PROVIDER>_API_KEY`, and DSH reports
 * such variables as env-shadowed (`source: 'env'`) when they are present, so
 * they must survive the managed spawn even though their name matches the
 * secret pattern.
 */
const PROVIDER_API_KEY_PATTERN = /_API_KEY$/iu

/** Copy an environment, dropping variables whose names mark them as credentials. */
export function withoutSecrets(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return filterEnvironment(environment, (name) => !SECRET_NAME_PATTERN.test(name))
}

/**
 * Environment for the managed DSH process. Unlike `withoutSecrets`, this keeps
 * the `*_API_KEY` provider credentials DSH consumes while still dropping the
 * ambient Extension Host secrets DSH has no use for (tokens, passwords,
 * access/private keys, client secrets, session keys, SSH agent sockets) — a
 * compromised DSH runtime or any package it loads would otherwise inherit them.
 */
export function dshRuntimeEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return filterEnvironment(
    environment,
    (name) => PROVIDER_API_KEY_PATTERN.test(name) || !SECRET_NAME_PATTERN.test(name),
  )
}

function filterEnvironment(
  environment: NodeJS.ProcessEnv,
  keep: (name: string) => boolean,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(environment)) {
    if (keep(name)) sanitized[name] = value
  }
  return sanitized
}

/**
 * Minimal environment for read-only Windows system tools (PowerShell,
 * taskkill). They never need developer secrets, and a trimmed environment also
 * prevents a workspace-controlled `PSModulePath` or `PATH` from injecting code
 * when PowerShell starts.
 */
export function windowsSystemToolEnvironment(): NodeJS.ProcessEnv {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const windir = process.env.windir ?? systemRoot
  const programFiles = process.env.ProgramFiles
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const temp = process.env.TEMP ?? process.env.TMP
  const environment: NodeJS.ProcessEnv = { SystemRoot: systemRoot, windir }
  if (programFiles !== undefined) environment.ProgramFiles = programFiles
  if (programFilesX86 !== undefined) environment['ProgramFiles(x86)'] = programFilesX86
  if (temp !== undefined) environment.TEMP = temp
  // Add-Type resolves the C# compiler and framework reference assemblies; keep
  // the Windows PowerShell directory reachable without exposing the developer's
  // full PATH.
  environment.PATH = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0')
  return environment
}
