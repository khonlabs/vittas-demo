import { isDeepStrictEqual } from 'node:util'
import { AiSetting, type ExplanationEvidence, type ExplanationState } from '@vittas/contracts'
import { startedAt } from '@vittas/core'
import { schema } from '@vittas/postgres'
import type { Context } from '../context'
import { AiNotConnectedError, NotFoundError } from '../errors'
import { errorDetailOf } from './errors'

const { issueExplanation } = schema

type Stores = Pick<Context, 'clickhouse' | 'postgres' | 'settings'>
type Project = { id: string; organizationId: string }

const connectionOf = ({ settings }: Stores, { organizationId }: Project) =>
  settings.of(organizationId).read(AiSetting)

/** What the evidence is about, ignoring values that move with every new request. Null for what is new every time. */
function topicOf(item: ExplanationEvidence) {
  switch (item.type) {
    case 'metric':
      return [item.metric, item.label]
    case 'deployment':
      return [item.deploy.id]
    case 'span':
      return [item.label]
    case 'repeated_query':
      return [item.statement]
    case 'exception':
      return [item.exceptionType, item.thrownIn]
    case 'dependency':
      return [item.target]
    case 'occurrences':
    case 'logs':
      return null
  }
}
const topicsOf = (evidence: ExplanationEvidence[]) =>
  evidence.flatMap((item) => {
    const topic = topicOf(item)
    return topic ? [[item.type, ...topic]] : []
  })

async function issueOf({ postgres }: Stores, projectId: string, id: string) {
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

/** How often the error happens now and what the app logged before the latest time. Only counts zero after its telemetry expired. */
async function currentEvidence(
  stores: Stores,
  projectId: string,
  { fingerprint, evidence, firstSeenAt, lastSeenAt, reopenedAt, worsenedAt }: SavedIssue,
): Promise<ExplanationEvidence[]> {
  const detail = await errorDetailOf(stores, projectId, fingerprint)
  const lastSeen = detail?.group.lastSeen ?? lastSeenAt.getTime()
  const lines = (detail?.logsBefore ?? []).map(({ level, message, ts }) => ({
    level,
    message,
    beforeMs: Math.max(0, lastSeen - ts),
  }))
  const next = evidence.length + 1
  return [
    {
      id: `E${next}`,
      type: 'occurrences',
      startedAt: startedAt({
        firstSeen: firstSeenAt.getTime(),
        reopenedAt: reopenedAt?.getTime() ?? null,
        worsenedAt: worsenedAt?.getTime() ?? null,
      }),
      lastSeen,
      askedAt: Date.now(),
      // `errorDetailOf` counts the last day
      hours: 24,
      count: detail?.occurrences.count ?? 0,
      uncaught: detail?.occurrences.uncaught ?? 0,
      requests: detail?.requests ?? { total: 0, failed: 0 },
    },
    ...(lines.length > 0 ? [{ id: `E${next + 1}`, type: 'logs' as const, lines }] : []),
  ]
}

const evidenceFor = async (
  stores: Stores,
  projectId: string,
  issue: SavedIssue,
): Promise<ExplanationEvidence[]> => [
  ...issue.evidence,
  ...(issue.kind === 'error' ? await currentEvidence(stores, projectId, issue) : []),
]

/** The whole team sees the same explanation. Opening it again never asks the AI again. */
export async function explanationOf(
  stores: Stores,
  project: Project,
  issueId: string,
): Promise<ExplanationState> {
  const explanations = stores.postgres.query.issueExplanation
  const [{ evidence }, connection, ready, latest] = await Promise.all([
    issueOf(stores, project.id, issueId),
    connectionOf(stores, project),
    explanations.findFirst({ where: { issueId, status: 'ready' }, orderBy: { createdAt: 'desc' } }),
    explanations.findFirst({ where: { issueId }, orderBy: { createdAt: 'desc' } }),
  ])
  return {
    ai: connection && { provider: connection.provider, model: connection.model },
    explanation: ready?.content
      ? {
          model: ready.model,
          evidence: ready.evidence,
          content: ready.content,
          createdAt: ready.createdAt.getTime(),
          outdated: !isDeepStrictEqual(topicsOf(ready.evidence), topicsOf(evidence)),
        }
      : null,
    attempt:
      latest && latest.status !== 'ready'
        ? {
            status: latest.status,
            model: latest.model,
            error: latest.error,
            createdAt: latest.createdAt.getTime(),
          }
        : null,
  }
}

/** Asks the worker to explain from the current evidence. Uses the existing request if someone already asked. */
export async function requestExplanation(
  stores: Stores,
  project: Project,
  issueId: string,
  requestedBy: string,
) {
  const [issue, connection] = await Promise.all([
    issueOf(stores, project.id, issueId),
    connectionOf(stores, project),
  ])
  if (!connection) throw new AiNotConnectedError()
  const { provider, model } = connection
  const evidence = await evidenceFor(stores, project.id, issue)
  await stores.postgres
    .insert(issueExplanation)
    .values({ issueId, provider, model, evidence, requestedBy })
    .onConflictDoNothing()
}
