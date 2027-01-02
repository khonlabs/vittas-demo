import {
  type ClickHouse,
  count,
  epochMs,
  instant,
  isOneOf,
  longList,
  type Predicates,
  rawAs,
} from '@vittas/clickhouse'
import type { Deploy, ErrorImpact, StackFrame } from '@vittas/contracts'
import { changedCodeOf, isAt, isLikelyCause, type Quiet } from '@vittas/core'
import { listDeployments, schema } from '@vittas/postgres'
import { eq, min } from 'drizzle-orm'
import type { JobContext } from '../job'
import { type Appearance, cameLater, candidateOf, type Shares } from '../suspect-deploy'
import { beginsToHarm, type FoundError, resolvedBefore } from './found-errors'

const { deployment } = schema

const MINUTE = 60_000

/** Where an error happens, and the deploy that it may come from */
type Place = {
  projectId: string
  fingerprints: string[]
  deploy: Deploy
  /** What the app says, which is empty for one that sends no version */
  version: string
  /** Those that the error happened on. Empty stands for every route of the service, for an error outside of a request. */
  routes: string[]
}

const onRoutes = (routes: string[]) => (is: Predicates) =>
  routes.length > 0 ? longList('route_id', 'in', routes)(is) : is.raw('true')

const occurrencesOf = ({ query }: ClickHouse, projectId: string, fingerprints: string[], since: number) =>
  query
    .table('exceptions')
    .where('project_id', 'eq', projectId)
    .where(isOneOf(fingerprints))
    .where('time', 'gte', instant(since))

/** Other routes never get this far in the code, so they don't show that it was fine */
async function routesOf(clickhouse: ClickHouse, projectId: string, fingerprints: string[], since: number) {
  const [row] = await occurrencesOf(clickhouse, projectId, fingerprints, since)
    .select([rawAs<string[], 'routes'>("groupUniqArrayIf(route_id, route_id != '')", 'routes')])
    .execute()
  return row!.routes
}

/** How many requests came since the deploy before this one, and whether there were any before that. Minutes are kept for longer than requests. */
async function requestsBefore(
  { query }: ClickHouse,
  { projectId, deploy: { service, environment, ts }, version, routes }: Place,
  quietSince: number,
) {
  const at = 'toUnixTimestamp(minute) * 1000'
  const [row] = await query
    .table('request_stats_1m')
    .select([
      rawAs<number, 'lately'>(`sumIf(requests, ${at} > ${quietSince - MINUTE})`, 'lately'),
      rawAs<number, 'ever'>('sum(requests)', 'ever'),
    ])
    .where('project_id', 'eq', projectId)
    .where('service', 'eq', service)
    .where('environment', 'eq', environment)
    .where(onRoutes(routes))
    .where('minute', 'lte', instant(ts))
    // The new version can have started before CI reported it
    .where((is) =>
      is.or([
        is.raw(`${at} <= ${quietSince - MINUTE}`),
        version
          ? is.fn('notEquals', is.raw('service_version'), is.value(version))
          : is.raw(`${at} <= ${ts - MINUTE}`),
      ]),
    )
    .execute()
  return row!
}

/** The requests on the new version until the error was first seen and from then on, and when the first of them came */
async function requestsAfter(
  clickhouse: ClickHouse,
  { projectId, fingerprints, deploy: { service, environment, ts }, version, routes }: Place,
  at: number,
): Promise<Shares & { first: number }> {
  const hasError = 'trace_id IN (SELECT trace_id FROM failed)'
  // An error is recorded when its request ends, which can be long after the request started
  const isSince = `(${hasError} OR toUnixTimestamp64Milli(start_time) >= ${at})`
  const [requests] = await clickhouse.query
    .table('requests')
    .withCTE('failed', occurrencesOf(clickhouse, projectId, fingerprints, at).select(['trace_id']))
    .where('project_id', 'eq', projectId)
    .where('start_time', 'gte', instant(ts))
    .where('service', 'eq', service)
    .where('environment', 'eq', environment)
    .where('service_version', 'eq', version)
    .where(onRoutes(routes))
    .select([
      epochMs('min(start_time)', 'first'),
      count('at_first', `NOT ${isSince}`),
      count('since', isSince),
      count('failures', hasError),
    ])
    .execute()
  const { first, at_first, since, failures } = requests!
  return { first, atFirst: { count: at_first, failures: 0 }, since: { count: since, failures } }
}

/**
 * How many requests went well on the version before the deploy, and how many on the new one up to the error. On a route
 * that is new with the deploy none could fail before. What has to come soon after the deploy is then the route itself.
 */
async function quietOf(
  clickhouse: ClickHouse,
  place: Place,
  quietSince: number,
  { first, atFirst }: Shares & { first: number },
): Promise<Quiet> {
  const before = await requestsBefore(clickhouse, place, quietSince)
  if (place.routes.length === 0 || before.ever > 0) return { before: before.lately, after: atFirst.count + 1 }
  const service = { ...place, routes: [] }
  const [{ lately }, { atFirst: untilRoute }] = await Promise.all([
    requestsBefore(clickhouse, service, quietSince),
    requestsAfter(clickhouse, service, first),
  ])
  return { before: lately, after: untilRoute.count + 1 }
}

/** Since when the system has been watching each service in each environment */
async function watchedSince({ postgres }: Pick<JobContext, 'postgres'>, projectId: string) {
  const rows = await postgres
    .select({
      service: deployment.service,
      environment: deployment.environment,
      since: min(deployment.deployedAt),
    })
    .from(deployment)
    .where(eq(deployment.projectId, projectId))
    .groupBy(deployment.service, deployment.environment)
  return (place: Pick<Deploy, 'service' | 'environment'>) => rows.find(isAt(place))?.since?.getTime()
}

/** What has to be known about an error to find the deploy that it may come from */
type Known = { error: FoundError; impact: ErrorImpact; stack: StackFrame[] }

/** Finds the likely cause of each error in a project, reading its deploy history once */
export async function suspectFinder(context: JobContext, projectId: string) {
  const { postgres, clickhouse } = context
  const [since, deploys] = await Promise.all([
    watchedSince(context, projectId),
    listDeployments(postgres, projectId, {}),
  ])

  /** When this error started, came back or began to do harm, and on which version */
  function appearanceOf({ error, impact }: Known): Appearance {
    const { first, latest } = error
    const resolvedAt = resolvedBefore(error)
    const isNew = resolvedAt === null && !beginsToHarm(error, impact)
    const at = isNew ? first.first_seen : latest.last_seen
    const { service_version: version } = isNew ? first.first_occurrence : latest.latest_occurrence
    return { at, version, absentSince: resolvedAt ?? since(latest.latest_occurrence) ?? at }
  }

  /** The deploy that was named when the error came back or began to do harm. Later requests can only show that it was fine at first. */
  async function stillNamed({ error, impact }: Known, at: number) {
    const { issue, latest } = error
    const named = deploys.find(({ id }) => id === issue?.suspectDeploymentId)
    if (!named || impact === 'handled') return named ?? null
    const place = await placeOf(error, named, latest.latest_occurrence.service_version, at)
    return cameLater(await requestsAfter(clickhouse, place, at)) ? null : named
  }

  async function placeOf(error: FoundError, deploy: Deploy, version: string, at: number): Promise<Place> {
    const fingerprints = error.groups.map(({ fingerprint }) => fingerprint)
    const routes = await routesOf(clickhouse, projectId, fingerprints, at)
    return { projectId, fingerprints, deploy, version, routes }
  }

  return async (known: Known): Promise<Deploy | null> => {
    const { error, impact, stack } = known
    // Nothing came of it, so nobody has to know why it happened
    if (impact === 'background') return null
    const turnedAt = error.issue?.worsenedAt ?? error.issue?.reopenedAt
    if (turnedAt && resolvedBefore(error) === null && !beginsToHarm(error, impact))
      return stillNamed(known, turnedAt.getTime())

    const appearance = appearanceOf(known)
    const { at, version } = appearance
    const ofService = deploys.filter(isAt(error.latest.latest_occurrence))
    const candidate = candidateOf(appearance, ofService)
    if (!candidate) return null
    const { deploy, quietSince } = candidate
    // The app was made to get along with it, so that it happened says little
    if (impact === 'handled' && !changedCodeOf(stack, deploy)) return null
    const place = await placeOf(error, deploy, version, at)
    const requests = await requestsAfter(clickhouse, place, at)
    if (cameLater(requests)) return null
    const quiet = await quietOf(clickhouse, place, quietSince, requests)
    const earlier = ofService.filter(({ ts }) => ts < deploy.ts)
    return isLikelyCause(deploy, { quiet, stack, earlier }) ? deploy : null
  }
}
