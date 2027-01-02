import {
  ErrorImpactSchema,
  type Evidence,
  type Explanation,
  type ExplanationEvidence,
  ExplanationStatusSchema,
  IssueKindSchema,
  IssueStatusSchema,
} from '@vittas/contracts'
import { sql } from 'drizzle-orm'
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  primaryKey,
  snakeCase,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { user } from './account'
import { createdAt, id, time, updatedAt } from './columns'
import { deployment, project } from './project'

export const issueKind = pgEnum('issue_kind', IssueKindSchema.enum)
export const issueStatus = pgEnum('issue_status', IssueStatusSchema.enum)
export const errorImpact = pgEnum('error_impact', ErrorImpactSchema.enum)

/** One issue, either a group of errors or a performance issue found by the system. All are handled the same way. */
export const issue = snakeCase.table(
  'issue',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    kind: issueKind().notNull(),
    fingerprint: text().notNull(),
    title: text().notNull(),
    status: issueStatus().notNull().default('open'),
    service: text().notNull(),
    environment: text().notNull(),
    routeId: text(),
    /** The worst that an error did since it was first seen or came back. Null for every other kind. */
    impact: errorImpact(),
    evidence: jsonb().$type<Evidence[]>().notNull(),
    suspectDeploymentId: uuid().references(() => deployment.id, { onDelete: 'set null' }),
    firstSeenAt: time().notNull(),
    lastSeenAt: time().notNull(),
    resolvedAt: time(),
    resolvedBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    /** Resolved without anyone doing so, because newer requests no longer have the problem */
    recovered: boolean().notNull().default(false),
    /** When a resolved issue happened again */
    reopenedAt: time(),
    /** When requests began to fail because of an error that the app had handled until then. Null again when it reopens. */
    worsenedAt: time(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique().on(table.projectId, table.fingerprint),
    index().on(table.projectId, table.status, table.lastSeenAt),
    index().on(table.suspectDeploymentId),
  ],
)

/**
 * Every fingerprint of an error leads to its issue. It starts with one, and gets more when Vittas learns that
 * differing messages are the same error, or when a new version of Vittas groups errors in another way.
 */
export const errorFingerprint = snakeCase.table(
  'error_fingerprint',
  {
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    fingerprint: text().notNull(),
    issueId: uuid()
      .notNull()
      .references(() => issue.id, { onDelete: 'cascade' }),
    /** The `GROUPING_METHOD` that the next two come from */
    method: integer().notNull(),
    /** Errors at the same place are compared by what they said, to learn which words of it are values. Null when they can't be. */
    place: text(),
    wording: jsonb().$type<{ message: string; version: string; line: number }>(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.fingerprint] }),
    index().on(table.issueId),
    index().on(table.projectId, table.place),
  ],
)

export const explanationStatus = pgEnum('explanation_status', ExplanationStatusSchema.enum)

export const issueExplanation = snakeCase.table(
  'issue_explanation',
  {
    id: id(),
    issueId: uuid()
      .notNull()
      .references(() => issue.id, { onDelete: 'cascade' }),
    status: explanationStatus().notNull().default('pending'),
    provider: text().notNull(),
    model: text().notNull(),
    /** A copy of the evidence at the time of the request, so ids in `content` keep their values when the issue changes */
    evidence: jsonb().$type<ExplanationEvidence[]>().notNull(),
    content: jsonb().$type<Explanation>(),
    error: text(),
    inputTokens: integer(),
    outputTokens: integer(),
    requestedBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    completedAt: time(),
  },
  (table) => [
    index().on(table.issueId, table.createdAt),
    // People asking at the same time share one explanation, and the worker finds waiting requests without reading the whole table
    uniqueIndex('issue_explanation_pending')
      .on(table.issueId)
      .where(sql`${table.status} = 'pending'`),
  ],
)
