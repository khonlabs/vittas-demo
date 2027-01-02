import { Link } from '@tanstack/react-router'
import type { BreakdownMeasure, RouteStats } from '@vittas/contracts'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { RouteName, ServiceTag } from '~/components/badges'
import { SparkLine } from '~/components/charts/spark'
import { createAppColumnHelper, DataTable, sortingInUrl, useAppTable } from '~/components/data-table'
import { LayerBar, LayerLegend, MostTime } from '~/components/layers'
import { bytes, int, ms, percent } from '~/lib/format'
import { slowestOf } from '~/lib/layers'
import type { RouteSorting } from '~/lib/search'
import { useView } from '~/lib/view'
import { JOB, WORK } from '~/lib/work'
import { Meter, shareOfHighest } from './meter'

/** Above 4%, users start to notice. */
const ERROR_NOTABLE = 0.04

type Row = RouteStats & {
  measure: BreakdownMeasure
  /** How the measure compares with the highest one in the list, from 0 to 1 */
  share: number
}

const column = createAppColumnHelper<Row>()

const route = column.display({
  id: 'route',
  header: 'Route',
  // Takes the room that is left, so a long path is cut before a number is
  meta: { className: 'max-lg:w-full max-lg:max-w-0' },
  cell: ({ row: { original } }) => (
    <>
      <Link
        to="/routes/$routeId"
        params={{ routeId: original.id }}
        className="row-link max-lg:block max-lg:truncate"
      >
        <RouteName method={original.method} path={original.path} />
      </Link>
      <p className="truncate text-xs text-muted-foreground">
        <ServiceTag service={original.service} />
      </p>
    </>
  ),
})

const meter = column.display({
  id: 'meter',
  header: () => <span className="sr-only">Compared with the highest</span>,
  meta: { className: 'w-full min-w-24 max-lg:hidden' },
  cell: ({ row: { original } }) => <Meter {...original} />,
})

const requests = column.accessor('count', {
  // A list has requests or jobs, never both
  header: ({ table }) =>
    WORK[table.getRowModel().rows[0]?.original.method === JOB ? 'jobs' : 'requests'].label,
  meta: { align: 'right', givesWay: true },
  cell: (cell) => int(cell.getValue()),
})

const failed = column.accessor('errorRate', {
  header: 'Failed',
  meta: { align: 'right' },
  cell: (cell) => (
    <span className={cn(cell.getValue() > ERROR_NOTABLE && 'font-medium text-critical-ink')}>
      {percent(cell.getValue())}
    </span>
  ),
})

const speed = (key: 'p50' | 'p95' | 'p99', header: string, optional: 'max-sm:hidden' | 'max-md:hidden') =>
  column.accessor(key, {
    header,
    meta: { align: 'right', optional },
    cell: (cell) => ms(cell.getValue()),
  })

const trend = column.display({
  id: 'trend',
  header: 'p95 trend',
  meta: { className: 'pl-6 max-lg:hidden' },
  cell: ({ row: { original } }) => (
    <SparkLine values={original.trend} color="var(--time)" label={`p95 trend for ${original.path}`} />
  ),
})

const sent = column.accessor('sentBytes', {
  header: 'Data sent',
  sortUndefined: 'last',
  meta: { align: 'right', optional: 'max-md:hidden' },
  // Background jobs answer nobody, and some apps don't say how big their answers are
  cell: (cell) => cell.getValue() !== null && bytes(cell.getValue()!),
})

const mostTime = column.display({
  id: 'mostTime',
  header: 'Most time in',
  meta: { className: 'pl-6 max-lg:hidden' },
  cell: ({ row: { original } }) => <MostTime layers={slowestOf(original.layers).times} />,
})

const layers = column.display({
  id: 'layers',
  header: 'Time by layer',
  meta: { className: 'min-w-48 pl-6 max-lg:hidden' },
  cell: ({ row: { original } }) => {
    const { speed, times } = slowestOf(original.layers)
    return (
      // Above the row's click area, so the numbers can be hovered and a click still goes to the same page
      <Link to="/routes/$routeId" params={{ routeId: original.id }} tabIndex={-1} className="relative block">
        <LayerBar layers={times} speed={speed} />
      </Link>
    )
  },
})

const NORMAL = [
  route,
  meter,
  requests,
  failed,
  speed('p50', 'Typical', 'max-md:hidden'),
  speed('p95', 'Slowest 5%', 'max-sm:hidden'),
]
const ADVANCED = [
  route,
  meter,
  requests,
  failed,
  speed('p50', 'p50', 'max-md:hidden'),
  speed('p95', 'p95', 'max-sm:hidden'),
  speed('p99', 'p99', 'max-md:hidden'),
]

const COLUMNS = {
  normal: {
    usual: column.columns(NORMAL),
    p95: column.columns([...NORMAL, mostTime]),
    sentBytes: column.columns([...NORMAL, sent]),
  },
  advanced: {
    usual: column.columns([...ADVANCED, trend]),
    p95: column.columns([...ADVANCED, trend, layers]),
    sentBytes: column.columns([...ADVANCED, sent]),
  },
}

type RouteTableProps = {
  /** What the chart above shows. The routes with the most of it come first. */
  measure: BreakdownMeasure
  routes: RouteStats[]
  search: RouteSorting
  onChange: (sorting: RouteSorting) => void
  /** Shows instead of the table when there are no routes. */
  empty: ReactNode
}

/** Routes with their numbers. Click a row to open the route. */
export function RouteTable({ measure, routes, search, onChange, empty }: RouteTableProps) {
  const { view } = useView()
  const shareOf = shareOfHighest(routes.map((stats) => stats[measure]))
  const columns = COLUMNS[view][measure === 'p95' || measure === 'sentBytes' ? measure : 'usual']
  const { sorting, onSortingChange } = sortingInUrl(search, measure, onChange)
  const table = useAppTable({
    columns,
    data: routes.map((stats) => ({ ...stats, measure, share: shareOf(stats[measure]) })),
    getRowId: ({ id }) => id,
    // The server has more routes than these
    manualSorting: true,
    state: { sorting },
    onSortingChange,
  })
  if (routes.length === 0) return empty
  return (
    <>
      <DataTable table={table} label="Routes" />
      {measure === 'p95' && view === 'advanced' && (
        <div className="mt-4 max-lg:hidden">
          <LayerLegend of={routes.map((stats) => slowestOf(stats.layers).times)} />
        </div>
      )}
    </>
  )
}
