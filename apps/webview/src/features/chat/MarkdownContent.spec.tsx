// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MarkdownContent } from './MarkdownContent.js'
import { writeClipboard } from './clipboard.js'

vi.mock('./clipboard.js', () => ({ writeClipboard: vi.fn().mockResolvedValue(true) }))

describe('MarkdownContent', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.mocked(writeClipboard).mockReset().mockResolvedValue(true)
  })

  it('renders conversation Markdown as structured content', () => {
    render(
      <MarkdownContent
        markdown={
          '# Release notes\n\n**Ready** with `pnpm check`.\n\n- stable\n- readable\n\n[Docs](https://example.com)'
        }
      />,
    )

    expect(screen.getByRole('heading', { name: 'Release notes' })).toBeDefined()
    expect(screen.getByText('Ready')).toBeDefined()
    expect(screen.getByText('pnpm check')).toBeDefined()
    expect(screen.getByRole('list')).toBeDefined()
    const link = screen.getByRole('link', { name: 'Docs' })
    expect(link.getAttribute('href')).toBeNull()
  })

  it.each([
    { markdown: '[Docs](https://example.com)', name: 'Docs', href: 'https://example.com' },
    { markdown: '[.gitignore](.gitignore)', name: '.gitignore', href: '.gitignore' },
  ])('requires an explicit gesture before delegating $markdown', ({ markdown, name, href }) => {
    const onOpenLink = vi.fn()
    render(<MarkdownContent markdown={markdown} onOpenLink={onOpenLink} />)

    const link = screen.getByRole('link', { name })
    expect(onOpenLink).not.toHaveBeenCalled()
    fireEvent.click(link)
    expect(onOpenLink).toHaveBeenCalledWith(href)
  })

  it.each(['[`report.html`](docs/source.html)', '`[report.html](docs/source.html)`'])(
    'preserves an explicit link target when its code label is also a produced file: %s',
    (markdown) => {
      const onOpenLink = vi.fn()
      render(<MarkdownContent markdown={markdown} producedFiles={['report.html']} onOpenLink={onOpenLink} />)

      const link = screen.getByRole('link', { name: 'report.html' })
      fireEvent.click(link.querySelector('code') ?? link)
      expect(onOpenLink).toHaveBeenCalledWith('docs/source.html')
    },
  )

  it('does not allow raw HTML or remote image tags from model output', () => {
    const { container } = render(
      <MarkdownContent markdown={'<script>alert(1)</script>\n\n![secret](https://example.com/secret.png)'} />,
    )

    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<script>alert(1)</script>')
  })

  it('labels highlighted code and tables without placing metadata inside copied content', async () => {
    render(
      <MarkdownContent
        markdown={
          '```ts\nconst value = 1\nconst next = 2\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
        }
      />,
    )
    const toolbar = await screen.findByRole('group', { name: 'Code block: typescript' })
    expect(toolbar.textContent).toContain('Lines: 2')
    const code = screen.getByRole('region', { name: 'Code block: typescript' })
    expect(code.getAttribute('tabindex')).toBe('0')
    expect(code.textContent).toBe('const value = 1\nconst next = 2\n')
    expect(screen.getByRole('group', { name: 'Table' }).textContent).toContain('Rows: 2 · Columns: 2')
  })

  it('keeps unknown language labels bounded and treats markup-like fence metadata as text', async () => {
    render(
      <MarkdownContent markdown={'```custom-dsl\nvalue\n```\n\n```<img-onerror=alert(1)>\nplain\n```'} />,
    )
    expect(await screen.findByRole('group', { name: 'Code block: custom-dsl' })).toBeDefined()
    expect(screen.getByRole('group', { name: 'Code block: Text' })).toBeDefined()
    expect(document.querySelector('img')).toBeNull()
  })

  it('treats inherited object keys as plain language labels', () => {
    const { container } = render(<MarkdownContent markdown={'```constructor\nvalue\n```'} />)
    expect(screen.getByRole('group', { name: 'Code block: constructor' })).toBeDefined()
    expect(container.querySelector('pre[data-code-language]')).toBeNull()
  })

  it('keeps wide tables in blockquotes within the quote and copies only cell content', async () => {
    const { container } = render(
      <MarkdownContent
        markdown={
          '| A | B | C | D |\n| --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 |\n\n' +
          '> | Q | R | S | T |\n> | --- | --- | --- | --- |\n> | x | y | z | w |'
        }
      />,
    )
    expect(container.querySelectorAll('.dsh-markdown__copy-region--table-wide')).toHaveLength(1)
    expect(container.querySelector('blockquote .dsh-markdown__copy-region--table-fill')).not.toBeNull()
    const buttons = screen.getAllByRole('button', { name: 'Copy' })
    const first = buttons[0]
    if (first === undefined) throw new Error('Missing copy button')
    fireEvent.click(first)
    await waitFor(() => expect(writeClipboard).toHaveBeenCalledWith('A\tB\tC\tD\n1\t2\t3\t4'))
  })

  it('keeps native copy controls focused and announces success and failure until reset', async () => {
    vi.useFakeTimers()
    render(<MarkdownContent markdown={'```text\nfirst\n```\n\n```text\nsecond\n```'} />)
    const buttons = screen.getAllByRole('button', { name: 'Copy' })
    const first = buttons[0]
    const second = buttons[1]
    if (first === undefined || second === undefined) throw new Error('Missing copy controls')
    first.focus()
    await act(async () => {
      fireEvent.click(first)
      fireEvent.click(first)
      await Promise.resolve()
    })
    expect(document.activeElement).toBe(first)
    expect(writeClipboard).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('Copied')
    vi.mocked(writeClipboard).mockResolvedValueOnce(false)
    await act(async () => {
      fireEvent.click(second)
      await Promise.resolve()
    })
    expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain('Copy failed')
    await act(() => vi.advanceTimersByTime(1_000))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Copy' })).toHaveLength(2)
  })

  it('escapes fenced code and preserves math and explicit links alongside tables', () => {
    const { container } = render(
      <MarkdownContent
        markdown={
          '```bad\n</code><img src=x onerror=alert(1)> & "\n```\n\n' +
          '$x^2$ and [docs](https://example.com)\n\n| a | b |\n| --- | --- |\n| c | d |'
        }
      />,
    )
    expect(container.querySelector('img, script')).toBeNull()
    expect(container.querySelector('pre')?.textContent).toContain('</code><img src=x onerror=alert(1)> & "')
    expect(container.querySelector('.katex')).not.toBeNull()
    expect(screen.getByRole('link', { name: 'docs' }).getAttribute('href')).toBeNull()
    expect(container.querySelector('table')?.rows).toHaveLength(2)
  })

  it('opens a unique produced-file mention and leaves an ambiguous mention as text', () => {
    const onOpenLink = vi.fn()
    render(
      <MarkdownContent
        markdown={'Created `report.html` and `style.css`; the second name is ambiguous.'}
        producedFiles={['site/report.html', 'a/style.css', 'b/style.css']}
        onOpenLink={onOpenLink}
      />,
    )
    const link = screen.getByRole('button', { name: 'Open site/report.html' })
    expect(link.textContent).toBe('report.html')
    expect(screen.getByText('style.css')).toBeDefined()
    expect(screen.queryByRole('button', { name: /style\.css/u })).toBeNull()
    fireEvent.click(link)
    expect(onOpenLink).toHaveBeenCalledWith('site/report.html')
  })
})
