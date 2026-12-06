import type { QuestionChoice, UnansweredUserQuestionView, UserQuestionItem } from '@dsh-vscode/domain'

const MAX_ARGUMENTS_CHARS = 32_768
const MAX_QUESTIONS = 20
const MAX_OPTIONS = 20
const MAX_QUESTION_ID_CHARS = 512
const MAX_PROMPT_CHARS = 4_000
const MAX_DETAIL_CHARS = 4_000
const MAX_HEADER_CHARS = 512
const MAX_LABEL_CHARS = 512
const MAX_OPTION_DESCRIPTION_CHARS = 1_000

/**
 * Read the question batch of a recorded `ask_user_question` call.
 *
 * DSH's durable `userQuestions` projection folds only calls made under the
 * timed tool schema, so a blocking question that a process restart interrupted
 * never enters it. The call's own arguments are still in the session log; this
 * reader mirrors DSH's `questionsOf()` for them so the transcript can show the
 * question instead of only a failed tool result. Every bound here is display
 * state, not a contract: an unreadable or oversized batch keeps the plain tool
 * row rather than a partial card.
 *
 * @param argumentsText - Raw JSON arguments recorded on the `tool/call` event.
 * @returns The bounded question view, or undefined when the batch is unreadable.
 */
export function unansweredQuestionFromArguments(
  argumentsText: unknown,
): UnansweredUserQuestionView | undefined {
  if (typeof argumentsText !== 'string' || argumentsText.length > MAX_ARGUMENTS_CHARS) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsText) as unknown
  } catch {
    // Malformed model arguments never reached the tool; there is no question.
    return undefined
  }
  const entries = record(parsed)?.questions
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_QUESTIONS) return undefined

  const questions: UserQuestionItem[] = []
  const ids = new Set<string>()
  for (const entry of entries) {
    const question = record(entry)
    if (question === undefined) return undefined
    const id = identifier(question.id)
    const prompt = bounded(question.question, MAX_PROMPT_CHARS)
    if (id === undefined || prompt === undefined || ids.has(id)) return undefined
    const header = optionalBounded(question.header, MAX_HEADER_CHARS)
    const detail = optionalBounded(question.detail, MAX_DETAIL_CHARS)
    if (header === false || detail === false) return undefined
    const multiSelect = question.multi_select
    if (multiSelect !== undefined && typeof multiSelect !== 'boolean') return undefined
    const choices = readChoices(question.options)
    if (choices === false) return undefined
    ids.add(id)
    questions.push({
      id,
      prompt,
      ...(header === undefined ? {} : { header }),
      ...(detail === undefined ? {} : { detail }),
      ...(choices === undefined || choices.length === 0 ? {} : { choices }),
      ...(multiSelect === undefined ? {} : { multiSelect }),
      // The blocking tool accepts a free-text answer beside the options.
      allowFreeText: true,
    })
  }
  return { questions }
}

function readChoices(value: unknown): readonly QuestionChoice[] | false | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_OPTIONS) return false
  const choices: QuestionChoice[] = []
  for (const entry of value) {
    const option = record(entry)
    if (option === undefined) return false
    const label = bounded(option.label, MAX_LABEL_CHARS)
    if (label === undefined) return false
    const description = optionalBounded(option.description, MAX_OPTION_DESCRIPTION_CHARS)
    if (description === false) return false
    choices.push({
      id: label,
      label,
      ...(description === undefined ? {} : { description }),
    })
  }
  return choices
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_QUESTION_ID_CHARS
    ? value
    : undefined
}

function bounded(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value.trim() !== '' && value.length <= limit ? value : undefined
}

/** Distinguish an absent optional field from one that is present but invalid. */
function optionalBounded(value: unknown, limit: number): string | undefined | false {
  if (value === undefined) return undefined
  return typeof value === 'string' && value.length <= limit ? value : false
}
