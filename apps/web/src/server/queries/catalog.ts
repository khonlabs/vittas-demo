import {
  type ClickHouse,
  type CountedProject,
  epochMs,
  instant,
  isCounted,
  longList,
  rawAs,
} from '@vittas/clickhouse'
import type { Project, ProjectActivity } from '@vittas/contracts'
import { mainEnvironment, routeLabel } from '@vittas/core'

/** Routes that nobody has called for longer than this are left out of the list. */
const ROUTE_AGE_MS = 7 * 24 * 60 * 60_000

/**
 * Services that only run background jobs. Many of them also answer a health check, which is not work.
 * The table of usage has one row a day for each route, and keeps it after the requests have expired.
 */
export function workersIn({ query }: ClickHouse, projects: CountedProject[]) {
  // Most projects have the same paths, and a query cannot have thousands of parameters
  const byPaths = Map.groupBy(projects, ({ healthCheckPaths }) => healthCheckPaths.join('\n'))
  return query
    .table('usage_1d')
    .select(['project_id', 'service'])
    .where((is) =>
      is.or(
        Array.from(byPaths.values(), (sharing) =>
          is.and([
            longList(
              'project_id',
              'in',
              sharing.map(({ id }) => id),
            )(is),
            isCounted(sharing[0]!.healthCheckPaths)(is),
          ]),
        ),
      ),
    )
    .where('kind', 'in', ['request', 'job'])
    .groupBy(['project_id', 'service'])
    .havingRaw("min(kind = 'job')")
    .execute()
}

/** An environment that sent nothing for longer than this is left out. No page goes further back, except to a period someone typed in. */
const ENVIRONMENT_AGE_MS = 30 * 24 * 60 * 60_000

type Environments = Pick<Project, 'environments' | 'mainEnvironment'>

/** The environments that sent a request lately, in the order in which they first did */
export async function environmentsIn({ query }: ClickHouse, projectIds: string[]) {
  const found = await query
    .table('service_versions')
    .select(['project_id', 'environment', 'service', epochMs('min(first_seen)', 'first_ms')])
    .where(longList('project_id', 'in', projectIds))
    .groupBy(['project_id', 'environment', 'service'])
    .havingRaw(`toUnixTimestamp64Milli(max(last_seen)) >= ${Date.now() - ENVIRONMENT_AGE_MS}`)
    .orderBy('first_ms')
    .orderBy('environment')
    .execute()
  const placesOf = Map.groupBy(found, (row) => row.project_id)
  return {
    of(projectId: string): Environments {
      const places = placesOf.get(projectId) ?? []
      return {
        environments: [...new Set(places.map(({ environment }) => environment))],
        mainEnvironment: mainEnvironment(places),
      }
    },
  }
}

type Catalog = Pick<Project, 'services' | 'routes'> & Environments

/** Services, routes and environments come from incoming traces, so users never register them. */
export async function listCatalog(clickhouse: ClickHouse, projects: CountedProject[]) {
  const { query } = clickhouse
  const projectIds = projects.map(({ id }) => id)
  const [workers, environments, services, routes] = await Promise.all([
    workersIn(clickhouse, projects),
    environmentsIn(clickhouse, projectIds),
    query
      .table('service_versions')
      .select([
        'project_id',
        'service',
        rawAs<string, 'latest_framework'>('argMax(framework, last_seen)', 'latest_framework'),
      ])
      .where(longList('project_id', 'in', projectIds))
      .groupBy(['project_id', 'service'])
      .orderBy('service')
      .execute(),
    query
      .table('request_stats_1m')
      .select(['project_id', 'route_id', 'service', 'method', 'route'])
      .where(longList('project_id', 'in', projectIds))
      .where('minute', 'gte', instant(Date.now() - ROUTE_AGE_MS))
      .groupBy(['project_id', 'route_id', 'service', 'method', 'route'])
      .orderBy('route')
      .orderBy('method')
      .execute(),
  ])
  const workersOf = Map.groupBy(workers, (row) => row.project_id)
  const servicesOf = Map.groupBy(services, (row) => row.project_id)
  const routesOf = Map.groupBy(routes, (row) => row.project_id)
  return {
    of: (projectId: string): Catalog => ({
      services: (servicesOf.get(projectId) ?? []).map((row) => ({
        id: row.service,
        framework: row.latest_framework,
        kind: workersOf.get(projectId)?.some(({ service }) => service === row.service) ? 'worker' : 'http',
      })),
      routes: (routesOf.get(projectId) ?? []).map((row) => ({
        id: row.route_id,
        method: row.method,
        path: row.route,
        service: row.service,
      })),
      ...environments.of(projectId),
    }),
  }
}

/** What people call these routes, such as POST /orders, also the ones that nobody has called for a long time */
export async function routeLabelsOf(
  { query }: ClickHouse,
  projectId: string,
  routeIds: string[],
): Promise<Map<string, string>> {
  if (routeIds.length === 0) return new Map()
  const rows = await query
    .table('usage_1d')
    .select(['route_id', 'method', 'route'])
    .where('project_id', 'eq', projectId)
    .where('route_id', 'in', routeIds)
    .groupBy(['route_id', 'method', 'route'])
    .execute()
  return new Map(rows.map(({ route_id, method, route }) => [route_id, routeLabel({ method, path: route })]))
}

/** When data first and last arrived. Tells users that connecting their app worked. */
export async function activityOf({ query }: ClickHouse, projectId: string): Promise<ProjectActivity> {
  const requests = query
    .table('requests')
    .select(['trace_id', 'service', 'framework', 'method', 'route', epochMs('start_time', 'ts')])
    .where('project_id', 'eq', projectId)
    .where('is_root', 'eq', true)
    .limit(1)
  const [[first], [last]] = await Promise.all([
    requests.orderBy('start_time', 'ASC').execute(),
    requests.orderBy('start_time', 'DESC').execute(),
  ])
  return {
    firstTrace: first
      ? {
          id: first.trace_id,
          service: first.service,
          framework: first.framework,
          method: first.method,
          path: first.route,
        }
      : null,
    lastSeenAt: last?.ts ?? null,
  }
}
