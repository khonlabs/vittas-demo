import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { OrganizationUsage } from '@vitthas/contracts'
import { monthName } from '@vitthas/core/month'
import { DeliveryNote } from '~/components/delivery-note'
import { PageSkeleton, Stale } from '~/components/states'
import { bytes } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useOrganization, useProjectsIn } from '~/lib/scope'
import type { UsageSearch } from '~/lib/search'
import { Limit } from './limit'
import { NothingStored } from './nothing-stored'
import { Summary } from './summary'
import { isRunning, kindsOf, totalOf } from './totals'
import { UsageReport } from './usage-report'

const pageRoute = getRouteApi('/_app/organization/usage')

/** How much all projects of an organization store in a month, and how close that is to its limit. */
export function OrganizationUsagePage() {
  const organization = useOrganization()
  const projects = useProjectsIn(organization.id)
  const canEdit = useCanEdit()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery(queries.usage(organization.id, search.month))
  const limit = useQuery({
    ...queries.usageLimit(organization.id),
    enabled: canEdit,
    throwOnError: false,
  })
  const update = (patch: UsageSearch) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
  if (!data) return <PageSkeleton />
  if (data.since === null) return <NothingStored name={organization.name} />

  const total = totalOf(kindsOf(data))
  const delivery = limit.data?.delivery
  return (
    <Stale active={isPlaceholderData}>
      <UsageReport
        usage={data}
        projects={projects}
        title={headline(data, total.bytes)}
        about="Every project together"
        limitBytes={data.limitBytes}
        search={search}
        onChange={update}
      >
        <Summary usage={data} total={total}>
          {isRunning(data) && <Limit usage={data} storedBytes={total.bytes} limit={limit.data} />}
        </Summary>
        {delivery && delivery.problems.length > 0 && (
          <DeliveryNote delivery={delivery} what={`message about ${delivery.percent}% of the limit`} />
        )}
      </UsageReport>
    </Stale>
  )
}

/** What needs attention, which can only be the limit of the month that is still running. */
function headline(usage: OrganizationUsage, storedBytes: number) {
  const { month, limitBytes, estimatedBytes } = usage
  if (limitBytes !== null && isRunning(usage)) {
    if (storedBytes >= limitBytes) return `The monthly limit of ${bytes(limitBytes)} is used up`
    if ((estimatedBytes ?? 0) > limitBytes)
      return `On track to go over the monthly limit of ${bytes(limitBytes)}`
  }
  return `Usage in ${monthName(month)}`
}
