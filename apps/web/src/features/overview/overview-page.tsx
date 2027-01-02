import { useQuery } from '@tanstack/react-query'
import { usePanel } from '~/components/side-panel'
import { PageSkeleton, Stale } from '~/components/states'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { Headline } from './headline'
import { LeftOutNote } from './left-out-note'
import { NeedsAttention } from './needs-attention'
import { NextSteps } from './next-steps'
import { Numbers } from './numbers'
import { ServiceMap } from './service-map'
import { ServicePanel } from './service-panel'

/** Is it fine, and if not, what is wrong and where? Everything else is one click away. */
export function OverviewPage() {
  const scope = useScope()
  const { open, close } = usePanel()
  const { data, isPlaceholderData } = useQuery(queries.overview(scope))
  if (!data) return <PageSkeleton />
  return (
    <Stale active={isPlaceholderData}>
      <Headline scope={scope} shown={data} />
      <Numbers scope={scope} />
      <LeftOutNote healthChecks={data.healthChecks} jobs={data.work === 'requests' ? data.leftOut : 0} />
      <NeedsAttention scope={scope} />
      <ServiceMap scope={scope} open={open} />
      <NextSteps />
      <ServicePanel scope={scope} service={open} onClose={close} />
    </Stale>
  )
}
