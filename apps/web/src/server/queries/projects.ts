import type { ClickHouse } from '@vitthas/clickhouse'
import type { Project } from '@vitthas/contracts'
import type { Database } from '@vitthas/postgres'
import { listCatalog } from './catalog'

type Stores = { clickhouse: ClickHouse; postgres: Database }

/** The projects of every organization the user is in, with the services and routes seen in each. */
export async function listProjects({ clickhouse, postgres }: Stores, userId: string): Promise<Project[]> {
  const rows = await postgres.query.project.findMany({
    where: { organization: { members: { userId } } },
    orderBy: { createdAt: 'asc' },
  })
  const catalog = await listCatalog(
    clickhouse,
    rows.map(({ id }) => id),
  )
  return rows.map(({ id, organizationId, slug, name, sample }) => ({
    id,
    organizationId,
    slug,
    name,
    sample,
    ...catalog.of(id),
  }))
}
