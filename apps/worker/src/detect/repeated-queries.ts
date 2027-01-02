import { count, epochMs, instant, isCounted, rawAs, SUCCEEDED } from '@vittas/clickhouse'
import { type Deploy, REPEATED_QUERY_MIN } from '@vittas/contracts'
import { isAt, MIN_SAMPLES, routeLabel, shortHash } from '@vittas/core'
import { requestsOn, type Shares, suspectDeployOf } from '../suspect-deploy'
import { STATEMENT } from './culprit'
import { type DetectContext, type Detected, detected, type Finding, numbered, type Window } from './finding'

/** Nobody notices a very fast query, however often it repeats */
const MEANINGFUL_MS = 20
/** Once or twice may be unusual data of a single user */
const MIN_TRACES = 3
/** Resolving an issue too early does little harm, because it opens again by itself */
const MAX_LUCK = 0.01

const REPEATED = `count() >= ${REPEATED_QUERY_MIN} AND sum(duration_ms) >= ${MEANINGFUL_MS}`

function selectRepeats({ clickhouse: { query }, project }: DetectContext, { from, to }: Window) {
  const queries = () =>
    query
      .table('spans')
      .where('project_id', 'eq', project.id)
      .where('start_time', 'gte', instant(from))
      .where('start_time', 'lt', instant(to))
      .where('layer', 'eq', 'db')
  // The query text is in the attributes, which are slow to read. Count first, then read only steps called many times.
  const busy = queries()
    .select(['trace_id', 'parent_span_id'])
    .groupBy(['trace_id', 'parent_span_id'])
    .havingRaw(REPEATED)
  const repeats = queries()
    .withCTE('busy', busy)
    .innerJoin('busy', [
      ['trace_id', 'busy.trace_id'],
      ['parent_span_id', 'busy.parent_span_id'],
    ])
    .select([
      'trace_id',
      'parent_span_id',
      'service',
      rawAs<string, 'statement'>(STATEMENT, 'statement'),
      count('times'),
      rawAs<number, 'total_ms'>('sum(duration_ms)', 'total_ms'),
      epochMs('toDateTime64(min(start_time), 3)', 'started_ms'),
    ])
    .groupBy(['trace_id', 'parent_span_id', 'service', 'statement'])
    .havingRaw(`statement != '' AND ${REPEATED}`)

  return (
    query
      .table('requests')
      .withCTE('repeats', repeats)
      .innerJoin('repeats', [
        ['trace_id', 'repeats.trace_id'],
        ['service', 'repeats.service'],
      ])
      .where('project_id', 'eq', project.id)
      .where('start_time', 'gte', instant(from))
      .where('start_time', 'lt', instant(to))
      .where(isCounted(project.healthCheckPaths))
      // One service can be called several times in a trace. A query belongs to the request running at that moment.
      // A stream that asks again and again while it is open does so on purpose, and its duration is only until it was answered.
      .where((e) => e.raw('started_ms - toUnixTimestamp64Milli(start_time) BETWEEN 0 AND duration_ms'))
      .select([
        'service',
        'environment',
        'route_id',
        'method',
        'route',
        rawAs<string, 'statement'>('repeats.statement', 'statement'),
        count('traces'),
        rawAs<number, 'typical'>('quantileExact(0.5)(times)', 'typical'),
        epochMs('min(start_time)', 'first_ms'),
        epochMs('max(start_time)', 'last_ms'),
        rawAs<string, 'first_version'>('argMin(service_version, start_time)', 'first_version'),
        rawAs<[string, string, number, number], 'latest'>(
          'argMax((requests.trace_id, repeats.parent_span_id, times, total_ms), start_time)',
          'latest',
        ),
      ])
      .groupBy(['service', 'environment', 'route_id', 'method', 'route', 'statement'])
      .havingRaw(`traces >= ${MIN_TRACES}`)
  )
}

type Repeats = Awaited<ReturnType<ReturnType<typeof selectRepeats>['execute']>>[number]

/** The step that repeats the query, and the requests of the route that we have details for */
async function contextOf(
  { clickhouse: { query }, project }: DetectContext,
  { from, to }: Window,
  { environment, route_id, first_ms, last_ms, latest: [traceId, spanId] }: Repeats,
) {
  const startedAt = 'toUnixTimestamp64Milli(start_time)'
  const [[caller], [kept]] = await Promise.all([
    query
      .table('spans')
      .select(['name', 'duration_ms'])
      .where('project_id', 'eq', project.id)
      .where('trace_id', 'eq', traceId)
      .where('span_id', 'eq', spanId)
      .limit(1)
      .execute(),
    query
      .table('requests')
      .select([
        epochMs('min(start_time)', 'since'),
        count('meanwhile', `${startedAt} BETWEEN ${first_ms} AND ${last_ms}`),
        count('afterwards', `${startedAt} > ${last_ms} AND ${SUCCEEDED}`),
      ])
      .where('project_id', 'eq', project.id)
      .where('start_time', 'gte', instant(from))
      .where('start_time', 'lt', instant(to))
      .where('environment', 'eq', environment)
      .where('route_id', 'eq', route_id)
      .where('sampled', 'eq', true)
      .execute(),
  ])
  return {
    caller,
    observedSince: kept?.since ?? to,
    meanwhile: kept!.meanwhile,
    afterwards: kept!.afterwards,
  }
}

/** Enough requests came without repeating the query, so it is not just luck that none of them did */
const isOver = ({ traces }: Repeats, { meanwhile, afterwards }: Awaited<ReturnType<typeof contextOf>>) =>
  afterwards >= MIN_SAMPLES && (1 - Math.min(1, traces / meanwhile)) ** afterwards < MAX_LUCK

/** How many kept requests of the route repeated the query on the new version, before it was first seen and from then on */
async function sharesOf(
  { clickhouse, project }: DetectContext,
  { to }: Window,
  { route_id, traces, first_ms }: Repeats,
  deploy: Deploy,
): Promise<Shares> {
  const startedAt = 'toUnixTimestamp64Milli(start_time)'
  const [kept] = await requestsOn(clickhouse, project.id, deploy)
    .where('route_id', 'eq', route_id)
    .where('sampled', 'eq', true)
    .where('start_time', 'lt', instant(to))
    .select([count('at_first', `${startedAt} < ${first_ms}`), count('since', `${startedAt} >= ${first_ms}`)])
    .execute()
  const { at_first, since } = kept!
  return {
    atFirst: { count: at_first, failures: 0 },
    // Another version may run at the same time and repeat the query too
    since: { count: since, failures: Math.min(traces, since) },
  }
}

/** Routes that send the same query many times in one request, which should be a single query */
export async function detectRepeatedQueries(context: DetectContext, window: Window): Promise<Detected> {
  const rows = await selectRepeats(context, window).execute()
  const repeated = await Promise.all(
    rows.map(async (row) => {
      const [traceId, spanId, times, totalMs] = row.latest
      const requests = await contextOf(context, window, row)
      const { caller, observedSince } = requests
      const suspect = await suspectDeployOf(
        { at: row.first_ms, version: row.first_version, absentSince: observedSince },
        context.deploys.filter(isAt(row)),
        (deploy) => sharesOf(context, window, row, deploy),
      )
      const finding: Finding = {
        kind: 'repeated_query',
        fingerprint: shortHash(['repeated_query', row.environment, row.route_id, row.statement]),
        title: `${routeLabel({ method: row.method, path: row.route })} runs the same query about ${row.typical} times per request`,
        service: row.service,
        environment: row.environment,
        routeId: row.route_id,
        evidence: numbered([
          { type: 'repeated_query', traceId, statement: row.statement, count: times, totalMs },
          ...(caller
            ? [{ type: 'span' as const, traceId, spanId, label: caller.name, durationMs: caller.duration_ms }]
            : []),
          ...(suspect ? [{ type: 'deployment' as const, deploy: suspect }] : []),
        ]),
        suspect,
        firstSeen: row.first_ms,
        lastSeen: row.last_ms,
      }
      return { finding, isOver: isOver(row, requests) }
    }),
  )
  return detected(repeated)
}
