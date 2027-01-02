import type { ProjectSummary, Range } from '@vittas/contracts'
import { completeBars, windowOf } from '@vittas/core'
import type { Context } from '../context'
import { environmentsIn } from './catalog'
import { openErrorCounts } from './errors'
import { insightsOf } from './insights'
import { bucketsOf, NO_REQUESTS, selectRequests, statsOf } from './requests'

export async function summariesOfProjects(
  { clickhouse, postgres }: Pick<Context, 'clickhouse' | 'postgres'>,
  organizationId: string,
  range: Range,
): Promise<ProjectSummary[]> {
  const window = windowOf(range)
  const projects = await postgres.query.project.findMany({
    columns: { id: true, slug: true, healthCheckPaths: true },
    where: { organizationId },
  })
  const ids = projects.map(({ id }) => id)
  const [openErrorsOf, environments] = await Promise.all([
    openErrorCounts({ clickhouse, postgres }, ids),
    environmentsIn(clickhouse, ids),
  ])
  return Promise.all(
    projects.map(async (project) => {
      // The same one that its overview opens with
      const environment = environments.of(project.id).mainEnvironment ?? undefined
      const rows = await selectRequests(clickhouse, project, { environment, work: 'requests' }, window)
      const [stats, buckets, insights] = await Promise.all([
        statsOf(rows),
        bucketsOf(rows, window),
        insightsOf({ clickhouse, postgres }, project, { ...window, environment }),
      ])
      return {
        slug: project.slug,
        stats: stats ?? NO_REQUESTS,
        trend: buckets.slice(0, completeBars(window)).map((bucket) => bucket.p95),
        openErrors: openErrorsOf(project.id, environment),
        insights,
      }
    }),
  )
}
