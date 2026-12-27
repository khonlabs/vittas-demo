import { createFileRoute } from '@tanstack/react-router'
import { StoragePage } from '~/features/settings/storage-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_app/settings/storage')({
  staticData: { worksWithoutData: true },
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.storage()),
  head: () => ({ meta: [{ title: 'Storage | Vitthas' }] }),
  component: StoragePage,
})
