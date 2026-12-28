import { createFileRoute } from '@tanstack/react-router'
import { TransferPage } from '~/features/transfer/transfer-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_app/server/transfer')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.exportContents('installation')),
  head: () => ({ meta: [{ title: 'Export and import | Vittas' }] }),
  component: TransferPage,
})
