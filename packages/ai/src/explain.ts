import type { Explanation } from '@vittas/contracts'
import type { LanguageModel } from 'ai'
import { askChecked, type Checked } from './ask-checked'
import { factsOf, type Subject } from './facts'
import { answerSchema, INSTRUCTIONS, questionOf } from './prompt'
import { review } from './review'

/** Asks the AI to explain from the evidence, then returns only the statements that pass the check */
export function explain(
  model: LanguageModel,
  subject: Subject,
  { signal }: { signal?: AbortSignal } = {},
): Promise<Checked<Explanation>> {
  const facts = factsOf(subject)
  return askChecked(model, {
    instructions: INSTRUCTIONS,
    question: questionOf(facts),
    schema: answerSchema(facts),
    check: (answer) => review(answer, facts),
    signal,
  })
}
