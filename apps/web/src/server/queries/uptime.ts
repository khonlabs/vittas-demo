import type { UptimeCheck, UptimeCheckInput, UptimeSlot } from '@vitthas/contracts'
import { type Database, schema } from '@vitthas/postgres'
import { and, avg, count, eq, gte, inArray, sql } from 'drizzle-orm'

const { uptimeCheck, uptimeResult } = schema

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Twice the longest interval, so a slot is only empty when checks were really missing */
const SLOT_MS = 30 * MINUTE
const SLOTS = DAY / SLOT_MS

const failed = sql<number>`count(*) filter (where not ${uptimeResult.up})`.mapWith(Number)

/** The slot that a result is in, counted from the epoch */
const slotNumber =
  sql<number>`floor(extract(epoch from ${uptimeResult.checkedAt}) / ${sql.raw(String(SLOT_MS / 1000))})`
    .mapWith(Number)
    .as('slot')

const slotsOf = (postgres: Database, checkIds: string[], from: number) =>
  postgres
    .select({
      checkId: uptimeResult.checkId,
      slot: slotNumber,
      checks: count(),
      failed,
      durationMs: avg(uptimeResult.durationMs).mapWith(Number),
    })
    .from(uptimeResult)
    .where(and(inArray(uptimeResult.checkId, checkIds), gte(uptimeResult.checkedAt, new Date(from))))
    .groupBy(uptimeResult.checkId, sql`slot`)

/** Over everything that is kept */
const totalsOf = (postgres: Database, checkIds: string[]) =>
  postgres
    .select({ checkId: uptimeResult.checkId, checks: count(), failed })
    .from(uptimeResult)
    .where(inArray(uptimeResult.checkId, checkIds))
    .groupBy(uptimeResult.checkId)

/** The project's checks in the order they were added, each with its last 24 hours. */
export async function listUptime(
  postgres: Database,
  projectId: string,
  now = Date.now(),
): Promise<UptimeCheck[]> {
  const checks = await postgres.query.uptimeCheck.findMany({
    where: { projectId },
    orderBy: { createdAt: 'asc' },
    with: { results: { orderBy: { checkedAt: 'desc' }, limit: 1 } },
  })
  if (checks.length === 0) return []
  const ids = checks.map((check) => check.id)
  const first = Math.floor(now / SLOT_MS) - SLOTS + 1
  const [slots, totals] = await Promise.all([
    slotsOf(postgres, ids, first * SLOT_MS),
    totalsOf(postgres, ids),
  ])
  return checks.map(({ id, url, intervalMinutes, downSince, results: [latest] }) => {
    const total = totals.find((row) => row.checkId === id)
    const own = new Map(slots.filter((row) => row.checkId === id).map((row) => [row.slot, row]))
    return {
      id,
      url,
      intervalMinutes,
      downSince: downSince?.getTime() ?? null,
      latest: latest
        ? {
            checkedAt: latest.checkedAt.getTime(),
            up: latest.up,
            statusCode: latest.statusCode,
            durationMs: latest.durationMs,
            error: latest.error,
          }
        : null,
      uptime: total ? 1 - total.failed / total.checks : null,
      slots: Array.from({ length: SLOTS }, (_, index): UptimeSlot => {
        const { checks = 0, failed = 0, durationMs = null } = own.get(first + index) ?? {}
        return { ts: (first + index) * SLOT_MS, checks, failed, durationMs }
      }),
    }
  })
}

/** Returns `false` when the project already checks this address. */
export async function addUptimeCheck(
  postgres: Database,
  projectId: string,
  userId: string,
  input: UptimeCheckInput,
) {
  const added = await postgres
    .insert(uptimeCheck)
    .values({ ...input, projectId, createdBy: userId })
    .onConflictDoNothing()
    .returning({ id: uptimeCheck.id })
  return added.length > 0
}

/** Also deletes its results. Returns `false` when the project has no such check. */
export async function deleteUptimeCheck(postgres: Database, projectId: string, id: string) {
  const deleted = await postgres
    .delete(uptimeCheck)
    .where(and(eq(uptimeCheck.id, id), eq(uptimeCheck.projectId, projectId)))
    .returning({ id: uptimeCheck.id })
  return deleted.length > 0
}
