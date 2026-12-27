import { createFileRoute } from '@tanstack/react-router'
import { UptimePage } from '~/features/uptime/uptime-page'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'

export const Route = createFileRoute('/_app/uptime')({
  staticData: { worksWithoutData: true },
  loaderDeps: ({ search }) => ({ project: scopeOf(search).project }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(queries.uptime(deps.project)),
  head: () => ({ meta: [{ title: 'Uptime | Vitthas' }] }),
  component: UptimePage,
})
