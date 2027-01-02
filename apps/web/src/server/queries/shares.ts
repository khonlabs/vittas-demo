import type { Deploy, Log, SharedContent, SharedPage, ShareInput, ShareLink, Span } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, gt } from 'drizzle-orm'
import type { Context } from '../context'
import { LinkExpiredError, NotFoundError } from '../errors'
import { linkSigner, type Signer } from '../signed-link'
import { errorDetailOf } from './errors'
import { issueDetailOf } from './issues'
import { traceLogsOf } from './logs'
import { traceOf } from './trace'

const { project, shareLink } = schema

const SHARE_AGE_MS = 30 * 24 * 60 * 60_000

type Stores = Pick<Context, 'postgres' | 'auth'>

/*
 * Anyone with the link can read the copy, so it only keeps what the page needs to explain the problem.
 * Attributes can hold anything an app sends, such as an email or an address, and nobody reads them all before sharing.
 */

const withoutAttributes = (log: Log): Log => ({
  ...log,
  // A line without text of its own is about the error in its attributes
  message: log.message || (log.attributes['exception.message'] ?? ''),
  attributes: {},
})

const withoutAuthor = (deploy: Deploy | null) => deploy && { ...deploy, author: null }

function withOnlySql(span: Span): Span {
  const sql = span.attributes['db.query.text']
  return { ...span, attributes: sql ? { 'db.query.text': sql } : {} }
}

type Copy = { title: string; content: SharedContent }

async function copyOf(context: Context, projectId: string, { kind, id }: ShareInput): Promise<Copy | null> {
  switch (kind) {
    case 'error': {
      const detail = await errorDetailOf(context, projectId, id)
      if (!detail) return null
      const { group, process, logsBefore, deployBefore } = detail
      const content = {
        ...detail,
        group: { ...group, suspectDeploy: withoutAuthor(group.suspectDeploy) },
        deployBefore: withoutAuthor(deployBefore),
        issueId: null,
        process: { ...process, host: '' },
        logsBefore: logsBefore.map(withoutAttributes),
        rawMessages: [],
        elsewhere: [],
        traces: [],
      }
      return { title: `${group.type}: ${group.message}`, content: { kind, detail: content } }
    }
    case 'issue': {
      const issue = await issueDetailOf(context.postgres, projectId, id)
      if (!issue) return null
      const evidence = issue.evidence.map((item) =>
        item.type === 'deployment' ? { ...item, deploy: { ...item.deploy, author: null } } : item,
      )
      const content = {
        ...issue,
        evidence,
        suspectDeploy: withoutAuthor(issue.suspectDeploy),
        deployBefore: withoutAuthor(issue.deployBefore),
      }
      return { title: issue.title, content: { kind, issue: content } }
    }
    case 'trace': {
      const [detail, logs] = await Promise.all([
        traceOf(context, projectId, id),
        traceLogsOf(context.clickhouse, projectId, id),
      ])
      if (!detail) return null
      const { trace, spans, deploy } = detail
      return {
        title: `${trace.method} ${trace.path}`,
        content: {
          kind,
          detail: { ...detail, spans: spans.map(withOnlySql), deploy: withoutAuthor(deploy) },
          logs: { ...logs, items: logs.items.map(withoutAttributes) },
        },
      }
    }
  }
}

const toShareLink = (
  {
    id,
    title,
    createdAt,
    expiresAt,
  }: Omit<typeof shareLink.$inferSelect, 'content' | 'projectId' | 'createdBy'>,
  createdBy: string | undefined,
  signer: Signer,
): ShareLink => ({
  id,
  title,
  token: signer.tokenOf(id),
  createdBy: createdBy ?? null,
  createdAt: createdAt.getTime(),
  expiresAt: expiresAt.getTime(),
})

export async function share(
  context: Context,
  projectId: string,
  input: ShareInput,
  by: { id: string; name: string },
): Promise<ShareLink> {
  const copy = await copyOf(context, projectId, input)
  if (!copy) throw new NotFoundError()
  const [saved] = await context.postgres
    .insert(shareLink)
    .values({ projectId, ...copy, createdBy: by.id, expiresAt: new Date(Date.now() + SHARE_AGE_MS) })
    .returning()
  return toShareLink(saved!, by.name, await linkSigner(context.auth, 'share'))
}

export async function listShares({ postgres, auth }: Stores, projectId: string): Promise<ShareLink[]> {
  const signer = await linkSigner(auth, 'share')
  const rows = await postgres.query.shareLink.findMany({
    columns: { id: true, title: true, createdAt: true, expiresAt: true },
    with: { creator: { columns: { name: true } } },
    where: { projectId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  })
  return rows.map(({ creator, ...row }) => toShareLink(row, creator?.name, signer))
}

/** The link stops working at once. */
export async function stopSharing(postgres: Database, projectId: string, id: string) {
  const deleted = await postgres
    .delete(shareLink)
    .where(and(eq(shareLink.id, id), eq(shareLink.projectId, projectId)))
    .returning({ id: shareLink.id })
  if (deleted.length === 0) throw new NotFoundError()
}

export async function sharedPageOf({ postgres, auth }: Stores, token: string): Promise<SharedPage> {
  const id = (await linkSigner(auth, 'share')).idOf(token)
  const [found] = await postgres
    .select({
      title: shareLink.title,
      project: project.name,
      content: shareLink.content,
      createdAt: shareLink.createdAt,
      expiresAt: shareLink.expiresAt,
    })
    .from(shareLink)
    .innerJoin(project, eq(project.id, shareLink.projectId))
    .where(and(eq(shareLink.id, id), gt(shareLink.expiresAt, new Date())))
  if (!found) throw new LinkExpiredError()
  return { ...found, createdAt: found.createdAt.getTime(), expiresAt: found.expiresAt.getTime() }
}
