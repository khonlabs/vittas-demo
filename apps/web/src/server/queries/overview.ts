import { type ClickHouse, count, type CountedProject, rawAs } from '@vittas/clickhouse'
import type { Overview, ScopeQuery } from '@vittas/contracts'
import { type Window, windowOf } from '@vittas/core'
import { averageLayers, comparedStatsOf, selectRequests, STATS, toStats } from './requests'

/** Each service counts every call to it and only its own time, not the services it calls. */
async function servicesIn(
  clickhouse: ClickHouse,
  project: CountedProject,
  service: string | undefined,
  window: Window,
): Promise<Overview['services']> {
  const rows = await selectRequests(clickhouse, project, { service, by: 'service' }, window)
  const found = await rows()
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

/** The health checks that the other numbers leave out, as the list of routes counts them */
async function healthChecksIn(
  clickhouse: ClickHouse,
  project: CountedProject,
  service: string | undefined,
  window: Window,
): Promise<Overview['healthChecks']> {
  const rows = await selectRequests(
    clickhouse,
    project,
    { service, by: 'route', healthChecks: 'only' },
    window,
  )
  const [found] = await rows()
    .select([count('total'), count('failures', 'failed')])
    .execute()
  return { count: found!.total, failures: found!.failures }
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
    healthChecksIn(clickhouse, project, service, now),
  ])
  return { ...compared, healthChecks, services }
}
