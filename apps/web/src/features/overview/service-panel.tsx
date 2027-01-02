import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { TimeByLayer } from '@vittas/contracts'
import { frameworkLabel } from '@vittas/semantics'
import { type ComponentProps, Fragment, type ReactNode, useState } from 'react'
import { Ago } from '~/components/ago'
import { RouteName } from '~/components/badges'
import { SparkLine } from '~/components/charts/spark'
import { IssueList } from '~/components/issue-list'
import { LayerBars, SliceTag } from '~/components/layers'
import { NoDataHint } from '~/components/no-data-hint'
import { OnEnvironment, RowOnEnvironment } from '~/components/on-environment'
import { List, Section, TextLink } from '~/components/page'
import { Segmented } from '~/components/segmented'
import { SidePanel } from '~/components/side-panel'
import { EmptyState, SectionError } from '~/components/states'
import { RequestStatsRow } from '~/components/stats'
import { buttonVariants } from '~/components/ui/button'
import { SheetDescription, SheetTitle } from '~/components/ui/sheet'
import { Skeleton } from '~/components/ui/skeleton'
import { DeployIcon, QuietIcon } from '~/icons'
import { storeLabel } from '~/lib/data-stores'
import { count, int, ms, percent } from '~/lib/format'
import { slicesFor, speedsOf, timeIn, totalOf } from '~/lib/layers'
import { metricFormat, metricTitle, runtimeMetricsOf, VALUE_LABELS } from '~/lib/metrics'
import { queries } from '~/lib/queries'
import { useProject } from '~/lib/scope'
import type { Scope } from '~/lib/search'
import { useSpeedName } from '~/lib/speeds'
import { useAdvanced } from '~/lib/view'
import { JOB, WORK, workOf } from '~/lib/work'
import { LeftOutNote } from './left-out-note'
import { ServiceIcon } from './service-icon'

const TABS = ['summary', 'routes', 'issues', 'deploys'] as const
type Tab = (typeof TABS)[number]
const LABELS: Record<Tab, string> = {
  summary: 'Summary',
  routes: 'Routes',
  issues: 'Issues',
  deploys: 'Deploys',
}

/** A panel only shows the top of each list. The pages have the rest. */
const SHOWN = 8

type ServicePanelProps = { scope: Scope; service?: string; onClose: () => void }

/** One service in detail, next to the map. The map stays usable, so another service is one click away. */
export function ServicePanel({ scope, service, onClose }: ServicePanelProps) {
  const known = useProject().services.find(({ id }) => id === service)
  const [tab, setTab] = useState<Tab>('summary')
  return (
    <SidePanel item={known} onClose={onClose}>
      {(last) => (
        <>
          <div className="flex items-start gap-3 px-5 pt-4 pr-14 pb-3">
            <ServiceIcon kind={last.kind} />
            <div className="min-w-0 flex-1">
              <SheetTitle className="truncate text-lg leading-tight font-semibold">{last.id}</SheetTitle>
              <SheetDescription>{frameworkLabel(last.framework)}</SheetDescription>
            </div>
            <Link
              to="/logs"
              search={{ service: last.id }}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              Logs
            </Link>
            <Link
              to="/requests"
              search={{ service: last.id }}
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              Requests
            </Link>
          </div>
          <Segmented
            label="Show"
            look="tabs"
            className="px-2"
            value={tab}
            onChange={setTab}
            options={TABS.map((value) => ({ value, label: LABELS[value] }))}
          />
          <div className="flex-1 overflow-y-auto p-5">
            <Content tab={tab} scope={{ ...scope, service: last.id }} />
          </div>
        </>
      )}
    </SidePanel>
  )
}

function Content({ tab, scope }: { tab: Tab; scope: Scope }) {
  switch (tab) {
    case 'summary':
      return <Summary scope={scope} />
    case 'routes':
      return <Routes scope={scope} />
    case 'issues':
      return <Issues scope={scope} />
    case 'deploys':
      return <Deploys scope={scope} />
  }
}

const NotLoaded = ({ query }: ComponentProps<typeof SectionError>) =>
  query.error ? <SectionError query={query} /> : <Skeleton className="h-48" />

function Summary({ scope }: { scope: Scope }) {
  const query = useQuery({ ...queries.overview(scope), placeholderData: undefined, throwOnError: false })
  if (!query.data) return <NotLoaded query={query} />
  const [own] = query.data.services
  if (!own)
    return (
      <EmptyState picture={QuietIcon} title="No requests in this period">
        {query.data.healthChecks.count > 0 ? (
          'The service is running, because it answers health checks. Those are not counted.'
        ) : (
          <NoDataHint />
        )}
      </EmptyState>
    )
  return (
    <div className="space-y-8">
      {/* Counted like the card on the map and the list behind the Requests button: every call to this service, also from other services */}
      {workOf(own).map(({ work, layers, ...stats }, i, { length }) => (
        <Fragment key={work}>
          <div>
            <RequestStatsRow work={work} now={stats} />
            {i === 0 && <LeftOutNote healthChecks={query.data.healthChecks} />}
          </div>
          <Layers
            title={length > 1 ? `Where the time of ${work} goes` : 'Where the time goes'}
            layers={layers}
          />
        </Fragment>
      ))}
      <Process scope={scope} />
      <Connections scope={scope} />
    </div>
  )
}

function Layers({ title, layers }: { title: string; layers: TimeByLayer }) {
  const nameOf = useSpeedName()
  const speeds = speedsOf(layers)
  const slices = slicesFor(useAdvanced()).filter((slice) =>
    speeds.some(({ times }) => timeIn(slice, times) > 0),
  )
  return (
    <Section title={title} note="In this service alone, without the services it calls.">
      <LayerBars layers={layers} className="h-5" />
      <table className="mt-2 w-full text-xs tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className="sr-only">
              Part
            </th>
            {speeds.map(({ speed }) => (
              <th key={speed} scope="col" className="w-32 py-1 text-right font-normal">
                {nameOf(speed)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {slices.map((slice) => (
            <tr key={slice.id}>
              <th scope="row" className="py-1 text-left font-normal">
                <SliceTag slice={slice} />
              </th>
              {speeds.map(({ speed, times }) => (
                <td key={speed} className="text-right">
                  <span className="font-medium">{ms(timeIn(slice, times))}</span>{' '}
                  <span className="inline-block w-9 text-muted-foreground">
                    {percent(timeIn(slice, times) / totalOf(times))}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

/** A slow request can't tell that the whole process was short of something. */
function Process({ scope }: { scope: Scope }) {
  const { data } = useQuery({ ...queries.metrics(scope), placeholderData: undefined, throwOnError: false })
  const measured = runtimeMetricsOf(data?.metrics ?? [])
  if (measured.length === 0) return null
  return (
    <Section title="The process" note="What it measured about itself in this period.">
      <List>
        {measured.map((metric) => (
          <li key={`${metric.name} ${metric.environment}`} className="list-row flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <Link
                to="/metrics/$metric"
                params={{ metric: metric.name }}
                search={{ service: scope.service, environment: metric.environment }}
                className="row-link block"
              >
                {metricTitle(metric.name)}
                <RowOnEnvironment name={metric.environment} />
              </Link>
              <p className="truncate text-xs text-muted-foreground max-sm:hidden">{metric.description}</p>
            </div>
            <SparkLine
              values={metric.trend}
              color="var(--line-1)"
              label={`${metricTitle(metric.name)} over time`}
            />
            <span className="w-20 shrink-0 text-right tabular-nums">
              <span className="font-medium">
                {metric.value === null ? 'No data' : metricFormat(metric)(metric.value)}
              </span>
              <span className="block text-xs text-muted-foreground">{VALUE_LABELS[metric.kind]}</span>
            </span>
          </li>
        ))}
      </List>
    </Section>
  )
}

/** The lines of the map in words. */
function Connections({ scope }: { scope: Scope }) {
  const { data } = useQuery({ ...queries.serviceMap(scope), throwOnError: false })
  if (!data) return null
  const calledBy = data.calls.filter(({ to }) => to === scope.service).map(({ from }) => from)
  const calls = data.calls.filter(({ from }) => from === scope.service).map(({ to }) => to)
  const stores = data.stores
    .filter(({ service }) => service === scope.service)
    .map(({ system }) => storeLabel(system))
  if (calledBy.length + calls.length + stores.length === 0) return null
  return (
    <Section title="Connections">
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-y-2">
        {calledBy.length > 0 && <Connection label="Called by">{calledBy.map(ServiceLink)}</Connection>}
        {calls.length > 0 && <Connection label="Calls">{calls.map(ServiceLink)}</Connection>}
        {stores.length > 0 && <Connection label="Data stores">{stores.join(', ')}</Connection>}
      </dl>
    </Section>
  )
}

const Connection = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="flex flex-wrap gap-x-4">{children}</dd>
  </>
)

const ServiceLink = (service: string) => (
  <TextLink key={service} to="." search={(prev) => ({ ...prev, open: service })} resetScroll={false}>
    {service}
  </TextLink>
)

function Routes({ scope }: { scope: Scope }) {
  const nameOf = useSpeedName()
  const query = useQuery({
    ...queries.routes(scope, { filter: {}, sort: 'p95' }),
    placeholderData: undefined,
    throwOnError: false,
  })
  if (!query.data) return <NotLoaded query={query} />
  const { routes, counts } = query.data
  return (
    <Section
      title="Slowest routes"
      actions={
        <TextLink to="/requests" search={{ service: scope.service, measure: 'p95' }}>
          View all {int(counts.routes)}
        </TextLink>
      }
    >
      <List>
        {routes.slice(0, SHOWN).map((route) => (
          <li key={route.id} className="list-row flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <Link to="/routes/$routeId" params={{ routeId: route.id }} className="row-link block truncate">
                <RouteName method={route.method} path={route.path} />
              </Link>
              <p className="text-xs text-muted-foreground tabular-nums">
                {count(route.count, WORK[route.method === JOB ? 'jobs' : 'requests'].noun)},{' '}
                {percent(route.errorRate)} failed
              </p>
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">
              {nameOf('p95')}{' '}
              <span className="text-sm font-medium text-foreground tabular-nums">{ms(route.p95)}</span>
            </span>
          </li>
        ))}
      </List>
    </Section>
  )
}

function Issues({ scope }: { scope: Scope }) {
  const query = useQuery({
    ...queries.issues(scope),
    placeholderData: undefined,
    throwOnError: false,
  })
  if (!query.data) return <NotLoaded query={query} />
  const { items, counts } = query.data
  if (counts.open === 0) return <EmptyState picture="ok" title="No open issues" />
  return (
    <Section
      title={count(counts.open, 'open issue')}
      actions={
        <TextLink to="/issues" search={{ service: scope.service }}>
          View all
        </TextLink>
      }
    >
      <IssueList issues={items.slice(0, SHOWN)} />
    </Section>
  )
}

function Deploys({ scope }: { scope: Scope }) {
  const query = useQuery({
    ...queries.deploys(scope),
    placeholderData: undefined,
    throwOnError: false,
  })
  if (!query.data) return <NotLoaded query={query} />
  if (query.data.length === 0) return <EmptyState picture={DeployIcon} title="No deploys yet" />
  return (
    <Section
      title="Latest deploys"
      actions={
        <TextLink to="/deploys" search={{ service: scope.service }}>
          View all
        </TextLink>
      }
    >
      <List>
        {query.data.slice(0, SHOWN).map((deploy) => (
          <li key={deploy.id} className="list-row">
            <div className="flex items-baseline justify-between gap-4">
              <Link to="/deploys/$deployId" params={{ deployId: deploy.id }} className="row-link font-medium">
                {deploy.version}
                <OnEnvironment name={deploy.environment} />
              </Link>
              <span className="shrink-0 text-xs text-muted-foreground">
                <Ago ts={deploy.ts} />
              </span>
            </div>
            <p className="truncate text-xs text-muted-foreground">{deploy.message}</p>
          </li>
        ))}
      </List>
    </Section>
  )
}
