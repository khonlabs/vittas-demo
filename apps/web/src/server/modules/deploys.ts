import { ComparedDeploysSchema, DeployDetailSchema, DeploySchema, ScopeQuerySchema } from '@vittas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { NotFoundError } from '../errors'
import { guards } from '../guards'
import { comparedDeploysOf, deployDetailOf, listDeploys } from '../queries/deploys'

/** What a deploy did to the requests that pass through its service. */
export const deploys = (context: Context) =>
  new Elysia({ name: 'deploys', prefix: '/projects/:project' })
    .use(guards(context))
    .get(
      '/deploys',
      {
        project: true,
        query: ScopeQuerySchema.omit({ range: true }),
        response: z.array(DeploySchema),
      },
      ({ project, query }) => listDeploys(context.postgres, project.id, query),
    )
    .get(
      '/deploys/compared',
      {
        project: true,
        query: ScopeQuerySchema.omit({ range: true }),
        response: ComparedDeploysSchema,
      },
      ({ project, query }) => comparedDeploysOf(context, project, query),
    )
    .get(
      '/deploys/:deploy',
      {
        project: true,
        params: z.object({ project: z.string(), deploy: z.uuid() }),
        response: DeployDetailSchema,
      },
      async ({ project, params }) => {
        const detail = await deployDetailOf(context, project, params.deploy)
        if (!detail) throw new NotFoundError()
        return detail
      },
    )
