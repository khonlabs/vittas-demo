import { createFileRoute } from '@tanstack/react-router'
import { MembersPage } from '~/features/settings/members-page'
import { queries } from '~/lib/queries'
import { loadCanEdit, loadOrganizationId } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings/members')({
  staticData: { worksWithoutData: true },
  loaderDeps: ({ search: { project, organization } }) => ({ project, organization }),
  loader: async ({ context: { queryClient }, deps }) => {
    const [id, canEdit] = await Promise.all([
      loadOrganizationId(queryClient, deps),
      loadCanEdit(queryClient, deps),
    ])
    await Promise.all([
      queryClient.ensureQueryData(queries.members(id)),
      canEdit && queryClient.ensureQueryData(queries.invitations(id)),
    ])
  },
  head: () => ({ meta: [{ title: 'Members | Vitthas' }] }),
  component: MembersPage,
})
