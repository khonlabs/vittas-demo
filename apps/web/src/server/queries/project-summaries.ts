import type { ProjectSummary, Range } from '@vittas/contracts'
import { completeBars, windowOf } from '@vittas/core'
import type { Context } from '../context'
import { environmentsIn } from './catalog'
import { bucketsOf, NO_REQUESTS, selectRequests, statsOf } from './requests'
import { situationNow } from './situation'

export async function summariesOfProjects(
  context: Pick<Context, 'clickhouse' | 'postgres' | 'selfCheck'>,
  organizationId: string,
  range: Range,
): Promise<ProjectSummary[]> {
  const { clickhouse, postgres } = context
  const window = windowOf(range)
  const projects = await postgres.query.project.findMany({
    columns: { id: true, slug: true, sample: true, healthCheckPaths: true },
    where: { organizationId },
  })
  const environments = await environmentsIn(
    clickhouse,
    projects.map(({ id }) => id),
  )
  return Promise.all(
    projects.map(async (project) => {
      // The same one that its overview opens with
      const environment = environments.of(project.id).mainEnvironment ?? undefined
      const rows = await selectRequests(clickhouse, project, { environment, work: 'requests' }, window)
      const [stats, buckets, situation] = await Promise.all([
        statsOf(rows),
        bucketsOf(rows, window),
        situationNow(context, project, { environment }),
      ])
      return {
        slug: project.slug,
        stats: stats ?? NO_REQUESTS,
        trend: buckets.slice(0, completeBars(window)).map((bucket) => bucket.p95),
        situation,
      }
    }),
  )
}
