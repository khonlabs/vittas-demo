import { BasisSchema, TextSchema } from '@vittas/contracts'
import { z } from 'zod'
import type { Facts } from './facts'
import { ABOUT_EVIDENCE, RULES, toPrompt } from './prompt'

/** One question from before, and what was answered */
export type Exchange = { question: string; answer: string }

const MAX_STATEMENTS = 8

export const CHAT_INSTRUCTIONS = `You help developers on a small team understand one request or one problem of their backend, and how the code behind it works. They ask questions, and you answer them from the evidence that the system measured. Each piece of evidence has an id.
${ABOUT_EVIDENCE}
\`question\` is what to answer now. \`conversation\` is what was asked and answered before, the oldest first. Do not repeat it.

The answer is a list of statements, at most ${MAX_STATEMENTS}. The first one answers the question directly, and the others explain it in an order that reads well. Use as few as the question needs. Each statement has one or two sentences, and a basis
- "evidence" is for what was measured about this app. List the ids of all the evidence that it uses in the evidence field.
- "knowledge" is for what you know about programming in general, such as what a guard, a library or an error code is, and for what to change. Say that something may be so when the evidence does not show it. List the evidence that it is about, if there is some.
- "unknown" is for what this evidence cannot tell, and where to look for it.

Rules
- Do not repeat the ids of the evidence in the text.
- When someone asks how the request works, go through its steps in the order that they ran, and say what each one is for. Leave out the ones that do not matter for the question.
- ${RULES.numbers}
- ${RULES.names}
- ${RULES.denials} That the evidence has nothing about something is "unknown".
- ${RULES.deploys}
- ${RULES.commands} You can show a line of code to change in backticks.
- You only answer questions about this evidence and the technology in it. To anything else, say in one "unknown" statement what you can help with.
- ${RULES.style} Answer in English, also when the question is in another language.`

/** Forces evidence ids to come from this set, and makes the model choose a basis and evidence before writing the text */
export const chatAnswerSchema = ({ evidence }: Facts) =>
  z.object({
    statements: z
      .array(
        z.object({
          basis: BasisSchema,
          evidence: z.array(z.enum(evidence.map(({ id }) => id))),
          text: TextSchema,
        }),
      )
      .min(1),
  })

/** All in one message, because some models only accept turns that alternate, and would copy the form of earlier answers */
export const chatQuestionOf = ({ headline, evidence }: Facts, conversation: Exchange[], question: string) =>
  JSON.stringify({ about: headline, evidence: toPrompt(evidence), conversation, question }, null, 2)
