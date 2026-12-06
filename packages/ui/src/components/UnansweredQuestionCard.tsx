import type { ReactElement } from 'react'
import type { ToolCallView, UnansweredUserQuestionView } from '@dsh-vscode/domain'

import type { PresentationTranslate } from '../tool-presentation.js'
import { label } from '../tool-row-text.js'

/**
 * Whether a tool row should show the recovered question batch.
 *
 * The batch is display state read from the call's arguments, so it exists for
 * every question call that recorded a readable batch. A completed call already
 * carries the answer; a queued or running call is owned by the live question
 * card. Only a call that ended without a result — DSH repairs an interrupted
 * call as failed — shows the read-only card.
 *
 * @param tool - One tool node from the timeline.
 * @param answerableQuestionCallIds - Calls whose question DSH still holds as
 *   answerable; the interactive card owns those.
 * @returns True when the read-only card belongs on this row.
 */
export function showsUnansweredQuestion(
  tool: ToolCallView,
  answerableQuestionCallIds?: ReadonlySet<string>,
): tool is ToolCallView & { readonly unansweredQuestion: UnansweredUserQuestionView } {
  return (
    tool.unansweredQuestion !== undefined &&
    (tool.status === 'failed' || tool.status === 'cancelled') &&
    answerableQuestionCallIds?.has(tool.id) !== true
  )
}

export interface UnansweredQuestionCardProps {
  readonly view: UnansweredUserQuestionView
  readonly translate?: PresentationTranslate
}

/**
 * Read-only rendering of a question batch whose answer was never recorded.
 *
 * The transcript keeps the question the agent asked instead of only a failed
 * tool row, and states that answering needs a live DSH: a blocking question
 * has no durable re-answer path, so this card never offers controls.
 */
export function UnansweredQuestionCard(props: UnansweredQuestionCardProps): ReactElement {
  const title = label(props.translate, 'toolrow.unansweredQuestion.title', 'Unanswered question')
  return (
    <section className="dsh-unanswered-question" aria-label={title}>
      <h4 className="dsh-unanswered-question__title">{title}</h4>
      <p className="dsh-unanswered-question__hint">
        {label(
          props.translate,
          'toolrow.unansweredQuestion.hint',
          'DSH stopped before an answer was recorded, so this question cannot be answered here. Continue the conversation, or ask the agent to repeat it.',
        )}
      </p>
      <ol className="dsh-unanswered-question__items">
        {props.view.questions.map((item, index) => (
          <li className="dsh-unanswered-question__item" key={`${item.id}:${index}`}>
            {item.header === undefined ? null : (
              <p className="dsh-unanswered-question__header">{item.header}</p>
            )}
            <p className="dsh-unanswered-question__prompt">{item.prompt}</p>
            {item.detail === undefined ? null : (
              <p className="dsh-unanswered-question__detail">{item.detail}</p>
            )}
            {item.choices === undefined || item.choices.length === 0 ? null : (
              <ul
                className="dsh-unanswered-question__choices"
                aria-label={label(props.translate, 'toolrow.unansweredQuestion.options', 'Options')}
              >
                {item.choices.map((choice, choiceIndex) => (
                  <li className="dsh-unanswered-question__choice" key={`${choice.id}:${choiceIndex}`}>
                    <span className="dsh-unanswered-question__choice-label">{choice.label}</span>
                    {choice.description === undefined ? null : (
                      <span className="dsh-unanswered-question__choice-description">
                        {choice.description}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {item.multiSelect === true ? (
              <p className="dsh-unanswered-question__note">
                {label(
                  props.translate,
                  'toolrow.unansweredQuestion.multiSelect',
                  'Multiple selections were allowed.',
                )}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  )
}
