import { deleteErrorGroups, deleteParts, diskOf, storedParts } from '@vitthas/clickhouse'
import { DAY_MS, dayOf, importedUntil, maxSizeOf, partsToDelete, sizeOf } from '@vitthas/core'
import { readRetention, readTelemetryImports } from '@vitthas/postgres'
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
    const old = partsToDelete({ parts, imports }, retention, maxSizeOf(retention, disk), now)
    await deleteParts(clickhouse, old)
    await deleteErrorGroups(clickhouse, {
      after: importedUntil(imports, retention.numberDays, now),
      before: now - retention.numberDays * DAY_MS,
    })
    if (old.length > 0)
      log.info('Deleted old telemetry', {
        before: dayOf(Math.max(...old.map(({ to }) => to))),
        bytes: sizeOf(old),
      })
  },
}
