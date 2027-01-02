import {
  compareSamples,
  type CompareWindow,
  type Habits,
  HABITS_MS,
  lowestSettledSpeed,
  speedSwings,
  SWING_SLICE_MS,
} from '@vittas/core'
import type { ClickHouse } from './client'
import { type DeployTarget, LOG_DURATION, type RouteImpact, sidesOf } from './compare-sides'
import { slicesOf, speedsIn } from './compare-stretches'
import { count, epochMs, instant, longList, rawAs, SUCCEEDED } from './expressions'

type Comparing = {
  projectId: string
  deploy: DeployTarget
  window: CompareWindow
  /** When anything was deployed to the same environment */
  deployedAt: number[]
}

/** How much the speed of each route went up and down in the days before the deploy, while the same versions ran */
async function swingsOf(
  { query }: ClickHouse,
  { projectId, deploy: { environment }, window, deployedAt }: Comparing,
  routes: string[],
): Promise<Map<string, number>> {
  const startedAt = 'toUnixTimestamp64Milli(start_time)'
  const moments = [window.deployedAt, ...deployedAt].map(Number).join(', ')
  const slices = await query
    .table('requests')
    .where('project_id', 'eq', projectId)
    .where('start_time', 'gte', instant(window.deployedAt - HABITS_MS))
    .where('start_time', 'lt', instant(window.deployedAt))
    .where('environment', 'eq', environment)
    .where('is_root', 'eq', true)
    .where(longList('route_id', 'in', routes))
    .where((is) => is.raw(SUCCEEDED))
    .select([
      'route_id',
      rawAs<number, 'deploys'>(`arrayCount(moment -> moment <= ${startedAt}, [${moments}])`, 'deploys'),
      rawAs<number, 'slice'>(`intDiv(${startedAt}, ${SWING_SLICE_MS})`, 'slice'),
      epochMs('min(start_time)', 'at'),
      count('count'),
      rawAs<number, 'sum'>(`sum(${LOG_DURATION})`, 'sum'),
      rawAs<number, 'squares'>(`sum(pow(${LOG_DURATION}, 2))`, 'squares'),
    ])
    .groupBy(['route_id', 'deploys', 'slice'])
    .execute()
  const byRoute = Map.groupBy(slices, ({ route_id }) => route_id)
  return new Map(
    Array.from(byRoute, ([routeId, own]) => [
      routeId,
      speedSwings([...Map.groupBy(own, ({ deploys }) => deploys).values()]),
    ]),
  )
}

const isSlower = ({ latency }: RouteImpact) => latency === 'slower'
const hasNewSpeed = (impact: RouteImpact): boolean =>
  isSlower(impact) || impact.latency === 'faster' || (impact.later !== undefined && isSlower(impact.later))

const withHabits = (impact: RouteImpact, habits: Habits): RouteImpact => ({
  ...impact,
  ...compareSamples(impact.samples.before, impact.samples.after, habits),
  swings: habits.swings,
})

/**
 * Takes back that a route got faster or slower when that is no more than what its speed does by itself,
 * or only the new process that still has to warm up.
 */
export async function judgeByHabits(
  clickhouse: ClickHouse,
  comparing: Comparing,
  impacts: RouteImpact[],
): Promise<RouteImpact[]> {
  const changed = impacts.filter(hasNewSpeed)
  if (changed.length === 0) return impacts
  const { projectId, deploy, window } = comparing
  const sinceDeploy = { ...sidesOf(deploy, window).after, from: window.deployedAt }
  const [swings, slices] = await Promise.all([
    swingsOf(
      clickhouse,
      comparing,
      changed.map(({ routeId }) => routeId),
    ),
    slicesOf(
      clickhouse,
      projectId,
      deploy,
      sinceDeploy,
      changed.filter(isSlower).map(({ routeId }) => routeId),
    ),
  ])
  return impacts.map((impact) => {
    if (!changed.includes(impact)) return impact
    const { routeId, sides, later } = impact
    const own = swings.get(routeId) ?? 0
    const speeds = speedsIn(slices.get(routeId) ?? []).filter(({ at }) => at < sides.after.to)
    return {
      ...withHabits(impact, { swings: own, settled: lowestSettledSpeed(speeds) }),
      // By then the process had been running for a while
      later: later && withHabits(later, { swings: own, settled: null }),
    }
  })
}
