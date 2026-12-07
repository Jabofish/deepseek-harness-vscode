// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import type { TimelineNode } from '@dsh-vscode/timeline'

import { AnswerableQuestionsProvider } from '../../app/answerable-questions.js'
import { ToolCallCollection } from './ToolCallCollection.js'

const translate = (key: string, params?: Readonly<Record<string, string | number>>): string => {
  if (key === 'timeline.toolSubcalls') return 'Nested tool calls'
  if (key === 'timeline.showToolCalls') return `Show ${params?.count ?? 0} tool calls`
  if (key === 'toolcard.status.running') return 'Running'
  if (key === 'toolcard.status.completed') return 'Done'
  if (key === 'toolcard.status.failed') return 'Failed'
  if (key === 'toolrow.title.bash') return 'Bash'
  if (key === 'toolrow.unansweredQuestion.title') return 'Unanswered question'
  if (key === 'toolrow.unansweredQuestion.hint') return 'DSH stopped before an answer was recorded.'
  return key
}

function toolNode(
  id: string,
  parentCallId?: string,
  status: 'running' | 'completed' | 'failed' = 'completed',
  presentation?: Extract<TimelineNode, { readonly kind: 'tool' }>['tool']['presentation'],
): Extract<TimelineNode, { readonly kind: 'tool' }> {
  return {
    kind: 'tool',
    id,
    tool: {
      id,
      ...(parentCallId === undefined ? {} : { parentCallId }),
      name: id === 'root' ? 'run_code' : id,
      category: 'test',
      title: id,
      status,
      inputSummary: id,
      ...(presentation === undefined ? {} : { presentation }),
      metadata: {},
    },
  }
}

describe('ToolCallCollection', () => {
  afterEach(() => cleanup())

  it('shows a recovered unanswered question unless the live card owns the call', () => {
    const questionNode: Extract<TimelineNode, { readonly kind: 'tool' }> = {
      kind: 'tool',
      id: 'call-question-1',
      tool: {
        id: 'call-question-1',
        name: 'ask_user_question',
        category: 'tool',
        title: 'Ask user question',
        status: 'failed',
        error: 'The tool call was interrupted after it was recorded.',
        unansweredQuestion: {
          questions: [{ id: 'q1', prompt: 'Which target should the release use?', allowFreeText: true }],
        },
        metadata: {},
      },
    }
    const props = {
      tools: [questionNode],
      expanded: new Set<string>(),
      onExpandedChange: () => undefined,
      translate,
    }

    const { unmount } = render(<ToolCallCollection {...props} />)
    expect(screen.getByText('Which target should the release use?')).toBeDefined()
    expect(screen.getByText('Unanswered question')).toBeDefined()
    unmount()

    render(
      <AnswerableQuestionsProvider
        questions={[
          {
            id: 'call-question-1',
            sessionId: 's1',
            callId: 'call-question-1',
            prompt: 'Which target should the release use?',
            allowFreeText: true,
          },
        ]}
      >
        <ToolCallCollection {...props} />
      </AnswerableQuestionsProvider>,
    )
    expect(screen.queryByText('Which target should the release use?')).toBeNull()
  })

  it('keeps parent, child and grandchild tool calls visible', () => {
    const onExpandedChange = (): void => undefined
    const { container } = render(
      <ToolCallCollection
        tools={[
          toolNode('root', undefined, 'running'),
          toolNode('child', 'root', 'completed'),
          toolNode('grandchild', 'child', 'failed'),
        ]}
        expanded={new Set()}
        onExpandedChange={onExpandedChange}
        translate={translate}
      />,
    )

    expect(container.textContent).toContain('root')
    for (const [id, status] of [
      ['root', 'Running'],
      ['child', 'Done'],
      ['grandchild', 'Failed'],
    ] as const) {
      const action = screen.getAllByText(id).find((element) => element.closest('button') !== null)
      expect(action?.closest('button')?.textContent).toContain(status)
    }
  })

  it('does not hide an orphan child when the parent is outside the rendered window', () => {
    render(
      <ToolCallCollection
        tools={[toolNode('child', 'missing-parent', 'running')]}
        expanded={new Set()}
        onExpandedChange={() => undefined}
        translate={translate}
      />,
    )

    expect(screen.getAllByText('child')).toBeDefined()
    expect(screen.queryByRole('group', { name: 'Nested tool calls' })).toBeNull()
  })
})
