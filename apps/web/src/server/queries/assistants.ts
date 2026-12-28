import { verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import type { Assistant, AssistantAnswerInput, AssistantIdentity, AssistantRequest } from '@vittas/contracts'
import { isLoopback } from '@vittas/core/link'
import { type Database, schema } from '@vittas/postgres'
import { and, eq } from 'drizzle-orm'
import type { Context } from '../context'
import { AssistantRequestExpiredError, NotFoundError } from '../errors'
import { isDuplicate } from '../postgres-errors'
import type { Transaction } from './accounts'

const { assistantOrganization, oauthAccessToken, oauthConsent, oauthRefreshToken } = schema

type Client = { clientId: string; clientDiscoveryId: string | null; name: string | null }

/** An assistant is confirmed when its id is the address of a document on its own website, which Vittas has read. */
function identityOf({ clientId, clientDiscoveryId, name }: Client): AssistantIdentity {
  const website = clientDiscoveryId ? new URL(clientId).hostname : null
  return { name: name ?? website ?? 'An app without a name', website }
}

export async function listAssistants(db: Database, userId: string): Promise<Assistant[]> {
  const consents = await db.query.oauthConsent.findMany({
    where: { userId },
    with: { client: true, organizations: true },
    orderBy: { createdAt: 'asc' },
  })
  return consents.map(({ id, createdAt, client, organizations }) => ({
    id,
    connectedAt: createdAt.getTime(),
    organizations: organizations.map(({ organizationId }) => organizationId),
    ...identityOf(client),
  }))
}

type Connection = { userId: string; clientId: string }

/**
 * The organizations an assistant can read for a user. Undefined when it isn't connected.
 * A signed token stays valid until it expires, so this is what makes disconnecting and choosing others work right away.
 */
export async function organizationsFor(db: Pick<Database, 'query'>, { userId, clientId }: Connection) {
  const consent = await db.query.oauthConsent.findFirst({
    where: { userId, clientId },
    with: { organizations: true },
  })
  return consent?.organizations.map(({ organizationId }) => organizationId)
}

const membershipsOf = (db: Pick<Database, 'query'>, userId: string) =>
  db.query.organizationMember.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } })

/** Nobody can let an assistant read an organization that they are not in. */
async function checkMemberOfAll(db: Pick<Database, 'query'>, userId: string, organizations: string[]) {
  const joined = new Set((await membershipsOf(db, userId)).map(({ organizationId }) => organizationId))
  if (!organizations.every((id) => joined.has(id))) throw new NotFoundError()
}

type Choice = { userId: string; consentId: string; organizations: string[] }

/** Locks the connection, so two choices at once don't mix. */
async function letRead(tx: Transaction, { userId, consentId, organizations }: Choice) {
  const [consent] = await tx
    .select({ id: oauthConsent.id })
    .from(oauthConsent)
    .where(and(eq(oauthConsent.id, consentId), eq(oauthConsent.userId, userId)))
    .for('update')
  if (!consent) throw new NotFoundError()
  await tx.delete(assistantOrganization).where(eq(assistantOrganization.consentId, consentId))
  await tx
    .insert(assistantOrganization)
    .values([...new Set(organizations)].map((organizationId) => ({ consentId, organizationId, userId })))
}

/** Changes what a connected assistant can read, without connecting it again. */
export async function updateAssistant(db: Database, choice: Choice) {
  await checkMemberOfAll(db, choice.userId, choice.organizations)
  await db.transaction((tx) => letRead(tx, choice))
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
  userId: string,
  request: string,
): Promise<AssistantRequest> {
  const { postgres } = context
  const query = await readRequest(context, request)
  const clientId = query.get('client_id') ?? ''
  const [client, chosenBefore, memberships] = await Promise.all([
    postgres.query.oauthClient.findFirst({ where: { clientId } }),
    organizationsFor(postgres, { userId, clientId }),
    membershipsOf(postgres, userId),
  ])
  if (!client) throw new AssistantRequestExpiredError()
  const { protocol, hostname } = new URL(query.get('redirect_uri') ?? client.redirectUris[0]!)
  const returnsTo = protocol === 'https:' && !isLoopback(hostname) ? hostname : null
  return {
    ...identityOf(client),
    returnsTo,
    organizations: chosenBefore?.length
      ? chosenBefore
      : memberships.map(({ organizationId }) => organizationId),
  }
}

type Answer = AssistantAnswerInput & { userId: string; headers: Headers }

/** Saves the user's answer. Refusing also sends them back, so the assistant knows it doesn't have to wait. */
export async function answerAssistantRequest(
  context: AssistantContext,
  { request, organizations, userId, headers }: Answer,
) {
  const { auth, postgres } = context
  const clientId = (await readRequest(context, request)).get('client_id')!
  if (organizations) await checkMemberOfAll(postgres, userId, organizations)
  const answer = () =>
    auth.api.oauth2Consent({ body: { accept: !!organizations, oauth_query: request }, headers })
  const { url } = await answer().catch((error) => {
    // Another click at the same moment connected it first, and the library only looks for that before it saves
    if (isDuplicate(error)) return answer()
    throw error
  })
  // The assistant gets its code with the answer below, so it can't read anything before the choice is saved
  if (organizations)
    await postgres.transaction(async (tx) => {
      const consent = await tx.query.oauthConsent.findFirst({ where: { userId, clientId } })
      await letRead(tx, { userId, consentId: consent!.id, organizations })
    })
  return { url }
}
