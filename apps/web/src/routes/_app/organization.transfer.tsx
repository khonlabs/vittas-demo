import { createFileRoute } from '@tanstack/react-router'
import { OrganizationTransferPage } from '~/features/transfer/organization-transfer-page'
import { queries } from '~/lib/queries'
import { loadOrganizationId } from '~/lib/scope'

export const Route = createFileRoute('/_app/organization/transfer')({
  loaderDeps: ({ search: { project, organization } }) => ({ project, organization }),
  loader: async ({ context: { queryClient }, deps }) =>
    queryClient.ensureQueryData(
      queries.exportContents({ organization: await loadOrganizationId(queryClient, deps) }),
    ),
  head: () => ({ meta: [{ title: 'Export and import | Vittas' }] }),
  component: OrganizationTransferPage,
})
