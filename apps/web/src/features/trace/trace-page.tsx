import { useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { RequestDetails } from './request-details'

const pageRoute = getRouteApi('/_app/traces/$traceId')

export function TracePage() {
  const { project } = useScope()
  const { traceId } = pageRoute.useParams()
  const { step } = pageRoute.useSearch()
  const { data } = useSuspenseQuery(queries.trace(project, traceId))
  return <RequestDetails detail={data} step={step} />
}
