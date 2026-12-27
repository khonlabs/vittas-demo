import {
  MonthSchema,
  OrganizationUsageSchema,
  ProjectUsageSchema,
  UsageLimitSchema,
  UsageLimitStateSchema,
} from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import {
  organizationUsage,
  projectUsage,
  readUsageLimit,
  removeUsageLimit,
  saveUsageLimit,
} from '../queries/usage'

const UsageQuerySchema = z.object({ month: MonthSchema.optional() })

/** How much a project or a whole organization stores in a month, and the limit an organization set itself. The worker sends the messages. */
export const usage = (context: Context) => {
  const { postgres } = context
  return new Elysia({ name: 'usage' })
    .use(guards(context))
    .get(
      '/projects/:project/usage',
      { project: true, query: UsageQuerySchema, response: ProjectUsageSchema },
      ({ project, query }) => projectUsage(context, project, query.month),
    )
    .get(
      '/organizations/:organization/usage',
      { organization: 'member', query: UsageQuerySchema, response: OrganizationUsageSchema },
      ({ organizationId, query }) => organizationUsage(context, organizationId, query.month),
    )
    .get(
      '/organizations/:organization/usage/limit',
      { organization: 'admin', response: UsageLimitStateSchema },
      ({ organizationId }) => readUsageLimit(postgres, organizationId),
    )
    .put(
      '/organizations/:organization/usage/limit',
      { organization: 'admin', body: UsageLimitSchema },
      async ({ organizationId, body, status }) => {
        await saveUsageLimit(postgres, organizationId, body)
        return status(204)
      },
    )
    .delete(
      '/organizations/:organization/usage/limit',
      { organization: 'admin' },
      async ({ organizationId, status }) => {
        await removeUsageLimit(postgres, organizationId)
        return status(204)
      },
    )
}
