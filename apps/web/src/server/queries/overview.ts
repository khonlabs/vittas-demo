import {
  type ClickHouse,
  type CountedProject,
  healthChecksOf,
  instant,
  isCounted,
  rawAs,
} from '@vitthas/clickhouse'
import type { Overview, ScopeQuery } from '@vitthas/contracts'
import { type Window, windowOf } from '@vitthas/core'
import { averageLayers, comparedStatsOf, STATS, toStats } from './requests'

/** Each service counts every call to it and only its own time, not the services it calls. */
async function servicesIn(
  { query }: ClickHouse,
  { id, healthCheckPaths }: CountedProject,
  service: string | undefined,
  { from, to }: Window,
): Promise<Overview['services']> {
  let rows = query
    .table('requests')
    .where('project_id', 'eq', id)
    .where('start_time', 'gte', instant(from))
    .where('start_time', 'lt', instant(to))
    .where(isCounted(healthCheckPaths))
  if (service) rows = rows.where('service', 'eq', service)
  const found = await rows
    .select([
      'service',
      rawAs<string, 'latest_framework'>('argMax(framework, start_time)', 'latest_framework'),
      rawAs<string, 'latest_version'>('argMax(service_version, start_time)', 'latest_version'),
      rawAs<Record<string, number>, 'layer_times'>('sumMap(service_layers)', 'layer_times'),
      ...STATS,
    ])
    .groupBy('service')
    .orderBy('service')
    .execute()
  return found.map((row) => ({
    ...toStats(row),
    service: row.service,
    framework: row.latest_framework,
    version: row.latest_version,
    layers: averageLayers(row.layer_times, row.total),
  }))
}

export async function overviewOf(
  clickhouse: ClickHouse,
  project: CountedProject,
  { range, service }: ScopeQuery,
): Promise<Overview> {
  const now = windowOf(range)
  const [compared, services, healthChecks] = await Promise.all([
    comparedStatsOf(clickhouse, project, { service }, now),
    servicesIn(clickhouse, project, service, now),
    healthChecksOf(clickhouse, project, { ...now, service }),
  ])
  return {
    ...compared,
    healthChecks: {
      count: healthChecks.reduce((sum, route) => sum + route.count, 0),
      failures: healthChecks.reduce((sum, route) => sum + route.failures, 0),
    },
    services,
  }
}
