import type * as vscode from 'vscode'
import type { DshRuntime } from '@dsh-vscode/domain'
import {
  assess,
  inspectInstalled,
  launcherDigest,
  integrityError,
  type Assessment,
  type Evidence,
  type IntegrityPolicy,
} from '../backend/runtime-integrity.js'

const key = 'dsh.runtime.trustedPackages.v1'
type Storage = Pick<vscode.Memento, 'get' | 'update'>
type Window = Pick<
  typeof vscode.window,
  'showWarningMessage' | 'showErrorMessage' | 'showQuickPick' | 'showInformationMessage'
>
interface Trusted {
  version: string
  tree: string
  archive?: string
}
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value)
function read(storage: Storage): Trusted[] {
  const entries = storage.get<unknown>(key)
  if (!Array.isArray(entries)) return []
  return entries
    .filter(
      (e: unknown): e is Trusted =>
        typeof e === 'object' &&
        e !== null &&
        'version' in e &&
        typeof e.version === 'string' &&
        /^[A-Za-z0-9.+-]{1,128}$/u.test(e.version) &&
        'tree' in e &&
        digest(e.tree) &&
        (!('archive' in e) || digest(e.archive)),
    )
    .slice(0, 64)
}
function matches(saved: Trusted, actual: Evidence): boolean {
  return (
    saved.tree === actual.tree &&
    saved.version === actual.version &&
    (!actual.archive || actual.archive === saved.archive)
  )
}
export async function manageTrustedPackages(storage: Storage, window: Window, zh: boolean): Promise<void> {
  const entries = read(storage)
  if (!entries.length) {
    await window.showInformationMessage(zh ? '没有已信任的 DSH 软件包。' : 'No trusted DSH packages.')
    return
  }
  const choice = await window.showQuickPick(
    entries.map((entry) => ({
      label: 'DSH ' + entry.version,
      description: entry.tree.slice(0, 12),
      detail: 'SHA-256  ' + entry.tree,
      entry,
    })),
    {
      title: zh ? '选择要撤销信任的 DSH 软件包' : 'Select a DSH package to revoke trust',
      matchOnDetail: true,
    },
  )
  if (!choice) return
  const revoke = zh ? '撤销信任' : 'Revoke trust'
  if (
    (await window.showWarningMessage(
      'DSH ' + choice.entry.version,
      { modal: true, detail: 'SHA-256  ' + choice.entry.tree },
      revoke,
    )) === revoke
  )
    await storage.update(
      key,
      read(storage).filter((item) => item.tree !== choice.entry.tree),
    )
}

async function inspectTarget(
  target: string,
  signal?: AbortSignal,
): Promise<{ result: Assessment; fingerprint: string | undefined }> {
  const evidence = await inspectInstalled(target, signal)
  const fingerprint = evidence ? 'package:' + evidence.tree : await launcherDigest(target)
  signal?.throwIfAborted()
  return { result: assess(evidence), fingerprint }
}

// VS Code cannot dismiss an open message dialog programmatically. Stop
// waiting on cancellation and ignore any later choice from that dialog.
async function waitForChoice(
  dialog: Thenable<string | undefined>,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!signal) return dialog
  let onAbort!: () => void
  const cancelled = new Promise<undefined>((resolve) => {
    onAbort = () => resolve(undefined)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([dialog, cancelled])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export class RuntimeTrust {
  private readonly launches = new WeakMap<
    DshRuntime,
    { fingerprint: string; target: string; policy: IntegrityPolicy }
  >()
  public constructor(
    private readonly storage: Storage,
    private readonly window: Window,
    private readonly policy: () => IntegrityPolicy,
    private readonly zh: boolean,
  ) {}

  public async confirmPath(
    candidate: string,
    remember: (file: string) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    signal?.throwIfAborted()
    const action = this.zh ? '运行 DSH 可执行文件' : 'Run DSH executable'
    const choice = await waitForChoice(
      this.window.showWarningMessage(
        this.zh
          ? `JaboDSH 将运行 ${candidate} 来检测 DSH。请仅在你本人设置了此路径时继续。`
          : `JaboDSH will run ${candidate} to detect the DSH runtime. Only continue if you set this path yourself.`,
        { modal: true },
        action,
      ),
      signal,
    )
    signal?.throwIfAborted()
    if (choice !== action) return false
    await remember(candidate)
    return true
  }

  public async authorize(result: Assessment, interactive: boolean, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const { status, evidence, expected } = result
    if (status === 'verified') return
    const policy = this.policy()
    const zh = this.zh
    const label = 'DSH ' + (evidence?.version ?? '')
    const message =
      status === 'mismatch'
        ? zh
          ? label + ' 完整性校验失败，内容与项目记录不一致。'
          : label + ' failed integrity verification. The content differs from the project pin.'
        : status === 'unknown'
          ? zh
            ? label + ' 尚无项目审核记录。'
            : label + ' has no project integrity pin.'
          : zh
            ? '无法校验此 DSH 启动文件的完整性。'
            : 'Unable to verify this DSH launcher.'
    const denied = (): Error =>
      integrityError(
        message +
          ' ' +
          (zh
            ? '操作已停止，请检查来源或调整 dsh.runtime.integrityPolicy。'
            : 'Stopped. Check the source or review dsh.runtime.integrityPolicy.'),
      )
    if (policy === 'strict') {
      if (interactive) void this.window.showErrorMessage(denied().message)
      throw denied()
    }
    if (evidence && read(this.storage).some((item) => matches(item, evidence))) return
    if (!interactive) throw denied()
    if (status === 'unknown' && policy === 'permissive') {
      void this.window.showWarningMessage(message)
      return
    }
    const once = zh ? '仅本次允许' : 'Allow once'
    const trust = zh ? '信任此软件包' : 'Trust this package'
    const details = zh ? '查看详情' : 'View details'
    const description = zh
      ? '此程序可以使用你的账户权限运行。仅在确认来源可信时继续。校验覆盖 DSH 主包，不含 npm 依赖。'
      : 'This program can run with your account privileges. Continue only if you trust the source. Verification covers the DSH package, excluding npm dependencies.'
    const show =
      status === 'mismatch'
        ? this.window.showErrorMessage.bind(this.window)
        : this.window.showWarningMessage.bind(this.window)
    let expanded = false
    for (;;) {
      const detail = expanded
        ? [
            description,
            'SHA-256',
            evidence?.archive && (zh ? '压缩包  ' : 'Archive  ') + evidence.archive,
            expected && evidence?.archive && (zh ? '预期压缩包  ' : 'Expected archive  ') + expected.archive,
            evidence && (zh ? '主包文件  ' : 'Files  ') + evidence.tree,
            expected && (zh ? '预期主包文件  ' : 'Expected files  ') + expected.tree,
            !evidence && (zh ? '没有可持久信任的摘要。' : 'No digest available for persistent trust.'),
          ]
            .filter(Boolean)
            .join('\n')
        : description
      const choice = await waitForChoice(
        show(
          message,
          { modal: true, detail },
          once,
          ...(evidence ? [trust] : []),
          ...(expanded ? [] : [details]),
        ),
        signal,
      )
      signal?.throwIfAborted()
      if (choice === details) {
        expanded = true
        continue
      }
      if (choice !== once && choice !== trust) throw denied()
      if (this.policy() === 'strict') throw denied()
      if (choice === trust && evidence) {
        const { version, tree, archive } = evidence
        await this.storage.update(
          key,
          [
            { version, tree, ...(archive ? { archive } : {}) },
            ...read(this.storage).filter((item) => item.tree !== tree),
          ].slice(0, 64),
        )
      }
      return
    }
  }

  public async beforeProbe(
    target: string,
    signal?: AbortSignal,
    interactive = true,
  ): Promise<(runtime: DshRuntime) => void> {
    const { result, fingerprint } = await inspectTarget(target, signal)
    const { evidence } = result
    const policy = this.policy()
    const remembered = (): boolean => !!evidence && read(this.storage).some((item) => matches(item, evidence))
    const saved = remembered()
    await this.authorize(result, interactive, signal)
    if (
      result.status !== 'verified' &&
      !saved &&
      (await inspectTarget(target, signal)).fingerprint !== fingerprint
    )
      throw integrityError('DSH changed during confirmation. Retry detection.')
    return (runtime) => {
      if (fingerprint && result.status !== 'verified' && interactive && !saved && !remembered())
        this.launches.set(runtime, { fingerprint, target, policy })
    }
  }

  public async beforeLaunch(runtime: DshRuntime, target: string, signal: AbortSignal): Promise<void> {
    const approval = this.launches.get(runtime)
    this.launches.delete(runtime)
    const { result, fingerprint } = await inspectTarget(target, signal)
    if (
      approval &&
      approval.target === target &&
      approval.fingerprint === fingerprint &&
      approval.policy === this.policy() &&
      this.policy() !== 'strict'
    )
      return
    await this.authorize(result, true, signal)
    if (result.status !== 'verified' && (await inspectTarget(target, signal)).fingerprint !== fingerprint)
      throw integrityError('DSH changed during confirmation. Retry launch.')
  }
}
