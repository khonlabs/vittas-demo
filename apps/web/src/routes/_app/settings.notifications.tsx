import { createFileRoute } from '@tanstack/react-router'
import { NotificationsPage } from '~/features/settings/notifications-page'
import { queries } from '~/lib/queries'
import { loadOrganizationId } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings/notifications')({
  staticData: { worksWithoutData: true },
  loaderDeps: ({ search: { project, organization } }) => ({ project, organization }),
  loader: async ({ context: { queryClient }, deps }) =>
    queryClient.ensureQueryData(queries.destinations(await loadOrganizationId(queryClient, deps))),
  head: () => ({ meta: [{ title: 'Notifications | Vitthas' }] }),
  component: NotificationsPage,
})
