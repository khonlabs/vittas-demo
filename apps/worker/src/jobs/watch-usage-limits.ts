import { usageByDay } from '@vittas/clickhouse'
import { estimateMonth, monthOf, reachedPercent, usageOfMonth } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { queueDeliveries } from '../deliveries'
import { each } from '../each'
import type { Job, JobContext } from '../job'

const { usageNotice } = schema

const limitsToWatch = (postgres: Database) =>
  postgres.query.usageLimit.findMany({
    where: { destinations: true },
    with: {
      organization: {
        columns: { id: true, name: true },
        with: { projects: { columns: { id: true } } },
      },
    },
  })

type Limit = Awaited<ReturnType<typeof limitsToWatch>>[number]

async function watchLimit(
  { postgres, clickhouse }: JobContext,
  { organization: { projects, ...organization }, limitBytes, percents }: Limit,
) {
  const now = Date.now()
  const month = monthOf(now)
  const days = await usageByDay(
    clickhouse,
    projects.map((project) => project.id),
  )
  const usedBytes = usageOfMonth(days, month).bytes
  const percent = reachedPercent(usedBytes, limitBytes, percents)
  if (percent === null) return
  const reached = { month, percent, limitBytes }
  const told = await postgres.query.usageNotice.findFirst({
    where: { organizationId: organization.id, month, limitBytes, percent: { gte: percent } },
  })
  if (told) return
  const notice = {
    event: 'usage' as const,
    test: false,
    organization,
    ...reached,
    usedBytes,
    estimatedBytes: estimateMonth(days, now),
  }
  await postgres.transaction(async (tx) => {
    const [saved] = await tx
      .insert(usageNotice)
      .values({ organizationId: organization.id, ...reached, notice })
      .onConflictDoNothing()
      .returning({ id: usageNotice.id })
    if (saved)
      await queueDeliveries(tx, { usageNoticeId: saved.id, organizationId: organization.id }, new Date(now))
  })
}

/**
 * Queues a message when an organization reaches a share of its monthly limit that it wants to know about.
 * Each share is told once a month. When several are reached at once, only the highest is worth a message.
 */
export const watchUsageLimits: Job = {
  name: 'watch-usage-limits',
  everyMs: 60_000,
  run: async (context) =>
    each(context, await limitsToWatch(context.postgres), {
      work: (limit) => watchLimit(context, limit),
      failure: 'Watching a monthly limit failed',
      about: ({ organization }) => ({ organizationId: organization.id }),
    }),
}
