import type { Deploy } from '@vittas/contracts'
import {
  COMPARE_MS,
  type CompareWindow,
  compareWindows,
  isWorse,
  MAX_COMPARE_MS,
  MIN_SAMPLES,
  type runningVersion,
} from '@vittas/core'
import type { ClickHouse } from './client'
import {
  compareSides,
  type DeployTarget,
  type Filter,
  type RouteImpact,
  sampleRoutes,
  sidesOf,
} from './compare-sides'
import { compareStretches } from './compare-stretches'
import { judgeByHabits } from './route-habits'

async function compareWithin(
  clickhouse: ClickHouse,
  projectId: string,
  deploy: DeployTarget,
  window: CompareWindow,
  deployedAt: number[],
  routes?: Filter,
): Promise<RouteImpact[]> {
  const impacts = await compareSides(clickhouse, projectId, deploy, sidesOf(deploy, window), routes)
  const worse = impacts.filter(isWorse)
  const stretches =
    worse.length > 0 ? await compareStretches(clickhouse, projectId, deploy, window, worse) : []
  const others = impacts.filter((impact) => !isWorse(impact))
  return judgeByHabits(clickhouse, { projectId, deploy, window, deployedAt }, [...others, ...stretches])
}

const withoutSpeed = (impact: RouteImpact): RouteImpact => ({
  ...impact,
  latency: 'same',
  later: impact.later && withoutSpeed(impact.later),
})

type CompareOptions = {
  /** At least the deploys of the project from `HABITS_MS` before this one until now or a day after it */
  deploys: Deploy[]
  /** Routes that count as health checks */
  healthChecks: ReadonlySet<string>
  now: number
}

/**
 * Compares every route through the deployed service between the previous version and the new one.
 * Starts with the period close to the deploy. Only routes with too few requests look at a wider one.
 *
 * Nobody waits for a health check, so its speed says nothing. One that starts to fail is worth knowing, so only that is reported.
 */
export async function compareDeploy(
  clickhouse: ClickHouse,
  projectId: string,
  deploy: Deploy,
  { deploys, healthChecks, now }: CompareOptions,
): Promise<RouteImpact[]> {
  const nearby = deploys.filter(({ environment }) => environment === deploy.environment)
  // When this version is deployed again later, its requests from then on belong to that deploy
  const again = nearby.filter(
    ({ service, version, ts }) => service === deploy.service && version === deploy.version && ts > deploy.ts,
  )
  const deployedAt = nearby.map(({ ts }) => ts)
  const windows = compareWindows(deploy.ts, deployedAt, Math.min(now, ...again.map(({ ts }) => ts)))
  const impacts = await compareRoutes(clickhouse, projectId, deploy, windows, deployedAt)
  return impacts.flatMap((impact) => {
    if (!healthChecks.has(impact.routeId)) return [impact]
    const failing = withoutSpeed(impact)
    return failing.errors === 'more' || failing.later?.errors === 'more' ? [failing] : []
  })
}

async function compareRoutes(
  clickhouse: ClickHouse,
  projectId: string,
  deploy: Deploy,
  [near, wide]: CompareWindow[],
  deployedAt: number[],
): Promise<RouteImpact[]> {
  const impacts = await compareWithin(clickhouse, projectId, deploy, near!, deployedAt)
  const sure = impacts.filter((impact) => impact.verdict !== 'unsure')
  if (!wide) return impacts
  const others = { is: 'notIn' as const, values: sure.map((impact) => impact.routeId) }
  return [...sure, ...(await compareWithin(clickhouse, projectId, deploy, wide, deployedAt, others))]
}

/**
 * The latest requests of routes on the version of a service that runs now. They tell whether a problem from an earlier
 * deploy is still there. Like the comparison itself, routes with too few requests look further back.
 */
export async function sampleRunning(
  clickhouse: ClickHouse,
  projectId: string,
  deploy: DeployTarget,
  { version, since }: ReturnType<typeof runningVersion>,
  routes: string[],
  { from, to }: { from: number; to: number },
) {
  const latest = (wanted: string[], lasting: number) =>
    sampleRoutes(clickhouse, projectId, deploy, wanted, {
      from: Math.max(from, to - lasting, since),
      to,
      version: { is: 'in', values: [version, ''] },
    })
  const recent = await latest(routes, COMPARE_MS)
  const quiet = routes.filter((routeId) => (recent.get(routeId)?.successes ?? 0) < MIN_SAMPLES)
  return quiet.length > 0 ? new Map([...recent, ...(await latest(quiet, MAX_COMPARE_MS))]) : recent
}
