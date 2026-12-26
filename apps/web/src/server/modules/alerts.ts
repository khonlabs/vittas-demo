import { sendAlert } from '@vitthas/alerts'
import {
  AlertChannelsSchema,
  AlertConditionSchema,
  AlertInputSchema,
  AlertPreviewSchema,
  type AlertRule,
  AlertRuleSchema,
  AlertTargetSchema,
  EmailSetting,
  isAtLeast,
} from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { NotFoundError } from '../errors'
import { guards } from '../guards'
import {
  countFiring,
  createAlert,
  deleteAlert,
  listAlerts,
  previewAlert,
  setAlertEnabled,
  updateAlert,
} from '../queries/alerts'
import { confirmDelivery, sampleNotice } from '../test-message'

const AlertParamsSchema = z.object({ project: z.string(), alert: z.uuid() })

/** Whoever has the URL of a webhook can post to it, so members only see where it leads. */
const withoutSecret = (rule: AlertRule): AlertRule =>
  rule.channel === 'webhook' ? { ...rule, target: new URL(rule.target).host } : rule

/** Alert rules. The worker evaluates and sends them. This manages the rules and shows the results. */
export const alerts = (context: Context) => {
  const { postgres, settings, publicUrl } = context
  return new Elysia({ name: 'alerts', prefix: '/projects/:project/alerts' })
    .use(guards(context))
    .get('/', { project: true, response: z.array(AlertRuleSchema) }, async ({ project, role }) => {
      const rules = await listAlerts(context, project)
      return isAtLeast(role, 'admin') ? rules : rules.map(withoutSecret)
    })
    .post('/', { project: true, body: AlertInputSchema }, async ({ project, user, body, status }) => {
      await createAlert(postgres, project.id, user.id, body)
      return status(204)
    })
    .get('/firing', { project: true, response: z.object({ count: z.number() }) }, async ({ project }) => ({
      count: await countFiring(postgres, project.id),
    }))
    .get('/channels', { project: true, response: AlertChannelsSchema }, async () => ({
      email: (await settings.read(EmailSetting)) !== null,
    }))
    .post(
      '/preview',
      { project: true, body: AlertConditionSchema, response: AlertPreviewSchema },
      ({ project, body }) => previewAlert(context, project, body),
    )
    .post('/test', { project: true, body: AlertTargetSchema }, async ({ project, body, status }) => {
      const email = await settings.read(EmailSetting)
      await confirmDelivery(
        context,
        sendAlert(body, crypto.randomUUID(), sampleNotice(project), { email, publicUrl }),
      )
      return status(204)
    })
    .put(
      '/:alert',
      { project: true, params: AlertParamsSchema, body: AlertInputSchema },
      async ({ project, params, body, status }) => {
        if (!(await updateAlert(postgres, project.id, params.alert, body))) throw new NotFoundError()
        return status(204)
      },
    )
    .patch(
      '/:alert',
      { project: true, params: AlertParamsSchema, body: z.object({ enabled: z.boolean() }) },
      async ({ project, params, body, status }) => {
        if (!(await setAlertEnabled(postgres, project.id, params.alert, body.enabled)))
          throw new NotFoundError()
        return status(204)
      },
    )
    .delete('/:alert', { project: true, params: AlertParamsSchema }, async ({ project, params, status }) => {
      if (!(await deleteAlert(postgres, project.id, params.alert))) throw new NotFoundError()
      return status(204)
    })
}
