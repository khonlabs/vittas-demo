import { type ClickHouse, count, instant, longList, rawAs, selectErrorGroups } from '@vittas/clickhouse'
import type { StackFrame } from '@vittas/contracts'
import { batchesOf, GROUPING_METHOD } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { eq, inArray, sql } from 'drizzle-orm'
import { isSettled } from '../issues'
import type { JobContext } from '../job'
import type { Reading } from './read-errors'

const { errorFingerprint, issue } = schema

const DAY = 24 * 60 * 60_000

/** Everything that was received with one fingerprint */
export type ErrorGroup = Awaited<ReturnType<ReturnType<typeof selectErrorGroups>['execute']>>[number]
/** What is known already: each fingerprint with its issue */
export type KnownFingerprint = Awaited<ReturnType<typeof knownFingerprints>>[number]
export type KnownIssue = KnownFingerprint['issue']

/** Leave out the project for those of all projects */
export const errorGroups = ({ query }: ClickHouse, projectId?: string) =>
  (projectId
    ? selectErrorGroups(query).where('project_id', 'eq', projectId)
    : selectErrorGroups(query)
  ).execute()

export const knownFingerprints = (postgres: Database, projectId?: string) =>
  postgres
    .select({
      projectId: errorFingerprint.projectId,
      fingerprint: errorFingerprint.fingerprint,
      method: errorFingerprint.method,
      issue: {
        id: issue.id,
        fingerprint: issue.fingerprint,
        firstSeenAt: issue.firstSeenAt,
        lastSeenAt: issue.lastSeenAt,
        resolvedAt: issue.resolvedAt,
        reopenedAt: issue.reopenedAt,
        worsenedAt: issue.worsenedAt,
        suspectDeploymentId: issue.suspectDeploymentId,
        impact: issue.impact,
        routeId: issue.routeId,
        isSettled,
      },
    })
    .from(errorFingerprint)
    .innerJoin(issue, eq(issue.id, errorFingerprint.issueId))
    .where(projectId ? eq(errorFingerprint.projectId, projectId) : undefined)

/** The request around an error ends after the error, so where it happened can be known only later */
export const foundItsRoute = ({ latest_occurrence }: ErrorGroup, issue: KnownIssue) =>
  issue.routeId === null && latest_occurrence.route_id !== ''

/** The stack trace of the latest occurrence of each group, by its fingerprint. Missing for one whose data has expired. */
export async function latestStacks({ query }: ClickHouse, projectId: string, groups: ErrorGroup[]) {
  const stacks = new Map<string, StackFrame[]>()
  for (const batch of batchesOf(groups)) {
    const rows = await query
      .table('exceptions')
      .where('project_id', 'eq', projectId)
      .where(
        longList(
          'fingerprint',
          'in',
          batch.map(({ fingerprint }) => fingerprint),
        ),
      )
      .where(
        longList(
          'trace_id',
          'in',
          batch.map(({ latest_occurrence }) => latest_occurrence.trace_id),
        ),
      )
      .select(['fingerprint', rawAs<StackFrame[], 'stack'>('argMax(stack, time)', 'stack')])
      .groupBy('fingerprint')
      .execute()
    for (const { fingerprint, stack } of rows) stacks.set(fingerprint, stack)
  }
  return stacks
}

/** How often the error of each issue happened in the last 24 hours, under all of its fingerprints. Missing for one that did not. */
export async function timesInLastDay(
  { postgres, clickhouse }: Pick<JobContext, 'postgres' | 'clickhouse'>,
  projectId: string,
  issues: Pick<typeof issue.$inferSelect, 'id' | 'fingerprint'>[],
) {
  const others = await postgres
    .select({ id: errorFingerprint.issueId, fingerprint: errorFingerprint.fingerprint })
    .from(errorFingerprint)
    .where(
      inArray(
        errorFingerprint.issueId,
        issues.map(({ id }) => id),
      ),
    )
  // A new issue is saved a moment before its fingerprint leads to it
  const idOf = new Map([...issues, ...others].map(({ id, fingerprint }) => [fingerprint, id]))
  const times = new Map<string, number>()
  for (const batch of batchesOf([...idOf.keys()])) {
    const rows = await clickhouse.query
      .table('exceptions')
      .where('project_id', 'eq', projectId)
      .where(longList('fingerprint', 'in', batch))
      .where('time', 'gte', instant(Date.now() - DAY))
      .select(['fingerprint', count('total')])
      .groupBy('fingerprint')
      .execute()
    for (const { fingerprint, total } of rows) {
      const id = idOf.get(fingerprint)!
      times.set(id, (times.get(id) ?? 0) + total)
    }
  }
  return times
}

/** From now on these lead to their issue, and can be compared with errors that come later. `issueOf` has the fingerprint of each issue. */
export async function saveFingerprints(
  postgres: Database,
  projectId: string,
  readings: Reading[],
  issueOf: Map<string, string>,
) {
  if (readings.length === 0) return
  const issues = await postgres.query.issue.findMany({
    columns: { id: true, fingerprint: true },
    where: { projectId, kind: 'error' },
  })
  const idOf = new Map(issues.map(({ id, fingerprint }) => [fingerprint, id]))
  const rows = readings.flatMap(({ fingerprint, today, place, wording }) => {
    const issueId = idOf.get(issueOf.get(fingerprint)!)
    return issueId
      ? [...new Set([fingerprint, today])].map((fingerprint) => ({
          projectId,
          fingerprint,
          issueId,
          method: GROUPING_METHOD,
          place,
          wording,
        }))
      : []
  })
  // Two that an older method told apart can be one today
  const different = [...new Map(rows.map((row) => [row.fingerprint, row])).values()]
  for (const batch of batchesOf(different))
    await postgres
      .insert(errorFingerprint)
      .values(batch)
      .onConflictDoUpdate({
        target: [errorFingerprint.projectId, errorFingerprint.fingerprint],
        set: { method: sql`excluded.method`, place: sql`excluded.place`, wording: sql`excluded.wording` },
      })
}
