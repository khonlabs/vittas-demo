import { createFileRoute } from '@tanstack/react-router'
import { DeploysPage } from '~/features/deploys/deploys-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { PanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/deploys/')({
  staticData: { scope: { service: true } },
  validateSearch: PanelSearchSchema,
  loaderDeps: ({ search }) => scopeOf(search),
  loader: ({ context, deps, cause }) =>
    awaitOnEnter(
      cause,
      context.queryClient.ensureQueryData(queries.comparedDeploys(deps.project, deps.service)),
    ),
  head: () => ({ meta: [{ title: 'Deploys | Vittas' }] }),
  component: DeploysPage,
})
