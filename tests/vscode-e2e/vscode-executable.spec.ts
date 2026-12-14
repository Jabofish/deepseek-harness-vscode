import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { DEFAULT_INSTALL_DSH_VERSION } from '../../packages/dsh-adapter/src/contracts.js'

import { readDefaultInstallDshVersion } from './run.ts'
import { resolveVscodeExecutable } from './vscode-executable.ts'

describe('resolveVscodeExecutable', () => {
  it('refuses to run without an explicit executable so the runner cannot download VS Code', () => {
    for (const requested of [undefined, '', '   ']) {
      expect(() => resolveVscodeExecutable(requested)).toThrow(/DSH_VSCODE_E2E_EXECUTABLE/u)
    }
  })

  it('returns the configured path so the override reaches runTests', () => {
    expect(resolveVscodeExecutable(' C:\\tools\\Code.exe ')).toBe('C:\\tools\\Code.exe')
  })

  it('loads tests/vscode-e2e/run.ts directly under Node native TypeScript stripping and matches the default DSH version', () => {
    expect(readDefaultInstallDshVersion()).toBe(DEFAULT_INSTALL_DSH_VERSION)
    const output = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const mod = await import(${JSON.stringify(new URL('./run.ts', import.meta.url).href)}); console.log(mod.readDefaultInstallDshVersion());`,
      ],
      { encoding: 'utf8' },
    ).trim()
    expect(output).toBe(DEFAULT_INSTALL_DSH_VERSION)
  })
})
