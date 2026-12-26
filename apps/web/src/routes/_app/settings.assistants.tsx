import { createFileRoute } from '@tanstack/react-router'
import { AssistantsPage } from '~/features/assistants/assistants-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_app/settings/assistants')({
  staticData: { worksWithoutData: true },
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.assistants()),
  head: () => ({ meta: [{ title: 'AI assistants | Vitthas' }] }),
  component: AssistantsPage,
})
