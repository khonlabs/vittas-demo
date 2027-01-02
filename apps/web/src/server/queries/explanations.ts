import { isDeepStrictEqual } from 'node:util'
import type { AiEvidence, ExplanationState } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import type { Context } from '../context'
import { AiNotConnectedError } from '../errors'
import { evidenceOfIssue, issueOf } from './ai-evidence'
import { connectedAi } from './connected-ai'

const { issueExplanation } = schema

type Stores = Pick<Context, 'clickhouse' | 'postgres' | 'settings'>
type Project = { id: string; organizationId: string }

/** What the evidence is about, ignoring values that move with every new request. Null for what is new every time. */
function topicOf(item: AiEvidence) {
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
    case 'request':
    case 'step':
    case 'request_logs':
      return null
  }
}
const topicsOf = (evidence: AiEvidence[]) =>
  evidence.flatMap((item) => {
    const topic = topicOf(item)
    return topic ? [[item.type, ...topic]] : []
  })

/** The whole team sees the same explanation. Opening it again never asks the AI again. */
export async function explanationOf(
  stores: Stores,
  project: Project,
  issueId: string,
): Promise<ExplanationState> {
  const explanations = stores.postgres.query.issueExplanation
  const [{ evidence }, ai, ready, latest] = await Promise.all([
    issueOf(stores, project.id, issueId),
    connectedAi(stores, project.organizationId),
    explanations.findFirst({ where: { issueId, status: 'ready' }, orderBy: { createdAt: 'desc' } }),
    explanations.findFirst({ where: { issueId }, orderBy: { createdAt: 'desc' } }),
  ])
  return {
    ai,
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
  const [issue, ai] = await Promise.all([
    issueOf(stores, project.id, issueId),
    connectedAi(stores, project.organizationId),
  ])
  if (!ai) throw new AiNotConnectedError()
  const { evidence } = await evidenceOfIssue(stores, project.id, issue)
  await stores.postgres
    .insert(issueExplanation)
    .values({ issueId, ...ai, evidence, requestedBy })
    .onConflictDoNothing()
}
