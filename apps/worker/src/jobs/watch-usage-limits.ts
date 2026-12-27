import { usageByDay } from '@vitthas/clickhouse'
import { estimateMonth, monthOf, reachedPercent, usageOfMonth } from '@vitthas/core'
import { type Database, schema } from '@vitthas/postgres'
import { queueDeliveries } from '../deliveries'
import type { Job } from '../job'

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

/**
 * Queues a message when an organization reaches a share of its monthly limit that it wants to know about.
 * Each share is told once a month. When several are reached at once, only the highest is worth a message.
 */
export const watchUsageLimits: Job = {
  name: 'watch-usage-limits',
  everyMs: 60_000,
  async run({ postgres, clickhouse }) {
    const now = Date.now()
    const month = monthOf(now)
    for (const { organization, limitBytes, percents } of await limitsToWatch(postgres)) {
      const { projects, ...about } = organization
      const days = await usageByDay(
        clickhouse,
        projects.map((project) => project.id),
      )
      const usedBytes = usageOfMonth(days, month).bytes
      const percent = reachedPercent(usedBytes, limitBytes, percents)
      if (percent === null) continue
      const told = await postgres.query.usageNotice.findFirst({
        where: { organizationId: organization.id, month, limitBytes, percent: { gte: percent } },
      })
      if (told) continue
      const estimatedBytes = estimateMonth(days, now)
      await postgres.transaction(async (tx) => {
        const [told] = await tx
          .insert(usageNotice)
          .values({
            organizationId: organization.id,
            month,
            limitBytes,
            percent,
            notice: {
              event: 'usage',
              test: false,
              organization: about,
              month,
              percent,
              usedBytes,
              limitBytes,
              estimatedBytes,
            },
          })
          .onConflictDoNothing()
          .returning({ id: usageNotice.id })
        if (told)
          await queueDeliveries(
            tx,
            { usageNoticeId: told.id, organizationId: organization.id },
            new Date(now),
          )
      })
    }
  },
}
