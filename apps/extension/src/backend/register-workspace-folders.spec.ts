import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceSummary } from '@dsh-vscode/domain'
import { registerWorkspaceFolders } from './register-workspace-folders.js'

const workspace = (path: string): WorkspaceSummary => ({
  id: path,
  path,
  name: path,
  createdAt: '',
  updatedAt: '',
  sessionCount: 0,
})
const canonicalPath = (value: string): string => value.toLowerCase()

describe('workspace folder registration', () => {
  it('keeps registry order and checks each distinct path once across many roots', async () => {
    const canonical = vi.fn(canonicalPath)
    const items = Array.from({ length: 160 }, (_, i) => workspace('/project-' + i))
    const folders = items
      .slice(-16)
      .map((w) => w.id)
      .reverse()
    const create = vi.fn()
    expect(await registerWorkspaceFolders(folders, items, create, canonical, true)).toEqual(items.slice(-16))
    expect(create).not.toHaveBeenCalled()
    expect(canonical).toHaveBeenCalledTimes(items.length)
  })

  it('resolves aliases again after awaiting a registration', async () => {
    let target = '/one'
    const canonical = (value: string): string => (value === '/link' ? target : value)
    const create = vi.fn(({ path }: { path: string }) => {
      target = '/two'
      return Promise.resolve(workspace(path))
    })
    expect(
      await registerWorkspaceFolders(['/one', '/new', '/link'], [workspace('/one')], create, canonical, true),
    ).toEqual([workspace('/one'), workspace('/new'), workspace('/link')])
  })

  it('keeps usable roots after one registration fails and retries on the next refresh', async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue(workspace('/two'))
    expect(await registerWorkspaceFolders(['/one', '/two'], [], create, canonicalPath, true)).toEqual([
      workspace('/two'),
    ])
    create.mockResolvedValue(workspace('/one'))
    expect(
      await registerWorkspaceFolders(['/one', '/two'], [workspace('/two')], create, canonicalPath, true),
    ).toEqual([workspace('/two'), workspace('/one')])
  })

  it('does not register directories before workspace trust is granted', async () => {
    const create = vi.fn()
    expect(
      await registerWorkspaceFolders(['/one', '/two'], [workspace('/one')], create, canonicalPath, false),
    ).toEqual([workspace('/one')])
    expect(create).not.toHaveBeenCalled()
  })

  it('propagates cancellation and never starts the next registration', async () => {
    const controller = new AbortController()
    const create = vi.fn(() => {
      controller.abort()
      return Promise.reject(new Error('cancelled'))
    })
    await expect(
      registerWorkspaceFolders(['/one', '/two'], [], create, canonicalPath, true, controller.signal),
    ).rejects.toThrow()
    expect(create).toHaveBeenCalledTimes(1)
  })
})
