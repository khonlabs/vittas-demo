import { expect, test } from 'bun:test'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestDatabases, createTestProject, storeErrorIssue } from '@vittas/testing'
import { eq, sql } from 'drizzle-orm'
import { schema } from './index'
import { migratePostgres } from './migrate'

const MIGRATIONS = join(import.meta.dir, '../migrations')
const MINUTE = 60_000

/** Databases as they were before a migration of PostgreSQL */
async function createOlderDatabases(migration: string) {
  const older = await mkdtemp(join(tmpdir(), 'vittas-older-'))
  await cp(MIGRATIONS, older, {
    recursive: true,
    filter: (source) => source === MIGRATIONS || source.slice(MIGRATIONS.length + 1) < migration,
  })
  const clickhouse = join(MIGRATIONS, '../../clickhouse/migrations')
  const db = await createTestDatabases({ migrations: { postgres: older, clickhouse } })
  await rm(older, { recursive: true })
  return { ...db, [Symbol.asyncDispose]: db.drop }
}

test('an update tells the new errors that a rule had not told before it', async () => {
  await using db = await createOlderDatabases('20270102011959_alerts_about_issues')
  const { postgres } = db
  const { project } = await createTestProject(postgres)
  const destination = (await postgres.query.destination.findFirst())!
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * MINUTE)

  const saveIssue = async (fingerprint: string, minutes: number, environment = 'production') => {
    const firstSeenAt = minutesAgo(minutes)
    return storeErrorIssue(postgres, { projectId: project.id, fingerprint, environment, firstSeenAt })
  }

  /** A rule whose first message 20 minutes ago was about the error `first` */
  async function saveRule(name: string, { isOpen, status }: { isOpen: boolean; status: 'sent' | 'pending' }) {
    const notice = JSON.stringify({ rule: { metric: 'newError' }, errors: [{ fingerprint: 'first' }] })
    await postgres.execute(sql`
      with rule as (
        insert into alert_rule (organization_id, name, metric, environment, threshold, window_minutes)
        values (${project.organizationId}, ${name}, 'newError', 'production', 1, 15) returning id
      ), incident as (
        insert into alert_incident (rule_id, project_id, started_at, ended_at, peak_value)
        select id, ${project.id}, now() - interval '20 minutes', ${isOpen ? null : minutesAgo(5).toISOString()}::timestamptz, 1
        from rule returning id
      ), notice as (
        insert into alert_notice (incident_id, event, notice)
        select id, 'firing', ${notice}::text::jsonb from incident returning id
      )
      insert into delivery (alert_notice_id, destination_id, status)
      select id, ${destination.id}, ${status}::delivery_status from notice`)
  }

  await saveIssue('long ago', 600)
  await saveIssue('first', 20)
  await saveIssue('second', 10)
  await saveIssue('on staging', 10, 'staging')
  await saveRule('open', { isOpen: true, status: 'sent' })
  await saveRule('did not arrive', { isOpen: false, status: 'pending' })
  await saveRule('told', { isOpen: false, status: 'sent' })

  await migratePostgres(postgres, MIGRATIONS)
  const { alertIssue, alertRule, issue } = schema
  const waiting = await postgres
    .select({ rule: alertRule.name, error: issue.fingerprint })
    .from(alertIssue)
    .innerJoin(alertRule, eq(alertRule.id, alertIssue.ruleId))
    .innerJoin(issue, eq(issue.id, alertIssue.issueId))
    .orderBy(alertRule.name, issue.fingerprint)
  expect(waiting).toEqual([
    { rule: 'did not arrive', error: 'first' },
    { rule: 'did not arrive', error: 'second' },
    { rule: 'open', error: 'second' },
  ])
  expect(await postgres.$count(schema.alertIncident)).toBe(0)
}, 30_000)
