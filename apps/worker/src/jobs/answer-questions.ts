import { answer, type Exchange, type Subject } from '@vittas/ai'
import type { AiEvidence, Answer } from '@vittas/contracts'
import { routeLabel } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { eq } from 'drizzle-orm'
import { askAi, AT_ONCE, AT_ONCE_PER_ORGANIZATION, POLL_MS, TAKES_MS } from '../ask-ai'
import type { Job, JobContext } from '../job'
import { workThrough } from '../work-through'

const { chatQuestion } = schema

/** What came long before is rarely what someone means, and every answer costs what the AI has to read */
const EARLIER_QUESTIONS = 10

const waitingIn = (postgres: Database) =>
  postgres.query.chatQuestion.findMany({
    where: { status: 'pending' },
    with: {
      project: { columns: { organizationId: true } },
      issue: { columns: { kind: true, title: true } },
    },
    orderBy: { createdAt: 'asc' },
  })
type Waiting = Awaited<ReturnType<typeof waitingIn>>[number]

const textOf = (statements: { text: string }[]) => statements.map(({ text }) => text).join(' ')

/** The explanation of an issue stands above its chat, so a first question can already be about it */
async function explanationBefore({ issueId, createdAt }: Waiting, postgres: Database): Promise<Exchange[]> {
  if (!issueId) return []
  const latest = await postgres.query.issueExplanation.findFirst({
    columns: { content: true },
    where: { issueId, status: 'ready', completedAt: { lt: createdAt } },
    orderBy: { createdAt: 'desc' },
  })
  if (!latest?.content) return []
  const { summary, claims, nextSteps } = latest.content
  return [{ question: 'Explain this issue', answer: textOf([summary, ...claims, ...nextSteps]) }]
}

/** What was asked and answered before, the oldest first */
async function conversationBefore(question: Waiting, postgres: Database): Promise<Exchange[]> {
  const { projectId, issueId, traceId, createdAt } = question
  const [explanation, earlier] = await Promise.all([
    explanationBefore(question, postgres),
    postgres.query.chatQuestion.findMany({
      columns: { text: true, answer: true },
      where: {
        projectId,
        status: 'ready',
        createdAt: { lt: createdAt },
        ...(issueId ? { issueId } : { traceId: traceId! }),
      },
      orderBy: { createdAt: 'desc' },
      limit: EARLIER_QUESTIONS,
    }),
  ])
  return [
    ...explanation,
    ...earlier.reverse().map(({ text, answer }) => ({ question: text, answer: textOf(answer!.statements) })),
  ]
}

function subjectOf({ issue, evidence }: Waiting): Subject {
  if (issue) return { ...issue, evidence }
  const request = evidence.find((item) => item.type === 'request')
  return { kind: 'request', title: request ? routeLabel(request.trace) : 'A request', evidence }
}

/** The page shows what an answer cites. The rest is a copy of telemetry that nobody can open. */
function citedIn({ statements }: Answer, evidence: AiEvidence[]) {
  const cited = new Set(statements.flatMap((statement) => statement.evidence))
  return evidence.filter(({ id }) => cited.has(id))
}

const answerOne = (question: Waiting, context: JobContext) =>
  askAi(
    {
      organizationId: question.project.organizationId,
      about: { question: question.id },
      ask: async (model) =>
        answer(
          model,
          {
            subject: subjectOf(question),
            conversation: await conversationBefore(question, context.postgres),
            question: question.text,
          },
          { signal: context.signal },
        ),
      finish: (outcome) => {
        const { content, ...ended } = { content: null, ...outcome }
        return context.postgres
          .update(chatQuestion)
          .set({ ...ended, answer: content, evidence: content ? citedIn(content, question.evidence) : [] })
          .where(eq(chatQuestion.id, question.id))
      },
    },
    context,
  )

/**
 * Answers what people asked about an issue or a request. A question waits for the one before it in the same chat,
 * because it can be about that answer. Like an explanation, it stays `pending` when the worker stops halfway.
 */
export const answerQuestions: Job = {
  name: 'answer-questions',
  everyMs: POLL_MS,
  takesMs: TAKES_MS,
  run: (context) =>
    workThrough({
      due: () => waitingIn(context.postgres),
      work: (question) => answerOne(question, context),
      atOnce: AT_ONCE,
      limits: [
        { groupOf: ({ project }) => project.organizationId, atOnce: AT_ONCE_PER_ORGANIZATION },
        { groupOf: ({ projectId, issueId, traceId }) => issueId ?? `${projectId}/${traceId}`, atOnce: 1 },
      ],
      everyMs: POLL_MS,
      signal: context.signal,
      doneUntil: context.doneUntil,
    }),
}
