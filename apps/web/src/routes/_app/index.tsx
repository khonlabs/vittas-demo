import { createFileRoute } from '@tanstack/react-router'
import { OverviewPage } from '~/features/overview/overview-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { PanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/')({
  staticData: { scope: { range: true, service: true } },
  validateSearch: PanelSearchSchema,
  loaderDeps: ({ search }) => scopeOf(search),
  loader: ({ context: { queryClient }, deps, cause }) =>
    awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.overview(deps)),
      // Parts of the page. It still opens if one of them fails to load.
      queryClient.prefetchQuery(queries.traffic(deps)),
      queryClient.prefetchQuery(queries.timeline(deps)),
      queryClient.prefetchQuery(queries.serviceMap(deps)),
      // The map shows every service, also when the rest of the page is about one
      queryClient.prefetchQuery(queries.overview({ ...deps, service: 'all' })),
      queryClient.prefetchQuery(queries.issues(deps.project)),
      queryClient.prefetchQuery(queries.insights(deps)),
      queryClient.prefetchQuery(queries.issues(deps.project, deps.service)),
      queryClient.prefetchQuery(queries.errors(deps.project)),
      queryClient.prefetchQuery(queries.firingAlerts(deps.project)),
      queryClient.prefetchQuery(queries.uptime(deps.project)),
    ),
  head: () => ({ meta: [{ title: 'Overview | Vittas' }] }),
  component: OverviewPage,
})
