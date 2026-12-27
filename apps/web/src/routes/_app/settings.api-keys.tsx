import { createFileRoute } from '@tanstack/react-router'
import { ApiKeysPage } from '~/features/connect/api-keys-page'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings/api-keys')({
  staticData: { worksWithoutData: true },
  loaderDeps: ({ search }) => ({ project: scopeOf(search).project }),
  loader: ({ context: { queryClient }, deps: { project } }) =>
    queryClient.ensureQueryData(queries.connection(project)),
  head: () => ({ meta: [{ title: 'API keys | Vitthas' }] }),
  component: ApiKeysPage,
})
