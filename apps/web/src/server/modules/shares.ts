import { SharedPageSchema, ShareInputSchema, ShareLinkSchema } from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import { listShares, share, sharedPageOf, stopSharing } from '../queries/shares'

const ShareParamsSchema = z.object({ project: z.string(), share: z.uuid() })

/** Links that open one page for anyone who has them. Admins create and delete them, and reading one needs no sign-in. */
export const shares = (context: Context) =>
  new Elysia({ name: 'shares' })
    .use(guards(context))
    .get('/shared/:token', { response: SharedPageSchema }, ({ params }) =>
      sharedPageOf(context, params.token),
    )
    .get(
      '/projects/:project/shares',
      { project: 'admin', response: z.array(ShareLinkSchema) },
      ({ project }) => listShares(context, project.id),
    )
    .post(
      '/projects/:project/shares',
      { project: true, body: ShareInputSchema, response: ShareLinkSchema },
      ({ project, body, user }) => share(context, project.id, body, user),
    )
    .delete(
      '/projects/:project/shares/:share',
      { project: true, params: ShareParamsSchema },
      async ({ project, params, status }) => {
        await stopSharing(context.postgres, project.id, params.share)
        return status(204)
      },
    )
