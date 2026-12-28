import type { Database } from '@vittas/postgres'

/**
 * The projects that jobs look for issues in. A sample that is still being filled is left to `prepare-samples`,
 * so two jobs never save the same issues at the same time.
 */
export const projectsToWatch = (postgres: Database) =>
  postgres.query.project.findMany({
    columns: { id: true, healthCheckPaths: true },
    where: { OR: [{ sample: { isNull: true } }, { sample: 'ready' }] },
  })
