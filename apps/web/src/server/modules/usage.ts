import { sendUsageNotice } from '@vitthas/alerts'
import {
  AlertTargetSchema,
  EmailSetting,
  MonthSchema,
  UsageLimitSchema,
  UsageLimitStateSchema,
  UsageSchema,
} from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import { readUsageLimit, removeUsageLimit, saveUsageLimit, usageOf } from '../queries/usage'
import { confirmDelivery, sampleUsageNotice } from '../test-message'

/** How much an organization stores in a month, and the limit it set itself. The worker sends the messages. */
export const usage = (context: Context) => {
  const { postgres, settings, publicUrl } = context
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
    .get(
      '/limit',
      { organization: 'owner', response: UsageLimitStateSchema },
      async ({ organizationId }) => ({
        ...(await readUsageLimit(postgres, organizationId)),
        channels: { email: (await settings.read(EmailSetting)) !== null },
      }),
    )
    .put(
      '/limit',
      { organization: 'owner', body: UsageLimitSchema },
      async ({ organizationId, body, status }) => {
        await saveUsageLimit(postgres, organizationId, body)
        return status(204)
      },
    )
    .delete('/limit', { organization: 'owner' }, async ({ organizationId, status }) => {
      await removeUsageLimit(postgres, organizationId)
      return status(204)
    })
    .post(
      '/limit/test',
      { organization: 'owner', body: AlertTargetSchema },
      async ({ organizationId, body, status }) => {
        const [organization, email] = await Promise.all([
          postgres.query.organization.findFirst({
            where: { id: organizationId },
            columns: { id: true, name: true },
          }),
          settings.read(EmailSetting),
        ])
        await confirmDelivery(
          context,
          sendUsageNotice(body, crypto.randomUUID(), sampleUsageNotice(organization!), { email, publicUrl }),
        )
        return status(204)
      },
    )
}
