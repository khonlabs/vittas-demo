import { type AlertCondition, AlertEventSchema, AlertMetricSchema, type AlertNotice } from '@vittas/contracts'
import { sql } from 'drizzle-orm'
import {
  boolean,
  doublePrecision,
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
import { destination } from './destination'
import { organization } from './organization'
import { project } from './project'
import { uptimeCheck } from './uptime'

export const alertMetric = pgEnum('alert_metric', AlertMetricSchema.enum)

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
    metric: alertMetric().notNull(),
    /** Null means all of them together. In a project without this environment, the rule watches nothing. */
    environment: text(),
    /** Null means every route */
    routeId: text(),
    threshold: doublePrecision().notNull(),
    windowMinutes: integer().$type<AlertCondition['windowMinutes']>().notNull(),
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

/** What an incident has to tell. Who gets it is in `delivery`. */
export const alertNotice = snakeCase.table(
  'alert_notice',
  {
    id: id(),
    incidentId: uuid()
      .notNull()
      .references(() => alertIncident.id, { onDelete: 'cascade' }),
    event: alertEvent().notNull(),
    /** The content is stored when it happens, so every attempt sends the same message */
    notice: jsonb().$type<AlertNotice>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [unique().on(table.incidentId, table.event)],
)
