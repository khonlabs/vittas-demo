import type { Chat, ChatSubject } from '@vittas/contracts'
import { schema } from '@vittas/postgres'
import { and, eq, type SQL } from 'drizzle-orm'
import type { Context } from '../context'
import { AiNotConnectedError } from '../errors'
import { evidenceOf } from './ai-evidence'
import { connectedAi } from './connected-ai'

const { chatQuestion } = schema

type Stores = Pick<Context, 'clickhouse' | 'postgres' | 'settings'>
type Project = { id: string; organizationId: string }

const isAbout = (projectId: string, { kind, id }: ChatSubject): SQL =>
  and(
    eq(chatQuestion.projectId, projectId),
    eq(kind === 'issue' ? chatQuestion.issueId : chatQuestion.traceId, id),
  )!

/** The whole team sees the same questions and answers */
export async function chatOf(stores: Stores, project: Project, { kind, id }: ChatSubject): Promise<Chat> {
  const [ai, questions] = await Promise.all([
    connectedAi(stores, project.organizationId),
    stores.postgres.query.chatQuestion.findMany({
      where: { projectId: project.id, ...(kind === 'issue' ? { issueId: id } : { traceId: id }) },
      with: { asker: { columns: { name: true } } },
      orderBy: { createdAt: 'asc' },
    }),
  ])
  return {
    ai,
    questions: questions.map((question) => ({
      id: question.id,
      text: question.text,
      askedBy: question.asker?.name ?? null,
      createdAt: question.createdAt.getTime(),
      status: question.status,
      model: question.model,
      error: question.error,
      answer: question.answer,
      // Until there is an answer, this is everything that the AI reads
      evidence: question.status === 'ready' ? question.evidence : [],
    })),
  }
}

/** Gives the worker a question with what was measured until now. The same question again replaces the one that failed. */
export async function askAbout(
  stores: Stores,
  project: Project,
  subject: ChatSubject,
  { text, askedBy }: { text: string; askedBy: string },
) {
  const ai = await connectedAi(stores, project.organizationId)
  if (!ai) throw new AiNotConnectedError()
  const evidence = await evidenceOf(stores, project.id, subject)
  await stores.postgres.transaction(async (tx) => {
    await tx
      .delete(chatQuestion)
      .where(
        and(isAbout(project.id, subject), eq(chatQuestion.status, 'failed'), eq(chatQuestion.text, text)),
      )
    await tx.insert(chatQuestion).values({
      projectId: project.id,
      ...(subject.kind === 'issue' ? { issueId: subject.id } : { traceId: subject.id }),
      ...ai,
      text,
      evidence,
      askedBy,
    })
  })
}

export const clearChat = ({ postgres }: Stores, project: Project, subject: ChatSubject) =>
  postgres.delete(chatQuestion).where(isAbout(project.id, subject))
