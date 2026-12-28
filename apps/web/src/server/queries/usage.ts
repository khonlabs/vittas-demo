import { type ClickHouse, longList, rawAs, storedBytes, storedRecords, usageByDay } from '@vittas/clickhouse'
import {
  type OrganizationUsage,
  type ProjectUsage,
  type Usage,
  type UsageKind,
  UsageKindSchema,
  type UsageLimit,
  type UsageLimitState,
  type Used,
} from '@vittas/contracts'
import { daysIn, estimateMonth, monthOf, monthsBetween, usageOfMonth } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, exists, inArray, ne, notInArray } from 'drizzle-orm'
import type { Context } from '../context'
import { toDelivery, WITH_DELIVERIES } from './delivery'
import { checkDestinations } from './destinations'

const { delivery, usageLimit, usageLimitDestination, usageNotice } = schema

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
    .where(longList('project_id', 'in', [...slugs.keys()]))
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

export async function readUsageLimit(db: Database, organizationId: string): Promise<UsageLimitState> {
  const saved = await db.query.usageLimit.findFirst({
    where: { organizationId },
    with: { destinations: { columns: { id: true } } },
  })
  if (!saved) return { limit: null, delivery: null }
  const { limitBytes, percents, destinations } = saved
  const latest = await db.query.usageNotice.findFirst({
    where: { organizationId, limitBytes },
    orderBy: { createdAt: 'desc' },
    with: WITH_DELIVERIES,
  })
  return {
    limit: { limitBytes, percents, destinations: destinations.map(({ id }) => id) },
    delivery: latest ? { percent: latest.percent, ...toDelivery(latest.deliveries) } : null,
  }
}

export const saveUsageLimit = (
  db: Database,
  organizationId: string,
  { limitBytes, percents, destinations }: UsageLimit,
) =>
  db.transaction(async (tx) => {
    await checkDestinations(tx, organizationId, destinations)
    await tx
      .insert(usageLimit)
      .values({ organizationId, limitBytes, percents })
      .onConflictDoUpdate({ target: usageLimit.organizationId, set: { limitBytes, percents } })
    await tx.delete(usageLimitDestination).where(eq(usageLimitDestination.organizationId, organizationId))
    if (destinations.length > 0)
      await tx
        .insert(usageLimitDestination)
        .values([...new Set(destinations)].map((destinationId) => ({ organizationId, destinationId })))

    const isWaiting = and(eq(delivery.usageNoticeId, usageNotice.id), eq(delivery.status, 'pending'))
    // Messages that still wait are about the old limit
    await tx
      .delete(usageNotice)
      .where(
        and(
          eq(usageNotice.organizationId, organizationId),
          ne(usageNotice.limitBytes, limitBytes),
          exists(tx.select({ id: delivery.id }).from(delivery).where(isWaiting)),
        ),
      )
    // Or for a place that nobody wants them at any more
    await tx
      .delete(delivery)
      .where(
        and(
          eq(delivery.status, 'pending'),
          notInArray(delivery.destinationId, destinations),
          inArray(
            delivery.usageNoticeId,
            tx
              .select({ id: usageNotice.id })
              .from(usageNotice)
              .where(eq(usageNotice.organizationId, organizationId)),
          ),
        ),
      )
  })

export const removeUsageLimit = (db: Database, organizationId: string) =>
  db.delete(usageLimit).where(eq(usageLimit.organizationId, organizationId))
