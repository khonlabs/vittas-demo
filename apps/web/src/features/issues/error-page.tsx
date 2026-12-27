import { useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { RequestsInPanel } from '~/features/trace/requests-in-panel'
import { heldWhile, queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { ErrorDetails } from './error-details'

const pageRoute = getRouteApi('/_app/errors/$fingerprint')

export function ErrorPage() {
  const { project } = useScope()
  const { fingerprint } = pageRoute.useParams()
  const { open } = pageRoute.useSearch()
  const { data } = useSuspenseQuery({ ...queries.error(project, fingerprint), ...heldWhile(open) })
  return (
    <RequestsInPanel>
      <ErrorDetails detail={data} />
    </RequestsInPanel>
  )
}
