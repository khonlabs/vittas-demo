import { connectModel, explain, failureMessage } from '@vittas/ai'
import { AiSetting } from '@vittas/contracts'
import { type Database, ownedByOperator, schema } from '@vittas/postgres'
import { outbound } from '@vittas/runtime'
import { eq } from 'drizzle-orm'
import type { Job, JobContext } from '../job'
import { workThrough } from '../work-through'

const { issueExplanation } = schema

/** How often to look for new requests. People wait in front of the page for this. */
const POLL_MS = 2_000
/** An answer takes seconds to minutes, but nothing here is busy meanwhile */
const AT_ONCE = 100
/** A self-hosted model can only work on a few issues at a time. The rest of that organization's requests wait. */
const AT_ONCE_PER_ORGANIZATION = 3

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

/**
 * Uses the key of the organization that owns the issue, as it is now rather than when it was requested.
 * However it ends, the request no longer waits, because asking the same again costs the organization money.
 */
async function explainOne({ id, issue, evidence }: Waiting, context: JobContext) {
  const { postgres, settings, signal, log } = context
  const { organizationId } = issue.project
  const finish = (outcome: Partial<typeof issueExplanation.$inferInsert>) =>
    postgres
      .update(issueExplanation)
      .set({ ...outcome, completedAt: new Date() })
      .where(eq(issueExplanation.id, id))

  const connection = await settings.of(organizationId).read(AiSetting)
  if (!connection) {
    await finish({ status: 'failed', error: 'This organization is no longer connected to an AI.' })
    return
  }
  const { provider, model } = connection
  const isTrusted = await ownedByOperator(postgres, organizationId)
  const startedAt = performance.now()
  try {
    const { problems, ...explained } = await explain(
      connectModel(connection, outbound(isTrusted)),
      { ...issue, evidence },
      { signal },
    )
    await finish({ status: 'ready', provider, model, ...explained })
    const tookMs = Math.round(performance.now() - startedAt)
    log.info('AI explained an issue', { explanation: id, model, tookMs, problems })
  } catch (error) {
    // The next worker asks again
    signal.throwIfAborted()
    log.warn('AI could not explain an issue', { explanation: id, model, error })
    await finish({
      status: 'failed',
      provider,
      model,
      error:
        failureMessage(error) ??
        'Something went wrong on our side. Try again, and check the worker log if it keeps failing.',
    })
  }
}

/**
 * Writes the explanations people asked for. A request stays `pending` when the worker stops halfway,
 * so the next worker picks it up. It runs outside the web app because a self-hosted model takes minutes.
 */
export const explainIssues: Job = {
  name: 'explain-issues',
  everyMs: POLL_MS,
  // A model on a CPU may take 10 minutes for an answer, and is asked again when that one made something up
  takesMs: 30 * 60_000,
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
