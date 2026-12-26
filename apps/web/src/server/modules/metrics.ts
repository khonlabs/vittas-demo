import {
  MetricDetailSchema,
  MetricQuerySchema,
  MetricSummarySchema,
  ScopeQuerySchema,
} from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { NotFoundError } from '../errors'
import { guards } from '../guards'
import { listMetrics, metricOf } from '../queries/metrics'

export const metrics = (context: Context) =>
  new Elysia({ name: 'metrics', prefix: '/projects/:project' })
    .use(guards(context))
    .get(
      '/metrics',
      { project: true, query: ScopeQuerySchema, response: z.array(MetricSummarySchema) },
      ({ project, query }) => listMetrics(context.clickhouse, project.id, query),
    )
    .get(
      '/metrics/:metric',
      { project: true, query: MetricQuerySchema, response: MetricDetailSchema },
      async ({ project, params, query }) => {
        const metric = await metricOf(context, project.id, params.metric, query)
        if (!metric) throw new NotFoundError()
        return metric
      },
    )
