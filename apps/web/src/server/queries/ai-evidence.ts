import { rawAs, STATEMENT } from '@vittas/clickhouse'
import type { AiEvidence, ChatSubject, ErrorDetail, ErrorGroup, TraceDetail } from '@vittas/contracts'
import { type Beginning, framesInApp, numbered, startedAt, type Unnumbered } from '@vittas/core'
import type { Context } from '../context'
import { NotFoundError } from '../errors'
import { errorDetailOf } from './errors'
import { traceLogsOf } from './logs'
import { type Step, stepsOf } from './outline'
import { traceOf } from './trace'

/* What the AI gets to read about an issue or a request. Nothing else of the telemetry ever leaves the system. */

type Stores = Pick<Context, 'clickhouse' | 'postgres'>
type Measured = Unnumbered<AiEvidence>

/** A request with more steps than this is hard to follow, and what the others did takes little time */
const MAX_STEPS = 40
/** What a request wrote last says the most about how it ended */
const MAX_LINES = 30

export async function issueOf({ postgres }: Stores, projectId: string, id: string) {
  const issue = await postgres.query.issue.findFirst({
    columns: {
      kind: true,
      fingerprint: true,
      evidence: true,
      firstSeenAt: true,
      lastSeenAt: true,
      reopenedAt: true,
      worsenedAt: true,
    },
    where: { projectId, id },
  })
  if (!issue) throw new NotFoundError()
  return issue
}
type SavedIssue = Awaited<ReturnType<typeof issueOf>>

type Happening = Beginning & Pick<ErrorGroup, 'lastSeen'>

/** How often an error happens now. Only counts zero after its telemetry expired. */
const occurrencesOf = ({ lastSeen, ...beginning }: Happening, detail: ErrorDetail | null) => ({
  type: 'occurrences' as const,
  startedAt: startedAt(beginning),
  lastSeen,
  askedAt: Date.now(),
  // `errorDetailOf` counts the last day
  hours: 24,
  count: detail?.occurrences.count ?? 0,
  uncaught: detail?.occurrences.uncaught ?? 0,
  requests: detail?.requests ?? { total: 0, failed: 0 },
})

/** What the detector stored, and for an error how often it happens now and what the app logged before the latest time */
export async function evidenceOfIssue(stores: Stores, projectId: string, issue: SavedIssue) {
  const { kind, fingerprint, evidence, firstSeenAt, lastSeenAt, reopenedAt, worsenedAt } = issue
  if (kind !== 'error') return { evidence: evidence as AiEvidence[], traces: [] }
  const detail = await errorDetailOf(stores, projectId, fingerprint)
  const lastSeen = detail?.group.lastSeen ?? lastSeenAt.getTime()
  const lines = (detail?.logsBefore ?? []).map(({ level, message, ts }) => ({
    level,
    message,
    beforeMs: Math.max(0, lastSeen - ts),
  }))
  const now: Measured[] = [
    occurrencesOf(
      {
        firstSeen: firstSeenAt.getTime(),
        reopenedAt: reopenedAt?.getTime() ?? null,
        worsenedAt: worsenedAt?.getTime() ?? null,
        lastSeen,
      },
      detail,
    ),
    ...(lines.length > 0 ? [{ type: 'logs' as const, lines }] : []),
  ]
  return {
    evidence: [...evidence, ...numbered<AiEvidence>(now, evidence.length)],
    traces: detail?.traces ?? [],
  }
}

/** The queries of a trace without their values, by span. They can have the data of people in them. */
async function statementsOf({ clickhouse }: Stores, projectId: string, traceId: string) {
  const rows = await clickhouse.query
    .table('spans')
    .select(['span_id', rawAs<string, 'statement'>(STATEMENT, 'statement')])
    .where('project_id', 'eq', projectId)
    .where('trace_id', 'eq', traceId)
    .where((is) => is.raw("attributes['db.query.text'] != ''"))
    .execute()
  return new Map(rows.map((row) => [row.span_id, row.statement]))
}

/** What failed, then what took the most time itself */
const byInterest = (a: Step, b: Step) => Number(b.span.failed) - Number(a.span.failed) || b.self - a.self

/** The request, then the steps that it took. Of the attributes that the app sent, only the status of an answer. */
async function requestAndSteps(
  stores: Stores,
  projectId: string,
  { trace, spans, routeP50 }: TraceDetail,
): Promise<Measured[]> {
  const statements = await statementsOf(stores, projectId, trace.id)
  const labelOf = ({ span }: Step) => statements.get(span.id) ?? span.name
  const steps = stepsOf(spans, ({ id }) => statements.get(id))
  const chosen = new Set(steps.toSorted(byInterest).slice(0, MAX_STEPS))
  return [
    { type: 'request', trace, usualMs: routeP50, otherSteps: steps.length - chosen.size },
    ...steps
      .filter((step) => chosen.has(step))
      .map((step) => {
        const { span, parent, times, duration, self } = step
        const status = span.attributes['http.response.status_code']
        return {
          type: 'step' as const,
          traceId: trace.id,
          spanId: span.id,
          label: labelOf(step),
          isQuery: statements.has(span.id),
          service: span.service,
          layer: span.layer,
          native: span.native,
          inside: parent && labelOf(parent),
          startMs: span.start,
          durationMs: duration,
          selfMs: self,
          times,
          failed: span.failed,
          queued: span.queued,
          status: status ? Number(status) : null,
        }
      }),
  ]
}

/** Each error once, also when the app ran into it again and again */
function exceptionsOf({ trace, spans }: TraceDetail): Measured[] {
  const known = new Set<string>()
  return spans.flatMap(({ name, error }) => {
    if (!error || known.has(error.fingerprint)) return []
    known.add(error.fingerprint)
    return {
      type: 'exception' as const,
      traceId: trace.id,
      fingerprint: error.fingerprint,
      exceptionType: error.type,
      message: error.message,
      thrownIn: name,
      count: null,
      stack: framesInApp(error.stack),
    }
  })
}

async function evidenceOfRequest(stores: Stores, projectId: string, traceId: string) {
  const detail = await traceOf(stores, projectId, traceId)
  if (!detail) throw new NotFoundError()
  const { trace } = detail
  const [steps, logs, error] = await Promise.all([
    requestAndSteps(stores, projectId, detail),
    traceLogsOf(stores.clickhouse, projectId, traceId),
    trace.fingerprint ? errorDetailOf(stores, projectId, trace.fingerprint) : null,
  ])
  const suspect = error?.group.suspectDeploy
  return numbered<AiEvidence>([
    ...steps,
    ...exceptionsOf(detail),
    ...(error ? [occurrencesOf(error.group, error)] : []),
    ...(suspect ? [{ type: 'deployment' as const, deploy: suspect }] : []),
    ...(logs.items.length > 0
      ? [
          {
            type: 'request_logs' as const,
            total: logs.total,
            lines: logs.items.slice(-MAX_LINES).map(({ level, message, ts }) => ({
              level,
              message,
              afterMs: Math.max(0, ts - trace.ts),
            })),
          },
        ]
      : []),
  ])
}

/** A request that had the problem, to answer what the code does in it. The evidence of a detector names the one it measured. */
async function exampleOf(
  stores: Stores,
  projectId: string,
  { evidence, traces }: Awaited<ReturnType<typeof evidenceOfIssue>>,
) {
  const id = traces.find((trace) => trace.sampled)?.id ?? evidence.find((item) => 'traceId' in item)?.traceId
  const detail = id ? await traceOf(stores, projectId, id) : null
  return detail ? requestAndSteps(stores, projectId, detail) : []
}

/** What a question about an issue or a request can be answered from, as it is now */
export async function evidenceOf(
  stores: Stores,
  projectId: string,
  subject: ChatSubject,
): Promise<AiEvidence[]> {
  if (subject.kind === 'trace') return evidenceOfRequest(stores, projectId, subject.id)
  const found = await evidenceOfIssue(stores, projectId, await issueOf(stores, projectId, subject.id))
  const example = await exampleOf(stores, projectId, found)
  return [...found.evidence, ...numbered<AiEvidence>(example, found.evidence.length)]
}
