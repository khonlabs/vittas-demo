import {
  ExploreQuerySchema,
  ExploreSchema,
  OverviewSchema,
  PointsSchema,
  RequestsPageSchema,
  RequestsQuerySchema,
  RouteDetailSchema,
  RouteStatsSchema,
  ScopeQuerySchema,
  ServiceMapSchema,
  TimelineQuerySchema,
  TimelineSchema,
  TimeSpentSchema,
  TraceDetailSchema,
  TrafficSchema,
} from '@vitthas/contracts'
import { windowOf } from '@vitthas/core'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { NotFoundError } from '../errors'
import { guards } from '../guards'
import { deploysDuring } from '../queries/deploys'
import { exploreOf } from '../queries/explore'
import { overviewOf } from '../queries/overview'
import { bucketsOf, pageOf, pointsOf, selectRequests, timeSpentOf, trafficOf } from '../queries/requests'
import { listRoutes, routeDetailOf } from '../queries/routes'
import { serviceMapOf } from '../queries/service-map'
import { traceOf } from '../queries/trace'
import { selectedWindow } from '../queries/window'

export const telemetry = (context: Context) => {
  const { clickhouse, postgres } = context
  return new Elysia({ name: 'telemetry', prefix: '/projects/:project' })
    .use(guards(context))
    .get(
      '/overview',
      { project: true, query: ScopeQuerySchema, response: OverviewSchema },
      ({ project, query }) => overviewOf(clickhouse, project, query),
    )
    .get(
      '/service-map',
      { project: true, query: ScopeQuerySchema.pick({ range: true }), response: ServiceMapSchema },
      ({ project, query }) => serviceMapOf(clickhouse, project.id, query.range),
    )
    .get(
      '/timeline',
      { project: true, query: TimelineQuerySchema, response: TimelineSchema },
      async ({ project, query }) => {
        const window = windowOf(query.range)
        const [buckets, deploys] = await Promise.all([
          selectRequests(clickhouse, project, query, window).then((rows) => bucketsOf(rows, window)),
          deploysDuring(postgres, project.id, window, query.service),
        ])
        return { buckets, bucketMs: window.bucketMs, deploys }
      },
    )
    .get(
      '/points',
      { project: true, query: TimelineQuerySchema, response: PointsSchema },
      async ({ project, query }) =>
        pointsOf(await selectRequests(clickhouse, project, query, windowOf(query.range))),
    )
    .get(
      '/traffic',
      { project: true, query: ScopeQuerySchema, response: TrafficSchema },
      async ({ project, query }) => {
        const window = windowOf(query.range)
        return trafficOf(await selectRequests(clickhouse, project, query, window), window)
      },
    )
    .get(
      '/time-spent',
      { project: true, query: TimelineQuerySchema, response: TimeSpentSchema },
      async ({ project, query }) => {
        const window = windowOf(query.range)
        return timeSpentOf(await selectRequests(clickhouse, project, query, window), window)
      },
    )
    .get(
      '/explore',
      { project: true, query: ExploreQuerySchema, response: ExploreSchema },
      ({ project, query }) => exploreOf(context, project, query),
    )
    .get(
      '/requests',
      { project: true, query: RequestsQuerySchema, response: RequestsPageSchema },
      async ({ project, query }) => {
        const window = selectedWindow(query)
        return pageOf(await selectRequests(clickhouse, project, query, window), query)
      },
    )
    .get(
      '/routes',
      { project: true, query: ScopeQuerySchema, response: z.array(RouteStatsSchema) },
      ({ project, query }) => listRoutes(clickhouse, project, query),
    )
    .get(
      '/routes/:route',
      { project: true, query: ScopeQuerySchema.pick({ range: true }), response: RouteDetailSchema },
      async ({ project, params, query }) => {
        const detail = await routeDetailOf(clickhouse, project, params.route, query.range)
        if (!detail) throw new NotFoundError()
        return detail
      },
    )
    .get('/traces/:trace', { project: true, response: TraceDetailSchema }, async ({ project, params }) => {
      const trace = await traceOf(context, project.id, params.trace)
      if (!trace) throw new NotFoundError()
      return trace
    })
}
