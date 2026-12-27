import type { Project, Usage } from '@vitthas/contracts'
import { dayName, monthName, monthOf, monthRange } from '@vitthas/core/month'
import type { ReactNode } from 'react'
import { PageHeader, Section } from '~/components/page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import type { UsageSearch } from '~/lib/search'
import { DaysChart } from './days-chart'
import { Kinds } from './kinds'
import { MonthsChart } from './months-chart'
import { RouteUsageSection } from './route-usage'
import { Sources } from './sources'
import { kindsOf, totalOf } from './totals'

type UsageReportProps = {
  usage: Usage
  /** The projects that are counted */
  projects: Project[]
  title: string
  /** Says in a few words which projects are counted */
  about: string
  limitBytes?: number | null
  search: UsageSearch
  onChange: (patch: UsageSearch) => void
  /** The numbers to read first */
  children: ReactNode
}

/** What a month consists of and where it comes from. The same for one project and for all of them together. */
export function UsageReport({
  usage,
  projects,
  title,
  about,
  limitBytes = null,
  search,
  onChange,
  children,
}: UsageReportProps) {
  const current = usage.months.at(-1)!.month
  const kinds = kindsOf(usage)
  const total = totalOf(kinds)
  return (
    <>
      <PageHeader
        title={title}
        note={`${about}, before compression. ${noteOf(usage)}`}
        actions={
          <MonthSelect
            month={usage.month}
            months={usage.months.map(({ month }) => month)}
            onChange={(month) => onChange({ month: month === current ? undefined : month })}
          />
        }
      />
      <div className="space-y-section">
        <div>{children}</div>
        <Section title="What it consists of">
          <Kinds kinds={kinds} />
        </Section>
        <div className="grid gap-x-6 gap-y-section xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Section title="Stored each day">
            <DaysChart days={usage.days} />
          </Section>
          <Section title="Stored each month">
            <MonthsChart usage={usage} limitBytes={limitBytes} />
          </Section>
        </div>
        <Sources
          services={usage.services}
          projects={projects}
          total={total}
          search={search}
          onChange={onChange}
        />
        <RouteUsageSection usage={usage} projects={projects} total={total} />
      </div>
    </>
  )
}

/** The first month started halfway, so it looks smaller than it is. */
function noteOf({ month, since }: Usage) {
  const partial = since && monthOf(since) === month && Date.parse(since) > monthRange(month).from
  return `Health checks and requests between services count too. ${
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
