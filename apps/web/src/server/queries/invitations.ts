import {
  type AcceptInvitationInput,
  type CurrentUser,
  type Invitation,
  type InvitationPreview,
  type InviteInput,
  type OrganizationRole,
  rolesManagedBy,
} from '@vitthas/contracts'
import { type Database, schema } from '@vitthas/postgres'
import { hashPassword } from 'better-auth/crypto'
import { and, eq, gt, inArray, ne, not, or } from 'drizzle-orm'
import type { Auth } from '../auth'
import {
  AlreadyMemberError,
  LinkExpiredError,
  NotFoundError,
  OwnerOnlyError,
  WrongAccountError,
} from '../errors'
import { linkSigner, type Signer } from '../signed-link'
import { checkMayManage } from './access'
import { insertAccount, type Transaction } from './accounts'

const { invitation, organization, organizationMember, user } = schema

const INVITATION_AGE_MS = 7 * 24 * 60 * 60_000

type Stores = { postgres: Database; auth: Auth }

const isPending = () => gt(invitation.expiresAt, new Date())

const toInvitation = (
  { id, email, role, expiresAt }: typeof invitation.$inferSelect,
  signer: Signer,
): Invitation => ({ id, email, role, token: signer.tokenOf(id), expiresAt: expiresAt.getTime() })

/** `by` is the role of the person who manages the invitations. */
type Manager = { organizationId: string; by: OrganizationRole }

/** A link gives its role to whoever opens it first, so admins never see the link of an owner. */
const isManagedBy = ({ organizationId, by }: Manager) =>
  and(eq(invitation.organizationId, organizationId), inArray(invitation.role, rolesManagedBy(by)))

export async function listInvitations({ postgres, auth }: Stores, manager: Manager): Promise<Invitation[]> {
  const signer = await linkSigner(auth, 'invitation')
  const rows = await postgres
    .select()
    .from(invitation)
    .where(and(isManagedBy(manager), isPending()))
    .orderBy(invitation.createdAt)
  return rows.map((row) => toInvitation(row, signer))
}

type NewInvitation = InviteInput & { createdBy: string }

/**
 * Inviting the same email again extends it and changes the role. A link that was already sent still works,
 * unless the new role is owner. Admins may have copied the old link, and it must not make them one.
 */
export async function invite(
  { postgres, auth }: Stores,
  { organizationId, by }: Manager,
  { role, createdBy, ...input }: NewInvitation,
): Promise<Invitation> {
  checkMayManage(role, by)
  const email = input.email.toLowerCase()
  const joined = await postgres.query.organizationMember.findFirst({
    where: { organizationId, user: { email } },
  })
  if (joined) throw new AlreadyMemberError()
  const terms = { role, createdBy, expiresAt: new Date(Date.now() + INVITATION_AGE_MS) }
  const created = await postgres.transaction(async (tx) => {
    if (role === 'owner')
      await tx
        .delete(invitation)
        .where(
          and(
            eq(invitation.organizationId, organizationId),
            eq(invitation.email, email),
            ne(invitation.role, 'owner'),
          ),
        )
    const [saved] = await tx
      .insert(invitation)
      .values({ organizationId, email, ...terms })
      .onConflictDoUpdate({
        target: [invitation.organizationId, invitation.email],
        set: terms,
        setWhere: or(isManagedBy({ organizationId, by }), not(isPending())),
      })
      .returning()
    return saved
  })
  // An owner invited this email as an owner, and that link still works
  if (!created) throw new OwnerOnlyError()
  return toInvitation(created, await linkSigner(auth, 'invitation'))
}

export async function revokeInvitation(db: Database, manager: Manager, id: string) {
  const revoked = await db
    .delete(invitation)
    .where(and(eq(invitation.id, id), isManagedBy(manager)))
    .returning({ id: invitation.id })
  if (revoked.length === 0) throw new NotFoundError()
}

export async function previewInvitation(
  { postgres, auth }: Stores,
  token: string,
): Promise<InvitationPreview> {
  const id = (await linkSigner(auth, 'invitation')).idOf(token)
  const [found] = await postgres
    .select({
      email: invitation.email,
      role: invitation.role,
      organization: { id: organization.id, name: organization.name },
      invitedBy: user.name,
    })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .leftJoin(user, eq(user.id, invitation.createdBy))
    .where(and(eq(invitation.id, id), isPending()))
  if (!found) throw new LinkExpiredError()
  const account = await postgres.query.user.findFirst({ where: { email: found.email } })
  return { ...found, hasAccount: account !== undefined }
}

/** Two clicks at once have one effect, because the second one waits and then finds the invitation used. */
async function useInvitation(tx: Transaction, id: string) {
  const [used] = await tx
    .delete(invitation)
    .where(and(eq(invitation.id, id), isPending()))
    .returning()
  if (!used) throw new LinkExpiredError()
  return used
}

const join = (tx: Transaction, { organizationId, role }: typeof invitation.$inferSelect, userId: string) =>
  tx.insert(organizationMember).values({ organizationId, userId, role }).onConflictDoNothing()

/** People without an account get one and join in a single step. Returns the email to sign in with. */
export async function acceptWithNewAccount(
  { postgres, auth }: Stores,
  token: string,
  { name, password }: AcceptInvitationInput,
) {
  const id = (await linkSigner(auth, 'invitation')).idOf(token)
  const passwordHash = await hashPassword(password)
  return postgres.transaction(async (tx) => {
    const used = await useInvitation(tx, id)
    const { email } = used
    await join(tx, used, await insertAccount(tx, { name, email, passwordHash }))
    return email
  })
}

/** A link belongs to the email that was invited, so nobody else who gets it can join. */
export async function acceptAs(
  { postgres, auth }: Stores,
  token: string,
  { id: userId, email }: Pick<CurrentUser, 'id' | 'email'>,
) {
  const id = (await linkSigner(auth, 'invitation')).idOf(token)
  await postgres.transaction(async (tx) => {
    const used = await useInvitation(tx, id)
    if (used.email !== email) throw new WrongAccountError()
    await join(tx, used, userId)
  })
}
