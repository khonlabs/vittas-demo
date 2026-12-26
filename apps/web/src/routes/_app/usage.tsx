import { createFileRoute } from '@tanstack/react-router'
import { UsagePage } from '~/features/usage/usage-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { loadCanEdit, loadOrganizationId } from '~/lib/scope'
import { UsageSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/usage')({
  staticData: { worksWithoutData: true, wholeOrganization: true },
  validateSearch: UsageSearchSchema,
  loaderDeps: ({ search: { project, organization, month } }) => ({ project, organization, month }),
  loader: async ({ context: { queryClient }, deps, cause }) => {
    const [organization, canEdit] = await Promise.all([
      loadOrganizationId(queryClient, deps),
      loadCanEdit(queryClient, deps),
    ])
    await awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.usage(organization, deps.month)),
      // The page works without it, and a prefetch never throws
      ...(canEdit ? [queryClient.prefetchQuery(queries.usageLimit(organization))] : []),
    )
  },
  head: () => ({ meta: [{ title: 'Usage | Vitthas' }] }),
  component: UsagePage,
})
