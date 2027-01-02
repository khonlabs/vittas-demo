import {
  type ClickHouse,
  compareDeploy,
  type CountedProject,
  healthCheckIdsOf,
  type RouteImpact,
} from '@vittas/clickhouse'
import type { ComparedDeploys, Deploy, DeployDetail, RouteCompare, ScopeQuery } from '@vittas/contracts'
import { COMPARE_MS, HABITS_MS, type Window } from '@vittas/core'
import { type Database, listDeployments } from '@vittas/postgres'
import { lastDayOf } from './occurrences'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const DAYS = 7
/** Each deploy is compared again from telemetry, so the number is limited. */
const COMPARED = 20
/** Enough for people to find one of the latest, and for most teams to find all of them. */
const LISTED = 100
/** An app that names a route for each address has thousands, and nobody reads that many. */
const MAX_ROUTES = 100

const VERDICTS: RouteCompare['verdict'][] = ['errors', 'slower', 'faster', 'same', 'unsure']

/** What a deploy made worse comes first, and then the busiest routes */
const byEffect = (a: RouteCompare, b: RouteCompare) =>
  VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict) || b.after.count - a.after.count

type Stores = { clickhouse: ClickHouse; postgres: Database }

/** Leave out what it is not about */
type Selection = Omit<ScopeQuery, 'range'>

const toFilter = ({ environment, service }: Selection) => ({
  environment,
  services: service ? [service] : undefined,
})

export const listDeploys = (postgres: Database, projectId: string, selection: Selection) =>
  listDeployments(postgres, projectId, { ...toFilter(selection), limit: LISTED })

/** The deploys to mark on a chart of this period, oldest first. */
export async function deploysDuring(
  postgres: Database,
  projectId: string,
  { from, to }: Window,
  selection: Selection,
) {
  const deploys = await listDeployments(postgres, projectId, { ...toFilter(selection), from, to })
  return deploys.toReversed()
}

export const toRouteCompare = (impact: RouteImpact): RouteCompare => {
  const { routeId, method, path, before, after, verdict, topLayer, topLayerDelta } = impact
  return { routeId, method, path, before, after, verdict, topLayer, topLayerDelta }
}

/** What each deploy did to every route through its service. Computed live, with the same logic the worker uses to raise issues. */
export async function compareDeploys(
  { clickhouse, postgres }: Stores,
  project: CountedProject,
  deploys: Deploy[],
): Promise<RouteImpact[][]> {
  if (deploys.length === 0) return []
  const times = deploys.map(({ ts }) => ts)
  const [first, last] = [Math.min(...times), Math.max(...times)]
  const [nearby, healthChecks] = await Promise.all([
    listDeployments(postgres, project.id, { from: first - HABITS_MS, to: last + DAY }),
    healthCheckIdsOf(clickhouse, project, first),
  ])
  const options = { deploys: nearby, healthChecks, now: Date.now() }
  return Promise.all(deploys.map((deploy) => compareDeploy(clickhouse, project.id, deploy, options)))
}

/** Errors that started or came back after each deploy, with how often they happen now */
async function newErrorsAfter(stores: Stores, projectId: string, deployIds: string[]) {
  const issues = await stores.postgres.query.issue.findMany({
    columns: { id: true, suspectDeploymentId: true, evidence: true },
    where: { projectId, kind: 'error', suspectDeploymentId: { in: deployIds } },
    orderBy: { firstSeenAt: 'asc' },
  })
  const lastDay = await lastDayOf(
    stores,
    projectId,
    issues.map(({ id }) => id),
  )
  const byDeploy = Map.groupBy(issues, (issue) => issue.suspectDeploymentId)
  return (deployId: string): DeployDetail['newErrors'] =>
    (byDeploy.get(deployId) ?? []).flatMap(({ id, evidence }) =>
      evidence
        .filter((item) => item.type === 'exception')
        .map(({ fingerprint, exceptionType, message }) => ({
          fingerprint,
          type: exceptionType,
          message,
          count: lastDay.get(id)?.count ?? 0,
        })),
    )
}

async function detailsOf(
  stores: Stores,
  project: CountedProject,
  deploys: Deploy[],
): Promise<DeployDetail[]> {
  const [newErrorsOf, impacts] = await Promise.all([
    newErrorsAfter(
      stores,
      project.id,
      deploys.map(({ id }) => id),
    ),
    compareDeploys(stores, project, deploys),
  ])
  return deploys.map((deploy, index) => ({
    deploy,
    windowMinutes: COMPARE_MS / MINUTE,
    afterMinutes: Math.min(COMPARE_MS, Date.now() - deploy.ts) / MINUTE,
    routes: impacts[index]!.map(toRouteCompare).toSorted(byEffect).slice(0, MAX_ROUTES),
    hidden: Math.max(0, impacts[index]!.length - MAX_ROUTES),
    newErrors: newErrorsOf(deploy.id),
  }))
}

/** The latest deploys of this week with what each one changed */
export async function comparedDeploysOf(
  stores: Stores,
  project: CountedProject,
  selection: Selection,
): Promise<ComparedDeploys> {
  const deploys = await listDeployments(stores.postgres, project.id, {
    ...toFilter(selection),
    from: Date.now() - DAYS * DAY,
  })
  return {
    total: deploys.length,
    days: DAYS,
    deploys: await detailsOf(stores, project, deploys.slice(0, COMPARED)),
  }
}

export async function deployDetailOf(stores: Stores, project: CountedProject, id: string) {
  const deploys = await listDeployments(stores.postgres, project.id, { ids: [id] })
  const [detail] = await detailsOf(stores, project, deploys)
  return detail ?? null
}
