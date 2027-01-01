import { count, epochMs, instant, isCounted, rawAs } from '@vittas/clickhouse'
import { isAt, MIN_SAMPLES, ms, routeLabel, shortHash, type SlowStretch, slowStretches } from '@vittas/core'
import { requestsOn, suspectDeployOf } from '../suspect-deploy'
import { type DetectContext, type Detected, detected, type Finding, numbered, type Window } from './finding'

const HOUR = 60 * 60_000

/** More than half of the request is spent waiting, so the slowness comes from the dependency */
const MIN_SHARE = 0.5
/** An outage often comes back after a few good minutes, and is still the same one */
const CALM_MS = HOUR / 2
const EXAMPLES = 20
const LISTED_ROUTES = 10
const UNKNOWN_TARGET = 'an external service'

/** Time spent waiting for external services, without the time used by services that also send traces */
const WAIT = "service_layers['external']"
const waitedAtLeast = (ms: number) => `${WAIT} >= ${Number(ms)}`

/** A route in one environment. The services that another one waits for are not the same. */
type Route = { service: string; environment: string; route_id: string; method: string; route: string }

const requestsIn = ({ clickhouse: { query }, project }: DetectContext, { from, to }: Window) =>
  query
    .table('requests')
    .where('project_id', 'eq', project.id)
    .where('start_time', 'gte', instant(from))
    .where('start_time', 'lt', instant(to))
    .where(isCounted(project.healthCheckPaths))

/** Requests per minute of every route that had a slow one */
function minutesOf(context: DetectContext, window: Window) {
  const slow = waitedAtLeast(context.slowMs)
  const slowRoutes = requestsIn(context, window)
    .where((is) => is.raw(slow))
    .select(['service', 'environment', 'route_id'])
    .groupBy(['service', 'environment', 'route_id'])
  return requestsIn(context, window)
    .withCTE('slow_routes', slowRoutes)
    .where((is) =>
      is.raw('(service, environment, route_id) IN (SELECT service, environment, route_id FROM slow_routes)'),
    )
    .select([
      'service',
      'environment',
      'route_id',
      'method',
      'route',
      epochMs('toDateTime64(toStartOfMinute(start_time), 3)', 'minute'),
      count('total'),
      count('slow', slow),
      epochMs(`minIf(start_time, ${slow})`, 'firstSlow'),
      epochMs(`maxIf(start_time, ${slow})`, 'lastSlow'),
    ])
    .groupBy(['service', 'environment', 'route_id', 'method', 'route', 'minute'])
    .orderBy('minute')
    .execute()
}
type Minute = Awaited<ReturnType<typeof minutesOf>>[number]

/** How long the route waits in its slow stretches and at other times */
async function waitsOf(context: DetectContext, window: Window, route: Route, stretches: SlowStretch[]) {
  const within = stretches
    .map(({ from, to }) => `toUnixTimestamp64Milli(start_time) BETWEEN ${from} AND ${to}`)
    .join(' OR ')
  const slow = waitedAtLeast(context.slowMs)
  const [waits] = await requestsIn(context, window)
    .where('service', 'eq', route.service)
    .where('environment', 'eq', route.environment)
    .where('route_id', 'eq', route.route_id)
    .select([
      rawAs<number, 'typical'>(`quantileTDigestIf(0.5)(${WAIT}, ${within})`, 'typical'),
      rawAs<number, 'share'>(
        `sumIf(${WAIT}, ${within}) / sumIf(arraySum(mapValues(service_layers)), ${within})`,
        'share',
      ),
      count('total', within),
      count('others', `NOT (${within})`),
      rawAs<number, 'usual'>(`quantileTDigestIf(0.5)(${WAIT}, NOT (${within}))`, 'usual'),
      epochMs('min(start_time)', 'observed_ms'),
      rawAs<string, 'first_version'>(
        `argMinIf(service_version, start_time, ${slow} AND (${within}))`,
        'first_version',
      ),
    ])
    .execute()
  return waits!
}

/** The dependency that the latest slow request waited for the longest. Null when sampling kept none. */
async function targetOf(
  { clickhouse: { query }, project, slowMs }: DetectContext,
  { service, environment, route_id }: Route,
  { to }: SlowStretch,
) {
  const traces = await query
    .table('requests')
    .select(['trace_id'])
    .where('project_id', 'eq', project.id)
    .where('start_time', 'gte', instant(to - HOUR))
    .where('start_time', 'lte', instant(to))
    .where('environment', 'eq', environment)
    .where('route_id', 'eq', route_id)
    .where('sampled', 'eq', true)
    .where((is) => is.raw(waitedAtLeast(slowMs)))
    .orderBy('start_time', 'DESC')
    .limit(EXAMPLES)
    .execute()
  const [target] = await query
    .table('spans')
    .select([
      rawAs<string, 'target'>("coalesce(nullIf(attributes['server.address'], ''), name)", 'target'),
      rawAs<[string, string, number], 'longest'>(
        'argMax((trace_id, span_id, duration_ms), duration_ms)',
        'longest',
      ),
      rawAs<number, 'waited_ms'>('sum(self_ms)', 'waited_ms'),
    ])
    .where('project_id', 'eq', project.id)
    .where(
      'trace_id',
      'in',
      traces.map((trace) => trace.trace_id),
    )
    .where('service', 'eq', service)
    .where('layer', 'eq', 'external')
    .groupBy('target')
    .orderBy('waited_ms', 'DESC')
    .limit(1)
    .execute()
  return target ?? null
}

/** The deploy that made the route wait, if one did */
async function suspectOf(
  { clickhouse, project, deploys, slowMs }: DetectContext,
  route: Route,
  { from, total, slow }: SlowStretch,
  { first_version: version, observed_ms }: Awaited<ReturnType<typeof waitsOf>>,
) {
  const suspect = await suspectDeployOf(
    { at: from, version, absentSince: observed_ms },
    deploys.filter(isAt(route)),
    async (deploy) => {
      const [atFirst] = await requestsOn(clickhouse, project.id, deploy)
        .where('route_id', 'eq', route.route_id)
        .where('start_time', 'lt', instant(from))
        .select([count('total'), count('slow', waitedAtLeast(slowMs))])
        .execute()
      return {
        atFirst: { count: atFirst!.total, failures: atFirst!.slow },
        since: { count: total, failures: slow },
      }
    },
  )
  // Without versions there is no proof that the first requests were fine. A deploy shows its effect within the hour.
  return suspect && from - suspect.ts < HOUR ? suspect : null
}

/** A route that mostly waited for an external service for a while. Null when its own work took longer. */
async function waitingOf(context: DetectContext, window: Window, minutes: Minute[]) {
  const [route, stretches] = [minutes[0]!, slowStretches(minutes)]
  if (stretches.length === 0) return null
  const waits = await waitsOf(context, window, route, stretches)
  if (waits.share < MIN_SHARE) return null
  const [start, end] = [stretches[0]!, stretches.at(-1)!]
  const target = await targetOf(context, route, end)
  return {
    route,
    waits,
    start,
    end,
    slow: stretches.reduce((sum, { slow }) => sum + slow, 0),
    label: target?.target ?? UNKNOWN_TARGET,
    longest: target?.longest,
    requestsSince: (at: number) =>
      minutes.reduce((sum, { minute, total }) => sum + (minute > at ? total : 0), 0),
  }
}
type Waiting = NonNullable<Awaited<ReturnType<typeof waitingOf>>>

const labelOf = ({ route: { method, route } }: Waiting) => routeLabel({ method, path: route })

/** One issue for everything in a service that waits for the same target. When an API is down, that is one problem and not one per route. */
async function findingOf(context: DetectContext, waiting: Waiting[]): Promise<Finding> {
  const routes = waiting.toSorted((a, b) => b.slow - a.slow)
  const [{ route, label, longest, waits }] = routes as [Waiting, ...Waiting[]]
  const first = routes.reduce((earliest, next) => (next.start.from < earliest.start.from ? next : earliest))
  const suspect = await suspectOf(context, first.route, first.start, first.waits)
  return {
    kind: 'slow_dependency',
    fingerprint: shortHash(['slow_dependency', route.environment, route.service, label]),
    title:
      routes.length === 1
        ? `${labelOf(routes[0]!)} waits ${ms(waits.typical)} for ${label}`
        : `${routes.length} routes wait ${ms(waits.typical)} for ${label}`,
    service: route.service,
    environment: route.environment,
    routeId: route.route_id,
    evidence: numbered([
      {
        type: 'dependency',
        target: label,
        routes: routes.slice(0, LISTED_ROUTES).map(labelOf),
        typicalMs: waits.typical,
        share: waits.share,
        usualMs: waits.others > 0 ? waits.usual : null,
        sampleSize: waits.total,
      },
      ...(longest
        ? [
            {
              type: 'span' as const,
              traceId: longest[0],
              spanId: longest[1],
              label,
              durationMs: longest[2],
            },
          ]
        : []),
      ...(suspect ? [{ type: 'deployment' as const, deploy: suspect }] : []),
    ]),
    suspect,
    firstSeen: first.start.from,
    lastSeen: Math.max(...routes.map(({ end }) => end.to)),
  }
}

/** External services that made a service wait for most of its requests, for a few minutes or for the whole period */
export async function detectSlowDependencies(context: DetectContext, window: Window): Promise<Detected> {
  const byRoute = Map.groupBy(await minutesOf(context, window), (minute) =>
    [minute.service, minute.environment, minute.route_id].join('\n'),
  )
  const waiting = await Promise.all(
    Array.from(byRoute.values(), (minutes) => waitingOf(context, window, minutes)),
  )
  const byTarget = Map.groupBy(
    waiting.filter((route) => route !== null),
    ({ route: { service, environment }, label }) => [service, environment, label].join('\n'),
  )
  return detected(
    await Promise.all(
      Array.from(byTarget.values(), async (routes) => {
        const finding = await findingOf(context, routes)
        const { lastSeen } = finding
        const since = routes.reduce((sum, { requestsSince }) => sum + requestsSince(lastSeen), 0)
        return { finding, isOver: window.to - lastSeen >= CALM_MS && since >= MIN_SAMPLES }
      }),
    ),
  )
}
