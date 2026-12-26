import type { OrganizationRole } from '@vitthas/contracts'
import { type Database, schema } from '@vitthas/postgres'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { OwnerOnlyError } from '../errors'

const { organizationMember, project } = schema

/* The one place that decides who sees what. Everyone in an organization sees all of its projects. */

const isUuid = (value: string) => z.uuid().safeParse(value).success

export const memberOf = async (db: Database, userId: string, organizationId: string) =>
  isUuid(organizationId)
    ? db.query.organizationMember.findFirst({ where: { userId, organizationId } })
    : undefined

/** Admins manage people too, but only owners give, change or take away the role of an owner. `by` is the role of who does it. */
export function checkMayManage(role: OrganizationRole, by: OrganizationRole) {
  if (role === 'owner' && by !== 'owner') throw new OwnerOnlyError()
}

/** A project with the user's role in the organization that owns it. */
export async function projectFor(db: Database, userId: string, slug: string) {
  const [found] = await db
    .select({ project, role: organizationMember.role })
    .from(project)
    .innerJoin(
      organizationMember,
      and(
        eq(organizationMember.organizationId, project.organizationId),
        eq(organizationMember.userId, userId),
      ),
    )
    .where(eq(project.slug, slug))
  return found
}
