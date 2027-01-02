import { type AlertCondition, AlertEventSchema, type AlertNotice } from '@vittas/contracts'
import { sql } from 'drizzle-orm'
import {
  boolean,
  doublePrecision,
  index,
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
import { destination } from './destination'
import { issue } from './issue'
import { organization } from './organization'
import { project } from './project'
import { uptimeCheck } from './uptime'

export const alertRule = snakeCase.table(
  'alert_rule',
  {
    id: id(),
    organizationId: uuid()
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** Null means every project of the organization except the sample data, also the ones created later */
    projectId: uuid().references(() => project.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** What it alerts about. Each metric needs other things, and they are only read and replaced together. */
    condition: jsonb().$type<AlertCondition>().notNull(),
    enabled: boolean().notNull().default(true),
    /** Only what happens after this time is evaluated. Restarts when the rule is turned on or its condition changes. */
    watchingSince: time().notNull().defaultNow(),
    createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index().on(table.organizationId), index().on(table.projectId)],
)

export const alertRuleDestination = snakeCase.table(
  'alert_rule_destination',
  {
    ruleId: uuid()
      .notNull()
      .references(() => alertRule.id, { onDelete: 'cascade' }),
    destinationId: uuid()
      .notNull()
      .references(() => destination.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.ruleId, table.destinationId] }), index().on(table.destinationId)],
)

/** When a level, such as the failure rate, was above the limit of a rule */
export const alertIncident = snakeCase.table(
  'alert_incident',
  {
    id: id(),
    ruleId: uuid()
      .notNull()
      .references(() => alertRule.id, { onDelete: 'cascade' }),
    /** Where it happened. A rule for every project has its own incidents in each one. */
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    /** The address that was down. Null for every other metric. */
    checkId: uuid().references(() => uptimeCheck.id, { onDelete: 'cascade' }),
    startedAt: time().notNull(),
    endedAt: time(),
    peakValue: doublePrecision().notNull(),
  },
  (table) => [
    index().on(table.ruleId, table.projectId, table.startedAt),
    index().on(table.projectId),
    index().on(table.checkId),
    // A rule can have only one open incident at a time in a project, or for each address
    uniqueIndex('alert_incident_open')
      .on(table.ruleId, table.projectId)
      .where(sql`${table.endedAt} is null and ${table.checkId} is null`),
    uniqueIndex('alert_incident_open_check')
      .on(table.ruleId, table.checkId)
      .where(sql`${table.endedAt} is null`),
  ],
)

export const alertEvent = pgEnum('alert_event', AlertEventSchema.enum)

/** What a rule has to tell about a project. Who gets it is in `delivery`. */
export const alertNotice = snakeCase.table(
  'alert_notice',
  {
    id: id(),
    ruleId: uuid()
      .notNull()
      .references(() => alertRule.id, { onDelete: 'cascade' }),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    /** Null for new issues, which are in `alert_issue` */
    incidentId: uuid().references(() => alertIncident.id, { onDelete: 'cascade' }),
    event: alertEvent().notNull(),
    /** The content is stored when it happens, so every attempt sends the same message */
    notice: jsonb().$type<AlertNotice>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique().on(table.incidentId, table.event),
    index().on(table.ruleId, table.projectId, table.createdAt),
    index().on(table.projectId),
  ],
)

/** The new issues that a rule has to tell about. Saved together with the issue, so none is forgotten, however long the worker stops. */
export const alertIssue = snakeCase.table(
  'alert_issue',
  {
    id: id(),
    ruleId: uuid()
      .notNull()
      .references(() => alertRule.id, { onDelete: 'cascade' }),
    issueId: uuid()
      .notNull()
      .references(() => issue.id, { onDelete: 'cascade' }),
    /** The message that told about it. Null while it waits for the next one. */
    noticeId: uuid().references(() => alertNotice.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (table) => [
    // One that is resolved and comes back before the next message is still one issue
    uniqueIndex('alert_issue_waiting')
      .on(table.ruleId, table.issueId)
      .where(sql`${table.noticeId} is null`),
    index().on(table.ruleId, table.createdAt),
    index().on(table.issueId),
    index().on(table.noticeId),
  ],
)
