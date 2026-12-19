import MarkdownIt from 'markdown-it'
import * as katex from 'katex'
import texmath from 'markdown-it-texmath'
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from 'react'
import { useI18n, type Translate } from '../../i18n.js'
import { writeClipboard } from './clipboard.js'
import { ContentFlow } from '../../components/common/ContentFlow.js'
import {
  cachedCodeHighlight,
  codeHighlightVersion,
  requestCodeHighlight,
  resolveBundledLanguage,
  subscribeCodeHighlights,
  type WebviewLanguage,
} from './shiki.js'
import 'katex/dist/katex.min.css'

const EMPTY_PRODUCED_FILES: readonly string[] = []

/**
 * A streaming block is highlighted again once it has grown by this fraction of
 * its own size. Tokenizing a prefix costs as much as the whole block, so a
 * fixed step would make long blocks quadratic in the number of deltas; scaling
 * the step keeps a block at a bounded number of runs.
 */
const STREAMING_HIGHLIGHT_GROWTH = 8
const STREAMING_HIGHLIGHT_MIN_GROWTH = 256

/**
 * Shiki closes a highlighted block with an empty line for whatever follows its
 * last newline. Streaming code reuses that line for the text still being
 * written, so the in-progress line shows up immediately instead of waiting for
 * the next highlight.
 */
const TRAILING_EMPTY_LINE = '<span class="line"></span></code></pre>'

const markdownRenderer = new MarkdownIt({
  // Model output often contains soft-wrapped source lines. Standard Markdown
  // whitespace keeps those wraps from becoming accidental visual line breaks;
  // explicit hard breaks and blank lines still retain their meaning.
  breaks: false,
  html: false,
  linkify: false,
  typographer: false,
})

// Markdown is model-authored content. Do not leave a native href in the
// Webview: a browser navigation must never happen before the extension host
// has received an explicit user gesture and applied its own policy.
markdownRenderer.renderer.rules.link_open = (tokens, index, options, _env, self): string => {
  const token = tokens[index]
  const href = token?.attrGet('href')
  if (token === undefined || href === null || href === undefined || href.startsWith('#')) {
    return self.renderToken(tokens, index, options)
  }

  token.attrs = (token.attrs ?? []).filter(([name]) => name !== 'href')
  token.attrSet('data-dsh-link', href)
  token.attrSet('role', 'link')
  token.attrSet('tabindex', '0')
  return self.renderToken(tokens, index, options)
}

// Model output is untrusted UI input. Keep raw HTML and remote images out of the
// webview while retaining the common Markdown used in conversations.
markdownRenderer.disable(['image'])
markdownRenderer.use(texmath, {
  engine: katex,
  delimiters: 'dollars',
  katexOptions: {
    // Model output is untrusted. KaTeX's generated markup is safe when macro
    // expansion and HTML trust are disabled; malformed TeX falls back to a
    // visible error instead of aborting the whole message.
    throwOnError: false,
    trust: false,
    output: 'htmlAndMathml',
  },
})

// Models sometimes wrap a complete Markdown link in a code span. Recover that
// narrow form through the normal parser and Host link policy; fenced examples
// and code expressions keep their literal content.
markdownRenderer.core.ruler.after('inline', 'code_span_links', (state): void => {
  for (const block of state.tokens) {
    const children = block.children
    if (children === null) continue
    let insideLink = false
    for (let index = 0; index < children.length; index += 1) {
      const token = children[index]
      if (token?.type === 'link_open') insideLink = true
      if (token?.type === 'link_close') insideLink = false
      if (
        token?.type !== 'code_inline' ||
        insideLink ||
        !token.content.startsWith('[') ||
        !token.content.endsWith(')')
      )
        continue
      const parts = markdownRenderer.parseInline(token.content, {}).at(0)?.children
      if (parts?.length !== 3) continue
      const [open, label, close] = parts
      if (open?.type !== 'link_open' || label?.type !== 'text' || close?.type !== 'link_close') continue
      open.level = token.level
      close.level = token.level
      token.level += 1
      token.content = label.content
      children.splice(index, 1, open, token, close)
      index += 2
    }
  }
})

interface RegionRenderContext {
  readonly streaming: boolean
  readonly memory: HighlightMemory
  readonly t: Translate
  readonly copyButton: string
  readonly codeBlocks: string[]
  lastHighlight?: { html: string; language: WebviewLanguage; block: string }
  quoteDepth: number
  codeIndex: number
}

function regionContext(env: unknown): RegionRenderContext {
  return env as RegionRenderContext
}

function escapeMarkup(value: string): string {
  return markdownRenderer.utils.escapeHtml(value)
}

function fenceLanguage(name: string | undefined): WebviewLanguage | undefined {
  // The alias catalogue is an object. Model-authored fence names must never
  // resolve through its prototype, for example through `constructor`.
  if (name === undefined || Object.hasOwn(Object.prototype, name.trim().toLowerCase())) return undefined
  return resolveBundledLanguage(name)
}

type CopyFeedback = 'idle' | 'copied' | 'failed'

/** The same decorative icons as Icon, used by the delegated Markdown controls. */
function copyIcon(state: CopyFeedback): string {
  const shape =
    state === 'copied'
      ? '<path d="m5 12 4.2 4.2L19 6.5"></path>'
      : state === 'failed'
        ? '<path d="m12 3 9 17H3L12 3Z"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path>'
        : '<rect x="8" y="8" width="11" height="11" rx="1.5"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path>'
  return (
    '<svg class="dsh-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"' +
    ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    shape +
    '</svg>'
  )
}

function blockToolbar(label: string, ariaLabel: string, details: string, copyButton: string): string {
  return (
    `<div class="dsh-markdown__block-toolbar" role="group" aria-label="${escapeMarkup(ariaLabel)}">` +
    `<span class="dsh-markdown__block-label">${escapeMarkup(label)}</span>` +
    `<span class="dsh-markdown__block-meta">${escapeMarkup(details)}</span>` +
    `<div class="dsh-markdown__copy-mount">${copyButton}</div></div>`
  )
}

// Construct the surrounding controls from Markdown tokens. Parsing and then
// serializing the complete rendered message duplicates work on every update.
markdownRenderer.renderer.rules.blockquote_open = (tokens, index, options, env, self): string => {
  regionContext(env).quoteDepth += 1
  return self.renderToken(tokens, index, options)
}
markdownRenderer.renderer.rules.blockquote_close = (tokens, index, options, env, self): string => {
  regionContext(env).quoteDepth -= 1
  return self.renderToken(tokens, index, options)
}
markdownRenderer.renderer.rules.table_open = (tokens, index, options, env, self): string => {
  const { t, quoteDepth, copyButton } = regionContext(env)
  let rows = 0
  let columns = 0
  let inBody = false
  let firstRow = true
  for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
    const type = tokens[cursor]?.type
    if (type === 'table_close') break
    if (type === 'tbody_open') inBody = true
    if (type === 'tr_open' && inBody) rows += 1
    if (type === 'tr_close') firstRow = false
    if (firstRow && (type === 'th_open' || type === 'td_open')) columns += 1
  }
  const label = t('markdown.table')
  const details = t('markdown.tableDimensions', { rows, columns })
  const width = columns >= 4 && quoteDepth === 0 ? 'wide' : 'fill'
  return (
    `<div class="dsh-markdown__copy-region dsh-markdown__copy-region--table dsh-markdown__copy-region--table-${width}">` +
    blockToolbar(label, label, details, copyButton) +
    `<div class="dsh-markdown__table-scroll" tabindex="0" role="region" aria-label="${escapeMarkup(label)}">` +
    self.renderToken(tokens, index, options)
  )
}
markdownRenderer.renderer.rules.table_close = (tokens, index, options, _env, self): string =>
  self.renderToken(tokens, index, options) + '</div></div>'

markdownRenderer.renderer.rules.fence = (tokens, index, _options, env, self): string => {
  const token = tokens[index]
  if (token === undefined) return ''
  const context = regionContext(env)
  const name = markdownRenderer.utils.unescapeAll(token.info).trim().split(/\s+/u)[0] ?? ''
  const language = fenceLanguage(name)
  const slot = name === '' ? undefined : context.codeIndex++
  let highlighted: string | undefined
  if (language !== undefined) {
    highlighted = highlightedBlockHtml(
      language,
      token.content,
      context.streaming,
      context.memory,
      context.streaming ? undefined : `completed:${slot}:${language}`,
    )
  }
  let attrs = token.attrs
  if (name !== '') {
    attrs = attrs?.map(([key, value]) => [key, value]) ?? []
    const classAttr = attrs.find(([key]) => key === 'class')
    if (classAttr === undefined) attrs.push(['class', markdownRenderer.options.langPrefix + name])
    else classAttr[1] += ` ${markdownRenderer.options.langPrefix}${name}`
  }
  const originalAttrs = token.attrs
  token.attrs = attrs
  const codeAttrs = self.renderAttrs(token)
  token.attrs = originalAttrs
  const label =
    language ?? (/^[a-zA-Z0-9][a-zA-Z0-9_+#.-]{0,39}$/u.test(name) ? name : context.t('markdown.plainText'))
  return renderCodeRegion(token.content, label, codeAttrs, highlighted, language, context)
}
markdownRenderer.renderer.rules.code_block = (tokens, index, _options, env, self): string => {
  const token = tokens[index]
  if (token === undefined) return ''
  const context = regionContext(env)
  return renderCodeRegion(
    token.content,
    context.t('markdown.plainText'),
    '',
    undefined,
    undefined,
    context,
    self.renderAttrs(token),
  )
}

function renderCodeRegion(
  source: string,
  label: string,
  codeAttrs: string,
  highlighted: string | undefined,
  language: WebviewLanguage | undefined,
  context: RegionRenderContext,
  preAttrs = '',
): string {
  const { t } = context
  const ariaLabel = t('markdown.codeBlock', { language: label })
  const trimmed = source.endsWith('\n') ? source.slice(0, -1) : source
  let lines = trimmed === '' ? 0 : 1
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed.charCodeAt(index) === 10) lines += 1
  }
  const details = t('markdown.codeLines', { count: lines })
  const accessibility = ` tabindex="0" role="region" aria-label="${escapeMarkup(ariaLabel)}"`
  // The translator is fixed for one render. Reuse only the last identical
  // Shiki result within that region, never across messages or locales.
  let block: string | undefined
  if (highlighted !== undefined && language !== undefined && typeof document !== 'undefined') {
    const last = context.lastHighlight
    if (last?.html === highlighted && last.language === language) block = last.block
    else {
      // Shiki owns this markup. An isolated template lets the browser apply the
      // same attributes without rewriting HTML or parsing unrelated content.
      const template = document.createElement('template')
      template.innerHTML = highlighted
      const pre = template.content.firstElementChild
      if (pre?.tagName === 'PRE') {
        pre.setAttribute('data-code-language', language)
        pre.setAttribute('tabindex', '0')
        pre.setAttribute('role', 'region')
        pre.setAttribute('aria-label', ariaLabel)
        block = pre.outerHTML
        context.lastHighlight = { html: highlighted, language, block }
      }
    }
  }
  block ??= `<pre${preAttrs}${accessibility}><code${codeAttrs}>${escapeMarkup(source)}</code></pre>`
  context.codeBlocks.push(block)
  return (
    '<div class="dsh-markdown__copy-region dsh-markdown__copy-region--code">' +
    blockToolbar(label, ariaLabel, details, context.copyButton) +
    block +
    '</div>\n'
  )
}

export interface MarkdownContentProps {
  readonly markdown: string
  /** Streaming messages render completed blocks separately from the tail. */
  readonly streaming?: boolean
  readonly onOpenLink?: ((href: string) => void) | undefined
  /** Successful mutation paths from the closing assistant turn. */
  readonly producedFiles?: readonly string[]
}

export const MarkdownContent = memo(function MarkdownContent({
  markdown,
  streaming = false,
  onOpenLink,
  producedFiles = EMPTY_PRODUCED_FILES,
}: MarkdownContentProps): ReactElement {
  const { t } = useI18n()
  const contentRef = useRef<HTMLDivElement>(null)
  const markdownProjector = useMemo(() => createMarkdownProjector(), [])
  const highlightMemory = useRef<HighlightMemory>(new Map())
  const copyPending = useRef(new WeakSet<HTMLButtonElement>())
  const copyTimers = useRef(new Map<HTMLButtonElement, number>())
  const copyGeneration = useRef(0)
  const appliedPrimary = useRef<AppliedCodeBlocks | undefined>(undefined)
  const appliedTail = useRef<AppliedCodeBlocks | undefined>(undefined)
  // The Host already bounds and batches live views. Render their current tail
  // immediately; the projector memoizes completed blocks independently.
  const projection = useMemo(
    () => markdownProjector(markdown, streaming),
    [markdown, markdownProjector, streaming],
  )
  const primaryTokens = useMemo(
    () => markdownRenderer.parse(projection.primarySource, {}),
    [projection.primarySource],
  )
  const tailTokens = useMemo(
    () => (projection.tailSource === null ? null : markdownRenderer.parse(projection.tailSource, {})),
    [projection.tailSource],
  )
  const primaryHighlights = useMemo(
    () => highlightDependencies(primaryTokens, streaming),
    [primaryTokens, streaming],
  )
  const tailHighlights = useMemo(
    () => (tailTokens === null ? [] : highlightDependencies(tailTokens, true)),
    [tailTokens],
  )
  const hasHighlights = primaryHighlights.length > 0 || tailHighlights.length > 0
  // Plain messages do not participate in Shiki's global notifications.
  const highlightVersion = useSyncExternalStore(
    hasHighlights ? subscribeCodeHighlights : subscribeToNoHighlights,
    hasHighlights ? codeHighlightVersion : noHighlightVersion,
  )
  const primaryRender = useRef<RegionRenderCache | undefined>(undefined)
  const tailRender = useRef<RegionRenderCache | undefined>(undefined)
  const frozenRegion = useMemo(
    () =>
      renderChangedRegion(
        primaryTokens,
        primaryHighlights,
        streaming,
        highlightMemory.current,
        t,
        primaryRender,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [primaryTokens, streaming, highlightVersion, t],
  )
  const tailRegion = useMemo(
    () =>
      tailTokens === null
        ? null
        : renderChangedRegion(tailTokens, tailHighlights, true, highlightMemory.current, t, tailRender),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tailTokens, highlightVersion, t],
  )
  // A source change owns the region's HTML. A highlight completion only updates
  // its code blocks, so React keeps all other DOM, controls and focus intact.
  const primaryMarkup = useMemo(
    () => ({ __html: frozenRegion.html, blocks: frozenRegion.codeBlocks }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [primaryTokens, streaming, t],
  )
  const tailMarkup = useMemo(
    () => ({ __html: tailRegion?.html ?? '', blocks: tailRegion?.codeBlocks ?? [] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tailTokens, t],
  )
  const tailHtml = tailRegion?.html ?? null

  useLayoutEffect(() => {
    const container = contentRef.current
    if (container === null) return
    const primaryRoot =
      tailRegion === null ? container : container.querySelector<HTMLElement>('[data-dsh-markdown-frozen]')
    if (primaryRoot !== null) {
      appliedPrimary.current = syncCodeBlocks(
        primaryRoot,
        primaryMarkup,
        frozenRegion,
        appliedPrimary.current,
      )
    }
    const tailRoot =
      tailRegion === null ? null : container.querySelector<HTMLElement>(':scope > [data-dsh-markdown-tail]')
    appliedTail.current =
      tailRoot === null || tailRegion === null
        ? undefined
        : syncCodeBlocks(tailRoot, tailMarkup, tailRegion, appliedTail.current)
  }, [frozenRegion, primaryMarkup, tailMarkup, tailRegion])

  useEffect(
    () => () => {
      copyGeneration.current += 1
      for (const timer of copyTimers.current.values()) window.clearTimeout(timer)
      copyTimers.current.clear()
    },
    [],
  )

  useEffect(() => {
    const container = contentRef.current
    if (container === null) return
    const mentions: MountedFileMention[] = []
    if (!streaming && onOpenLink !== undefined && producedFiles.length > 0) {
      for (const code of Array.from(container.querySelectorAll<HTMLElement>('code'))) {
        // Fenced examples stay literal; an explicit link already owns its
        // target and must not get a nested button with a different path.
        if (code.closest('pre, a') !== null) continue
        const value = code.textContent ?? ''
        const path = resolveProducedPath(producedFiles, value)
        if (path === undefined) continue

        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'dsh-inline-reference'
        button.title = path
        button.setAttribute('aria-label', t('timeline.openProduced', { name: path }))
        button.textContent = value
        const handleClick = (): void => onOpenLink(path)
        button.addEventListener('click', handleClick)
        code.replaceWith(button)
        mentions.push({ button, code, handleClick })
      }
    }

    return () => {
      for (const mention of mentions) {
        mention.button.removeEventListener('click', mention.handleClick)
        if (mention.button.parentNode !== null) mention.button.replaceWith(mention.code)
      }
    }
  }, [markdown, onOpenLink, producedFiles, streaming, t])

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const copyButton = target.closest<HTMLButtonElement>('button[data-dsh-markdown-copy]')
    if (copyButton !== null && contentRef.current?.contains(copyButton)) {
      const region = copyButton.closest<HTMLElement>('.dsh-markdown__copy-region')
      const block = region?.querySelector<HTMLElement>('pre, table')
      if (block === undefined || block === null || copyPending.current.has(copyButton)) return
      if (copyTimers.current.has(copyButton)) return
      event.preventDefault()
      copyPending.current.add(copyButton)
      const generation = copyGeneration.current
      const finish = (success: boolean): void => {
        copyPending.current.delete(copyButton)
        if (generation !== copyGeneration.current || !copyButton.isConnected) return
        const label = t(success ? 'message.copied' : 'message.copyFailed')
        copyButton.setAttribute('aria-label', label)
        copyButton.title = label
        copyButton.innerHTML = copyIcon(success ? 'copied' : 'failed')
        const status = document.createElement('span')
        status.className = 'dsh-sr-only'
        status.setAttribute('role', 'status')
        status.textContent = label
        copyButton.after(status)
        const timer = window.setTimeout(() => {
          copyTimers.current.delete(copyButton)
          copyButton.setAttribute('aria-label', t('message.copy'))
          copyButton.title = t('message.copy')
          copyButton.innerHTML = copyIcon('idle')
          status.remove()
        }, 1_000)
        copyTimers.current.set(copyButton, timer)
      }
      void writeClipboard(copyableMarkdown(block)).then(finish, () => finish(false))
      return
    }
    const link = target.closest<HTMLElement>('[data-dsh-link]')
    const href = link?.getAttribute('data-dsh-link')
    if (href === null || href === undefined || href.trim() === '') return
    event.preventDefault()
    onOpenLink?.(href)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const target = event.target
    if (!(target instanceof Element)) return
    const link = target.closest<HTMLElement>('[data-dsh-link]')
    const href = link?.getAttribute('data-dsh-link')
    if (href === null || href === undefined || href.trim() === '') return
    event.preventDefault()
    onOpenLink?.(href)
  }

  return (
    <>
      <ContentFlow
        ref={contentRef}
        className={`dsh-markdown${streaming ? ' dsh-markdown--streaming' : ''}`}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        dangerouslySetInnerHTML={tailHtml === null ? primaryMarkup : undefined}
      >
        {tailHtml === null ? null : (
          <>
            <div data-dsh-markdown-frozen="true" dangerouslySetInnerHTML={primaryMarkup} />
            {tailHtml === '' ? null : (
              <div data-dsh-markdown-tail="true" dangerouslySetInnerHTML={tailMarkup} />
            )}
          </>
        )}
      </ContentFlow>
    </>
  )
})

interface MarkdownProjection {
  /** Markdown source for the whole message or its frozen streaming prefix. */
  readonly primarySource: string
  /** Streaming tail region, or `null` when the message renders as one region. */
  readonly tailSource: string | null
}

interface HighlightedBlock {
  readonly code: string
  readonly html: string
}

interface HighlightSlot {
  /** Highlight currently on screen for this block, `undefined` before the first. */
  readonly shown: HighlightedBlock | undefined
  /** Length of the code text whose highlight was requested last. */
  readonly requested: number
}

/**
 * Per-block highlight state. It lets a delta extend the colors already on
 * screen and spaces out Shiki runs for a block that is still being written.
 */
type HighlightMemory = Map<string, HighlightSlot>

function createMarkdownProjector(): (markdown: string, streaming: boolean) => MarkdownProjection {
  let previousStreamingMarkdown: string | undefined
  let previousStreamingBlocks: readonly string[] | undefined

  return (markdown, streaming) => {
    if (!streaming) {
      previousStreamingMarkdown = undefined
      previousStreamingBlocks = undefined
      return { primarySource: markdown, tailSource: null }
    }
    const blocks =
      previousStreamingMarkdown === undefined || previousStreamingBlocks === undefined
        ? splitMarkdownBlocks(markdown)
        : (appendStreamingBlock(previousStreamingMarkdown, previousStreamingBlocks, markdown) ??
          splitMarkdownBlocks(markdown))
    previousStreamingMarkdown = markdown
    previousStreamingBlocks = blocks
    if (blocks.length <= 1) return { primarySource: markdown, tailSource: null }

    // The last non-blank block is the only block that can still change as a
    // delta arrives. Closed fenced blocks are stable even without a following
    // blank line, so they can be frozen immediately.
    const stableCount = stableBlockCount(markdown, blocks)
    const frozen = blocks.slice(0, stableCount).join('\n\n')
    const tail = blocks.slice(stableCount).join('\n\n')
    return {
      primarySource: frozen,
      tailSource: tail,
    }
  }
}

/**
 * Most model deltas extend the current line. Reuse the already split block
 * prefix for that path; any newline can change paragraph/fence boundaries, so
 * those updates intentionally fall back to the complete splitter.
 */
function appendStreamingBlock(
  previousMarkdown: string,
  previousBlocks: readonly string[],
  nextMarkdown: string,
): readonly string[] | undefined {
  if (!nextMarkdown.startsWith(previousMarkdown)) return undefined
  if (nextMarkdown === previousMarkdown) return previousBlocks
  const appended = nextMarkdown.slice(previousMarkdown.length)
  if (appended.includes('\r') || appended.includes('\n') || /\n[ \t]*$/u.test(previousMarkdown))
    return undefined
  const last = previousBlocks[previousBlocks.length - 1]
  if (last === undefined) return undefined
  return [...previousBlocks.slice(0, -1), `${last}${appended}`]
}

function splitMarkdownBlocks(markdown: string): string[] {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const blocks: string[] = []
  const current: string[] = []
  let fence: '`' | '~' | undefined

  const flush = (): void => {
    if (current.length === 0) return
    blocks.push(current.join('\n'))
    current.length = 0
  }

  for (const line of lines) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/u)
    if (marker !== null) {
      const nextFence = marker[1]?.startsWith('~') === true ? '~' : '`'
      if (fence === undefined) fence = nextFence
      else if (nextFence === fence) fence = undefined
      current.push(line)
      continue
    }
    if (fence === undefined && line.trim() === '') flush()
    else current.push(line)
  }
  flush()
  return blocks
}

/**
 * Equivalent to `/\n\s*\n\s*$/u.test(text)`: the trailing whitespace run
 * contains at least two newlines. The regex's two overlapping `\s*` backtrack
 * cubically on long newline runs, which a streaming delta can append; a single
 * backward scan keeps the same Unicode-whitespace semantics in linear time.
 */
function endsWithBlankLine(text: string): boolean {
  const whitespace = /\s/u
  let newlines = 0
  for (let index = text.length - 1; index >= 0; index--) {
    const char = text.charAt(index)
    if (char === '\n') {
      if (++newlines === 2) return true
    } else if (!whitespace.test(char)) return false
  }
  return false
}

function stableBlockCount(markdown: string, blocks: readonly string[]): number {
  if (blocks.length === 0) return 0
  if (endsWithBlankLine(markdown)) return blocks.length
  const last = blocks[blocks.length - 1] ?? ''
  if (/^\s*(`{3,}|~{3,})[\s\S]*\n\s*\1\s*$/u.test(last)) return blocks.length
  return Math.max(0, blocks.length - 1)
}

type MarkdownTokens = ReturnType<typeof markdownRenderer.parse>

interface HighlightDependency {
  readonly language: WebviewLanguage
  readonly code: string
}

interface RegionRenderCache {
  readonly tokens: MarkdownTokens
  readonly streaming: boolean
  readonly translate: Translate
  readonly highlights: readonly (string | null | undefined)[]
  readonly region: RenderedRegion
}

interface RenderedRegion {
  readonly html: string
  readonly codeBlocks: readonly string[]
}

interface AppliedCodeBlocks {
  readonly root: HTMLElement
  readonly markup: { readonly __html: string; readonly blocks: readonly string[] }
  readonly blocks: readonly string[]
}

type SelectionPoint =
  | { readonly kind: 'block'; readonly block: HTMLElement; readonly offset: number }
  | { readonly kind: 'node'; readonly node: Node; readonly offset: number }

function selectionPoint(node: Node, offset: number, changed: ReadonlySet<HTMLElement>): SelectionPoint {
  const element = node instanceof Element ? node : node.parentElement
  const block = element?.closest<HTMLElement>('.dsh-markdown__copy-region--code > pre')
  if (block === undefined || block === null || !changed.has(block)) return { kind: 'node', node, offset }
  const range = document.createRange()
  range.selectNodeContents(block)
  range.setEnd(node, offset)
  return { kind: 'block', block, offset: range.toString().length }
}

function restoreSelectionPoint(point: SelectionPoint): { node: Node; offset: number } {
  if (point.kind === 'node') return point
  const walker = document.createTreeWalker(point.block, NodeFilter.SHOW_TEXT)
  let remaining = point.offset
  let node = walker.nextNode()
  let last: Node | null = null
  while (node !== null) {
    const length = node.textContent?.length ?? 0
    if (remaining <= length) return { node, offset: remaining }
    remaining -= length
    last = node
    node = walker.nextNode()
  }
  return last === null
    ? { node: point.block, offset: 0 }
    : { node: last, offset: last.textContent?.length ?? 0 }
}

/** Replace only changed code contents while keeping the surrounding DOM and focus. */
function syncCodeBlocks(
  root: HTMLElement,
  markup: AppliedCodeBlocks['markup'],
  region: RenderedRegion,
  applied: AppliedCodeBlocks | undefined,
): AppliedCodeBlocks {
  const before =
    applied?.root === root && applied.markup.__html === markup.__html ? applied.blocks : markup.blocks
  const after = region.codeBlocks
  const next = { root, markup, blocks: after }
  if (before === after) return next
  const changes: number[] = []
  for (let index = 0; index < after.length; index += 1) {
    if (before[index] !== after[index]) changes.push(index)
  }
  if (before.length === after.length && changes.length === 0) return next
  const blocks = root.querySelectorAll<HTMLElement>('.dsh-markdown__copy-region--code > pre')
  if (blocks.length !== after.length || before.length !== after.length) {
    // The renderer and browser disagreed on the structure. Restore the complete
    // trusted renderer output before attempting any partial update.
    root.innerHTML = region.html
    return next
  }
  const changed = new Set<HTMLElement>()
  for (const index of changes) {
    const block = blocks[index]
    if (block !== undefined) changed.add(block)
  }
  const selection = document.getSelection()
  const anchor =
    selection?.anchorNode == null
      ? undefined
      : selectionPoint(selection.anchorNode, selection.anchorOffset, changed)
  const focus =
    selection?.focusNode == null
      ? undefined
      : selectionPoint(selection.focusNode, selection.focusOffset, changed)
  let lastHtml: string | undefined
  let templateBlock: Element | null = null
  for (const index of changes) {
    const block = blocks[index]
    const html = after[index]
    if (block === undefined || html === undefined) continue
    if (html !== lastHtml) {
      const template = document.createElement('template')
      template.innerHTML = html
      templateBlock = template.content.firstElementChild
      lastHtml = html
    }
    if (templateBlock?.tagName !== 'PRE') continue
    for (const attribute of Array.from(block.attributes)) {
      if (!templateBlock.hasAttribute(attribute.name)) block.removeAttribute(attribute.name)
    }
    for (const attribute of Array.from(templateBlock.attributes)) {
      if (block.getAttribute(attribute.name) !== attribute.value)
        block.setAttribute(attribute.name, attribute.value)
    }
    block.replaceChildren(...Array.from(templateBlock.childNodes, (child) => child.cloneNode(true)))
  }
  if (
    selection !== null &&
    anchor !== undefined &&
    focus !== undefined &&
    (anchor.kind === 'block' || focus.kind === 'block')
  ) {
    const start = restoreSelectionPoint(anchor)
    const end = restoreSelectionPoint(focus)
    if (start.node.isConnected && end.node.isConnected) {
      selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
    }
  }
  return next
}

const subscribeToNoHighlights = (): (() => void) => () => undefined
const noHighlightVersion = (): number => 0

function highlightDependencies(tokens: MarkdownTokens, streaming: boolean): readonly HighlightDependency[] {
  const dependencies: HighlightDependency[] = []
  for (const token of tokens) {
    if (token.type !== 'fence') continue
    const name = markdownRenderer.utils.unescapeAll(token.info).trim().split(/\s+/u)[0]
    const language = fenceLanguage(name)
    if (language === undefined) continue
    const boundary = streaming ? token.content.lastIndexOf('\n') : token.content.length - 1
    if (boundary < 0) continue
    dependencies.push({ language, code: token.content.slice(0, boundary + 1) })
  }
  return dependencies
}

function renderChangedRegion(
  tokens: MarkdownTokens,
  dependencies: readonly HighlightDependency[],
  streaming: boolean,
  memory: HighlightMemory,
  t: Translate,
  cache: { current: RegionRenderCache | undefined },
): RenderedRegion {
  const previous = cache.current
  let changed =
    previous === undefined ||
    previous.tokens !== tokens ||
    previous.streaming !== streaming ||
    previous.translate !== t
  const highlights = dependencies.map(({ language, code }, index) => {
    const current = cachedCodeHighlight(language, code)
    const shown =
      previous?.tokens === tokens && previous.streaming === streaming ? previous.highlights[index] : undefined
    // Evicting a completed highlight from the shared cache does not change
    // the markup already shown in this message.
    if (current === undefined && typeof shown === 'string') return shown
    if (current !== shown) changed = true
    return current
  })
  if (!changed && previous !== undefined) return previous.region
  const region = renderRegion(tokens, streaming, memory, t)
  cache.current = { tokens, streaming, translate: t, highlights, region }
  return region
}

function renderRegion(
  tokens: MarkdownTokens,
  streaming: boolean,
  memory: HighlightMemory,
  t: Translate,
): RenderedRegion {
  const label = escapeMarkup(t('message.copy'))
  const copyButton = streaming
    ? ''
    : `<button type="button" class="dsh-markdown__copy-button" data-dsh-markdown-copy aria-label="${label}" title="${label}">${copyIcon('idle')}</button>`
  const context: RegionRenderContext = {
    streaming,
    memory,
    t,
    copyButton,
    codeBlocks: [],
    quoteDepth: 0,
    codeIndex: 0,
  }
  return {
    html: markdownRenderer.renderer.render(tokens, markdownRenderer.options, context),
    codeBlocks: context.codeBlocks,
  }
}

function highlightedBlockHtml(
  language: WebviewLanguage,
  code: string,
  streaming: boolean,
  memory: HighlightMemory,
  slot = blockSlot(language, code),
): string | undefined {
  // Shiki tokenizes from left to right, so a prefix of the block always yields
  // the same tokens as the finished block. Only the text behind the last
  // newline is still being written: it stays plaintext, and the next highlight
  // picks it up once its own line is complete.
  const boundary = streaming ? code.lastIndexOf('\n') : code.length - 1
  if (boundary < 0) return undefined
  const stable = code.slice(0, boundary + 1)
  const entry = memory.get(slot) ?? memory.get(blockSlot(language, code))
  // A retried attempt can replace the text with a shorter one, which makes the
  // remembered progress meaningless until a new highlight lands.
  const rewritten = entry?.shown !== undefined && !stable.startsWith(entry.shown.code)
  const exact = cachedCodeHighlight(language, stable)
  const onScreen: HighlightedBlock | undefined =
    typeof exact === 'string' ? { code: stable, html: exact } : rewritten ? undefined : entry?.shown
  let requested = rewritten ? 0 : Math.max(entry?.requested ?? 0, onScreen?.code.length ?? 0)

  // A streaming block re-renders on every delta but is only re-tokenized once
  // it has grown by its own step; the text in between keeps the colors already
  // on screen and stays plaintext past that prefix.
  if (
    typeof exact !== 'string' &&
    onScreen?.code !== stable &&
    (!streaming || requested === 0 || stable.length - requested >= growthStep(stable.length))
  ) {
    requestCodeHighlight(language, stable)
    requested = Math.max(requested, stable.length)
  }
  memory.set(slot, { shown: onScreen, requested })

  if (onScreen === undefined) return undefined
  return withPlainRemainder(onScreen.html, code.slice(onScreen.code.length))
}

/**
 * Streaming blocks grow by a line at a time, so a fixed re-highlight interval
 * would re-tokenize a long block once per line. Growing the step with the block
 * keeps every block at a bounded number of runs while the in-progress text is
 * still shown immediately.
 */
function growthStep(length: number): number {
  return Math.max(STREAMING_HIGHLIGHT_MIN_GROWTH, Math.floor(length / STREAMING_HIGHLIGHT_GROWTH))
}

/** Identify a block by its first line: stable while a block grows, and the same
 * line in the frozen and the live region of the message. */
function blockSlot(language: WebviewLanguage, code: string): string {
  const lineBreak = code.indexOf('\n')
  return `${language}\u0000${lineBreak === -1 ? code : code.slice(0, lineBreak)}`
}

function withPlainRemainder(html: string, remainder: string): string | undefined {
  if (remainder === '') return html
  if (!html.endsWith(TRAILING_EMPTY_LINE)) return undefined
  const start = html.slice(0, -TRAILING_EMPTY_LINE.length)
  return `${start}<span class="line">${markdownRenderer.utils.escapeHtml(remainder)}</span></code></pre>`
}

interface MountedFileMention {
  readonly button: HTMLButtonElement
  readonly code: HTMLElement
  readonly handleClick: () => void
}

function resolveProducedPath(paths: readonly string[], value: string): string | undefined {
  if (paths.includes(value)) return value
  const matches = paths.filter((path) => producedFileBasename(path) === value)
  return matches.length === 1 ? matches[0] : undefined
}

function producedFileBasename(value: string): string {
  const slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  return slash === -1 ? value : value.slice(slash + 1)
}

function copyableMarkdown(target: HTMLElement): string {
  if (target instanceof HTMLTableElement) {
    return Array.from(target.rows, (row) =>
      Array.from(row.cells, (cell) => cell.textContent?.trim() ?? '').join('\t'),
    ).join('\n')
  }
  return target.textContent ?? ''
}
