import { MonthSchema, UsageLimitSchema, UsageLimitStateSchema, UsageSchema } from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import { readUsageLimit, removeUsageLimit, saveUsageLimit, usageOf } from '../queries/usage'

/** How much an organization stores in a month, and the limit it set itself. The worker sends the messages. */
export const usage = (context: Context) => {
  const { postgres } = context
  return new Elysia({ name: 'usage', prefix: '/organizations/:organization/usage' })
    .use(guards(context))
    .get(
      '/',
      {
        organization: 'member',
        query: z.object({ month: MonthSchema.optional() }),
        response: UsageSchema,
      },
      ({ organizationId, query }) => usageOf(context, organizationId, query.month),
    )
    .get('/limit', { organization: 'admin', response: UsageLimitStateSchema }, ({ organizationId }) =>
      readUsageLimit(postgres, organizationId),
    )
    .put(
      '/limit',
      { organization: 'admin', body: UsageLimitSchema },
      async ({ organizationId, body, status }) => {
        await saveUsageLimit(postgres, organizationId, body)
        return status(204)
      },
    )
    .delete('/limit', { organization: 'admin' }, async ({ organizationId, status }) => {
      await removeUsageLimit(postgres, organizationId)
      return status(204)
    })
}
