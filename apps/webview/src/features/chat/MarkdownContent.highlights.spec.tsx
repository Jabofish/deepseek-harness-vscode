// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MarkdownContent } from './MarkdownContent.js'

const highlights = vi.hoisted(() => ({
  cache: new Map<string, string | null>(),
  listeners: new Set<() => void>(),
  version: 0,
}))

vi.mock('./shiki.js', () => ({
  cachedCodeHighlight: (_language: string, code: string) => highlights.cache.get(code),
  codeHighlightVersion: () => highlights.version,
  requestCodeHighlight: vi.fn(),
  resolveBundledLanguage: (name: string | undefined) =>
    name === 'ts' || name === 'typescript' ? 'typescript' : undefined,
  subscribeCodeHighlights: (listener: () => void) => {
    highlights.listeners.add(listener)
    return () => highlights.listeners.delete(listener)
  },
}))

function publish(code: string, html: string): void {
  highlights.cache.set(code, html)
  highlights.version += 1
  for (const listener of highlights.listeners) listener()
}

describe('Markdown highlight updates', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    highlights.cache.clear()
    highlights.listeners.clear()
    highlights.version = 0
  })

  it('reuses markup for unrelated highlights and renders a matching completion', () => {
    highlights.cache.set('first\n', '<pre class="shiki"><code>first</code></pre>')
    const { container } = render(<MarkdownContent markdown={'```ts\nfirst\n```\n\n```ts\nsecond\n```'} />)
    const createElement = vi.spyOn(document, 'createElement')

    act(() => publish('other\n', '<pre><code>other</code></pre>'))
    expect(createElement.mock.calls.filter(([tag]) => tag === 'template')).toHaveLength(0)
    expect(container.querySelectorAll('pre[data-code-language]')).toHaveLength(1)

    act(() => publish('second\n', '<pre class="shiki"><code>second</code></pre>'))
    expect(container.querySelectorAll('pre[data-code-language]')).toHaveLength(2)

    createElement.mockClear()
    highlights.cache.delete('first\n')
    act(() => publish('other again\n', '<pre><code>other again</code></pre>'))
    expect(createElement.mock.calls.filter(([tag]) => tag === 'template')).toHaveLength(0)
    expect(container.querySelectorAll('pre[data-code-language]')).toHaveLength(2)
  })

  it('decorates repeated identical highlights once without sharing copy targets', () => {
    highlights.cache.set('same\n', '<pre><code>same</code></pre>')
    const create = vi.spyOn(document, 'createElement')
    const { container } = render(<MarkdownContent markdown={'```ts\nsame\n```\n\n'.repeat(20)} />)
    expect(container.querySelectorAll('pre[data-code-language="typescript"]')).toHaveLength(20)
    expect(container.querySelectorAll('.dsh-markdown__copy-mount button')).toHaveLength(20)
    expect(create.mock.calls.filter(([tag]) => tag === 'template')).toHaveLength(1)
  })

  it('does not subscribe plain messages to highlight updates', () => {
    render(<MarkdownContent markdown={'| A | B |\n| --- | --- |\n| 1 | 2 |'} />)
    expect(highlights.listeners.size).toBe(0)
  })

  it('updates only code contents while retaining table controls, focus and selection', () => {
    const { container } = render(
      <MarkdownContent markdown={'| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```ts\nfirst\n```'} />,
    )
    const table = container.querySelector('table')
    const button = container.querySelector<HTMLButtonElement>('button[data-dsh-markdown-copy]')
    const pre = container.querySelector('pre')
    const text = pre?.querySelector('code')?.firstChild
    if (button === null || pre === null || text == null) throw new Error('Missing Markdown blocks')
    button.focus()
    act(() => publish('first\n', '<pre class="shiki"><code><span>first\n</span></code></pre>'))
    expect(container.querySelector('table')).toBe(table)
    expect(container.querySelector('pre')).toBe(pre)
    expect(document.activeElement).toBe(button)

    pre.focus()
    const highlightedText = pre.querySelector('span')?.firstChild
    if (highlightedText == null) throw new Error('Missing highlighted text')
    const selection = document.getSelection()
    if (selection === null) throw new Error('Missing selection')
    selection.setBaseAndExtent(highlightedText, 1, highlightedText, 4)
    act(() => publish('first\n', '<pre class="shiki"><code><span>fi</span><span>rst\n</span></code></pre>'))
    expect(document.activeElement).toBe(pre)
    expect(selection.toString()).toBe('irs')
    expect(container.querySelector('table')).toBe(table)
    selection.removeAllRanges()
  })
})
