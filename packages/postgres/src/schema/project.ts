import {
  DEFAULT_HEALTH_CHECK_PATHS,
  DEFAULT_SAMPLING_POLICY,
  DeploySourceSchema,
  SampleStatusSchema,
} from '@vittas/contracts'
import { sql } from 'drizzle-orm'
import { boolean, doublePrecision, index, integer, pgEnum, snakeCase, text, uuid } from 'drizzle-orm/pg-core'
import { user } from './account'
import { createdAt, id, time, updatedAt } from './columns'
import { organization } from './organization'

export const sampleStatus = pgEnum('sample_status', SampleStatusSchema.enum)

export const project = snakeCase.table(
  'project',
  {
    id: id(),
    organizationId: uuid()
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** Used in URLs. It only changes when people change it, not with the name. */
    slug: text().notNull().unique(),
    /** The slugs it had before, so shared links keep working. Null until the first change. */
    formerSlugs: text().array(),
    name: text().notNull(),
    /** Set for sample data. The worker fills projects that are still `preparing`. */
    sample: sampleStatus(),
    /** Requests to these paths are not counted. Applied when reading, so a change also covers the past. */
    healthCheckPaths: text().array().notNull().default(DEFAULT_HEALTH_CHECK_PATHS),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index().on(table.organizationId)],
)

const projectId = () =>
  uuid()
    .notNull()
    .references(() => project.id, { onDelete: 'cascade' })

export const apiKey = snakeCase.table(
  'api_key',
  {
    id: id(),
    projectId: projectId(),
    name: text().notNull(),
    prefix: text().notNull(),
    /** SHA-256 is enough, because the key has 192 random bits and cannot be guessed like a password */
    keyHash: text().notNull().unique(),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    lastUsedAt: time(),
    revokedAt: time(),
  },
  (table) => [index().on(table.projectId)],
)

export const samplingPolicy = snakeCase.table('sampling_policy', {
  projectId: uuid()
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  keepErrors: boolean().notNull().default(DEFAULT_SAMPLING_POLICY.keepErrors),
  slowMs: integer().notNull().default(DEFAULT_SAMPLING_POLICY.slowMs),
  baselinePercent: doublePrecision().notNull().default(DEFAULT_SAMPLING_POLICY.baselinePercent),
  updatedAt: updatedAt(),
})

export const deploymentSource = pgEnum('deployment_source', DeploySourceSchema.enum)

/** One row for every time that another version went live. A version that comes back, such as after a rollback, has several. */
export const deployment = snakeCase.table(
  'deployment',
  {
    id: id(),
    projectId: projectId(),
    service: text().notNull(),
    environment: text().notNull(),
    version: text().notNull(),
    source: deploymentSource().notNull(),
    commitSha: text(),
    message: text(),
    author: text(),
    filesChanged: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    deployedAt: time().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.projectId, table.deployedAt)],
)
