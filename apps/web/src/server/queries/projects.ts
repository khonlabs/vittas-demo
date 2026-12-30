import type { ClickHouse } from '@vittas/clickhouse'
import { isAtLeast, type Project, type RenameProjectInput } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, sql } from 'drizzle-orm'
import { AdminOnlyError, NotFoundError, SampleStaysError, SlugTakenError } from '../errors'
import { isDuplicate } from '../postgres-errors'
import { memberOf } from './access'
import { moveAlerts } from './alerts'
import { listCatalog } from './catalog'

const { organization, project } = schema

type Stores = { clickhouse: ClickHouse; postgres: Database }

/** The projects of every organization the user is in, with the services, routes and environments seen in each. */
export async function listProjects({ clickhouse, postgres }: Stores, userId: string): Promise<Project[]> {
  const rows = await postgres.query.project.findMany({
    where: { organization: { members: { userId } } },
    orderBy: { createdAt: 'asc' },
  })
  if (rows.length === 0) return []
  const catalog = await listCatalog(clickhouse, rows)
  return rows.map(({ id, organizationId, slug, formerSlugs, name, sample }) => ({
    id,
    organizationId,
    slug,
    formerSlugs: formerSlugs ?? [],
    name,
    sample,
    ...catalog.of(id),
  }))
}

/** Remembers the old slug in the same statement, so two people who change it at once can't lose one. */
export const renameProject = (db: Database, id: string, { name, slug }: RenameProjectInput) =>
  db
    .update(project)
    .set({
      name,
      slug,
      // A slug that comes back is no longer a former one, and neither is one that stays
      formerSlugs: sql`array_remove(array_append(${project.formerSlugs}, ${project.slug}), ${slug})`,
    })
    .where(eq(project.id, id))
    .catch((error) => {
      throw isDuplicate(error) ? new SlugTakenError() : error
    })

type Moved = Pick<typeof project.$inferSelect, 'id' | 'organizationId' | 'sample'>

/**
 * Gives a project to another organization. Everything that belongs to the project goes with it, because it only knows the project.
 * Only its alert rules also know the organization.
 * Locks the row of the other organization, so it can't be deleted in the meantime.
 */
export async function moveProject(db: Database, moved: Moved, { to, by }: { to: string; by: string }) {
  const membership = await memberOf(db, by, to)
  if (!membership) throw new NotFoundError()
  if (!isAtLeast(membership.role, 'admin')) throw new AdminOnlyError()
  if (moved.sample) throw new SampleStaysError()
  if (to === moved.organizationId) return
  await db.transaction(async (tx) => {
    const [open] = await tx.select().from(organization).where(eq(organization.id, to)).for('key share')
    if (!open) throw new NotFoundError()
    // Someone else may have moved it a moment ago, to where this person can't change it
    const [done] = await tx
      .update(project)
      .set({ organizationId: to })
      .where(and(eq(project.id, moved.id), eq(project.organizationId, moved.organizationId)))
      .returning({ id: project.id })
    if (!done) throw new NotFoundError()
    await moveAlerts(tx, moved.id, to)
  })
}
