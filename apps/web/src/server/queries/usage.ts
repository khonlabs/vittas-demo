import { type ClickHouse, rawAs, storedBytes, storedRecords, usageByDay } from '@vitthas/clickhouse'
import {
  type OrganizationUsage,
  type ProjectUsage,
  type Usage,
  type UsageKind,
  UsageKindSchema,
  type UsageLimit,
  type UsageLimitState,
  type Used,
} from '@vitthas/contracts'
import { daysIn, estimateMonth, monthOf, monthsBetween, usageOfMonth } from '@vitthas/core'
import { type Database, schema } from '@vitthas/postgres'
import { and, eq, ne } from 'drizzle-orm'
import type { Context } from '../context'
import { toDelivery } from './delivery'

const { usageLimit, usageNotice } = schema

/** Enough for the block map and its table. The page shows the rest as one block. */
const ROUTES_SHOWN = 100

const IS_CALL = "kind IN ('request', 'job')"

type Totals = { total_records: number; total_bytes: number }

const toUsed = (row?: Totals): Used => ({ records: row?.total_records ?? 0, bytes: row?.total_bytes ?? 0 })

const byKind = (rows: (Totals & { kind: string })[] = []) =>
  Object.fromEntries(
    UsageKindSchema.options.map((kind) => [kind, toUsed(rows.find((row) => row.kind === kind))]),
  ) as Record<UsageKind, Used>

/** What one month consists of. `slugs` has the slug of every project by its id. */
async function partsOf({ query }: ClickHouse, slugs: Map<string, string>, month: string) {
  const days = daysIn(month)
  const stored = query
    .table('usage_1d')
    .where('project_id', 'in', [...slugs.keys()])
    .where('day', 'gte', days[0]!)
    .where('day', 'lte', days.at(-1)!)
  const [dayRows, serviceRows, routeRows, [noRoute]] = await Promise.all([
    stored.select(['day', 'kind', storedRecords, storedBytes]).groupBy(['day', 'kind']).execute(),
    stored
      .select(['project_id', 'service', 'kind', storedRecords, storedBytes])
      .groupBy(['project_id', 'service', 'kind'])
      .execute(),
    stored
      .where('route_id', 'neq', '')
      .select([
        'project_id',
        'route_id',
        'method',
        'route',
        // A span can come from another service, when that one did not say that it received a request
        rawAs<string, 'route_service'>(`argMax(service, ${IS_CALL})`, 'route_service'),
        rawAs<number, 'calls'>(`sumIf(records, ${IS_CALL})`, 'calls'),
        storedRecords,
        storedBytes,
      ])
      .groupBy(['project_id', 'route_id', 'method', 'route'])
      .orderBy('total_bytes', 'DESC')
      .limit(ROUTES_SHOWN)
      .execute(),
    stored.where('route_id', 'eq', '').select([storedRecords, storedBytes]).execute(),
  ])
  const rowsOfDay = Map.groupBy(dayRows, (row) => row.day)
  const rowsOfService = Map.groupBy(serviceRows, (row) => JSON.stringify([row.project_id, row.service]))
  return {
    days: days.map((day) => ({ day, kinds: byKind(rowsOfDay.get(day)) })),
    services: [...rowsOfService.values()].map((rows) => ({
      project: slugs.get(rows[0]!.project_id)!,
      service: rows[0]!.service,
      kinds: byKind(rows),
    })),
    routes: routeRows.map((row) => ({
      project: slugs.get(row.project_id)!,
      service: row.route_service,
      id: row.route_id,
      method: row.method,
      path: row.route,
      calls: row.calls,
      ...toUsed(row),
    })),
    noRoute: toUsed(noRoute),
  }
}

type CountedProject = { id: string; slug: string }

/**
 * What these projects stored together in a month, which is the current one when it is not given.
 * Everything that was stored counts, also health checks, requests between services and sample data.
 */
async function usageOf(
  clickhouse: ClickHouse,
  projects: CountedProject[],
  wantedMonth: string | undefined,
): Promise<Usage> {
  const now = Date.now()
  const currentMonth = monthOf(now)
  const month = wantedMonth ?? currentMonth
  const slugs = new Map(projects.map(({ id, slug }) => [id, slug]))
  const [allDays, parts] = await Promise.all([
    usageByDay(clickhouse, [...slugs.keys()]),
    partsOf(clickhouse, slugs, month),
  ])
  const since = allDays[0]?.day ?? null
  return {
    month,
    since,
    ...parts,
    months: monthsBetween(monthOf(since ?? now), currentMonth).map((each) => ({
      month: each,
      ...usageOfMonth(allDays, each),
    })),
    estimatedBytes: month === currentMonth ? estimateMonth(allDays, now) : null,
  }
}

type Databases = Pick<Context, 'postgres' | 'clickhouse'>

const projectsIn = (db: Database, organizationId: string): Promise<CountedProject[]> =>
  db.query.project.findMany({ where: { organizationId }, columns: { id: true, slug: true } })

export async function organizationUsage(
  { postgres, clickhouse }: Databases,
  organizationId: string,
  month: string | undefined,
): Promise<OrganizationUsage> {
  const [usage, limit] = await Promise.all([
    projectsIn(postgres, organizationId).then((projects) => usageOf(clickhouse, projects, month)),
    postgres.query.usageLimit.findFirst({ where: { organizationId }, columns: { limitBytes: true } }),
  ])
  return { ...usage, limitBytes: limit?.limitBytes ?? null }
}

export async function projectUsage(
  { postgres, clickhouse }: Databases,
  project: CountedProject & { organizationId: string },
  month: string | undefined,
): Promise<ProjectUsage> {
  const [usage, otherDays] = await Promise.all([
    usageOf(clickhouse, [project], month),
    projectsIn(postgres, project.organizationId).then((projects) =>
      usageByDay(
        clickhouse,
        projects.map(({ id }) => id).filter((id) => id !== project.id),
      ),
    ),
  ])
  return { ...usage, otherProjectsBytes: usageOfMonth(otherDays, usage.month).bytes }
}

export async function readUsageLimit(
  db: Database,
  organizationId: string,
): Promise<Pick<UsageLimitState, 'limit' | 'delivery'>> {
  const saved = await db.query.usageLimit.findFirst({ where: { organizationId } })
  if (!saved) return { limit: null, delivery: null }
  const { limitBytes, percents, channel, target } = saved
  const notice = await db.query.usageNotice.findFirst({
    where: { organizationId, limitBytes },
    orderBy: { createdAt: 'desc' },
  })
  return {
    limit: {
      limitBytes,
      percents,
      ...(channel && target ? { channel, target } : { channel: 'none', target: '' }),
    },
    delivery: notice ? { percent: notice.percent, ...toDelivery(notice) } : null,
  }
}

export const saveUsageLimit = (
  db: Database,
  organizationId: string,
  { limitBytes, percents, channel, target }: UsageLimit,
) =>
  db.transaction(async (tx) => {
    const values = {
      limitBytes,
      percents,
      channel: channel === 'none' ? null : channel,
      target: channel === 'none' ? null : target,
    }
    await tx
      .insert(usageLimit)
      .values({ organizationId, ...values })
      .onConflictDoUpdate({ target: usageLimit.organizationId, set: values })
    // Messages that still wait are about the old limit, or nobody wants them any more
    await tx
      .delete(usageNotice)
      .where(
        and(
          eq(usageNotice.organizationId, organizationId),
          eq(usageNotice.status, 'pending'),
          channel === 'none' ? undefined : ne(usageNotice.limitBytes, limitBytes),
        ),
      )
  })

export const removeUsageLimit = (db: Database, organizationId: string) =>
  db.delete(usageLimit).where(eq(usageLimit.organizationId, organizationId))
