import { removeTelemetry } from '@vittas/clickhouse'
import { schema } from '@vittas/postgres'
import { eq } from 'drizzle-orm'
import type { Job } from '../job'

/**
 * Deletes telemetry of projects that no longer exist.
 * Apps can keep sending for about 30 seconds after a project is deleted, so each round looks at what is really left instead of deleting once.
 */
export const removeDeletedTelemetry: Job = {
  name: 'remove-deleted-telemetry',
  everyMs: 10 * 60_000,
  // Deleting a project writes every day again that it was in
  takesMs: 30 * 60_000,
  async run({ postgres, clickhouse, log }) {
    // Read telemetry first, so a project created in the meantime is not mistaken for a deleted one
    // Everything that is stored counts as usage, whatever kind it is
    const stored = await clickhouse.query
      .table('usage_1d')
      .select(['project_id'])
      .groupBy('project_id')
      .execute()
    // Then the running imports, whose projects come after their telemetry
    const imports = await postgres
      .select({ projects: schema.telemetryImport.projects })
      .from(schema.telemetryImport)
      .where(eq(schema.telemetryImport.isFinished, false))
    // Whoever deletes a project has an account. Without any, PostgreSQL lost its data, and the projects come back with its backup.
    if ((await postgres.$count(schema.user)) === 0) return
    const projects = await postgres.select({ id: schema.project.id }).from(schema.project)
    const existing = new Set([...imports.flatMap((row) => row.projects), ...projects.map((row) => row.id)])
    const deleted = stored.map((row) => row.project_id).filter((id) => !existing.has(id))
    if (deleted.length === 0) return
    await removeTelemetry(clickhouse, deleted)
    log.info('Deleted telemetry of removed projects', { projects: deleted.length })
  },
}
