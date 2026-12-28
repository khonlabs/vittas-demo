import { createFileRoute } from '@tanstack/react-router'
import { MetricPage } from '~/features/metrics/metric-page'
import { metricTitle } from '~/lib/metrics'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { MetricSearchSchema, RequestPanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/metrics/$metric')({
  staticData: { scope: { environment: true, range: true, service: true } },
  validateSearch: MetricSearchSchema.extend(RequestPanelSearchSchema.shape),
  loaderDeps: ({ search }) => ({ scope: scopeOf(search), by: search.by }),
  loader: ({ context: { queryClient }, params: { metric }, deps: { scope, by }, cause }) =>
    awaitOnEnter(cause, queryClient.ensureQueryData(queries.metric(scope, metric, by))),
  head: ({ params }) => ({ meta: [{ title: `${metricTitle(params.metric)} | Vittas` }] }),
  // One metric never shows the numbers of another while its own are on the way
  remountDeps: ({ params }) => params,
  component: MetricPage,
})
