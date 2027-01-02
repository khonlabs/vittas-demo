import { type AiEvidence, type Answer, QuestionStatusSchema } from '@vittas/contracts'
import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, pgEnum, snakeCase, text, uuid } from 'drizzle-orm/pg-core'
import { user } from './account'
import { createdAt, id, time } from './columns'
import { issue } from './issue'
import { project } from './project'

export const questionStatus = pgEnum('question_status', QuestionStatusSchema.enum)

/** What someone asked the AI about an issue or a request, and its answer. All about the same one are its chat. */
export const chatQuestion = snakeCase.table(
  'chat_question',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    /** It is about either an issue or a request, which is only in ClickHouse */
    issueId: uuid().references(() => issue.id, { onDelete: 'cascade' }),
    traceId: text(),
    text: text().notNull(),
    status: questionStatus().notNull().default('pending'),
    provider: text().notNull(),
    model: text().notNull(),
    /** What was measured when someone asked. Once there is an answer, only what it cites is kept. */
    evidence: jsonb().$type<AiEvidence[]>().notNull(),
    answer: jsonb().$type<Answer>(),
    error: text(),
    inputTokens: integer(),
    outputTokens: integer(),
    askedBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    completedAt: time(),
  },
  (table) => [
    check('chat_question_subject', sql`num_nonnulls(${table.issueId}, ${table.traceId}) = 1`),
    index().on(table.issueId, table.createdAt),
    index().on(table.projectId, table.traceId, table.createdAt),
    // The worker looks for waiting questions every second
    index('chat_question_pending')
      .on(table.createdAt)
      .where(sql`${table.status} = 'pending'`),
  ],
)
