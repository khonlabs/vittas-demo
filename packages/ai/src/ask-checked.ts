import { type LanguageModel, type ModelMessage, NoObjectGeneratedError } from 'ai'
import type { z } from 'zod'
import { isCutOff, UngroundedError } from './failure'
import { ask } from './model'
import { correctionOf, FORMAT_CORRECTION } from './prompt'
import type { Review } from './review'

/** The second attempt tells the AI what failed and why. Failing again means weak evidence or the wrong model. */
const ATTEMPTS = 2

type Question<Content> = {
  instructions: string
  question: string
  schema: z.ZodType<Content>
  check: (answer: Content) => Review<Content>
  signal?: AbortSignal
}

export type Checked<Content> = {
  content: Content
  inputTokens: number
  outputTokens: number
  /** Statements the AI wrote that were dropped or sent back because the evidence does not support them */
  problems: string[]
}

/** Asks the AI, then returns only what passes the check */
export async function askChecked<Content>(
  model: LanguageModel,
  { instructions, question, schema, check, signal }: Question<Content>,
): Promise<Checked<Content>> {
  const messages: ModelMessage[] = [{ role: 'user', content: question }]
  const problems: string[] = []
  let inputTokens = 0
  let outputTokens = 0
  const pay = (usage: { inputTokens?: number; outputTokens?: number } | undefined) => {
    inputTokens += usage?.inputTokens ?? 0
    outputTokens += usage?.outputTokens ?? 0
  }

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const answer = await ask(model, { instructions, messages, schema, signal })
      pay(answer.usage)
      const result = check(answer.output)
      problems.push(...result.problems)
      if (result.supported) return { content: result.supported, inputTokens, outputTokens, problems }
      messages.push(...answer.responseMessages, {
        role: 'user',
        content: correctionOf(result.problems),
      })
    } catch (error) {
      // An answer that was cut off would be cut off again
      if (!NoObjectGeneratedError.isInstance(error) || isCutOff(error) || attempt === ATTEMPTS) throw error
      pay(error.usage)
      problems.push('the answer was not in the required format')
      if (error.text) messages.push({ role: 'assistant', content: error.text })
      messages.push({ role: 'user', content: FORMAT_CORRECTION })
    }
  }
  throw new UngroundedError(problems)
}
