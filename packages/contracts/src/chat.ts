import { z } from 'zod'
import { AiSetting } from './ai-setting'
import { TextSchema } from './common'
import { AiEvidenceSchema, EvidenceIdSchema } from './evidence'

/** What a chat is about: an issue, which errors are too, or one request or job */
export const ChatSubjectSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('issue'), id: z.uuid() }),
  z.object({ kind: z.literal('trace'), id: z.string() }),
])
export type ChatSubject = z.infer<typeof ChatSubjectSchema>

/** What a statement rests on, which decides how it is checked and how the page shows it */
export const BasisSchema = z.enum([
  /** What was measured. Cites at least one piece of evidence. */
  'evidence',
  /** What holds for every app, such as how a framework works, and what to change */
  'knowledge',
  /** What the evidence can't tell */
  'unknown',
])
export type Basis = z.infer<typeof BasisSchema>

export const StatementSchema = z.object({
  basis: BasisSchema,
  evidence: z.array(EvidenceIdSchema),
  text: z.string(),
})
export type Statement = z.infer<typeof StatementSchema>

/** What the AI answers to a question. The first statement is the answer itself, and the others explain it. */
export const AnswerSchema = z.object({ statements: z.array(StatementSchema).min(1) })
export type Answer = z.infer<typeof AnswerSchema>

/** Also the limit of the field that people type it in. Enough to paste a stack trace. */
export const MAX_QUESTION_LENGTH = 4_000

export const AskInputSchema = z.object({
  question: TextSchema.trim().min(1, 'Ask a question').max(MAX_QUESTION_LENGTH),
})
export type AskInput = z.infer<typeof AskInputSchema>

export const QuestionStatusSchema = z.enum(['pending', 'ready', 'failed'])

export const ChatQuestionSchema = z.object({
  id: z.string(),
  text: z.string(),
  /** Null after that person left */
  askedBy: z.string().nullable(),
  createdAt: z.number(),
  status: QuestionStatusSchema,
  model: z.string(),
  /** Why there is no answer, and what to do about it */
  error: z.string().nullable(),
  answer: AnswerSchema.nullable(),
  /** What the answer cites, as it was when someone asked */
  evidence: z.array(AiEvidenceSchema),
})
export type ChatQuestion = z.infer<typeof ChatQuestionSchema>

/** Everything that was asked about one issue or request, the oldest first. The whole team sees the same. */
export const ChatSchema = z.object({
  /** The AI that receives the next question. Null means the organization has not connected one yet. */
  ai: AiSetting.schema.pick({ provider: true, model: true }).nullable(),
  questions: z.array(ChatQuestionSchema),
})
export type Chat = z.infer<typeof ChatSchema>
