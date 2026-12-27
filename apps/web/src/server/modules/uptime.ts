import { UptimeCheckInputSchema, UptimeCheckSchema } from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { AlreadyCheckedError, NotFoundError } from '../errors'
import { guards } from '../guards'
import { addUptimeCheck, deleteUptimeCheck, listUptime } from '../queries/uptime'

/** The addresses that the worker calls. This manages the list and shows how the checks went. */
export const uptime = (context: Context) => {
  const { postgres } = context
  return new Elysia({ name: 'uptime', prefix: '/projects/:project/uptime' })
    .use(guards(context))
    .get('/', { project: true, response: z.array(UptimeCheckSchema) }, ({ project }) =>
      listUptime(postgres, project.id),
    )
    .post('/', { project: true, body: UptimeCheckInputSchema }, async ({ project, user, body, status }) => {
      if (!(await addUptimeCheck(postgres, project.id, user.id, body))) throw new AlreadyCheckedError()
      return status(204)
    })
    .delete(
      '/:check',
      { project: true, params: z.object({ project: z.string(), check: z.uuid() }) },
      async ({ project, params, status }) => {
        if (!(await deleteUptimeCheck(postgres, project.id, params.check))) throw new NotFoundError()
        return status(204)
      },
    )
}
