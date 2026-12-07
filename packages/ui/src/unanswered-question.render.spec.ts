// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { ToolCallView } from '@dsh-vscode/domain'
import { ToolCard } from './components/ToolCard.js'
import { ToolRow } from './components/ToolRow.js'

afterEach(() => cleanup())

const questionBatch = {
  questions: [
    {
      id: 'q1',
      prompt: 'Which target should the release use?',
      header: 'Release',
      choices: [
        { id: 'A (Recommended)', label: 'A (Recommended)', description: 'Stable branch' },
        { id: 'B', label: 'B' },
      ],
      allowFreeText: true,
    },
  ],
}

function interruptedQuestion(overrides: Partial<ToolCallView> = {}): ToolCallView {
  return {
    id: 'call-question-1',
    name: 'ask_user_question',
    title: 'Ask user question',
    category: 'tool',
    status: 'failed',
    error: 'The tool call was interrupted after it was recorded, but no result was durably recorded.',
    unansweredQuestion: questionBatch,
    metadata: {},
    ...overrides,
  }
}

describe('unanswered question card', () => {
  it('shows the recovered question and options instead of only a failed tool row', () => {
    render(createElement(ToolCard, { tool: interruptedQuestion(), expanded: false, onToggle: vi.fn() }))

    expect(screen.getByText('Unanswered question')).toBeDefined()
    expect(screen.getByText('Which target should the release use?')).toBeDefined()
    expect(screen.getByText('Release')).toBeDefined()
    expect(screen.getByText('A (Recommended)')).toBeDefined()
    expect(screen.getByText('Stable branch')).toBeDefined()
    expect(screen.getByText('B')).toBeDefined()
    expect(screen.getByText(/To answer it, ask the agent to repeat it/u)).toBeDefined()
  })

  it('gives the same read-only guidance after a regular cancellation', () => {
    render(
      createElement(ToolRow, {
        tool: interruptedQuestion({ status: 'cancelled', error: 'Question cancelled.' }),
      }),
    )

    expect(screen.getByText(/To answer it, ask the agent to repeat it/u)).toBeDefined()
  })

  it('keeps the specialized row path, focused layout included', () => {
    render(
      createElement(ToolRow, {
        tool: interruptedQuestion({
          presentation: { phase: 'call', card: 'generic', title: 'Ask user question' },
        }),
        focused: true,
      }),
    )

    expect(screen.getByText('Unanswered question')).toBeDefined()
    expect(screen.getByText('Which target should the release use?')).toBeDefined()
  })

  it('hides the card once an answer was recorded', () => {
    render(
      createElement(ToolCard, {
        tool: interruptedQuestion({ status: 'completed' }),
        expanded: false,
        onToggle: vi.fn(),
      }),
    )

    expect(screen.queryByText('Unanswered question')).toBeNull()
  })

  it('leaves a question DSH still holds answerable to the interactive card', () => {
    render(
      createElement(ToolCard, {
        tool: interruptedQuestion(),
        expanded: false,
        onToggle: vi.fn(),
        answerableQuestionCallIds: new Set(['call-question-1']),
      }),
    )

    expect(screen.queryByText('Unanswered question')).toBeNull()
  })

  it('shows nothing for a tool without a recovered batch', () => {
    render(
      createElement(ToolCard, {
        tool: {
          id: 'call-plain',
          name: 'bash',
          title: 'Bash',
          category: 'tool',
          status: 'failed',
          error: 'The command failed.',
          metadata: {},
        },
        expanded: false,
        onToggle: vi.fn(),
      }),
    )

    expect(screen.queryByText('Unanswered question')).toBeNull()
  })
})
