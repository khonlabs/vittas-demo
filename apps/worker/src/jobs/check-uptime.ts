import type { UptimeResult } from '@vittas/contracts'
import { isDown, UPTIME_DAYS } from '@vittas/core'
import { type Database, ownedByOperator, schema } from '@vittas/postgres'
import { outbound } from '@vittas/runtime'
import { and, eq, lt } from 'drizzle-orm'
import type { Job, JobContext } from '../job'
import { createOnlineCheck } from '../online-check'
import { probe } from '../probe'
import { workThrough } from '../work-through'

const { uptimeCheck, uptimeResult } = schema

const SECOND = 1000
const MINUTE = 60 * SECOND
const KEEP_MS = UPTIME_DAYS * 24 * 60 * MINUTE
const EVERY_MS = 5 * SECOND
/** From the start of a failed check to the next one. Most apps that restart are back by then, and a real outage is told soon after. */
const AGAIN_AFTER_MS = 30 * SECOND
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

/** After a break, checks that were missed are not made up for */
function nextInterval({ nextCheckAt, intervalMinutes }: Check) {
  const intervalMs = intervalMinutes * MINUTE
  const planned = nextCheckAt.getTime() + intervalMs
  return planned > Date.now() ? planned : Date.now() + intervalMs
}

const save = (postgres: Database, check: Check, { checkedAt, ...result }: UptimeResult) =>
  postgres.transaction(async (tx) => {
    const before = await tx.query.uptimeResult.findFirst({
      where: { checkId: check.id },
      orderBy: { checkedAt: 'desc' },
    })
    const down = isDown(
      { checkedAt, up: result.up },
      before && { checkedAt: before.checkedAt.getTime(), up: before.up },
    )
    const isUnsure = !result.up && !down
    const saved = await tx
      .update(uptimeCheck)
      .set({
        nextCheckAt: new Date(isUnsure ? checkedAt + AGAIN_AFTER_MS : nextInterval(check)),
        downSince: result.up ? null : (check.downSince ?? (down ? before!.checkedAt : null)),
      })
      .where(eq(uptimeCheck.id, check.id))
      .returning({ id: uptimeCheck.id })
    // Deleted while it was waiting for the answer
    if (saved.length === 0) return
    await tx.insert(uptimeResult).values({ checkId: check.id, checkedAt: new Date(checkedAt), ...result })
    await tx
      .delete(uptimeResult)
      .where(
        and(eq(uptimeResult.checkId, check.id), lt(uptimeResult.checkedAt, new Date(checkedAt - KEEP_MS))),
      )
  })

async function checkOne(
  { postgres, signal }: JobContext,
  check: Check,
  isOnlineFor: ReturnType<typeof createOnlineCheck>,
) {
  const mayReachPrivate = await ownedByOperator(postgres, check.project.organizationId)
  const result = await probe(check.url, { signal, fetch: outbound(mayReachPrivate) })
  const counts = result.statusCode !== null || (await isOnlineFor(check, mayReachPrivate))
  // Nobody can tell whether the address or the worker was the one that stopped
  signal.throwIfAborted()
  if (counts) return save(postgres, check, result)
  await postgres
    .update(uptimeCheck)
    .set({ nextCheckAt: new Date(result.checkedAt + AGAIN_AFTER_MS) })
    .where(eq(uptimeCheck.id, check.id))
}

/** Calls every address that is due and saves how it went. When the worker stops halfway, the next run checks again. */
export const checkUptime: Job = {
  name: 'check-uptime',
  everyMs: EVERY_MS,
  run(context) {
    const isOnlineFor = createOnlineCheck(context)
    return workThrough({
      due: () => dueChecks(context.postgres),
      work: (check) => checkOne(context, check, isOnlineFor),
      atOnce: AT_ONCE,
      limits: [{ groupOf: ({ project }) => project.organizationId, atOnce: AT_ONCE_PER_ORGANIZATION }],
      everyMs: EVERY_MS,
      signal: context.signal,
      doneUntil: context.doneUntil,
    })
  },
}
