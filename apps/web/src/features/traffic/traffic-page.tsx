import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { Timeline, Traffic, Transfer } from '@vitthas/contracts'
import { cn } from 'cn'
import { ChartCard } from '~/components/charts/chart-card'
import { CountChart, type Part } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import { LineChart } from '~/components/charts/line-chart'
import { RequestCountChart } from '~/components/charts/request-count-chart'
import { Fact, Facts } from '~/components/facts'
import { PageHeader, Section, TextLink } from '~/components/page'
import { RouteTable } from '~/components/route-table'
import { Change } from '~/components/stat-row'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { HealthChecksNote } from '~/features/overview/health-checks-note'
import { ClockIcon, type Icon, MoreFailuresIcon, RequestsIcon, RoutesIcon, TrafficIcon } from '~/icons'
import { bytes, decimal, int, percent } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import type { Scope } from '~/lib/search'
import { useAdvanced } from '~/lib/view'

const pageRoute = getRouteApi('/_app/traffic')

const MINUTE = 60_000

export function TrafficPage() {
  const scope = useScope()
  const advanced = useAdvanced()
  const { data: overview, isPlaceholderData } = useQuery(queries.overview(scope))
  const { data: traffic } = useQuery(queries.traffic(scope))
  const { data: timeline } = useQuery(queries.timeline(scope))
  if (!overview || !traffic || !timeline) return <PageSkeleton />

  const { stats, previous } = overview
  const busiest = Math.max(...timeline.buckets.map(({ count }) => count)) / (timeline.bucketMs / MINUTE)
  const transferred = totalTransfer(traffic)
  return (
    <Stale active={isPlaceholderData}>
      <PageHeader
        title="Traffic"
        note="How many requests your backend gets, and how many of them it answers without failing."
      />
      <Facts>
        <Figure label="Total requests" icon={RequestsIcon} value={int(stats.count)}>
          <Change now={stats.count} before={previous?.count} upIsBad={false} format={int} />
        </Figure>
        <Figure label="Requests per minute" icon={ClockIcon} value={decimal(stats.count / traffic.minutes)}>
          <Note>{decimal(busiest)} at the busiest moment</Note>
        </Figure>
        <DataTransfer {...transferred} />
        <Figure label="Failure rate" icon={MoreFailuresIcon} value={percent(stats.errorRate)}>
          <Change now={stats.errorRate} before={previous?.errorRate} upIsBad format={percent} />
        </Figure>
      </Facts>
      <HealthChecksNote {...overview.healthChecks} />
      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <RequestCountChart scope={scope} />
        <FailureRateChart {...timeline} />
        {advanced && <AnswersChart traffic={traffic} />}
        {transferred.measured > 0 && (
          <TransferChart
            traffic={traffic}
            measured={transferred.measured / stats.count}
            className={cn(!advanced && 'xl:col-span-2')}
          />
        )}
      </div>
      <BusiestRoutes scope={scope} />
    </Stale>
  )
}

type FigureProps = { label: string; icon: Icon; value: string; children: React.ReactNode }

const Figure = ({ label, icon, value, children }: FigureProps) => (
  <Fact label={label} icon={icon}>
    <span className="block text-xl leading-tight font-semibold tabular-nums">{value}</span>
    {children}
  </Fact>
)

const Note = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-xs font-normal text-muted-foreground">{children}</span>
)

const totalTransfer = ({ buckets }: Traffic) =>
  buckets.reduce<Transfer>(
    (total, { transfer }) => ({
      received: total.received + transfer.received,
      sent: total.sent + transfer.sent,
      measured: total.measured + transfer.measured,
    }),
    { received: 0, sent: 0, measured: 0 },
  )

const DataTransfer = ({ received, sent, measured }: Transfer) =>
  measured > 0 ? (
    <Figure label="Data transfer" icon={TrafficIcon} value={bytes(sent + received)}>
      <Note>
        {bytes(sent)} sent, {bytes(received)} received
      </Note>
    </Figure>
  ) : (
    <Figure label="Data transfer" icon={TrafficIcon} value="Unknown">
      <Note>
        Your app doesn't say how big its answers are. Our SDK does from version 0.6.0.{' '}
        <TextLink to="/connect">See how to connect</TextLink>
      </Note>
    </Figure>
  )

const FailureRateChart = ({ buckets, bucketMs, deploys }: Timeline) => (
  <ChartCard title="Failure rate" note="The share of requests that failed.">
    <LineChart
      lines={[
        {
          name: '',
          color: 'var(--critical)',
          values: buckets.map(({ count, errors }) => (count ? errors / count : null)),
        },
      ]}
      from={buckets[0].ts}
      bucketMs={bucketMs}
      deploys={deploys}
      format={percent}
      label="Failure rate over time"
      height={220}
    />
  </ChartCard>
)

type Moved = Traffic['buckets'][number] & { count: number }

const DIRECTIONS: Part<Moved>[] = [
  { label: 'Sent', color: 'var(--line-4)', of: ({ transfer }) => transfer.sent },
  { label: 'Received', color: 'var(--line-5)', of: ({ transfer }) => transfer.received },
]

type TransferChartProps = {
  traffic: Traffic
  /** The share of requests that say how big their answer was, from 0 to 1 */
  measured: number
  className?: string
}

const TransferChart = ({ traffic: { buckets, bucketMs }, measured, className }: TransferChartProps) => (
  <ChartCard
    title="Data transfer"
    note={
      <>
        {DIRECTIONS.map(({ label, color }) => (
          <Key key={label} color={color}>
            {label}
          </Key>
        ))}
        {measured < 0.99 && (
          <span>Known for {percent(measured)} of requests. Streams don't say their size.</span>
        )}
      </>
    }
    className={className}
  >
    <CountChart
      buckets={buckets.map((bucket) => ({
        ...bucket,
        count: bucket.transfer.sent + bucket.transfer.received,
      }))}
      bucketMs={bucketMs}
      label="Data transfer over time"
      format={bytes}
      parts={DIRECTIONS}
      height={220}
    />
  </ChartCard>
)

type Answered = Traffic['buckets'][number] & { count: number }

const ANSWERS: Part<Answered>[] = [
  { label: '5xx', color: 'var(--critical)', of: ({ answers }) => answers.serverError },
  { label: '4xx', color: 'var(--line-5)', of: ({ answers }) => answers.clientError },
  { label: '3xx', color: 'var(--line-4)', of: ({ answers }) => answers.redirect },
  { label: '2xx', color: 'var(--bar)', of: ({ answers }) => answers.success },
]

const AnswersChart = ({ traffic: { buckets, bucketMs } }: { traffic: Traffic }) => (
  <ChartCard
    title="Answers by status"
    note={ANSWERS.map(({ label, color }) => (
      <Key key={label} color={color}>
        {label}
      </Key>
    ))}
  >
    <CountChart
      buckets={buckets.map((bucket) => ({
        ...bucket,
        count: Object.values(bucket.answers).reduce((a, b) => a + b, 0),
      }))}
      bucketMs={bucketMs}
      label="Answers over time, by status"
      noun="answer"
      parts={ANSWERS}
      height={220}
    />
  </ChartCard>
)

function BusiestRoutes({ scope }: { scope: Scope }) {
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data } = useQuery({
    ...queries.routes(scope),
    select: (routes) => routes.filter(({ healthCheck }) => !healthCheck),
  })
  if (!data) return null
  return (
    <Section className="mt-section" title="Busiest routes">
      <RouteTable
        about="traffic"
        routes={data}
        search={search}
        onChange={(patch) =>
          navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
        }
        empty={<EmptyState picture={RoutesIcon} title="No requests in this period" />}
      />
    </Section>
  )
}
