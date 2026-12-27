import { createFileRoute } from '@tanstack/react-router'
import { AlertsPage } from '~/features/alerts/alerts-page'
import { queries } from '~/lib/queries'
import { loadCanEdit, loadOrganizationId, scopeOf } from '~/lib/scope'

export const Route = createFileRoute('/_app/alerts')({
  loaderDeps: ({ search }) => ({ project: scopeOf(search).project }),
  loader: async ({ context: { queryClient }, deps }) => {
    const prefetchDestinations = async () => {
      // The form starts with them, and only admins have one. The page works without it, and a prefetch never throws.
      if (await loadCanEdit(queryClient, deps))
        await queryClient.prefetchQuery(queries.destinations(await loadOrganizationId(queryClient, deps)))
    }
    await Promise.all([queryClient.ensureQueryData(queries.alerts(deps.project)), prefetchDestinations()])
  },
  head: () => ({ meta: [{ title: 'Alerts | Vitthas' }] }),
  component: AlertsPage,
})
