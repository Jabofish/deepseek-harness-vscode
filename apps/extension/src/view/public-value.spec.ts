import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { rc6Mapper } from '@dsh-vscode/dsh-adapter/versions/rc6/mapper'

import { publicWorkspaceRelativePath, publicWorkspaceSummary, sanitizePublicValue } from './public-value.js'

describe('public Webview value projection', () => {
  it('projects operation-time paths within owned roots and hides directory projections and install targets', () => {
    const root = path.resolve('fixture-project')
    const operationPath = path.join(root, 'next', 'file.ts')
    const outside = path.resolve('fixture-outside', 'secret.ts')
    const payload = {
      projection: {
        values: {
          workingDirectory: path.join(root, 'next'),
          workingDirectoryHost: { id: 'ssh-fixture', cwd: outside },
          workingDirectoryEnvironment: { id: 'env-fixture', cwd: outside },
          title: 'Fixture',
        },
      },
      tool: { locations: [{ path: operationPath }, { path: outside }], presentation: { cwd: root } },
      installTarget: { spec: outside, version: '0.2.1-alpha.2' },
    }
    const result = sanitizePublicValue(payload, undefined, [root])
    expect(result).toEqual({
      projection: { values: { title: 'Fixture' } },
      tool: { locations: [{ path: 'next/file.ts' }], presentation: {} },
    })
    expect(
      sanitizePublicValue({ type: 'session.projection', key: 'workingDirectory', value: root, sequence: 4 }),
    ).toEqual({ type: 'session.projection', key: 'workingDirectory', value: null, sequence: 4 })
    expect(
      sanitizePublicValue({
        type: 'session.projection',
        key: 'workingDirectoryHost',
        value: { id: 'ssh-fixture', cwd: outside },
        sequence: 5,
      }),
    ).toEqual({ type: 'session.projection', key: 'workingDirectoryHost', value: null, sequence: 5 })
    expect(JSON.stringify(result)).not.toContain(root)
    expect(JSON.stringify(result)).not.toContain('ssh-fixture')
    expect(JSON.stringify(result)).not.toContain('env-fixture')
  })

  it('retains the bounded session-search signal for the Webview', () => {
    expect(sanitizePublicValue({ items: [], searchHasMore: true })).toEqual({
      items: [],
      searchHasMore: true,
    })
  })

  it('removes workspace paths while retaining opaque membership ids', () => {
    expect(
      publicWorkspaceSummary({
        id: 'workspace-1',
        name: 'Project',
        path: 'C:\\Users\\alice\\project',
        sessionIds: ['session-1'],
        createdAt: '2026-09-06T00:00:00.000Z',
        updatedAt: '2026-09-06T00:00:00.000Z',
        sessionCount: 1,
      }),
    ).toEqual({
      id: 'workspace-1',
      name: 'Project',
      sessionIds: ['session-1'],
      createdAt: '2026-09-06T00:00:00.000Z',
      updatedAt: '2026-09-06T00:00:00.000Z',
      sessionCount: 1,
    })
  })

  it('removes cwd and host home from nested payloads without deleting product fields', () => {
    expect(
      sanitizePublicValue({
        cwd: 'C:\\Users\\alice\\project',
        home: 'C:\\Users\\alice',
        projection: { key: 'goal', value: { prompt: 'visible product text' } },
        usage: { inputTokens: 12, outputTokens: 8 },
      }),
    ).toEqual({
      projection: { key: 'goal', value: { prompt: 'visible product text' } },
      usage: { inputTokens: 12, outputTokens: 8 },
    })
  })

  it('keeps an approval command preview while still removing a process command line', () => {
    expect(
      sanitizePublicValue({
        type: 'permission.requested',
        request: {
          id: 'approval-1',
          sessionId: 'session-1',
          title: 'Run command',
          description: 'DSH requested permission to continue.',
          displayReason: { en: 'Allow the command?', zh: '允许执行此命令吗？' },
          commandLine: 'rm -rf build',
          risk: 'medium',
          options: [{ id: 'allowed-once', label: 'Allow once', kind: 'allow-once' }],
        },
      }),
    ).toEqual({
      type: 'permission.requested',
      request: {
        id: 'approval-1',
        sessionId: 'session-1',
        title: 'Run command',
        description: 'DSH requested permission to continue.',
        displayReason: { en: 'Allow the command?', zh: '允许执行此命令吗？' },
        commandLine: 'rm -rf build',
        risk: 'medium',
        options: [{ id: 'allowed-once', label: 'Allow once', kind: 'allow-once' }],
      },
    })
    // A discovered DSH process command line is Host-only discovery data.
    expect(sanitizePublicValue({ runner: { commandLine: 'dsh --token=secret', pid: 42 } })).toEqual({
      runner: {},
    })
  })

  it('crosses the boundary with a derived running command while cwd stays Host-only', () => {
    // A host without a view envelope leaves the running command to the adapter,
    // which reads it off the call's own arguments. The renderer needs that
    // command (an approval is decided by it), while the resolved working
    // directory stays on the privileged side.
    const event = rc6Mapper.event('tool/call', {
      sessionId: 'session-1',
      data: {
        callId: 'call-bash',
        name: 'bash',
        arguments: JSON.stringify({
          command: 'pnpm check',
          description: 'Run the repository checks',
          workdir: 'C:\\Users\\alice\\project',
        }),
      },
    })
    const publicEvent = sanitizePublicValue(event) as { tool: { presentation: unknown } }
    expect(publicEvent.tool.presentation).toEqual({
      phase: 'call',
      card: 'terminal',
      title: 'pnpm check',
      description: 'Run the repository checks',
    })
    expect(JSON.stringify(publicEvent.tool.presentation)).not.toContain('alice')
  })

  it('projects absolute or traversing delivered paths only when they stay in an owned root', () => {
    const root = process.platform === 'win32' ? 'C:\\workspace' : '/workspace'
    expect(publicWorkspaceRelativePath('artifacts/report.txt', root, [root])).toBe('artifacts/report.txt')
    expect(
      publicWorkspaceRelativePath(
        process.platform === 'win32'
          ? 'C:\\workspace\\artifacts\\report.txt'
          : '/workspace/artifacts/report.txt',
        root,
        [root],
      ),
    ).toBe('artifacts/report.txt')
    expect(publicWorkspaceRelativePath('../outside.txt', root, [root])).toBeUndefined()
    expect(
      publicWorkspaceRelativePath(process.platform === 'win32' ? 'C:\\outside.txt' : '/outside.txt', root, [
        root,
      ]),
    ).toBeUndefined()
    const inside = process.platform === 'win32' ? 'C:\\workspace\\file.ts' : '/workspace/file.ts'
    const outside = process.platform === 'win32' ? 'C:\\private\\file.ts' : '/private/file.ts'
    expect(sanitizePublicValue({ paths: [inside, outside] }, undefined, [root])).toEqual({
      paths: ['file.ts'],
    })
  })
})
