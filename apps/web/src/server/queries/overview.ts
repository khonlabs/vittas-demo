import { type ClickHouse, count, type CountedProject, epochMs, rawAs } from '@vittas/clickhouse'
import type { Overview, ScopeQuery, ServiceNumbers, Work } from '@vittas/contracts'
import { type Window, windowOf } from '@vittas/core'
import { comparedStatsOf, selectRequests, STATS, toStats, WORK } from './requests'
import { timeByLayer } from './time-by-layer'

type Selection = Omit<ScopeQuery, 'range'>

/** Each service counts every call to it and only its own time, not the services it calls. */
async function servicesIn(
  clickhouse: ClickHouse,
  project: CountedProject,
  selection: Selection,
  window: Window,
): Promise<ServiceNumbers[]> {
  const rows = await selectRequests(
    clickhouse,
    project,
    { ...selection, by: 'service', work: 'both' },
    window,
  )
  const numbers = rows()
    .select([
      'service',
      WORK,
      rawAs<string, 'latest_framework'>('argMax(framework, start_time)', 'latest_framework'),
      rawAs<string, 'latest_version'>('argMax(service_version, start_time)', 'latest_version'),
      epochMs('max(start_time)', 'latest_ms'),
      ...STATS,
    ])
    .groupBy(['service', 'work'])
    .orderBy('service')
  const [found, layersOf] = await Promise.all([
    numbers.execute(),
    timeByLayer(clickhouse, rows, {
      by: `concat(service, if(method = 'JOB', ' jobs', ' requests'))`,
      times: 'service_layers',
    }),
  ])
  return Array.from(
    Map.groupBy(found, ({ service }) => service),
    ([service, sets]) => {
      const numbersOf = (wanted: Work) => {
        const row = sets.find(({ work }) => work === wanted)
        if (!row) return null
        const stats = toStats(row)
        return { ...stats, layers: layersOf(`${service} ${wanted}`, stats) }
      }
      const latest = sets.reduce((a, b) => (b.latest_ms > a.latest_ms ? b : a))
      return {
        service,
        framework: latest.latest_framework,
        version: latest.latest_version,
        requests: numbersOf('requests'),
        jobs: numbersOf('jobs'),
      }
    },
  )
}

/** The health checks that the other numbers leave out, as the list of routes counts them */
async function healthChecksIn(
  clickhouse: ClickHouse,
  project: CountedProject,
  selection: Selection,
  window: Window,
): Promise<Overview['healthChecks']> {
  const rows = await selectRequests(
    clickhouse,
    project,
    { ...selection, by: 'route', healthChecks: 'only' },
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
  { range, ...selection }: ScopeQuery,
): Promise<Overview> {
  const now = windowOf(range)
  const [compared, services, healthChecks] = await Promise.all([
    comparedStatsOf(clickhouse, project, selection, now),
    servicesIn(clickhouse, project, selection, now),
    healthChecksIn(clickhouse, project, selection, now),
  ])
  return { ...compared, healthChecks, services }
}
