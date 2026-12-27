import { createFileRoute } from '@tanstack/react-router'
import { TracePage } from '~/features/trace/trace-page'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
import { TraceSearchSchema } from '~/lib/search'

export const Route = createFileRoute('/_app/traces/$traceId')({
  validateSearch: TraceSearchSchema,
  loaderDeps: ({ search }) => ({ project: scopeOf(search).project }),
  loader: async ({ context: { queryClient }, params: { traceId }, deps: { project } }) => {
    const [trace] = await Promise.all([
      queryClient.ensureQueryData(queries.trace(project, traceId)),
      // The trace is worth showing without its logs and metrics, so these never fail here
      queryClient.prefetchQuery(queries.traceLogs(project, traceId)),
      queryClient.prefetchQuery(queries.traceMetrics(project, traceId)),
    ])
    return trace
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
