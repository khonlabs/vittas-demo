import { explain } from '@vittas/ai'
import { type Database, schema } from '@vittas/postgres'
import { eq } from 'drizzle-orm'
import { askAi, AT_ONCE, AT_ONCE_PER_ORGANIZATION, POLL_MS, TAKES_MS } from '../ask-ai'
import type { Job, JobContext } from '../job'
import { workThrough } from '../work-through'

const { issueExplanation } = schema

const waitingIn = (postgres: Database) =>
  postgres.query.issueExplanation.findMany({
    where: { status: 'pending' },
    with: {
      issue: {
        columns: { kind: true, title: true },
        with: { project: { columns: { organizationId: true } } },
      },
    },
    orderBy: { createdAt: 'asc' },
  })
type Waiting = Awaited<ReturnType<typeof waitingIn>>[number]

const explainOne = ({ id, issue, evidence }: Waiting, context: JobContext) =>
  askAi(
    {
      organizationId: issue.project.organizationId,
      about: { explanation: id },
      ask: (model) => explain(model, { ...issue, evidence }, { signal: context.signal }),
      finish: (outcome) =>
        context.postgres.update(issueExplanation).set(outcome).where(eq(issueExplanation.id, id)),
    },
    context,
  )

/**
 * Writes the explanations people asked for. A request stays `pending` when the worker stops halfway,
 * so the next worker picks it up. It runs outside the web app because a self-hosted model takes minutes.
 */
export const explainIssues: Job = {
  name: 'explain-issues',
  everyMs: POLL_MS,
  takesMs: TAKES_MS,
  run: (context) =>
    workThrough({
      due: () => waitingIn(context.postgres),
      work: (request) => explainOne(request, context),
      atOnce: AT_ONCE,
      limits: [{ groupOf: ({ issue }) => issue.project.organizationId, atOnce: AT_ONCE_PER_ORGANIZATION }],
      everyMs: POLL_MS,
      signal: context.signal,
      doneUntil: context.doneUntil,
    }),
}
