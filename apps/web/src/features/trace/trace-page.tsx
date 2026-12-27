import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { TextLink } from '~/components/page'
import { SectionError } from '~/components/states'
import { ShareMenu } from '~/features/share/share-menu'
import { traceMarkdown } from '~/lib/markdown'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { TraceStory } from './trace-story'

const pageRoute = getRouteApi('/_app/traces/$traceId')

export function TracePage() {
  const { project } = useScope()
  const { traceId } = pageRoute.useParams()
  const { step } = pageRoute.useSearch()
  const { data } = useSuspenseQuery(queries.trace(project, traceId))
  const logs = useQuery(queries.traceLogs(project, traceId))
  const metrics = useQuery(queries.traceMetrics(project, traceId))
  const canEdit = useCanEdit()
  return (
    <>
      <TraceStory
        detail={data}
        logs={logs.data}
        metrics={metrics.data}
        step={step}
        actions={
          <ShareMenu
            page={{ kind: 'trace', id: traceId }}
            toMarkdown={(url) => traceMarkdown(data, { logs: logs.data, metrics: metrics.data }, url)}
          />
        }
        whenNotKept={
          canEdit && (
            <TextLink to="/settings/connect" hash="sampling">
              Choose which traces to keep
            </TextLink>
          )
        }
      />
      {logs.isError && <SectionError query={logs} />}
      {metrics.isError && <SectionError query={metrics} />}
    </>
  )
}
