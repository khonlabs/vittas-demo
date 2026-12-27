import { UPTIME_DAYS } from '@vitthas/core'
import { type Database, schema } from '@vitthas/postgres'
import { and, eq, lt } from 'drizzle-orm'
import type { Job } from '../job'
import { probe } from '../probe'

const { uptimeCheck, uptimeResult } = schema

const MINUTE = 60_000
const KEEP_MS = UPTIME_DAYS * 24 * 60 * MINUTE
/** Waiting for an answer costs little, but every check opens a connection of its own */
const AT_ONCE = 50

type Check = typeof uptimeCheck.$inferSelect

async function checkOne(postgres: Database, check: Check, signal: AbortSignal) {
  const { checkedAt: startedAt, ...result } = await probe(check.url, { signal })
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
  everyMs: 5_000,
  async run({ postgres, signal }) {
    const due = await postgres.query.uptimeCheck.findMany({
      where: { nextCheckAt: { lte: new Date() } },
      orderBy: { nextCheckAt: 'asc' },
      limit: AT_ONCE,
    })
    await Promise.all(due.map((check) => checkOne(postgres, check, signal)))
  },
}
