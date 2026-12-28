import { createFileRoute } from '@tanstack/react-router'
import { IssuesPage } from '~/features/issues/issues-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { IssuesSearchSchema, PanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/issues/')({
  staticData: { scope: { environment: true, service: true } },
  validateSearch: IssuesSearchSchema.extend(PanelSearchSchema.shape),
  loaderDeps: ({ search }) => scopeOf(search),
  loader: ({ context, deps, cause }) =>
    awaitOnEnter(
      cause,
      context.queryClient.ensureQueryData(queries.issues(deps)),
      // How often each error happened. The list still shows when this fails.
      context.queryClient.prefetchQuery(queries.errors({ ...deps, service: 'all' })),
    ),
  head: () => ({ meta: [{ title: 'Issues | Vittas' }] }),
  component: IssuesPage,
})
