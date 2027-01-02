import {
  BreakdownQuerySchema,
  BreakdownSchema,
  OverviewSchema,
  PointsSchema,
  RequestsPageSchema,
  RequestsQuerySchema,
  RouteDetailSchema,
  RouteNamesQuerySchema,
  RouteRefSchema,
  RoutesQuerySchema,
  RoutesSchema,
  ScopeQuerySchema,
  ServiceMapSchema,
  SituationSchema,
  TimelineQuerySchema,
  TimelineSchema,
  TimeSpentSchema,
  TraceDetailSchema,
  TrafficSchema,
} from '@vittas/contracts'
import { windowOf } from '@vittas/core'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { NotFoundError } from '../errors'
import { guards } from '../guards'
import { breakdownOf } from '../queries/breakdown'
import { namedRoutes, routeNamesIn } from '../queries/catalog'
import { deploysDuring } from '../queries/deploys'
import { overviewOf } from '../queries/overview'
import { bucketsOf, pageOf, pointsOf, selectRequests, trafficOf } from '../queries/requests'
import { listRoutes, routeDetailOf } from '../queries/routes'
import { serviceMapOf } from '../queries/service-map'
import { situationNow } from '../queries/situation'
import { timeSpentOf } from '../queries/time-by-layer'
import { traceOf } from '../queries/trace'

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
      '/situation',
      // It is about now, whatever period a page shows
      { project: true, query: ScopeQuerySchema.omit({ range: true }), response: SituationSchema },
      ({ project, query }) => situationNow(context, project, query),
    )
    .get(
      '/service-map',
      {
        project: true,
        query: ScopeQuerySchema.pick({ range: true, environment: true }),
        response: ServiceMapSchema,
      },
      ({ project, query }) => serviceMapOf(clickhouse, project.id, query),
    )
    .get(
      '/timeline',
      { project: true, query: TimelineQuerySchema, response: TimelineSchema },
      async ({ project, query }) => {
        const window = windowOf(query.range)
        const [buckets, deploys] = await Promise.all([
          selectRequests(clickhouse, project, query, window).then((rows) => bucketsOf(rows, window)),
          deploysDuring(postgres, project.id, window, query),
        ])
        return { buckets, bucketMs: window.bucketMs, completeUntil: window.completeUntil, deploys }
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
      { project: true, query: TimelineQuerySchema, response: TrafficSchema },
      ({ project, query: { range, ...selection } }) =>
        trafficOf(clickhouse, project, selection, windowOf(range)),
    )
    .get(
      '/time-spent',
      { project: true, query: TimelineQuerySchema, response: TimeSpentSchema },
      async ({ project, query }) => {
        const window = windowOf(query.range)
        return timeSpentOf(clickhouse, await selectRequests(clickhouse, project, query, window), window)
      },
    )
    .get(
      '/breakdown',
      { project: true, query: BreakdownQuerySchema, response: BreakdownSchema },
      ({ project, query }) => breakdownOf(context, project, query),
    )
    .get(
      '/requests',
      { project: true, query: RequestsQuerySchema, response: RequestsPageSchema },
      async ({ project, query }) =>
        pageOf(await selectRequests(clickhouse, project, query, windowOf(query.range)), query),
    )
    .get(
      '/routes',
      { project: true, query: RoutesQuerySchema, response: RoutesSchema },
      ({ project, query }) => listRoutes(clickhouse, project, query),
    )
    .get(
      '/route-names',
      { project: true, query: RouteNamesQuerySchema, response: z.array(RouteRefSchema) },
      ({ project, query }) => routeNamesIn(clickhouse, project.id, query),
    )
    .get('/route-names/:route', { project: true, response: RouteRefSchema }, async ({ project, params }) => {
      const [route] = await namedRoutes(clickhouse, project.id, [params.route])
      if (!route) throw new NotFoundError()
      return route
    })
    .get(
      '/routes/:route',
      {
        project: true,
        query: ScopeQuerySchema.pick({ range: true, environment: true }),
        response: RouteDetailSchema,
      },
      async ({ project, params, query }) => {
        const detail = await routeDetailOf(clickhouse, project, params.route, query)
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
