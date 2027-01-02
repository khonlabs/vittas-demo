import type { Answer } from '@vittas/contracts'
import type { LanguageModel } from 'ai'
import { askChecked, type Checked } from './ask-checked'
import { CHAT_INSTRUCTIONS, chatAnswerSchema, chatQuestionOf, type Exchange } from './chat-prompt'
import { factsOf, type Subject } from './facts'
import { reviewAnswer } from './review'

type Asked = {
  subject: Subject
  /** What was asked and answered before, the oldest first */
  conversation: Exchange[]
  question: string
}

/** Asks the AI a question about an issue or a request, then returns only the statements that pass the check */
export function answer(
  model: LanguageModel,
  { subject, conversation, question }: Asked,
  { signal }: { signal?: AbortSignal } = {},
): Promise<Checked<Answer>> {
  const facts = factsOf(subject)
  // A question often means something that an earlier one named
  const asked = [...conversation.map((exchange) => exchange.question), question].join('\n')
  return askChecked(model, {
    instructions: CHAT_INSTRUCTIONS,
    question: chatQuestionOf(facts, conversation, question),
    schema: chatAnswerSchema(facts),
    check: (written) => reviewAnswer(written, facts, asked),
    signal,
  })
}
