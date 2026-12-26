import { createFileRoute } from '@tanstack/react-router'
import { PerformancePage } from '~/features/performance/performance-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { RoutesSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/performance')({
  staticData: { scope: { range: true, service: true } },
  validateSearch: RoutesSearchSchema,
  loaderDeps: ({ search }) => scopeOf(search),
  loader: ({ context: { queryClient }, deps, cause }) =>
    awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.overview(deps)),
      queryClient.ensureQueryData(queries.timeline(deps)),
      queryClient.ensureQueryData(queries.timeSpent(deps)),
      queryClient.ensureQueryData(queries.routes(deps)),
    ),
  head: () => ({ meta: [{ title: 'Performance | Vitthas' }] }),
  component: PerformancePage,
})
