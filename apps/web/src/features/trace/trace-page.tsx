import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { TextLink } from '~/components/page'
import { SectionError } from '~/components/states'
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
  const canEdit = useCanEdit()
  return (
    <>
      <TraceStory
        detail={data}
        logs={logs.data}
        step={step}
        whenNotKept={
          canEdit && (
            <TextLink to="/settings/connect" hash="sampling">
              Choose which traces to keep
            </TextLink>
          )
        }
      />
      {logs.isError && <SectionError query={logs} />}
    </>
  )
}
