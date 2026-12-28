import type { Deploy } from '@vittas/contracts'
import { and, desc, eq, gte, inArray, isNotNull, lte, or, type SQL, sql } from 'drizzle-orm'
import type { Database } from './client'
import { deployment, project } from './schema'

/** Enough for a month in which every service is deployed many times a day */
const MANY = 1000

type DeployFilter = {
  ids?: string[]
  services?: string[]
  environment?: string
  from?: number
  to?: number
  limit?: number
}

/** Deploys of a project, newest first, with the previous version of the same service */
export async function listDeployments(
  db: Database,
  projectId: string,
  { ids, services, environment, from, to, limit }: DeployFilter,
): Promise<Deploy[]> {
  const previousVersion = sql<string | null>`lag(${deployment.version}) over (
    partition by ${deployment.service}, ${deployment.environment} order by ${deployment.deployedAt}
  )`
  // Find every previous version before filtering by time, or the first deploy in the range would have nothing to compare with
  const versions = db.$with('versions').as(
    db
      .select({
        id: deployment.id,
        service: deployment.service,
        environment: deployment.environment,
        version: deployment.version,
        previousVersion: previousVersion.as('previous_version'),
        deployedAt: deployment.deployedAt,
        source: deployment.source,
        commit: deployment.commitSha,
        message: deployment.message,
        author: deployment.author,
        filesChanged: deployment.filesChanged,
      })
      .from(deployment)
      .where(eq(deployment.projectId, projectId)),
  )
  const conditions: (SQL | undefined)[] = [
    // The first version the system sees is when the app was connected, not a deploy
    or(eq(versions.source, 'reported'), isNotNull(versions.previousVersion)),
    ids && inArray(versions.id, ids),
    services && inArray(versions.service, services),
    environment ? eq(versions.environment, environment) : undefined,
    from === undefined ? undefined : gte(versions.deployedAt, new Date(from)),
    to === undefined ? undefined : lte(versions.deployedAt, new Date(to)),
  ]
  const rows = await db
    .with(versions)
    .select()
    .from(versions)
    .where(and(...conditions))
    .orderBy(desc(versions.deployedAt))
    .limit(limit ?? MANY)
  return rows.map(({ deployedAt, ...row }) => ({ ...row, ts: deployedAt.getTime() }))
}

export type RecordedDeploy = Pick<
  typeof deployment.$inferSelect,
  'id' | 'projectId' | 'service' | 'environment' | 'version'
> & { ts: number }

/** Every deploy of one project or of all, also the first version of a service, oldest first */
export async function recordedDeploys(
  db: Pick<Database, 'select'>,
  projectId?: string,
): Promise<RecordedDeploy[]> {
  const rows = await db
    .select({
      id: deployment.id,
      projectId: deployment.projectId,
      service: deployment.service,
      environment: deployment.environment,
      version: deployment.version,
      deployedAt: deployment.deployedAt,
    })
    .from(deployment)
    .where(projectId ? eq(deployment.projectId, projectId) : undefined)
    .orderBy(deployment.deployedAt)
  return rows.map(({ deployedAt, ...row }) => ({ ...row, ts: deployedAt.getTime() }))
}

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/**
 * Adds or changes deploys, with nobody else doing so in this project meanwhile. CI and the worker see the same deploy
 * at about the same time, and must not both add it. Does nothing when the project is gone.
 */
export const changeDeploys = (
  db: Database,
  projectId: string,
  change: (tx: Transaction, recorded: RecordedDeploy[]) => Promise<void>,
) =>
  db.transaction(async (tx) => {
    const [found] = await tx
      .select({ id: project.id })
      .from(project)
      .where(eq(project.id, projectId))
      .for('no key update')
    if (found) await change(tx, await recordedDeploys(tx, projectId))
  })
