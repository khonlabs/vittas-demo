import type { Member, MembershipInput, Organization, OrganizationRole } from '@vitthas/contracts'
import { type Database, schema } from '@vitthas/postgres'
import { and, eq } from 'drizzle-orm'
import { LastOwnerError, NotFoundError, OrganizationHasProjectsError } from '../errors'
import { checkMayManage } from './access'
import type { Transaction } from './accounts'

const { organization, organizationMember, project, user } = schema

export const listOrganizations = (db: Database, userId: string): Promise<Organization[]> =>
  db
    .select({
      id: organization.id,
      name: organization.name,
      role: organizationMember.role,
      alertEmails: organizationMember.alertEmails,
    })
    .from(organizationMember)
    .innerJoin(organization, eq(organization.id, organizationMember.organizationId))
    .where(eq(organizationMember.userId, userId))
    .orderBy(organizationMember.createdAt)

/**
 * Only deletes an organization without projects, so nobody loses their data by deleting something above it.
 * Locks the organization's row, so a project created at the same moment is counted or refused, and never deleted with it.
 */
export const deleteOrganization = (db: Database, organizationId: string) =>
  db.transaction(async (tx) => {
    await tx.select().from(organization).where(eq(organization.id, organizationId)).for('update')
    if (await tx.$count(project, eq(project.organizationId, organizationId)))
      throw new OrganizationHasProjectsError()
    await tx.delete(organization).where(eq(organization.id, organizationId))
  })

export async function listMembers(db: Database, organizationId: string): Promise<Member[]> {
  const rows = await db
    .select({ id: user.id, name: user.name, email: user.email, member: organizationMember })
    .from(organizationMember)
    .innerJoin(user, eq(user.id, organizationMember.userId))
    .where(eq(organizationMember.organizationId, organizationId))
    .orderBy(organizationMember.createdAt)
  return rows.map(({ member, ...person }) => ({
    ...person,
    role: member.role,
    joinedAt: member.createdAt.getTime(),
  }))
}

/** `by` is the role of the person who makes the change. */
type Change = { organizationId: string; userId: string; by: OrganizationRole }

const isMembership = ({ organizationId, userId }: Omit<Change, 'by'>) =>
  and(eq(organizationMember.organizationId, organizationId), eq(organizationMember.userId, userId))

/**
 * Changes a member as long as at least one owner is left. Otherwise nobody could manage the organization.
 * Locks the organization's row, so two owners demoting each other at once can't both succeed.
 */
const keepingAnOwner = (
  db: Database,
  { organizationId, userId, by }: Change,
  change: (tx: Transaction) => Promise<unknown>,
) =>
  db.transaction(async (tx) => {
    await tx.select().from(organization).where(eq(organization.id, organizationId)).for('update')
    const member = await tx.query.organizationMember.findFirst({ where: { organizationId, userId } })
    if (!member) throw new NotFoundError()
    checkMayManage(member.role, by)
    await change(tx)
    const owners = await tx.$count(
      organizationMember,
      and(eq(organizationMember.organizationId, organizationId), eq(organizationMember.role, 'owner')),
    )
    if (owners === 0) throw new LastOwnerError()
  })

/** The account stays, so that person keeps their other organizations and can be invited back without a new one. */
export const removeMember = (db: Database, change: Change) =>
  keepingAnOwner(db, change, (tx) => tx.delete(organizationMember).where(isMembership(change)))

export async function setMemberRole(db: Database, change: Change, role: OrganizationRole) {
  checkMayManage(role, change.by)
  await keepingAnOwner(db, change, (tx) =>
    tx.update(organizationMember).set({ role }).where(isMembership(change)),
  )
}

/** What people decide for themselves, so every member can change their own. */
export const updateMembership = (db: Database, own: Omit<Change, 'by'>, input: MembershipInput) =>
  db.update(organizationMember).set(input).where(isMembership(own))
