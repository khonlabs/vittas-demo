import { schema } from '@vittas/postgres'
import type { PgTable } from 'drizzle-orm/pg-core'

type Schema = typeof schema
type TableKey = { [K in keyof Schema]: Schema[K] extends PgTable ? K : never }[keyof Schema]

const COPIED = true
const LEFT_OUT = false

/**
 * What an export takes from PostgreSQL. A new table does not compile until it is in here.
 * They are in the order that they are written in, so each one comes after the tables it points to.
 */
const TABLES = {
  user: COPIED,
  account: COPIED,
  organization: COPIED,
  organizationMember: COPIED,
  setting: COPIED,
  retention: COPIED,
  destination: COPIED,
  usageLimit: COPIED,
  usageLimitDestination: COPIED,
  usageNotice: COPIED,
  project: COPIED,
  apiKey: COPIED,
  samplingPolicy: COPIED,
  deployment: COPIED,
  issue: COPIED,
  issueExplanation: COPIED,
  uptimeCheck: COPIED,
  uptimeResult: COPIED,
  alertRule: COPIED,
  alertRuleDestination: COPIED,
  alertIncident: COPIED,
  alertNotice: COPIED,
  delivery: COPIED,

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

  // Says how the jobs of this installation are doing
  jobState: LEFT_OUT,

  // The new import counts for everything in the file
  telemetryImport: LEFT_OUT,
} satisfies Record<TableKey, boolean>

export const COPIED_TABLES: PgTable[] = (Object.keys(TABLES) as TableKey[])
  .filter((key) => TABLES[key])
  .map((key) => schema[key])
