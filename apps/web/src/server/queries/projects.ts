import type { ClickHouse } from '@vittas/clickhouse'
import { isAtLeast, type Project } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, inArray } from 'drizzle-orm'
import { AdminOnlyError, NotFoundError, SampleStaysError } from '../errors'
import { memberOf } from './access'
import { moveAlerts } from './alerts'
import { listCatalog } from './catalog'

const { deployment, organization, project } = schema

type Stores = { clickhouse: ClickHouse; postgres: Database }

/** The projects of every organization the user is in, with the services and routes seen in each. */
export async function listProjects({ clickhouse, postgres }: Stores, userId: string): Promise<Project[]> {
  const rows = await postgres.query.project.findMany({
    where: { organization: { members: { userId } } },
    orderBy: { createdAt: 'asc' },
  })
  if (rows.length === 0) return []
  const [catalog, environments] = await Promise.all([
    listCatalog(clickhouse, rows),
    postgres
      .selectDistinct({ projectId: deployment.projectId, name: deployment.environment })
      .from(deployment)
      .where(
        inArray(
          deployment.projectId,
          rows.map(({ id }) => id),
        ),
      )
      .orderBy(deployment.environment),
  ])
  return rows.map(({ id, organizationId, slug, name, sample }) => ({
    id,
    organizationId,
    slug,
    name,
    sample,
    ...catalog.of(id),
    environments: environments.filter(({ projectId }) => projectId === id).map(({ name }) => name),
  }))
}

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
