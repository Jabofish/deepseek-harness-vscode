import { describe, expect, it, vi, type Mock, type Mocked } from 'vitest'
import * as vscode from 'vscode'
import { sessionEditorResource } from '@dsh-vscode/webview-protocol'
import { AppError } from '@dsh-vscode/domain'
import { NativeSessionList, registerNativeSessionList } from './native-session-list.js'
import { createSessionDropEditorProvider } from './session-drop-editor.js'
import type { SessionDirectoryView, SessionNavigation } from '../composition/session-navigation.js'

const host = vi.hoisted(() => ({
  trusted: true,
  create: vi.fn(),
  input: vi.fn(),
  error: vi.fn(),
  commands: new Map<string, (...args: unknown[]) => unknown>(),
}))

vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return host.trusted
    },
  },
  EventEmitter: class {
    private readonly listeners = new Set<(value: unknown) => void>()
    public event = (listener: (value: unknown) => void): { dispose: () => boolean } => {
      this.listeners.add(listener)
      return { dispose: () => this.listeners.delete(listener) }
    }
    public fire(value: unknown): void {
      for (const listener of this.listeners) listener(value)
    }
    public dispose(): void {
      this.listeners.clear()
    }
  },
  TreeItem: class {
    public constructor(
      public label: string,
      public collapsibleState?: number,
    ) {}
  },
  ThemeIcon: class {
    public constructor(
      public id: string,
      public color?: unknown,
    ) {}
  },
  ThemeColor: class {
    public constructor(public id: string) {}
  },
  TreeItemCollapsibleState: { Expanded: 2 },
  DataTransfer: Map,
  DataTransferItem: class {
    public constructor(public value: string) {}
    public asString(): Promise<string> {
      return Promise.resolve(this.value)
    }
  },
  Uri: { parse: (value: string) => ({ toString: () => value }) },
  env: { language: 'en' },
  window: { createTreeView: host.create, showInputBox: host.input, showErrorMessage: host.error },
  commands: {
    registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
      host.commands.set(id, handler)
      return { dispose: () => host.commands.delete(id) }
    },
  },
}))

interface Fixture {
  readonly directory: SessionDirectoryView
  readonly navigation: Mocked<SessionNavigation>
  readonly loaded: Mock<(message?: string) => void>
  readonly provider: NativeSessionList
}

function fixture(count = 1, connected = true): Fixture {
  const directory: SessionDirectoryView = {
    workspaces: [
      { id: 'w1', name: 'Project' },
      { id: 'w2', name: 'Other' },
    ],
    sessions: Array.from({ length: count }, (_, index) => ({
      id: `s${index}`,
      workspaceId: 'w1',
      title: `Chat ${index}`,
      blank: false,
    })),
  }
  const navigation = {
    connected,
    read: vi.fn<SessionNavigation['read']>().mockResolvedValue(directory),
    readTitle: vi.fn(),
    activeSessionId: 's0',
    select: vi.fn(),
    surfacesChanged: vi.fn(),
    invalidate: vi.fn(),
    acceptEvent: vi.fn(),
    onDidChange: vi.fn<SessionNavigation['onDidChange']>().mockReturnValue({ dispose: vi.fn() }),
    open: vi.fn(),
    rename: vi.fn(),
    archive: vi.fn(),
  } satisfies SessionNavigation
  const loaded = vi.fn()
  const provider = new NativeSessionList(navigation, loaded)
  return { provider, navigation, loaded, directory }
}

describe('native session list', () => {
  it('keeps a clean directory when the view is hidden and reuses it on return', async () => {
    const { provider, navigation } = fixture(3)
    provider.setVisible(true)
    const [workspace] = await provider.getChildren()
    const rows = await provider.getChildren(workspace)
    provider.setVisible(false)
    expect(await provider.getChildren()).toEqual([])
    provider.setVisible(true)
    const [returnedWorkspace] = await provider.getChildren()
    expect(await provider.getChildren(returnedWorkspace)).toEqual(rows)
    expect((await provider.getChildren(returnedWorkspace))[0]).toBe(rows[0])
    expect(navigation.read).toHaveBeenCalledTimes(1)
    provider.dispose()
  })

  it('rechecks a directory changed while hidden before returning old rows', async () => {
    const { provider, navigation, directory } = fixture(2)
    provider.setVisible(true)
    const [workspace] = await provider.getChildren()
    const [row] = await provider.getChildren(workspace)
    provider.setVisible(false)
    provider.refresh()
    navigation.read.mockResolvedValue({ ...directory, sessions: [] })
    provider.setVisible(true)
    expect(provider.session(row)).toBeUndefined()
    const [currentWorkspace] = await provider.getChildren()
    expect(await provider.getChildren(currentWorkspace)).toEqual([])
    expect(navigation.read).toHaveBeenCalledTimes(2)
    provider.dispose()
  })

  it.each(['trust', 'connection'] as const)(
    'does not reuse a hidden directory after losing %s',
    async (loss) => {
      const { provider, navigation } = fixture(2)
      provider.setVisible(true)
      const [workspace] = await provider.getChildren()
      const [row] = await provider.getChildren(workspace)
      provider.setVisible(false)
      if (loss === 'trust') host.trusted = false
      else Object.assign(navigation, { connected: false })
      navigation.read.mockRejectedValue(new Error('Unavailable'))
      try {
        provider.setVisible(true)
        expect(provider.session(row)).toBeUndefined()
        expect(await provider.getChildren()).toEqual([])
        expect(navigation.read).toHaveBeenCalledTimes(2)
      } finally {
        host.trusted = true
        provider.dispose()
      }
    },
  )

  it('aborts a hidden in-flight read and ignores its late result', async () => {
    const { provider, navigation, directory } = fixture(2)
    let finish!: (value: SessionDirectoryView) => void
    navigation.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    provider.setVisible(true)
    const pending = provider.getChildren()
    const signal = navigation.read.mock.calls[0]![0]
    provider.setVisible(false)
    expect(signal.aborted).toBe(true)
    navigation.read.mockResolvedValue({ ...directory, sessions: [] })
    provider.setVisible(true)
    await provider.getChildren()
    finish(directory)
    expect(await pending).toEqual(await provider.getChildren())
    expect(navigation.read).toHaveBeenCalledTimes(2)
    const [workspace] = await provider.getChildren()
    expect(await provider.getChildren(workspace)).toEqual([])
    provider.dispose()
  })

  it('wires native actions, respects cancelled rename and releases its commands and pending work', async () => {
    const { navigation } = fixture()
    const disposed = vi.fn()
    const visibility = vi.fn()
    const reveal = vi.fn().mockResolvedValue(undefined)
    host.create.mockReturnValue({
      visible: true,
      dispose: disposed,
      onDidChangeVisibility: visibility.mockReturnValue({ dispose: vi.fn() }),
      reveal,
    })
    host.input.mockResolvedValue(undefined)
    const registration = registerNativeSessionList(navigation)
    const options = host.create.mock.calls.at(-1)![1] as vscode.TreeViewOptions<
      Parameters<NativeSessionList['getTreeItem']>[0]
    >
    const provider = options.treeDataProvider as NativeSessionList
    const [workspace] = await provider.getChildren()
    const [row] = await provider.getChildren(workspace)
    navigation.onDidChange.mock.calls[0]![0]('selection')
    expect(reveal).toHaveBeenCalledWith(row, { select: true, focus: false })
    await host.commands.get('dsh.sessions.rename')!(row)
    expect(navigation.rename).not.toHaveBeenCalled()
    host.input.mockResolvedValue('New title')
    await host.commands.get('dsh.sessions.rename')!(row)
    expect(navigation.rename).toHaveBeenCalledWith('s0', 'New title', expect.any(AbortSignal))
    await host.commands.get('dsh.sessions.openInEditor')!(row)
    expect(navigation.open).toHaveBeenCalledWith('s0', true, expect.any(AbortSignal), 'Chat 0')
    const signal = navigation.open.mock.calls[0]![2]
    registration.dispose()
    registration.dispose()
    expect(signal.aborted).toBe(true)
    expect(disposed).toHaveBeenCalledOnce()
    expect(host.commands.size).toBe(0)
  })

  it('reveals a selection without refreshing the tree and still publishes directory metadata', async () => {
    const { provider, navigation, directory, loaded } = fixture(2)
    provider.setVisible(true)
    const [workspace] = await provider.getChildren()
    const rows = await provider.getChildren(workspace)
    const changed = vi.fn()
    provider.onDidChangeTreeData(changed)
    loaded.mockClear()
    Object.assign(navigation, { activeSessionId: 's1' })
    expect(provider.selectionChanged()).toBe(rows[1])
    expect(changed).not.toHaveBeenCalled()
    expect(loaded).toHaveBeenCalledWith(undefined)
    expect(navigation.read).toHaveBeenCalledTimes(1)

    navigation.read.mockResolvedValue({
      ...directory,
      sessions: directory.sessions.map((session) =>
        session.id === 's1' ? { ...session, title: 'Updated title', status: 'running' } : session,
      ),
    })
    provider.refresh()
    await vi.waitFor(() => expect(changed).toHaveBeenCalled())
    const [updatedWorkspace] = await provider.getChildren()
    const updatedRows = await provider.getChildren(updatedWorkspace)
    expect(provider.getTreeItem(updatedRows[1]!).label).toBe('Updated title')
    expect(provider.getTreeItem(updatedRows[1]!).description).toBe('Running')
    provider.dispose()
  })

  it('refreshes membership when selecting or leaving a blank session', async () => {
    const { provider, navigation, directory, loaded } = fixture(3)
    navigation.read.mockResolvedValue({
      ...directory,
      workspaces: [directory.workspaces[0]!],
      sessions: directory.sessions.map((session) => ({ ...session, blank: session.id === 's1' })),
    })
    provider.setVisible(true)
    expect(await provider.getChildren()).toHaveLength(2)
    const changed = vi.fn()
    provider.onDidChangeTreeData(changed)
    Object.assign(navigation, { activeSessionId: 's1' })
    expect(provider.selectionChanged()?.session.id).toBe('s1')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(await provider.getChildren()).toHaveLength(3)
    Object.assign(navigation, { activeSessionId: 's2' })
    expect(provider.selectionChanged()?.session.id).toBe('s2')
    expect(changed).toHaveBeenCalledTimes(2)
    expect(await provider.getChildren()).toHaveLength(2)
    expect(loaded).toHaveBeenLastCalledWith(undefined)
    provider.dispose()
  })

  it('passes native URI drags through the existing drop provider into the accepted editor group', async () => {
    const { provider } = fixture()
    provider.setVisible(true)
    const [workspace] = await provider.getChildren()
    const rows = await provider.getChildren(workspace)
    const transfer = new vscode.DataTransfer()
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: vi.fn() }) }
    provider.handleDrag([workspace!, ...rows], transfer, token)
    const uri = await transfer.get('text/uri-list')?.asString()
    expect(uri).toBe(sessionEditorResource('s0'))
    const open = vi.fn().mockResolvedValue(undefined)
    const drop = createSessionDropEditorProvider(open, vi.fn())
    const document = await drop.openCustomDocument(
      vscode.Uri.parse(uri!),
      { backupId: undefined, untitledDocumentData: undefined },
      token,
    )
    const dispose = vi.fn()
    await drop.resolveCustomEditor(
      document,
      {
        viewColumn: 3,
        dispose,
        onDidDispose: () => ({ dispose: vi.fn() }),
      } as unknown as vscode.WebviewPanel,
      token,
    )
    expect(open).toHaveBeenCalledWith('s0', 3, expect.any(AbortSignal))
    expect(dispose).toHaveBeenCalledOnce()
    const cancelled = new vscode.DataTransfer()
    provider.handleDrag(rows, cancelled, { ...token, isCancellationRequested: true })
    expect(cancelled.get('text/uri-list')).toBeUndefined()
    provider.dispose()
  })

  it('offers retry after directory failure and rejects stale row commands after invalidation', async () => {
    const { provider, navigation, loaded } = fixture()
    navigation.read.mockRejectedValueOnce(new Error('private upstream diagnostics'))
    provider.setVisible(true)
    expect(await provider.getChildren()).toEqual([])
    expect(loaded).toHaveBeenLastCalledWith('Unable to load sessions. Refresh to retry.')
    provider.invalidate()
    const [workspace] = await provider.getChildren()
    const [row] = await provider.getChildren(workspace)
    expect(provider.session(row)?.id).toBe('s0')
    expect(loaded).toHaveBeenLastCalledWith(undefined)
    provider.invalidate()
    expect(provider.session(row)).toBeUndefined()
    provider.dispose()
  })

  it('keeps the last successful directory on refresh failure and does not label a connected read as disconnected', async () => {
    const { provider, navigation, loaded } = fixture(1, true)
    provider.setVisible(true)
    const [workspace] = await provider.getChildren()
    const [row] = await provider.getChildren(workspace)
    navigation.read.mockRejectedValueOnce(
      new AppError({ code: 'BACKEND_UNREACHABLE', message: 'network read failed', retryable: true }),
    )
    provider.refresh()
    await vi.waitFor(() =>
      expect(loaded).toHaveBeenLastCalledWith('Unable to load sessions. Refresh to retry.'),
    )
    expect(provider.session(row)?.id).toBe('s0')
    provider.refresh()
    await vi.waitFor(() => expect(loaded).toHaveBeenLastCalledWith(undefined))
    provider.dispose()
  })

  it('displays active, waiting, failed, and idle indicators on native session rows', async () => {
    const { provider, navigation } = fixture()
    navigation.read.mockResolvedValue({
      workspaces: [{ id: 'w1', name: 'Project' }],
      sessions: [
        { id: 's-run', workspaceId: 'w1', title: 'Running chat', blank: false, status: 'running' },
        {
          id: 's-wait',
          workspaceId: 'w1',
          title: 'Approval chat',
          blank: false,
          status: 'running',
          waiting: 'approval',
        },
        { id: 's-fail', workspaceId: 'w1', title: 'Failed chat', blank: false, status: 'failed' },
        { id: 's-idle', workspaceId: 'w1', title: 'Idle chat', blank: false, status: 'idle' },
      ],
    })
    provider.setVisible(true)
    const rows = await provider.getChildren()
    const items = rows.map((row) => provider.getTreeItem(row))

    expect(items[0]?.iconPath).toEqual(
      new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.blue')),
    )
    expect(items[0]?.description).toBe('Running')
    expect(items[1]?.iconPath).toEqual(
      new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.yellow')),
    )
    expect(items[1]?.description).toBe('Waiting for approval')
    expect(items[2]?.iconPath).toEqual(new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red')))
    expect(items[2]?.description).toBe('Failed')
    expect(items[3]?.iconPath).toEqual(new vscode.ThemeIcon('comment-discussion'))
    expect(items[3]?.description).toBeUndefined()
    provider.dispose()
  })
})
