import {
  AlertConditionSchema,
  AlertInputSchema,
  AlertPreviewSchema,
  AlertRuleSchema,
} from '@vittas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import { previewAlert } from '../queries/alert-past'
import {
  countFiring,
  createAlert,
  deleteAlert,
  listAlerts,
  setAlertEnabled,
  updateAlert,
} from '../queries/alerts'

const AlertParamsSchema = z.object({ project: z.string(), alert: z.uuid() })

/**
 * The alert rules that watch a project, which are its own and those for all projects of the organization.
 * The worker evaluates and sends them. This manages the rules and shows the results.
 */
export const alerts = (context: Context) => {
  const { postgres } = context
  return new Elysia({ name: 'alerts', prefix: '/projects/:project/alerts' })
    .use(guards(context))
    .get('/', { project: true, response: z.array(AlertRuleSchema) }, ({ project }) =>
      listAlerts(context, project),
    )
    .post('/', { project: true, body: AlertInputSchema }, async ({ project, user, body, status }) => {
      await createAlert(postgres, project, user.id, body)
      return status(204)
    })
    .get('/firing', { project: true, response: z.object({ count: z.number() }) }, async ({ project }) => ({
      count: await countFiring(postgres, project.id),
    }))
    .post(
      '/preview',
      { project: true, body: AlertConditionSchema, response: AlertPreviewSchema },
      ({ project, body }) => previewAlert(context, project, body),
    )
    .put(
      '/:alert',
      { project: true, params: AlertParamsSchema, body: AlertInputSchema },
      async ({ project, params, body, status }) => {
        await updateAlert(postgres, project, params.alert, body)
        return status(204)
      },
    )
    .patch(
      '/:alert',
      { project: true, params: AlertParamsSchema, body: z.object({ enabled: z.boolean() }) },
      async ({ project, params, body, status }) => {
        await setAlertEnabled(postgres, project, params.alert, body.enabled)
        return status(204)
      },
    )
    .delete('/:alert', { project: true, params: AlertParamsSchema }, async ({ project, params, status }) => {
      await deleteAlert(postgres, project, params.alert)
      return status(204)
    })
}
