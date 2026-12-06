import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from 'react'
import type { UserQuestion } from '@dsh-vscode/domain'

const EMPTY_CALL_IDS: ReadonlySet<string> = new Set()

const AnswerableQuestionsContext = createContext<ReadonlySet<string>>(EMPTY_CALL_IDS)

/**
 * Publishes the calls whose question has a live or restored answerable card.
 *
 * A blocking question interrupted by a restart is recovered from the tool call
 * arguments, while a timed one is restored by DSH's durable projection. The
 * transcript row must not draw a second, read-only copy for the call the
 * interactive card already owns.
 */
export function AnswerableQuestionsProvider(props: {
  readonly questions: readonly UserQuestion[]
  readonly children: ReactNode
}): ReactElement {
  const callIds = useMemo(() => {
    const ids = new Set<string>()
    for (const question of props.questions) if (question.callId !== undefined) ids.add(question.callId)
    return ids
  }, [props.questions])
  return (
    <AnswerableQuestionsContext.Provider value={callIds}>
      {props.children}
    </AnswerableQuestionsContext.Provider>
  )
}

export function useAnswerableQuestionCallIds(): ReadonlySet<string> {
  return useContext(AnswerableQuestionsContext)
}
