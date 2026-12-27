import { useQuery } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import type { Organization, Usage } from '@vitthas/contracts'
import { dayName, monthName, monthOf, monthRange } from '@vitthas/core/month'
import { DeliveryNote } from '~/components/delivery-note'
import { PageHeader, Section } from '~/components/page'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { buttonVariants } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { UsageIcon } from '~/icons'
import { bytes } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useOrganization, useProjectsIn } from '~/lib/scope'
import type { UsageSearch } from '~/lib/search'
import { DaysChart } from './days-chart'
import { Kinds } from './kinds'
import { MonthsChart } from './months-chart'
import { RouteUsageSection } from './route-usage'
import { Sources } from './sources'
import { Summary } from './summary'
import { mergeKinds, totalOf } from './totals'

const pageRoute = getRouteApi('/_app/organization/usage')

/** How much an organization stores in a month, what it consists of and where it comes from. */
export function UsagePage() {
  const organization = useOrganization()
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
  if (data.since === null) return <NothingStored organization={organization} />

  const current = data.months.at(-1)!.month
  const kinds = mergeKinds(data.days.map((day) => day.kinds))
  const total = totalOf(kinds)
  const delivery = limit.data?.delivery
  return (
    <Stale active={isPlaceholderData}>
      <PageHeader
        title={headline(data, total.bytes)}
        note={noteOf(data)}
        actions={
          <MonthSelect
            month={data.month}
            months={data.months.map(({ month }) => month)}
            onChange={(month) => update({ month: month === current ? undefined : month })}
          />
        }
      />
      <div className="space-y-section">
        <div>
          <Summary usage={data} total={total} limit={limit.data} />
          {delivery && delivery.problems.length > 0 && (
            <DeliveryNote delivery={delivery} what={`message about ${delivery.percent}% of the limit`} />
          )}
        </div>
        <Section title="What it consists of">
          <Kinds kinds={kinds} />
        </Section>
        <div className="grid gap-x-6 gap-y-section xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Section title="Stored each day">
            <DaysChart days={data.days} />
          </Section>
          <Section title="Stored each month">
            <MonthsChart usage={data} />
          </Section>
        </div>
        <Sources services={data.services} total={total} search={search} onChange={update} />
        <RouteUsageSection usage={data} total={total} />
      </div>
    </Stale>
  )
}

/** What needs attention, which can only be the limit of the month that is still running. */
function headline({ month, months, limitBytes, estimatedBytes }: Usage, storedBytes: number) {
  if (limitBytes !== null && month === months.at(-1)!.month) {
    if (storedBytes >= limitBytes) return `The monthly limit of ${bytes(limitBytes)} is used up`
    if ((estimatedBytes ?? 0) > limitBytes)
      return `On track to go over the monthly limit of ${bytes(limitBytes)}`
  }
  return `Usage in ${monthName(month)}`
}

/** The first month started halfway, so it looks smaller than it is. */
function noteOf({ month, since }: Usage) {
  const partial = since && monthOf(since) === month && Date.parse(since) > monthRange(month).from
  return `Every project together, before compression. Health checks and requests between services count too. ${
    partial ? `Counting started on ${dayName(since)}. ` : ''
  }Days are in UTC.`
}

type MonthSelectProps = { month: string; months: string[]; onChange: (month: string) => void }

function MonthSelect({ month, months, onChange }: MonthSelectProps) {
  // A shared link can ask for a month before anything was counted
  const options = [...new Set([month, ...months])].toSorted().reverse()
  return (
    <Select value={month} onValueChange={(next) => next && onChange(next)}>
      <SelectTrigger aria-label="Month" className="h-9! min-w-44">
        <SelectValue>{monthName(month)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option} value={option} className="py-2">
            {monthName(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function NothingStored({ organization }: { organization: Organization }) {
  const canEdit = useCanEdit()
  const connects = useProjectsIn(organization.id).length > 0
  return (
    <EmptyState
      picture={UsageIcon}
      title={<h1>Nothing is stored yet</h1>}
      action={
        canEdit && (
          <Link
            to={connects ? '/settings/connect' : '/projects/new'}
            className={buttonVariants({ size: 'lg', className: 'px-4' })}
          >
            {connects ? 'Connect an app' : 'Create project'}
          </Link>
        )
      }
    >
      This page counts the requests, jobs, errors and spans of {organization.name} from the first trace that
      arrives.
    </EmptyState>
  )
}
