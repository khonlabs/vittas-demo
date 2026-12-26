import { Link } from '@tanstack/react-router'
import type { RouteStats } from '@vitthas/contracts'
import { cn } from 'cn'
import { RouteName, ServiceTag } from '~/components/badges'
import { SparkLine } from '~/components/charts/spark'
import { createAppColumnHelper, DataTable, sortingInUrl, useAppTable } from '~/components/data-table'
import { LayerBar, LayerLegend, MostTime } from '~/components/layers'
import { Panel } from '~/components/page'
import { bytes, int, ms, percent } from '~/lib/format'
import type { RoutesSearch } from '~/lib/search'
import { useView } from '~/lib/view'

/** Above 4%, users start to notice. */
const ERROR_NOTABLE = 0.04

type Row = RouteStats & {
  /** How many requests it got compared with the busiest route in the list, from 0 to 1 */
  ofBusiest: number
}

const column = createAppColumnHelper<Row>()

const route = column.accessor(({ method, path, service }) => `${method} ${path} ${service}`, {
  id: 'route',
  header: 'Route',
  enableSorting: false,
  filterFn: 'includesString',
  cell: ({ row: { original } }) => (
    <div className="py-0.5">
      <Link to="/routes/$routeId" params={{ routeId: original.id }} className="row-link">
        <RouteName method={original.method} path={original.path} />
      </Link>
      <p className="text-xs text-muted-foreground">
        <ServiceTag service={original.service} />
      </p>
    </div>
  ),
})

const trend = column.display({
  id: 'trend',
  header: 'p95 trend',
  meta: { className: 'max-lg:hidden' },
  cell: ({ row: { original } }) => (
    <SparkLine values={original.trend} label={`p95 trend for ${original.path}`} />
  ),
})

const requests = (className?: string) =>
  column.accessor('count', {
    header: 'Requests',
    meta: { align: 'right', className },
    cell: (cell) => int(cell.getValue()),
  })

/** For the page about traffic, where the amounts are what people compare. */
const requestBars = column.accessor('count', {
  header: 'Requests',
  meta: { className: 'w-[40%]' },
  cell: ({ row: { original } }) => (
    <div className="flex items-center gap-3">
      <span className="w-14 text-right font-medium tabular-nums">{int(original.count)}</span>
      <span aria-hidden className="h-2 bg-(--bar)" style={{ width: `${original.ofBusiest * 80}%` }} />
    </div>
  ),
})

const speed = (key: 'p50' | 'p95' | 'p99', header: string, className?: string) =>
  column.accessor(key, {
    header,
    meta: { align: 'right', className },
    cell: (cell) => <span className={cn(key === 'p95' && 'font-medium')}>{ms(cell.getValue())}</span>,
  })

const failed = (className?: string) =>
  column.accessor('errorRate', {
    header: 'Failed',
    // The last column on small screens
    meta: { align: 'right', className: cn('max-lg:pr-4', className) },
    cell: (cell) => (
      <span className={cn(cell.getValue() > ERROR_NOTABLE && 'font-medium text-critical-ink')}>
        {percent(cell.getValue())}
      </span>
    ),
  })

const sent = column.accessor('sentBytes', {
  header: 'Data sent',
  sortUndefined: 'last',
  meta: { align: 'right', className: 'max-md:hidden' },
  // Background jobs answer nobody, and some apps don't say how big their answers are
  cell: (cell) => cell.getValue() !== null && bytes(cell.getValue()!),
})

const mostTime = column.display({
  id: 'mostTime',
  header: 'Most time in',
  meta: { className: 'pl-6 max-lg:hidden' },
  cell: ({ row: { original } }) => <MostTime layers={original.layers} />,
})

const layers = column.display({
  id: 'layers',
  header: 'Average time by layer',
  meta: { className: 'w-[24%] pl-6 max-lg:hidden' },
  cell: ({ row: { original } }) => (
    // Above the row's click area, so the numbers can be hovered and a click still goes to the same page
    <Link to="/routes/$routeId" params={{ routeId: original.id }} tabIndex={-1} className="relative block">
      <LayerBar layers={original.layers} />
    </Link>
  ),
})

const SMALL = 'max-md:hidden'

/** What the table is about decides its columns, and which one it is sorted by at first. */
const TABLES = {
  performance: {
    sort: 'p95',
    normal: column.columns([
      route,
      requests(SMALL),
      speed('p50', 'Typical', SMALL),
      speed('p95', 'Slowest 5%', 'max-sm:pr-4'),
      failed('max-sm:hidden'),
      mostTime,
    ]),
    advanced: column.columns([
      route,
      trend,
      requests(SMALL),
      speed('p50', 'p50', SMALL),
      speed('p95', 'p95'),
      speed('p99', 'p99', SMALL),
      failed(),
      layers,
    ]),
  },
  traffic: {
    sort: 'count',
    normal: column.columns([route, requestBars, sent, failed()]),
    advanced: column.columns([route, requestBars, sent, failed(), speed('p95', 'p95', SMALL)]),
  },
} as const

type RouteTableProps = {
  about: keyof typeof TABLES
  routes: RouteStats[]
  search: RoutesSearch
  onChange: (patch: RoutesSearch) => void
  /** Shows instead of the table when no route matches. */
  empty: React.ReactNode
}

/** Routes with their numbers. Click a row to open the route. */
export function RouteTable({ about, routes, search, onChange, empty }: RouteTableProps) {
  const { view } = useView()
  const { sort } = TABLES[about]
  const columns = TABLES[about][view]
  const knowsSizes = routes.some(({ sentBytes }) => sentBytes !== null)
  const busiest = Math.max(...routes.map(({ count }) => count))
  const { sorting, onSortingChange } = sortingInUrl(search, sort, onChange)
  const table = useAppTable({
    columns: knowsSizes ? columns : columns.filter((shown) => shown !== sent),
    data: routes.map((stats) => ({ ...stats, ofBusiest: stats.count / busiest })),
    getRowId: ({ id }) => id,
    state: { sorting, columnFilters: [{ id: 'route', value: search.q?.trim() ?? '' }] },
    onSortingChange,
  })
  if (table.getRowModel().rows.length === 0) return empty
  return (
    <>
      <Panel>
        <DataTable table={table} label="Routes" />
      </Panel>
      {about === 'performance' && view === 'advanced' && (
        <div className="mt-4 max-lg:hidden">
          <LayerLegend of={routes.map((stats) => stats.layers)} />
        </div>
      )}
    </>
  )
}
