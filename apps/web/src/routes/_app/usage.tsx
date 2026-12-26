import { createFileRoute } from '@tanstack/react-router'
import { UsagePage } from '~/features/usage/usage-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { loadOrganizationId } from '~/lib/scope'
import { UsageSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/usage')({
  staticData: { worksWithoutData: true, wholeOrganization: true },
  validateSearch: UsageSearchSchema,
  loaderDeps: ({ search: { project, organization, month } }) => ({ project, organization, month }),
  loader: async ({ context: { queryClient }, deps, cause }) => {
    const organization = await loadOrganizationId(queryClient, deps)
    await awaitOnEnter(cause, queryClient.ensureQueryData(queries.usage(organization, deps.month)))
  },
  head: () => ({ meta: [{ title: 'Usage | Vitthas' }] }),
  component: UsagePage,
})
