import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { Dimension, Measure, Split } from '@vitthas/contracts'
import type { ReactNode } from 'react'
import { RouteName } from '~/components/badges'
import { ChartCard } from '~/components/charts/chart-card'
import { LineChart } from '~/components/charts/line-chart'
import { PageHeader, Section } from '~/components/page'
import { NO_FILTERS, RequestFilters } from '~/components/request-filters'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { NoMatchIcon } from '~/icons'
import { DIMENSIONS, dimensionValue } from '~/lib/dimensions'
import { MIN } from '~/lib/duration'
import { count, minutes } from '~/lib/format'
import { lineColors } from '~/lib/metrics'
import { queries } from '~/lib/queries'
import { useProject, useScope } from '~/lib/scope'
import { type ExploreSearch, type RequestsSearch, RequestsSearchSchema } from '~/lib/search'
import { GroupTable } from './group-table'
import { MEASURES } from './measures'

const pageRoute = getRouteApi('/_app/explore')

const SPLITS = { ...DIMENSIONS, none: 'Nothing' }

/** Shows the requests behind a number in the order of that number. */
const orderFor = (measure: Measure): RequestsSearch => {
  if (measure === 'errorRate') return { status: 'error' }
  return measure === 'p50' || measure === 'p95' || measure === 'p99' ? { sort: 'duration' } : {}
}

const filterFor = (by: Dimension, name: string) => ({ [by]: by === 'code' ? Number(name) : name })

export function ExplorePage() {
  const scope = useScope()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const groupName = useGroupName()
  const { data, isPlaceholderData } = useQuery(queries.explore(scope, search))
  if (!data) return <PageSkeleton />

  const { measure, by, groups, hidden, lines, from, bucketMs, deploys } = data
  const nameOf = (name: string) => groupName(by, name)
  const { label, format } = MEASURES[measure]
  const colorOf = lineColors(lines.map(({ name }) => name))
  const drawn = new Set(lines.map(({ name }) => name))
  const update = (patch: ExploreSearch) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
  return (
    <>
      <PageHeader
        title="Explore"
        note="Pick what to compare and what to split it by. Click a row to look only at that part and split it again."
      />
      <div className="mb-2 flex flex-wrap items-center gap-x-6 gap-y-2">
        <Choice
          label="Show"
          value={search.measure ?? 'count'}
          options={Object.entries(MEASURES).map(([value, { label }]) => [value as Measure, label])}
          onChange={(next) => update({ measure: next === 'count' ? undefined : next })}
        />
        <Choice
          label="Split by"
          value={search.by ?? 'route'}
          options={Object.entries(SPLITS) as [Split, string][]}
          onChange={(next) => update({ by: next === 'route' ? undefined : next })}
        />
      </div>
      <RequestFilters search={search} onChange={update} />
      {groups.length === 0 ? (
        <EmptyState
          picture={NoMatchIcon}
          title="No requests match these filters"
          action={
            <Button variant="outline" onClick={() => update(NO_FILTERS)}>
              Clear filters
            </Button>
          }
        >
          Try a longer time range or clear the filters.
        </EmptyState>
      ) : (
        <Stale active={isPlaceholderData}>
          <ChartCard
            className="mt-6"
            title={label}
            note={
              <span>
                Every {minutes(bucketMs / MIN).replace(/^1 /, '')}
                {groups.length > lines.length && `, for the ${lines.length} highest`}
              </span>
            }
          >
            <LineChart
              lines={lines.map(({ name, values }) => ({
                name: by === 'none' ? '' : nameOf(name).text,
                color: colorOf(name),
                values,
              }))}
              from={from}
              bucketMs={bucketMs}
              deploys={deploys}
              format={format}
              label={`${label} over time`}
            />
          </ChartCard>
          <Section
            className="mt-section"
            title="In this period"
            note={
              hidden > 0 && `${count(hidden, 'more is', 'more are')} not shown. Add a filter to find them.`
            }
          >
            <GroupTable
              by={by}
              rows={groups.map((group) => ({
                ...group,
                label: nameOf(group.name).label,
                color: drawn.has(group.name) ? colorOf(group.name) : undefined,
                narrow:
                  by === 'none'
                    ? undefined
                    : { ...filterFor(by, group.name), by: by === 'route' ? 'code' : undefined },
                requests: {
                  ...RequestsSearchSchema.parse(search),
                  ...(by !== 'none' && filterFor(by, group.name)),
                  ...orderFor(measure),
                },
              }))}
              measure={measure}
              onMeasure={(next) => update({ measure: next === 'count' ? undefined : next })}
            />
          </Section>
        </Stale>
      )}
    </>
  )
}

/** What to call a group in the table and, as plain text, on the chart. */
function useGroupName() {
  const { routes } = useProject()
  // The same path can exist in several services, such as a gateway that forwards requests
  const several = new Set(routes.map(({ service }) => service)).size > 1
  return (by: Split, name: string): { text: string; label: ReactNode } => {
    if (by === 'none') return { text: 'All requests', label: 'All requests' }
    if (by !== 'route') {
      const text = dimensionValue(by, name)
      return { text, label: <span className="font-medium">{text}</span> }
    }
    const route = routes.find(({ id }) => id === name)
    if (!route) return { text: name, label: name }
    const { method, path, service } = route
    return {
      text: `${method} ${path}${several ? ` in ${service}` : ''}`,
      label: (
        <>
          <RouteName method={method} path={path} />
          {several && <span className="ml-3 text-xs text-muted-foreground">{service}</span>}
        </>
      ),
    }
  }
}

type ChoiceProps<T extends string> = {
  label: string
  value: T
  options: [T, string][]
  onChange: (value: T) => void
}

function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  const id = `explore-${label.toLowerCase().replace(' ', '-')}`
  return (
    <div className="flex items-center gap-2">
      <span id={id} className="text-xs text-muted-foreground">
        {label}
      </span>
      <Select value={value} onValueChange={(next) => next && onChange(next)}>
        <SelectTrigger aria-labelledby={id} className="h-9! min-w-44 bg-card">
          <SelectValue>{options.find(([option]) => option === value)?.[1]}</SelectValue>
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          {options.map(([option, name]) => (
            <SelectItem key={option} value={option} className="h-9">
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
