import { createFileRoute, redirect } from '@tanstack/react-router'
import { ImportPage } from '~/features/transfer/import-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_focus/import')({
  beforeLoad: async ({ context }) => {
    const { needsSetup } = await context.queryClient.ensureQueryData(queries.session())
    if (!needsSetup) throw redirect({ to: '/server/transfer' })
  },
  head: () => ({ meta: [{ title: 'Import an export | Vitthas' }] }),
  component: ImportPage,
})
