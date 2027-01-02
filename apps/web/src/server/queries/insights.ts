import { type ClickHouse, type CountedProject, sampleRunning, seenVersions } from '@vittas/clickhouse'
import type { Insight, ScopeQuery } from '@vittas/contracts'
import { compareSamples, EMPTY_SAMPLE, isAt, isWorse, runningVersion } from '@vittas/core'
import { type Database, listDeployments } from '@vittas/postgres'
import { EmptyFilter } from 'drizzle-orm'
import { compareDeploys, toRouteCompare } from './deploys'

type Stores = { clickhouse: ClickHouse; postgres: Database }
type Part = Omit<ScopeQuery, 'range'>

/**
 * Routes that a deploy made worse and that still are, unless someone marked them as resolved.
 * The worker decides what is an issue. The numbers are compared live, on the version that runs now.
 */
export async function insightsOf(
  { clickhouse, postgres }: Stores,
  project: CountedProject,
  { environment, service }: Part,
): Promise<Insight[]> {
  const issues = await postgres.query.issue.findMany({
    columns: { suspectDeploymentId: true, routeId: true, evidence: true },
    where: {
      projectId: project.id,
      environment: environment ?? EmptyFilter,
      service: service ?? EmptyFilter,
      kind: { in: ['latency_regression', 'error_rate_regression'] },
      status: 'open',
      suspectDeploymentId: { isNotNull: true },
    },
  })
  if (issues.length === 0) return []
  const deploys = await listDeployments(postgres, project.id, {
    ids: [...new Set(issues.map((issue) => issue.suspectDeploymentId!))],
  })
  const [impacts, latest, seen] = await Promise.all([
    compareDeploys({ clickhouse, postgres }, project, deploys),
    listDeployments(postgres, project.id, {
      services: [...new Set(deploys.map((deploy) => deploy.service))],
    }),
    seenVersions(clickhouse, project.id),
  ])
  const insights = await Promise.all(
    deploys.map(async (deploy, index) => {
      const evidenceOf = Map.groupBy(
        issues.filter((issue) => issue.suspectDeploymentId === deploy.id),
        (issue) => issue.routeId,
      )
      const worse = impacts[index]!.filter(({ routeId }) => evidenceOf.has(routeId))
      const running = runningVersion(seen.filter(isAt(deploy)), latest.filter(isAt(deploy)))
      const samples = await sampleRunning(
        clickhouse,
        project.id,
        deploy,
        running,
        worse.map(({ routeId }) => routeId),
        { from: 0, to: Date.now() },
      )
      return worse.flatMap((impact) => {
        const sample = samples.get(impact.routeId)
        const now = compareSamples(impact.samples.before, sample ?? EMPTY_SAMPLE)
        // With few requests lately, the ones right after the deploy still tell how the same version does
        const isEarlier = now.verdict === 'unsure' && running.version === deploy.version
        const known = isEarlier ? impact : now
        if (!isWorse(known)) return []
        // One route can get slower and fail more at the same time. Show it once, with the effect that hurts users more.
        const evidence = evidenceOf.get(impact.routeId)!.flatMap((issue) => issue.evidence)
        const example = evidence.find((item) => 'traceId' in item)
        const route = toRouteCompare({ ...impact, ...known })
        const { firstAt, lastAt } = isEarlier ? impact : sample!
        return [
          {
            deploy,
            route,
            measured: { from: firstAt, to: lastAt },
            sampleTraceId: example?.traceId ?? null,
          },
        ]
      })
    }),
  )
  return insights.flat()
}
