import {
  type ClickHouse,
  count,
  type CountedProject,
  type DeployTarget,
  entriesThrough,
  instant,
  rawAs,
  type RouteImpact,
  type Side,
  SUCCEEDED,
} from '@vittas/clickhouse'
import { REPEATED_QUERY_MIN, type StackFrame } from '@vittas/contracts'
import { framesInApp } from '@vittas/core'
import { type Database, fingerprintsOfIssues } from '@vittas/postgres'

/** Enough to see which step changed without reading every span of a busy route */
const TRACES = 100
const CAUSES = 3

/** The same query with different values is one step, and user values are not kept in the evidence */
export const STATEMENT = "normalizeQuery(attributes['db.query.text'])"

type Subject = {
  postgres: Database
  clickhouse: ClickHouse
  project: CountedProject
  deploy: DeployTarget
  impact: RouteImpact
}

/** One step in one trace, summed over every time it was called */
type Step = {
  trace_id: string
  service: string
  layer: string
  step: string
  is_query: number
  times: number
  self_ms: number
  span_id: string
  longest_ms: number
}

/**
 * A stream goes on for as long as someone reads it, which would outweigh every step that its answer waited for.
 * The start of a request is rounded down to a millisecond, so the last step before the answer seems to end a little after it.
 */
const AWAITED =
  'isNull(traces.answered) OR toUnixTimestamp64Milli(spans.start_time) + spans.duration_ms <= traces.answered + 1'

async function stepsOf({ clickhouse, project, deploy, impact }: Subject, side: Side) {
  const selectTraces = () =>
    entriesThrough(clickhouse, project.id, deploy, side)
      .where('route_id', 'eq', impact.routeId)
      .where('sampled', 'eq', true)
      .where((is) => is.raw(SUCCEEDED))
      .select([
        'trace_id',
        // When the answer of a stream began
        rawAs<number | null, 'answered'>(
          'if(isNull(stream_ms), NULL, toUnixTimestamp64Milli(start_time) + duration_ms)',
          'answered',
        ),
      ])
      .orderBy('start_time', 'DESC')
      .limit(TRACES)
  const traces = await selectTraces().execute()
  const ids = traces.map((trace) => trace.trace_id)
  const steps: Step[] = await clickhouse.query
    .table('spans')
    .withCTE('traces', selectTraces())
    .innerJoin('traces', 'trace_id', 'traces.trace_id')
    .where((is) => is.raw(AWAITED))
    .select([
      'trace_id',
      'service',
      'layer',
      rawAs<number, 'is_query'>("attributes['db.query.text'] != ''", 'is_query'),
      rawAs<string, 'step'>(`if(is_query, ${STATEMENT}, name)`, 'step'),
      count('times'),
      rawAs<number, 'self_ms'>('sum(spans.self_ms)', 'self_ms'),
      rawAs<string, 'span_id'>('argMax(spans.span_id, spans.duration_ms)', 'span_id'),
      rawAs<number, 'longest_ms'>('max(spans.duration_ms)', 'longest_ms'),
    ])
    .where('project_id', 'eq', project.id)
    .where('trace_id', 'in', ids)
    .groupBy(['trace_id', 'service', 'layer', 'is_query', 'step'])
    .execute()
  return { steps, traces: ids.length }
}

const keyOf = ({ service, layer, step }: Step) => [service, layer, step].join('\n')

/** The step whose time grew the most after the deploy, with a trace that shows it clearly */
export async function slowerStep(subject: Subject) {
  const { sides } = subject.impact
  const [before, after] = await Promise.all([stepsOf(subject, sides.before), stepsOf(subject, sides.after)])
  // Sampling may keep only slow requests after the deploy. The longest step in them may have always been this long.
  if (before.traces === 0) return null
  const change = new Map<string, number>()
  for (const [{ steps, traces }, sign] of [
    [before, -1],
    [after, 1],
  ] as const)
    for (const step of steps)
      change.set(keyOf(step), (change.get(keyOf(step)) ?? 0) + (sign * step.self_ms) / traces)

  const [top] = [...change].reduce((most, next) => (next[1] > most[1] ? next : most), ['', 0])
  // The example is a typical trace, not the slowest one, which often has other problems mixed in
  const same = after.steps.filter((step) => keyOf(step) === top).sort((a, b) => a.self_ms - b.self_ms)
  const typical = same[Math.floor(same.length / 2)]
  if (!typical) return null
  const { trace_id: traceId, step, times, self_ms, span_id: spanId, longest_ms } = typical
  return typical.is_query && times >= REPEATED_QUERY_MIN
    ? { type: 'repeated_query' as const, traceId, statement: step, count: times, totalMs: self_ms }
    : { type: 'span' as const, traceId, spanId, label: step, durationMs: longest_ms }
}

/** Those of each fingerprint, the most frequent first */
function failuresOf({ clickhouse, project, deploy, impact }: Subject, side: Side) {
  const failed = entriesThrough(clickhouse, project.id, deploy, side)
    .where('route_id', 'eq', impact.routeId)
    .where('failed', 'eq', true)
    .select(['trace_id', 'sampled'])
  return clickhouse.query
    .table('exceptions')
    .withCTE('failures', failed)
    .innerJoin('failures', 'trace_id', 'failures.trace_id')
    .where('project_id', 'eq', project.id)
    .where('time', 'gte', instant(side.from))
    .select([
      'fingerprint',
      'service',
      'type',
      count('total'),
      // A trace that sampling dropped cannot be opened, so prefer one that was kept
      rawAs<[string, string, string, StackFrame[]], 'example'>(
        'argMax((exceptions.trace_id, message, span_name, stack), (sampled, time))',
        'example',
      ),
    ])
    .groupBy(['fingerprint', 'service', 'type'])
    .orderBy('total', 'DESC')
    .execute()
}

type Failures = Awaited<ReturnType<typeof failuresOf>>

/** The same error can have another fingerprint after the deploy, so it is counted by its issue */
const perError = (failures: Failures, errorOf: (fingerprint: string) => string) =>
  [
    ...Map.groupBy(failures, ({ fingerprint, service }) => `${service}\n${errorOf(fingerprint)}`).values(),
  ].map((same) => ({
    ...same[0]!,
    fingerprint: errorOf(same[0]!.fingerprint),
    total: same.reduce((sum, { total }) => sum + total, 0),
  }))

/** Errors that made requests fail more often after the deploy, most frequent first */
export async function newCauses(subject: Subject) {
  const { before, after, sides } = subject.impact
  const [earlier, later] = await Promise.all([
    failuresOf(subject, sides.before),
    failuresOf(subject, sides.after),
  ])
  const errorOf = await fingerprintsOfIssues(
    subject.postgres,
    subject.project.id,
    [...earlier, ...later].map(({ fingerprint }) => fingerprint),
  )
  const usual = new Map(
    perError(earlier, errorOf).map((cause) => [cause.fingerprint, cause.total / before.count]),
  )
  return perError(later, errorOf)
    .filter((cause) => cause.total / after.count > 2 * (usual.get(cause.fingerprint) ?? 0))
    .sort((a, b) => b.total - a.total)
    .slice(0, CAUSES)
    .map(({ fingerprint, service, type, total, example: [traceId, message, thrownIn, stack] }) => ({
      service,
      evidence: {
        type: 'exception' as const,
        traceId,
        fingerprint,
        exceptionType: type,
        message,
        thrownIn,
        count: total,
        stack: framesInApp(stack),
      },
    }))
}
