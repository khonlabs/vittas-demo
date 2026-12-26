import { createFileRoute } from '@tanstack/react-router'
import { TrafficPage } from '~/features/traffic/traffic-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { TrafficSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/traffic')({
  staticData: { scope: { range: true, service: true } },
  validateSearch: TrafficSearchSchema,
  loaderDeps: ({ search }) => scopeOf(search),
  loader: ({ context: { queryClient }, deps, cause }) =>
    awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.overview(deps)),
      queryClient.ensureQueryData(queries.traffic(deps)),
      queryClient.ensureQueryData(queries.timeline(deps)),
      queryClient.ensureQueryData(queries.routes(deps)),
    ),
  head: () => ({ meta: [{ title: 'Traffic | Vitthas' }] }),
  component: TrafficPage,
})
