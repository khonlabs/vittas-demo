import {
  ComparedDeploysSchema,
  DeployDetailSchema,
  DeploySchema,
  InsightSchema,
  ScopeQuerySchema,
} from '@vittas/contracts'
import { windowOf } from '@vittas/core'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { NotFoundError } from '../errors'
import { guards } from '../guards'
import { comparedDeploysOf, deployDetailOf, listDeploys } from '../queries/deploys'
import { insightsOf } from '../queries/insights'

/** What a deploy did to the requests that pass through its service. */
export const deploys = (context: Context) =>
  new Elysia({ name: 'deploys', prefix: '/projects/:project' })
    .use(guards(context))
    .get(
      '/insights',
      { project: true, query: ScopeQuerySchema, response: z.array(InsightSchema) },
      ({ project, query }) =>
        insightsOf(context, project, { ...windowOf(query.range), service: query.service }),
    )
    .get(
      '/deploys',
      {
        project: true,
        query: ScopeQuerySchema.pick({ service: true }),
        response: z.array(DeploySchema),
      },
      ({ project, query }) => listDeploys(context.postgres, project.id, query.service),
    )
    .get(
      '/deploys/compared',
      {
        project: true,
        query: ScopeQuerySchema.pick({ service: true }),
        response: ComparedDeploysSchema,
      },
      ({ project, query }) => comparedDeploysOf(context, project, query.service),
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
