import { createFileRoute } from '@tanstack/react-router'
import { IssuesPage } from '~/features/issues/issues-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { IssuesSearchSchema, PanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/issues/')({
  staticData: { scope: { environment: true, service: true } },
  validateSearch: IssuesSearchSchema.extend(PanelSearchSchema.shape),
  loaderDeps: ({ search }) => ({ scope: scopeOf(search), search: IssuesSearchSchema.parse(search) }),
  loader: ({ context: { queryClient }, deps: { scope, search }, cause }) =>
    awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.issues(scope, search)),
      // How often each error happened. The list still shows when this fails.
      queryClient.prefetchQuery(queries.errors({ ...scope, service: 'all' })),
      // An empty list only says that all is well when this agrees
      queryClient.prefetchQuery(queries.situation(scope)),
    ),
  head: () => ({ meta: [{ title: 'Issues | Vittas' }] }),
  component: IssuesPage,
})
