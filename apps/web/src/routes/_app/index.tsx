import { createFileRoute } from '@tanstack/react-router'
import { OverviewPage } from '~/features/overview/overview-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { PanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/')({
  staticData: { scope: { environment: true, range: true, service: true } },
  validateSearch: PanelSearchSchema,
  loaderDeps: ({ search }) => scopeOf(search),
  loader: ({ context: { queryClient }, deps, cause }) => {
    // The map shows every service, also when the rest of the page is about one
    const everyService = { ...deps, service: 'all' }
    return awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.overview(deps)),
      // Parts of the page. It still opens if one of them fails to load.
      queryClient.prefetchQuery(queries.traffic(deps)),
      queryClient.prefetchQuery(queries.timeline(deps)),
      queryClient.prefetchQuery(queries.serviceMap(deps)),
      queryClient.prefetchQuery(queries.overview(everyService)),
      queryClient.prefetchQuery(queries.issues(everyService)),
      queryClient.prefetchQuery(queries.situation(deps)),
      queryClient.prefetchQuery(queries.issues(deps)),
      queryClient.prefetchQuery(queries.errors(everyService)),
      queryClient.prefetchQuery(queries.firingAlerts(deps.project)),
      queryClient.prefetchQuery(queries.uptime(deps.project)),
    )
  },
  head: () => ({ meta: [{ title: 'Overview | Vittas' }] }),
  component: OverviewPage,
})
