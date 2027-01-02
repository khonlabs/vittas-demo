import type { Deploy, LayerTimes } from '@vittas/contracts'
import {
  compareSamples,
  type CompareWindow,
  type Comparison,
  EMPTY_SAMPLE,
  PERIOD_MS,
  type Sample,
} from '@vittas/core'
import type { ClickHouse } from './client'
import { count, epochMs, instant, longList, quantile, rawAs, SUCCEEDED } from './expressions'

type RouteSample = Sample & {
  routeId: string
  method: string
  path: string
  /** The part of a typical request that is spent in the deployed service itself, without other services */
  ownMs: number
  firstAt: number
  lastAt: number
}

/** The effect of a deploy on one route */
export type RouteImpact = Comparison & {
  routeId: string
  method: string
  path: string
  /** Extra time of a typical request inside the deployed service. Finds the culprit when several services deploy together. */
  ownDelta: number
  samples: { before: Sample; after: Sample }
  /** How much the route goes up and down by itself. Only looked up when it got faster or slower, and 0 for the others. */
  swings: number
  /** First and last request on the new version in the compared period */
  firstAt: number
  lastAt: number
  sides: Sides
  /** The route was fine at first and got worse later, while the same version kept running. Both sides are after the deploy. */
  later?: RouteImpact
}

/** The deployed service, used to pick traces that pass through it */
export type DeployTarget = Pick<Deploy, 'service' | 'environment' | 'version'>

export type Filter = { is: 'in' | 'notIn'; values: string[] }

/** Traces before or after the deploy */
export type Side = {
  from: number
  to: number
  /** The version of the deployed service that the trace really passed through. Leave out for every version. */
  version?: Filter
}

export type Sides = { before: Side; after: Side }

export const sidesOf = (
  { version }: DeployTarget,
  { from, deployedAt, start, to }: CompareWindow,
): Sides => ({
  before: { from, to: deployedAt, version: { is: 'notIn', values: [version] } },
  // A service that sends no service.version can only be split by time
  after: { from: start, to, version: { is: 'in', values: [version, ''] } },
})

export const LOG_DURATION = 'log(greatest(duration_ms, 0.001))'

/**
 * Entry points of traces that pass through a service in a period.
 * Users feel the whole request, so it is measured at the entry point, but traces are picked by the version of the deployed service.
 */
export function entriesThrough(
  { query }: ClickHouse,
  projectId: string,
  { service, environment }: DeployTarget,
  { from, to, version }: Side,
) {
  let deployed = query
    .table('requests')
    .select(['trace_id', rawAs<number, 'own_ms'>('sum(arraySum(mapValues(service_layers)))', 'own_ms')])
    .where('project_id', 'eq', projectId)
    .where('start_time', 'gte', instant(from))
    .where('start_time', 'lt', instant(to))
    .where('service', 'eq', service)
    .where('environment', 'eq', environment)
    .groupBy('trace_id')
  if (version) deployed = deployed.where('service_version', version.is, version.values)
  return query
    .table('requests')
    .withCTE('deployed', deployed)
    .innerJoin('deployed', 'trace_id', 'deployed.trace_id')
    .where('project_id', 'eq', projectId)
    .where('start_time', 'gte', instant(from))
    .where('start_time', 'lt', instant(to))
    .where('is_root', 'eq', true)
}

async function samplesOf(
  clickhouse: ClickHouse,
  projectId: string,
  deploy: DeployTarget,
  side: Side,
  routes?: Filter,
): Promise<Map<string, RouteSample>> {
  let entries = entriesThrough(clickhouse, projectId, deploy, side)
  if (routes) entries = entries.where(longList('route_id', routes.is, routes.values))
  const rows = await entries
    .select([
      'route_id',
      'method',
      'route',
      count('total'),
      count('failures', 'failed'),
      count('successes', SUCCEEDED),
      quantile(0.95, 'duration_ms', 'p95', SUCCEEDED),
      rawAs<number, 'log_mean'>(`avgIf(${LOG_DURATION}, ${SUCCEEDED})`, 'log_mean'),
      rawAs<number, 'log_variance'>(`varSampIf(${LOG_DURATION}, ${SUCCEEDED})`, 'log_variance'),
      rawAs<Record<string, number>, 'layer_shares'>(
        `sumMapIf(mapApply((layer, ms) -> (layer, ms / greatest(duration_ms, 0.001)), layers), ${SUCCEEDED})`,
        'layer_shares',
      ),
      rawAs<number, 'own_share'>(`avgIf(own_ms / greatest(duration_ms, 0.001), ${SUCCEEDED})`, 'own_share'),
      rawAs<number, 'periods'>(
        `uniqExactIf(intDiv(toUnixTimestamp64Milli(start_time), ${PERIOD_MS}), ${SUCCEEDED})`,
        'periods',
      ),
      epochMs('min(start_time)', 'first_ms'),
      epochMs('max(start_time)', 'last_ms'),
    ])
    .groupBy(['route_id', 'method', 'route'])
    .execute()
  return new Map(
    rows.map((row) => {
      // A few very slow requests move an average by seconds, and then it says nothing about the others
      const typicalMs = Math.exp(row.log_mean)
      const sample = {
        routeId: row.route_id,
        method: row.method,
        path: row.route,
        count: row.total,
        failures: row.failures,
        successes: row.successes,
        p95: row.p95 || 0,
        logMean: row.log_mean || 0,
        logVariance: row.log_variance || 0,
        // A few minutes can be in two periods of the clock
        periods: Math.max(1, Math.min(row.periods, (row.last_ms - row.first_ms) / PERIOD_MS)),
        layers: Object.fromEntries(
          Object.entries(row.layer_shares).map(([layer, sum]) => [layer, (sum / row.successes) * typicalMs]),
        ) as LayerTimes,
        ownMs: row.own_share * typicalMs || 0,
        firstAt: row.first_ms,
        lastAt: row.last_ms,
      }
      return [row.route_id, sample]
    }),
  )
}

/** Compares every route through the deployed service on two sides */
export async function compareSides(
  clickhouse: ClickHouse,
  projectId: string,
  deploy: DeployTarget,
  sides: Sides,
  routes?: Filter,
): Promise<RouteImpact[]> {
  const [before, after] = await Promise.all([
    samplesOf(clickhouse, projectId, deploy, sides.before, routes),
    samplesOf(clickhouse, projectId, deploy, sides.after, routes),
  ])
  return [...after.values()].map((sample) => {
    const baseline = before.get(sample.routeId)
    const samples = { before: baseline ?? EMPTY_SAMPLE, after: sample }
    return {
      ...compareSamples(samples.before, samples.after),
      routeId: sample.routeId,
      method: sample.method,
      path: sample.path,
      ownDelta: sample.ownMs - (baseline?.ownMs ?? 0),
      samples,
      swings: 0,
      firstAt: sample.firstAt,
      lastAt: sample.lastAt,
      sides,
    }
  })
}

/** Requests of some routes through a service in a period */
export async function sampleRoutes(
  clickhouse: ClickHouse,
  projectId: string,
  deploy: DeployTarget,
  routes: string[],
  side: Side,
): Promise<Map<string, Sample & { lastAt: number }>> {
  return samplesOf(clickhouse, projectId, deploy, side, { is: 'in', values: routes })
}
