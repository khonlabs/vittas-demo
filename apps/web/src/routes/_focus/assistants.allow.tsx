import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { notFoundWhenExpired } from '~/features/account/link-expired'
import { AllowPage, RequestExpired } from '~/features/assistants/allow-page'
import { queries } from '~/lib/queries'
import { requireUser } from '~/lib/session'

export const Route = createFileRoute('/_focus/assistants/allow')({
  validateSearch: z.object({ request: z.string().catch('') }),
  beforeLoad: requireUser,
  loaderDeps: ({ search: { request } }) => ({ request }),
  loader: ({ context: { queryClient }, deps }) =>
    Promise.all([
      queryClient.ensureQueryData(queries.organizations()),
      queryClient.ensureQueryData(queries.assistantRequest(deps.request)).catch(notFoundWhenExpired),
    ]),
  head: () => ({ meta: [{ title: 'Allow an AI assistant | Vitthas' }] }),
  component: AllowPage,
  notFoundComponent: RequestExpired,
})
