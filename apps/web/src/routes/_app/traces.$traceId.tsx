import { createFileRoute } from '@tanstack/react-router'
import { TracePage } from '~/features/trace/trace-page'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { TraceSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/traces/$traceId')({
  staticData: { crumb: 'Trace' },
  validateSearch: TraceSearchSchema,
  loaderDeps: ({ search }) => ({ project: scopeOf(search).project }),
  loader: ({ context: { queryClient }, params: { traceId }, deps: { project } }) => {
    // The trace is worth showing without its logs, so they may come later or not at all
    void queryClient.prefetchQuery(queries.traceLogs(project, traceId))
    return queryClient.ensureQueryData(queries.trace(project, traceId))
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: loaderData ? `${loaderData.trace.method} ${loaderData.trace.path} | Vitthas` : 'Vitthas' },
    ],
  }),
  // Selection and zoom state belong to one trace
  remountDeps: ({ params }) => params,
  component: TracePage,
})
