// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolCallView } from '@dsh-vscode/domain'
import type { ReactElement } from 'react'
import { ConversationLayoutProvider } from '../../app/ConversationLayoutProvider.js'
import type { TranscriptViewMode } from '../../app/ui-preferences.js'
import { I18nProvider, setActiveLocale } from '../../i18n.js'
import { Timeline } from './Timeline.js'
import { ToolCallTiming } from './ToolCallTiming.js'
import type { ToolTimelineNode } from './ToolCallCollection.js'

const startedAt = '2026-01-01T23:59:59.125-05:00'
const completedAt = '2026-01-02T05:00:00.375Z'
const baseTool: ToolCallView = {
  id: 'shell',
  name: 'bash',
  category: 'terminal',
  title: 'Bash',
  status: 'completed',
  turn: 1,
  step: 1,
  metadata: {},
  presentation: { phase: 'result', card: 'terminal', output: 'ok', exitCode: 0 },
}
const tool: ToolCallView = { ...baseTool, startedAt, completedAt }

afterEach(cleanup)

describe('chat tool timing', () => {
  it.each(['classic', 'focused'] as const)(
    'shows each call once from Standard up, including nested calls in %s',
    (layout) => {
      const nodes: readonly ToolTimelineNode[] = [
        { kind: 'tool', id: tool.id, tool },
        {
          kind: 'tool',
          id: 'child',
          tool: {
            id: 'child',
            parentCallId: tool.id,
            name: 'custom',
            title: 'Custom',
            category: 'tool',
            turn: 1,
            step: 1,
            status: 'failed',
            metadata: {},
            startedAt: '2026-01-02T05:00:00.000Z',
            completedAt,
          },
        },
      ]
      const view = (mode: TranscriptViewMode): ReactElement => (
        <ConversationLayoutProvider initialLayout={layout}>
          <Timeline
            sessionId="s"
            nodes={nodes}
            streaming={false}
            transcriptView={mode}
            performanceUsage="compact"
          />
        </ConversationLayoutProvider>
      )
      const { container, rerender } = render(view('standard'))
      if (layout === 'focused') fireEvent.click(screen.getByRole('button', { name: /Tool calls: 2/u }))
      const start = container.querySelector('time')
      expect(start?.getAttribute('datetime')).toBe(startedAt)
      expect(start?.textContent).toBe(new Date(startedAt).toLocaleTimeString('en-US', { hourCycle: 'h23' }))
      expect(start?.title).toMatch(/^Started at /u)
      for (const mode of ['standard', 'compact', 'detailed', 'verbose'] as const) {
        rerender(view(mode))
        expect(container.querySelectorAll('[data-tool-call-id]')).toHaveLength(2)
        expect(container.querySelectorAll('time')).toHaveLength(mode === 'compact' ? 0 : 2)
        if (mode === 'compact') expect(screen.queryByText(/Ran for/u)).toBeNull()
        else {
          expect(
            screen.getByText('Ran for 1.25s').closest<HTMLElement>('[data-tool-call-id]')?.dataset.toolCallId,
          ).toBe('shell')
          expect(
            screen.getByText('Ran for 375ms').closest<HTMLElement>('[data-tool-call-id]')?.dataset.toolCallId,
          ).toBe('child')
        }
      }
    },
  )

  it('does not invent a start from a result, a preview or an ambiguous date', () => {
    const { container, rerender } = render(<ToolCallTiming tool={{ ...baseTool, completedAt }} />)
    expect(container.textContent).toBe('')
    for (const patch of [
      { startedAt: 'invalid' },
      { startedAt: '2026-01-01' },
      { startedAt: '2026-01-01T12:00:00' },
      { startedAt: '2026-02-30T12:00:00Z' },
      { status: 'queued' },
      { preparation: { attemptId: 'preview', updateIndex: 1 } },
    ] as const) {
      rerender(<ToolCallTiming tool={{ ...tool, ...patch }} />)
      expect(container.textContent).toBe('')
    }
  })

  it('requires an ordered pair and a terminal status for duration, including a real zero', () => {
    const call = { ...baseTool, startedAt }
    const { container, rerender } = render(<ToolCallTiming tool={call} />)
    for (const candidate of [
      call,
      { ...tool, status: 'running' },
      { ...tool, completedAt: 'invalid' },
      { ...tool, completedAt: '2025-12-31T23:59:59Z' },
    ] as const) {
      rerender(<ToolCallTiming tool={candidate} />)
      expect(container.querySelector('time')).not.toBeNull()
      expect(screen.queryByText(/Ran for/u)).toBeNull()
    }
    rerender(<ToolCallTiming tool={{ ...tool, status: 'cancelled', completedAt: startedAt }} />)
    expect(screen.getByText('Ran for 0ms')).toBeDefined()
  })

  it('localizes the start hint and long durations', () => {
    const lang = document.documentElement.lang
    document.documentElement.lang = 'zh-CN'
    try {
      const { container } = render(
        <I18nProvider>
          <ToolCallTiming tool={{ ...tool, completedAt: '2026-01-02T05:06:03.125Z' }} />
        </I18nProvider>,
      )
      expect(container.querySelector('time')?.title).toMatch(/^开始时间：/u)
      expect(screen.getByText('用时 6 分钟 04 秒')).toBeDefined()
    } finally {
      document.documentElement.lang = lang
      setActiveLocale('en')
    }
  })
})
