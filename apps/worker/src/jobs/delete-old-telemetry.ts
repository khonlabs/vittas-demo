import {
  type ClickHouse,
  deleteErrorGroups,
  deleteOthers,
  deleteParts,
  diskOf,
  storedParts,
} from '@vittas/clickhouse'
import type { Disk } from '@vittas/contracts'
import { DAY_MS, dayOf, importedProjects, partsToDelete, sizeOf } from '@vittas/core'
import {
  type Database,
  readRetention,
  readTelemetryImports,
  saveEarlyDeletion,
  schema,
} from '@vittas/postgres'
import type { Logger } from '@vittas/runtime'
import { and, isNotNull, lt, notInArray } from 'drizzle-orm'
import type { Job } from '../job'
import { SPARE_BYTES, type SpareSpace } from '../spare-space'

const { chatQuestion } = schema

/** Everything before this moment is gone */
const endOf = (parts: { to: number }[]) => Math.max(...parts.map(({ to }) => to))

/** With less than this free, neither database works any more, and PostgreSQL can't even say what the settings are */
const isFull = ({ freeBytes }: Disk) => freeBytes < SPARE_BYTES / 2

/** Nothing of this may fail because the disk is full, so it only asks ClickHouse */
async function makeRoom(clickhouse: ClickHouse, spareSpace: SpareSpace | null, log: Logger) {
  const disk = await diskOf(clickhouse)
  if (!isFull(disk) || !(await spareSpace?.release())) return disk
  log.warn('The disk is full. Gave back the space that was set aside, so old data can be deleted', { disk })
  return diskOf(clickhouse)
}

/** A request can't be opened any more after its details expired, and what its chat cites is a copy of them. That of an issue stays with it. */
const deleteChatsOfRequests = (postgres: Database, { before, kept }: { before: number; kept: string[] }) =>
  postgres
    .delete(chatQuestion)
    .where(
      and(
        isNotNull(chatQuestion.traceId),
        lt(chatQuestion.createdAt, new Date(before)),
        notInArray(chatQuestion.projectId, kept),
      ),
    )

/**
 * Deletes telemetry that is too old, and the oldest days when all of it takes more disk than allowed, or when the disk is nearly full.
 * The setting is read every time, so a change needs no restart.
 */
export const deleteOldTelemetry = (spareSpace: SpareSpace | null): Job => ({
  name: 'delete-old-telemetry',
  everyMs: 60_000,
  // Days of which only some projects go are written again without the others
  takesMs: 30 * 60_000,
  async run({ postgres, clickhouse, log }) {
    const now = Date.now()
    const disk = await makeRoom(clickhouse, spareSpace, log)
    const [retention, imports, parts] = await Promise.all([
      readRetention(postgres),
      readTelemetryImports(postgres),
      storedParts(clickhouse),
    ])
    const { whole, early, others } = partsToDelete({ parts, imports, disk }, retention, now)
    await deleteParts(clickhouse, whole)
    for (const [table, old] of Map.groupBy(others, ({ part }) => part.table))
      await deleteOthers(clickhouse, table, { parts: old.map(({ part }) => part), kept: old[0]!.kept })
    const olderThan = (days: number) => ({
      before: now - days * DAY_MS,
      kept: importedProjects(imports, days, now),
    })
    await deleteErrorGroups(clickhouse, olderThan(retention.numberDays))
    await deleteChatsOfRequests(postgres, olderThan(retention.detailDays))
    if (whole.length > 0)
      log.info('Deleted old telemetry', { before: dayOf(endOf(whole)), bytes: sizeOf(whole) })
    if (early.length > 0) {
      const deletion = { before: endOf(early), bytes: sizeOf(early) }
      log.warn('The disk is nearly full, so days were deleted that the settings would have kept', {
        ...deletion,
        before: dayOf(deletion.before),
        disk,
      })
      await saveEarlyDeletion(postgres, deletion)
    }
    const { freeBytes, stopBytes } = await diskOf(clickhouse)
    if (freeBytes < stopBytes)
      log.error('The disk is full, so nothing new is stored. Free some space on this machine', {
        freeBytes,
        neededBytes: stopBytes,
      })
    else if (freeBytes - stopBytes > SPARE_BYTES) await spareSpace?.take()
  },
})
