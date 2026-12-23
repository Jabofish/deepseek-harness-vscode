import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalWorkspacePath, sameWorkspacePath } from './workspace-state.js'

describe('workspace path comparison', () => {
  it('normalizes missing paths using the platform spelling', () => {
    const missing = path.join(os.tmpdir(), 'dsh-missing-workspace', 'child', '..', 'project')
    const resolved = path.resolve(missing)
    const expected = process.platform === 'win32' ? resolved.toLowerCase() : resolved
    expect(canonicalWorkspacePath(missing)).toBe(expected)
    expect(sameWorkspacePath(missing, resolved)).toBe(true)
  })

  it('resolves links afresh on each comparison', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'dsh-workspace-path-'))
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    const link = path.join(root, 'link')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    try {
      mkdirSync(first)
      mkdirSync(second)
      symlinkSync(first, link, linkType)
      expect(sameWorkspacePath(link, first)).toBe(true)
      rmSync(link, { recursive: true, force: true })
      symlinkSync(second, link, linkType)
      expect(sameWorkspacePath(link, first)).toBe(false)
      expect(sameWorkspacePath(link, second)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
