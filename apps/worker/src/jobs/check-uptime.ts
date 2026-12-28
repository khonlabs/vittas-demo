import { UPTIME_DAYS } from '@vittas/core'
import { type Database, ownedByOperator, schema } from '@vittas/postgres'
import { outbound } from '@vittas/runtime'
import { and, eq, lt } from 'drizzle-orm'
import type { Job } from '../job'
import { probe } from '../probe'
import { workThrough } from '../work-through'

const { uptimeCheck, uptimeResult } = schema

const MINUTE = 60_000
const KEEP_MS = UPTIME_DAYS * 24 * 60 * MINUTE
const EVERY_MS = 5_000
/** Waiting for an answer costs little, but every check opens a connection of its own */
const AT_ONCE = 200
/** When everything of one organization is down, its checks take long and leave these places for the others */
const AT_ONCE_PER_ORGANIZATION = 50

const dueChecks = (postgres: Database) =>
  postgres.query.uptimeCheck.findMany({
    where: { nextCheckAt: { lte: new Date() } },
    with: { project: { columns: { organizationId: true } } },
    orderBy: { nextCheckAt: 'asc' },
  })
type Check = Awaited<ReturnType<typeof dueChecks>>[number]

async function checkOne(postgres: Database, check: Check, signal: AbortSignal) {
  const isTrusted = await ownedByOperator(postgres, check.project.organizationId)
  const { checkedAt: startedAt, ...result } = await probe(check.url, { signal, fetch: outbound(isTrusted) })
  const checkedAt = new Date(startedAt)
  const intervalMs = check.intervalMinutes * MINUTE
  const planned = check.nextCheckAt.getTime() + intervalMs
  await postgres.transaction(async (tx) => {
    const saved = await tx
      .update(uptimeCheck)
      .set({
        // After a break, checks that were missed are not made up for
        nextCheckAt: new Date(planned > Date.now() ? planned : Date.now() + intervalMs),
        downSince: result.up ? null : (check.downSince ?? checkedAt),
      })
      .where(eq(uptimeCheck.id, check.id))
      .returning({ id: uptimeCheck.id })
    // Deleted while it was waiting for the answer
    if (saved.length === 0) return
    await tx.insert(uptimeResult).values({ checkId: check.id, checkedAt, ...result })
    await tx
      .delete(uptimeResult)
      .where(
        and(eq(uptimeResult.checkId, check.id), lt(uptimeResult.checkedAt, new Date(startedAt - KEEP_MS))),
      )
  })
}

/** Calls every address that is due and saves how it went. When the worker stops halfway, the next run checks again. */
export const checkUptime: Job = {
  name: 'check-uptime',
  everyMs: EVERY_MS,
  run: ({ postgres, signal }) =>
    workThrough({
      due: () => dueChecks(postgres),
      work: (check) => checkOne(postgres, check, signal),
      atOnce: AT_ONCE,
      groupOf: ({ project }) => project.organizationId,
      atOncePerGroup: AT_ONCE_PER_ORGANIZATION,
      everyMs: EVERY_MS,
      signal,
    }),
}
