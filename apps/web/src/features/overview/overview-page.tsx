import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { PageSkeleton, Stale } from '~/components/states'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { Headline } from './headline'
import { HealthChecksNote } from './health-checks-note'
import { NeedsAttention } from './needs-attention'
import { NextSteps } from './next-steps'
import { Numbers } from './numbers'
import { ServiceMap } from './service-map'
import { ServicePanel } from './service-panel'

const pageRoute = getRouteApi('/_app/')

/** Is it fine, and if not, what is wrong and where? Everything else is one click away. */
export function OverviewPage() {
  const scope = useScope()
  const { open } = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery(queries.overview(scope))
  if (!data) return <PageSkeleton />
  return (
    <Stale active={isPlaceholderData}>
      <Headline scope={scope} stats={data.stats} />
      <Numbers scope={scope} />
      <HealthChecksNote {...data.healthChecks} />
      <NeedsAttention scope={scope} />
      <ServiceMap scope={scope} open={open} />
      <NextSteps />
      <ServicePanel
        scope={scope}
        service={open}
        onClose={() =>
          navigate({ search: (prev) => ({ ...prev, open: undefined }), replace: true, resetScroll: false })
        }
      />
    </Stale>
  )
}
