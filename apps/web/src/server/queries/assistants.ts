import { verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import type { Assistant, AssistantAnswerInput, AssistantIdentity, AssistantRequest } from '@vitthas/contracts'
import { isLoopback } from '@vitthas/core/link'
import { type Database, schema } from '@vitthas/postgres'
import { and, eq } from 'drizzle-orm'
import type { Context } from '../context'
import { AssistantRequestExpiredError, NotFoundError } from '../errors'

const { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } = schema

type Client = { clientId: string; clientDiscoveryId: string | null; name: string | null }

/** An assistant is confirmed when its id is the address of a document on its own website, which Vitthas has read. */
function identityOf({ clientId, clientDiscoveryId, name }: Client): AssistantIdentity {
  const website = clientDiscoveryId ? new URL(clientId).hostname : null
  return { name: name ?? website ?? 'An app without a name', website }
}

export async function listAssistants(db: Database, userId: string): Promise<Assistant[]> {
  const rows = await db
    .select({ id: oauthConsent.id, connectedAt: oauthConsent.createdAt, client: oauthClient })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(oauthConsent.createdAt)
  return rows.map(({ id, connectedAt, client }) => ({
    id,
    connectedAt: connectedAt.getTime(),
    ...identityOf(client),
  }))
}

type Connection = { userId: string; clientId: string }

/** A signed token stays valid until it expires, so this is what makes disconnecting work right away. */
export async function isConnected(db: Database, { userId, clientId }: Connection) {
  const consent = await db.query.oauthConsent.findFirst({
    columns: { id: true },
    where: { userId, clientId },
  })
  return !!consent
}

export const disconnectAssistant = (db: Database, userId: string, id: string) =>
  db.transaction(async (tx) => {
    const [consent] = await tx
      .delete(oauthConsent)
      .where(and(eq(oauthConsent.id, id), eq(oauthConsent.userId, userId)))
      .returning({ clientId: oauthConsent.clientId })
    if (!consent) throw new NotFoundError()
    for (const table of [oauthAccessToken, oauthRefreshToken])
      await tx.delete(table).where(and(eq(table.clientId, consent.clientId), eq(table.userId, userId)))
  })

type AssistantContext = Pick<Context, 'auth' | 'postgres'>

/** The provider signs the request when it sends the user here, so nobody can make up a page that names another app. */
async function readRequest({ auth }: AssistantContext, request: string) {
  const { secret } = await auth.$context
  if (!(await verifyOAuthQueryParams(request, secret))) throw new AssistantRequestExpiredError()
  return new URLSearchParams(request)
}

export async function previewAssistantRequest(
  context: AssistantContext,
  request: string,
): Promise<AssistantRequest> {
  const query = await readRequest(context, request)
  const client = await context.postgres.query.oauthClient.findFirst({
    where: { clientId: query.get('client_id') ?? '' },
  })
  if (!client) throw new AssistantRequestExpiredError()
  const { protocol, hostname } = new URL(query.get('redirect_uri') ?? client.redirectUris[0]!)
  const returnsTo = protocol === 'https:' && !isLoopback(hostname) ? hostname : null
  return { ...identityOf(client), returnsTo }
}

/** Saves the user's answer. Refusing also sends them back, so the assistant knows it doesn't have to wait. */
export async function answerAssistantRequest(
  context: AssistantContext,
  headers: Headers,
  { request, allow }: AssistantAnswerInput,
) {
  await readRequest(context, request)
  const { url } = await context.auth.api.oauth2Consent({
    body: { accept: allow, oauth_query: request },
    headers,
  })
  return { url }
}
