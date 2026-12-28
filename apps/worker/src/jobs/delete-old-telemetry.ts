import { deleteErrorGroups, deleteOthers, deleteParts, diskOf, storedParts } from '@vittas/clickhouse'
import { DAY_MS, dayOf, importedProjects, maxSizeOf, partsToDelete, sizeOf } from '@vittas/core'
import { readRetention, readTelemetryImports } from '@vittas/postgres'
import type { Job } from '../job'

/**
 * Deletes telemetry that is too old, and the oldest days when all of it takes more disk than allowed.
 * The setting is read every time, so a change needs no restart.
 */
export const deleteOldTelemetry: Job = {
  name: 'delete-old-telemetry',
  everyMs: 10 * 60_000,
  async run({ postgres, clickhouse, log }) {
    const now = Date.now()
    const [retention, imports, parts, disk] = await Promise.all([
      readRetention(postgres),
      readTelemetryImports(postgres),
      storedParts(clickhouse),
      diskOf(clickhouse),
    ])
    const { whole, others } = partsToDelete({ parts, imports }, retention, maxSizeOf(retention, disk), now)
    await deleteParts(clickhouse, whole)
    for (const [table, old] of Map.groupBy(others, ({ part }) => part.table))
      await deleteOthers(clickhouse, table, { parts: old.map(({ part }) => part), kept: old[0]!.kept })
    await deleteErrorGroups(clickhouse, {
      before: now - retention.numberDays * DAY_MS,
      kept: importedProjects(imports, retention.numberDays, now),
    })
    if (whole.length > 0)
      log.info('Deleted old telemetry', {
        before: dayOf(Math.max(...whole.map(({ to }) => to))),
        bytes: sizeOf(whole),
      })
  },
}
