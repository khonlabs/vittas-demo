import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { monthName } from '@vitthas/core/month'
import { TextLink } from '~/components/page'
import { PageSkeleton, Stale } from '~/components/states'
import { Stat } from '~/components/stats'
import { bytes, percent } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useProject, useProjectsIn } from '~/lib/scope'
import type { UsageSearch } from '~/lib/search'
import { NothingStored } from './nothing-stored'
import { Summary } from './summary'
import { kindsOf, shareOf, totalOf } from './totals'
import { UsageReport } from './usage-report'

const pageRoute = getRouteApi('/_app/settings/project-usage')

/** How much one project stores in a month, and how much of the organization that is. */
export function ProjectUsagePage() {
  const project = useProject()
  const hasOthers = useProjectsIn(project.organizationId).length > 1
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery(queries.projectUsage(project.slug, search.month))
  const update = (patch: UsageSearch) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
  if (!data) return <PageSkeleton />
  if (data.since === null) return <NothingStored name={project.name} />

  const total = totalOf(kindsOf(data))
  const organizationBytes = total.bytes + data.otherProjectsBytes
  return (
    <Stale active={isPlaceholderData}>
      <UsageReport
        usage={data}
        projects={[project]}
        title={`Usage of ${project.name} in ${monthName(data.month)}`}
        about="Only this project"
        search={search}
        onChange={update}
      >
        <Summary usage={data} total={total}>
          {hasOthers && (
            <Stat label="Share of total" value={percent(shareOf(total.bytes, organizationBytes))}>
              Of{' '}
              <TextLink to="/settings/usage" search={{ month: search.month }}>
                {bytes(organizationBytes)} in all projects
              </TextLink>
            </Stat>
          )}
        </Summary>
      </UsageReport>
    </Stale>
  )
}
