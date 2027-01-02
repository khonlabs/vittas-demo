import { createFileRoute } from '@tanstack/react-router'
import { requestsIn, routesIn } from '~/features/traffic/request-search'
import { TrafficPage } from '~/features/traffic/traffic-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { RequestPanelSearchSchema, TrafficSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/requests')({
  staticData: { scope: { environment: true, range: true, service: true } },
  validateSearch: TrafficSearchSchema.extend(RequestPanelSearchSchema.shape),
  loaderDeps: ({ search }) => ({ scope: scopeOf(search), search: TrafficSearchSchema.parse(search) }),
  loader: ({ context: { queryClient }, deps: { scope, search }, cause }) => {
    const { by, measure = 'count', list } = search
    return awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.traffic(scope, search)),
      queryClient.ensureQueryData(queries.routes(scope, routesIn(search))),
      by
        ? queryClient.ensureQueryData(queries.breakdown(scope, { by, measure, filter: search }))
        : queryClient.ensureQueryData(queries.timeline(scope, search)),
      ...(list === 'requests'
        ? [queryClient.ensureQueryData(queries.requests(scope, requestsIn(search)))]
        : []),
    )
  },
  head: () => ({ meta: [{ title: 'Requests | Vittas' }] }),
  component: TrafficPage,
})
