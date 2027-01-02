import { TELEMETRY_TABLES } from '@vittas/clickhouse'
import type { ExportContents } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { and, eq, getTableName, inArray, isNull, or, type SQL } from 'drizzle-orm'
import { getTableConfig, type PgColumn, type PgTable, QueryBuilder } from 'drizzle-orm/pg-core'

const {
  alertIncident,
  alertIssue,
  alertNotice,
  alertRule,
  alertRuleDestination,
  apiKey,
  chatQuestion,
  delivery,
  deployment,
  destination,
  errorFingerprint,
  issue,
  issueExplanation,
  organization,
  project,
  samplingPolicy,
  uptimeCheck,
  uptimeResult,
  usageLimit,
  usageLimitDestination,
  usageNotice,
  user,
} = schema

type Schema = typeof schema
type TableKey = { [K in keyof Schema]: Schema[K] extends PgTable ? K : never }[keyof Schema]

/** What one organization takes with it */
export type Selection = {
  organizationId: string
  projectIds: string[]
  /** Also what belongs to no project, such as the monthly limit. Without it, the file is about its projects. */
  isWhole: boolean
}

/** What the file of an organization, or of one of its projects, has inside */
export const selectionOf = ({ organizations }: ExportContents, isWhole: boolean): Selection => ({
  organizationId: organizations[0]!.id,
  projectIds: organizations[0]!.projects.map(({ id }) => id),
  isWhole,
})

const query = new QueryBuilder()
type Where = (selection: Selection) => SQL | undefined

const inProjects =
  (column: PgColumn): Where =>
  ({ projectIds }) =>
    inArray(column, projectIds)

const ofOrganization =
  (column: PgColumn): Where =>
  ({ organizationId, isWhole }) =>
    isWhole ? eq(column, organizationId) : inArray(column, [])

const ofRules: Where = ({ organizationId, projectIds, isWhole }) =>
  and(
    eq(alertRule.organizationId, organizationId),
    or(inArray(alertRule.projectId, projectIds), isWhole ? isNull(alertRule.projectId) : undefined),
  )
const rules = (selection: Selection) =>
  query.select({ id: alertRule.id }).from(alertRule).where(ofRules(selection))

const ofIncidents: Where = (selection) =>
  and(inArray(alertIncident.ruleId, rules(selection)), inProjects(alertIncident.projectId)(selection))
const ofAlertNotices: Where = (selection) =>
  and(inArray(alertNotice.ruleId, rules(selection)), inProjects(alertNotice.projectId)(selection))
const usageNotices = (selection: Selection) =>
  query
    .select({ id: usageNotice.id })
    .from(usageNotice)
    .where(ofOrganization(usageNotice.organizationId)(selection))
const ofDeliveries: Where = (selection) =>
  or(
    inArray(
      delivery.alertNoticeId,
      query.select({ id: alertNotice.id }).from(alertNotice).where(ofAlertNotices(selection)),
    ),
    inArray(delivery.usageNoticeId, usageNotices(selection)),
  )

const issues = (selection: Selection) =>
  query.select({ id: issue.id }).from(issue).where(inProjects(issue.projectId)(selection))

/** Only in the file of a whole installation, because it is about people, or about how the installation is run */
const INSTALLATION = 'installation'
const LEFT_OUT = 'left out'

/**
 * What an export takes from PostgreSQL. A new table does not compile until it is in here.
 * A condition says which rows an organization takes with it. The file of a whole installation always has all of them.
 * They are in the order that they are written in, so each one comes after the tables it points to.
 */
const TABLES = {
  user: INSTALLATION,
  account: INSTALLATION,
  organization: ({ organizationId }) => eq(organization.id, organizationId),
  organizationMember: INSTALLATION,
  // Vittas never shows a saved key again, so an export must not either
  setting: INSTALLATION,
  retention: INSTALLATION,
  destination: (selection) =>
    or(
      ofOrganization(destination.organizationId)(selection),
      inArray(
        destination.id,
        query
          .select({ id: alertRuleDestination.destinationId })
          .from(alertRuleDestination)
          .where(inArray(alertRuleDestination.ruleId, rules(selection))),
      ),
      inArray(
        destination.id,
        query.select({ id: delivery.destinationId }).from(delivery).where(ofDeliveries(selection)),
      ),
    ),
  usageLimit: ofOrganization(usageLimit.organizationId),
  usageLimitDestination: ofOrganization(usageLimitDestination.organizationId),
  usageNotice: ofOrganization(usageNotice.organizationId),
  project: inProjects(project.id),
  apiKey: inProjects(apiKey.projectId),
  samplingPolicy: inProjects(samplingPolicy.projectId),
  deployment: inProjects(deployment.projectId),
  issue: inProjects(issue.projectId),
  errorFingerprint: inProjects(errorFingerprint.projectId),
  issueExplanation: (selection) => inArray(issueExplanation.issueId, issues(selection)),
  chatQuestion: inProjects(chatQuestion.projectId),
  uptimeCheck: inProjects(uptimeCheck.projectId),
  uptimeResult: (selection) =>
    inArray(
      uptimeResult.checkId,
      query
        .select({ id: uptimeCheck.id })
        .from(uptimeCheck)
        .where(inProjects(uptimeCheck.projectId)(selection)),
    ),
  alertRule: ofRules,
  alertRuleDestination: (selection) => inArray(alertRuleDestination.ruleId, rules(selection)),
  alertIncident: ofIncidents,
  alertNotice: ofAlertNotices,
  alertIssue: (selection) =>
    and(inArray(alertIssue.ruleId, rules(selection)), inArray(alertIssue.issueId, issues(selection))),
  delivery: ofDeliveries,

  // Links are signed with VITTAS_SECRET, and the new installation has another one
  session: LEFT_OUT,
  verification: LEFT_OUT,
  emailCode: LEFT_OUT,
  invitation: LEFT_OUT,
  shareLink: LEFT_OUT,

  // An assistant is connected to the address of one installation
  jwks: LEFT_OUT,
  oauthClient: LEFT_OUT,
  oauthResource: LEFT_OUT,
  oauthClientResource: LEFT_OUT,
  oauthConsent: LEFT_OUT,
  oauthRefreshToken: LEFT_OUT,
  oauthAccessToken: LEFT_OUT,
  oauthClientAssertion: LEFT_OUT,
  assistantOrganization: LEFT_OUT,

  // The new import counts for everything in the file
  telemetryImport: LEFT_OUT,

  // About one machine, and what runs on it
  earlyDeletion: LEFT_OUT,
  jobRun: LEFT_OUT,
} satisfies Record<TableKey, typeof LEFT_OUT | typeof INSTALLATION | Where>

const KEYS = Object.keys(TABLES) as TableKey[]

/** Everything in the file of a whole installation */
export const COPIED_TABLES: PgTable[] = KEYS.filter((key) => TABLES[key] !== LEFT_OUT).map(
  (key) => schema[key],
)

/** Tables that older versions exported and that a migration has removed since. Without them, the older files can't be imported. */
const FORMER_TABLES = ['notification_delivery']

/**
 * What a file can have inside. Anyone can write one, and PostgreSQL has more tables that it could name,
 * such as `pg_authid` with the accounts of the whole server.
 */
export const TABLE_NAMES = {
  postgres: new Set([...COPIED_TABLES.map(getTableName), ...FORMER_TABLES]),
  clickhouse: new Set<string>(TELEMETRY_TABLES),
}

/** The columns of a table that point to another one */
export const columnsTo = (table: PgTable, other: PgTable) =>
  getTableConfig(table).foreignKeys.flatMap(({ reference }) => {
    const { columns, foreignTable } = reference()
    return foreignTable === other ? columns : []
  })

/** The rows that an organization takes with it. Who made something stays behind, because people are not in the file. */
export const rowsOf = (selection: Selection) =>
  KEYS.flatMap((key) => {
    const where = TABLES[key]
    if (typeof where === 'string') return []
    const table: PgTable = schema[key]
    const people = columnsTo(table, user).map(({ name }) => [name, null] as const)
    return { table, where: where(selection), replaced: Object.fromEntries(people) }
  })
