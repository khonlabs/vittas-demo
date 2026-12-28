import { createFileRoute } from '@tanstack/react-router'
import { MetricsPage } from '~/features/metrics/metrics-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { MetricsSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/metrics/')({
  staticData: { scope: { environment: true, range: true, service: true } },
  validateSearch: MetricsSearchSchema,
  loaderDeps: ({ search }) => scopeOf(search),
  loader: ({ context, deps, cause }) =>
    awaitOnEnter(cause, context.queryClient.ensureQueryData(queries.metrics(deps))),
  head: () => ({ meta: [{ title: 'Metrics | Vittas' }] }),
  component: MetricsPage,
})
