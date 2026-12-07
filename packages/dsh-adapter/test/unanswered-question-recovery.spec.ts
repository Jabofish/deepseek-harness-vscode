import { describe, expect, it } from 'vitest'

import { rc6Mapper } from '../src/versions/rc6/mapper.js'
import { unansweredQuestionFromArguments } from '../src/versions/rc6/unanswered-questions.js'

function questionCall(argumentsText: string, name = 'ask_user_question'): Record<string, unknown> {
  return {
    turn: 2,
    step: 1,
    callId: 'call-question-1',
    name,
    arguments: argumentsText,
  }
}

function mappedTool(event: string, data: Record<string, unknown>): Record<string, unknown> | undefined {
  const mapped = rc6Mapper.event(event, { sessionId: 's1', data }) as
    { tool?: Record<string, unknown> } | undefined
  return mapped?.tool
}

describe('unanswered question recovery', () => {
  it('keeps the question batch of a recorded blocking call', () => {
    const argumentsText = JSON.stringify({
      questions: [
        {
          id: 'q1',
          question: 'Which target should the release use?',
          header: 'Release',
          options: [{ label: 'A (Recommended)', description: 'Stable branch' }, { label: 'B' }],
          multi_select: false,
        },
      ],
    })

    expect(mappedTool('tool/call', questionCall(argumentsText))).toMatchObject({
      id: 'call-question-1',
      name: 'ask_user_question',
      unansweredQuestion: {
        questions: [
          {
            id: 'q1',
            prompt: 'Which target should the release use?',
            header: 'Release',
            choices: [
              { id: '1', label: 'A (Recommended)', description: 'Stable branch' },
              { id: '2', label: 'B' },
            ],
            multiSelect: false,
            allowFreeText: true,
          },
        ],
      },
    })
  })

  it('does not repeat the batch on the result phase', () => {
    const tool = mappedTool('tool/result', {
      turn: 2,
      step: 1,
      callId: 'call-question-1',
      message: { role: 'tool', toolCallId: 'call-question-1', content: [] },
      error: { name: 'ToolOutcomeUnknownError', code: 'TOOL_OUTCOME_UNKNOWN' },
    })
    expect(tool).toBeDefined()
    expect(tool).not.toHaveProperty('unansweredQuestion')
  })

  it('ignores other tools and unreadable arguments', () => {
    const batch = JSON.stringify({ questions: [{ id: 'q1', question: 'Continue?' }] })
    expect(mappedTool('tool/call', questionCall(batch, 'write'))).not.toHaveProperty('unansweredQuestion')
    expect(mappedTool('tool/call', questionCall('{"questions":'))).not.toHaveProperty('unansweredQuestion')
    expect(unansweredQuestionFromArguments(batch)).toEqual({
      questions: [{ id: 'q1', prompt: 'Continue?', allowFreeText: true }],
    })
  })

  it.each([
    ['not JSON', 'not json'],
    ['no questions', JSON.stringify({})],
    ['an empty batch', JSON.stringify({ questions: [] })],
    ['an unreadable question', JSON.stringify({ questions: [{ id: 'q1' }] })],
    ['a blank prompt', JSON.stringify({ questions: [{ id: 'q1', question: '   ' }] })],
    [
      'duplicate ids',
      JSON.stringify({
        questions: [
          { id: 'q1', question: 'A' },
          { id: 'q1', question: 'B' },
        ],
      }),
    ],
    [
      'a non-boolean multi_select',
      JSON.stringify({ questions: [{ id: 'q1', question: 'A', multi_select: 'yes' }] }),
    ],
    [
      'an unreadable option',
      JSON.stringify({ questions: [{ id: 'q1', question: 'A', options: [{ description: 'no label' }] }] }),
    ],
  ])('drops %s', (_case, argumentsText) => {
    expect(unansweredQuestionFromArguments(argumentsText)).toBeUndefined()
  })

  it('bounds the batch instead of forwarding an oversized question', () => {
    const tooMany = {
      questions: Array.from({ length: 21 }, (_, index) => ({ id: `q${index}`, question: 'A' })),
    }
    expect(unansweredQuestionFromArguments(JSON.stringify(tooMany))).toBeUndefined()
    const tooLong = { questions: [{ id: 'q1', question: 'x'.repeat(4_001) }] }
    expect(unansweredQuestionFromArguments(JSON.stringify(tooLong))).toBeUndefined()
    const oversized = JSON.stringify({
      questions: [{ id: 'q1', question: 'x'.repeat(40_000) }],
    })
    expect(unansweredQuestionFromArguments(oversized)).toBeUndefined()
  })

  it('keeps option labels separate from the shorter Webview IDs', () => {
    const label = 'A'.repeat(300)
    const question = { id: 'q1', question: 'Pick one', options: [{ label }] }
    expect(unansweredQuestionFromArguments(JSON.stringify({ questions: [question] }))).toEqual({
      questions: [{ id: 'q1', prompt: 'Pick one', choices: [{ id: '1', label }], allowFreeText: true }],
    })
    const oversizedId = { ...question, id: 'q'.repeat(257) }
    expect(unansweredQuestionFromArguments(JSON.stringify({ questions: [oversizedId] }))).toBeUndefined()
  })

  it('accepts additional model-supplied fields', () => {
    expect(
      unansweredQuestionFromArguments(
        JSON.stringify({
          questions: [
            {
              id: 'q1',
              question: 'Pick one',
              reasoning: 'internal',
              options: [{ label: 'A', recommendation: 'preferred' }],
            },
          ],
        }),
      ),
    ).toEqual({
      questions: [{ id: 'q1', prompt: 'Pick one', choices: [{ id: '1', label: 'A' }], allowFreeText: true }],
    })
  })
})
