import { createFileRoute } from '@tanstack/react-router'
import { ProjectUsagePage } from '~/features/usage/project-usage-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { UsageSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/settings/project-usage')({
  staticData: { worksWithoutData: true },
  validateSearch: UsageSearchSchema,
  loaderDeps: ({ search }) => ({ project: scopeOf(search).project, month: search.month }),
  loader: ({ context: { queryClient }, deps: { project, month }, cause }) =>
    awaitOnEnter(cause, queryClient.ensureQueryData(queries.projectUsage(project, month))),
  head: () => ({ meta: [{ title: 'Project usage | Vitthas' }] }),
  component: ProjectUsagePage,
})
