import { createFileRoute, notFound } from '@tanstack/react-router'
import { RoutePage } from '~/features/traffic/route-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { MeasureSearchSchema, RequestPanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/routes/$routeId')({
  staticData: { scope: { range: true } },
  validateSearch: MeasureSearchSchema.extend(RequestPanelSearchSchema.shape),
  loaderDeps: ({ search }) => ({ ...scopeOf(search), service: 'all' }),
  loader: async ({ context: { queryClient }, params: { routeId }, deps, cause }) => {
    const projects = await queryClient.ensureQueryData(queries.projects())
    const route = projects.find((p) => p.slug === deps.project)?.routes.find((r) => r.id === routeId)
    if (!route) throw notFound()
    const filter = { route: routeId }
    await awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.route(deps.project, routeId, deps.range)),
      queryClient.ensureQueryData(queries.traffic(deps, filter)),
      queryClient.ensureQueryData(queries.timeline(deps, filter)),
    )
    return { title: `${route.method} ${route.path}` }
  },
  head: ({ loaderData }) => ({ meta: [{ title: `${loaderData?.title ?? 'Route'} | Vittas` }] }),
  component: RoutePage,
})
