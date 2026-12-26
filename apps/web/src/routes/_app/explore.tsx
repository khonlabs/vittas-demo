import { createFileRoute } from '@tanstack/react-router'
import { ExplorePage } from '~/features/explore/explore-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { ExploreSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/explore')({
  staticData: { scope: { range: true, service: true } },
  validateSearch: ExploreSearchSchema,
  loaderDeps: ({ search }) => ({ scope: scopeOf(search), search: ExploreSearchSchema.parse(search) }),
  loader: ({ context: { queryClient }, deps: { scope, search }, cause }) =>
    awaitOnEnter(cause, queryClient.ensureQueryData(queries.explore(scope, search))),
  head: () => ({ meta: [{ title: 'Explore | Vitthas' }] }),
  component: ExplorePage,
})
