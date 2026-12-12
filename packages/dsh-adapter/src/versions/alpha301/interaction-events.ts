import { AppError, type BackendEvent } from '@dsh-vscode/domain'
import { normalizeEnvelope } from '../../stream-envelopes.js'
import { recordOrUndefined } from '../../repositories/shared/guards.js'

/** dsh-v0.3.0-alpha.1 replaces blocking approval `always` with paired `remember: { approve, reject }`.
 * Browser subject icons and display dictionaries supply no authority and stay private.
 */
export function normalizeAlpha301GlobalEvent(value: unknown): BackendEvent | undefined {
  const envelope = recordOrUndefined(value)
  const frame = recordOrUndefined(envelope?.payload ?? value)
  const questions = frame?.questions
  if (frame?.type !== 'question/requested' || !Array.isArray(questions)) return normalizeEnvelope(value)
  const approvals = questions.filter(
    (q: unknown) => recordOrUndefined(recordOrUndefined(q)?.intent)?.kind === 'approval',
  )
  if (approvals.length === 0) return normalizeEnvelope(value)
  const question = recordOrUndefined(approvals[0])!
  const intent = recordOrUndefined(question.intent)!
  if (intent.always !== undefined) throw invalidBlockingApproval()
  const remember = parseRememberPair(intent.remember)
  const labels = [
    intent.approve,
    intent.reject,
    ...(remember === undefined ? [] : [remember.approve, remember.reject]),
  ]
  const options = question.options
  if (
    questions.length !== 1 ||
    frame.wait !== undefined ||
    question.multiSelect === true ||
    typeof question.detail !== 'string' ||
    !Array.isArray(options) ||
    options.length !== labels.length ||
    labels.some((label) => typeof label !== 'string' || label.trim() === '') ||
    new Set(labels).size !== labels.length ||
    !labels.every((label) => options.some((option: unknown) => recordOrUndefined(option)?.label === label))
  )
    throw invalidBlockingApproval()
  const { intent: _intent, ...plainQuestion } = question
  void _intent
  const plainFrame = { ...frame, questions: [plainQuestion] }
  const event = normalizeEnvelope(
    envelope?.payload === undefined ? plainFrame : { ...envelope, payload: plainFrame },
  )
  if (event?.type !== 'question.requested') throw invalidBlockingApproval()
  return {
    ...event,
    question: {
      ...event.question,
      multiSelect: false,
      allowFreeText: false,
      ...(event.question.items === undefined
        ? {}
        : {
            items: event.question.items.map((item) => ({
              ...item,
              multiSelect: false,
              allowFreeText: false,
            })),
          }),
    },
  }
}

function parseRememberPair(
  value: unknown,
): { readonly approve: string; readonly reject: string } | undefined {
  if (value === undefined) return undefined
  const record = recordOrUndefined(value)
  if (
    record === undefined ||
    Object.keys(record).length !== 2 ||
    typeof record.approve !== 'string' ||
    record.approve.trim() === '' ||
    typeof record.reject !== 'string' ||
    record.reject.trim() === ''
  )
    throw invalidBlockingApproval()
  return { approve: record.approve, reject: record.reject }
}

function invalidBlockingApproval(): AppError {
  return new AppError({
    code: 'PROTOCOL_ERROR',
    message: 'Invalid blocking approval question.',
    retryable: false,
  })
}
