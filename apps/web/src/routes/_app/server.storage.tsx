import { createFileRoute } from '@tanstack/react-router'
import { StoragePage } from '~/features/settings/storage-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_app/server/storage')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.storage()),
  head: () => ({ meta: [{ title: 'Storage | Vittas' }] }),
  component: StoragePage,
})
