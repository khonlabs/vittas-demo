import { createFileRoute } from '@tanstack/react-router'
import { LogsPage } from '~/features/logs/logs-page'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { LogsSearchSchema, RequestPanelSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/logs')({
  staticData: { scope: { environment: true, range: true, service: true } },
  validateSearch: LogsSearchSchema.extend(RequestPanelSearchSchema.shape),
  loaderDeps: ({ search }) => ({ scope: scopeOf(search), search: LogsSearchSchema.parse(search) }),
  loader: ({ context: { queryClient }, deps: { scope, search }, cause }) =>
    awaitOnEnter(
      cause,
      queryClient.ensureQueryData(queries.logs(scope, search)),
      queryClient.ensureQueryData(queries.logVolume(scope, search)),
    ),
  head: () => ({ meta: [{ title: 'Logs | Vittas' }] }),
  component: LogsPage,
})
