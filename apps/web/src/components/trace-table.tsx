import { Link } from '@tanstack/react-router'
import type { TraceSummary } from '@vittas/contracts'
import { RouteName, StatusCode } from '~/components/badges'
import { createAppColumnHelper, DataTable, type sortingInUrl, useAppTable } from '~/components/data-table'
import { LayerBar, MostTime } from '~/components/layers'
import { useRowLink } from '~/components/side-panel'
import { dateTimeSec, ms } from '~/lib/format'
import { statusLabel } from '~/lib/request-status'
import { timeInWords, timeParts } from '~/lib/request-time'
import { useView } from '~/lib/view'

const column = createAppColumnHelper<TraceSummary>()
const when = (t: TraceSummary) => dateTimeSec(t.ts)

const status = column.display({
  id: 'status',
  header: 'Status',
  cell: ({ row: { original } }) => <RequestLink trace={original} />,
})

function RequestLink({ trace: t }: { trace: TraceSummary }) {
  const rowLink = useRowLink()
  return (
    <Link
      to="/traces/$traceId"
      params={{ traceId: t.id }}
      aria-label={`${t.method} ${t.path}, status ${statusLabel(t)}, ${timeInWords(t)}, ${when(t)}`}
      className="row-link"
      {...rowLink(t.id)}
    >
      <StatusCode request={t} />
    </Link>
  )
}

const route = column.display({
  id: 'route',
  header: 'Route',
  // Takes the room that is left, and cuts off long paths
  meta: { className: 'w-full max-w-0' },
  cell: ({ row: { original: t } }) => (
    <>
      <RouteName method={t.method} path={t.path} className="block truncate" />
      <span className="text-xs text-muted-foreground sm:hidden">{when(t)}</span>
    </>
  ),
})

const time = (className?: string) =>
  column.accessor('ts', {
    id: 'time',
    header: 'Time',
    meta: { className },
    cell: ({ row: { original: t } }) => <span className="text-xs text-muted-foreground">{when(t)}</span>,
  })

const layers = (className: string) =>
  column.display({
    id: 'layers',
    header: 'Time by layer',
    meta: { className: `min-w-56 pl-6 ${className}` },
    cell: ({ row: { original: t } }) => (
      // Above the row's click area, so the times can be hovered
      <div className="relative">
        <LayerBar layers={t.layers} />
      </div>
    ),
  })

const mostTime = (className: string) =>
  column.display({
    id: 'mostTime',
    header: 'Most time in',
    meta: { className: `pl-6 ${className}` },
    cell: ({ row: { original: t } }) => <MostTime layers={t.layers} />,
  })

const duration = column.accessor('duration', {
  header: 'Duration',
  meta: { align: 'right' },
  cell: ({ row: { original } }) =>
    timeParts(original).map(({ label, time }) =>
      label === 'open for' ? (
        <span key={label} className="block text-xs text-muted-foreground">
          {label} {ms(time)}
        </span>
      ) : (
        <span key={label} className="font-medium">
          {ms(time)}
        </span>
      ),
    ),
})

/** On a phone the time moves below the route, so the path has room. Next to a panel, where the time went makes room. */
const COLUMNS = {
  normal: column.columns([status, route, time('max-sm:hidden'), mostTime('@max-2xl:hidden'), duration]),
  advanced: column.columns([status, route, time('max-sm:hidden'), layers('@max-2xl:hidden'), duration]),
}
const COLUMNS_OF_ONE_ROUTE = {
  normal: column.columns([status, time(), mostTime('@max-lg:hidden'), duration]),
  advanced: column.columns([status, time(), layers('@max-lg:hidden'), duration]),
}

type TraceTableProps = {
  label: string
  traces: TraceSummary[]
  /** Leaves out the route when the whole table is about one route. */
  hideRoute?: boolean
  /** The server sorts, because it has more requests than this page. Without this, the order can't change. */
  sorting?: ReturnType<typeof sortingInUrl>
}

/** Requests in a table, with where their time went. Click a row to open it. */
export function TraceTable({ label, traces, hideRoute, sorting }: TraceTableProps) {
  const { view } = useView()
  const table = useAppTable({
    columns: (hideRoute ? COLUMNS_OF_ONE_ROUTE : COLUMNS)[view],
    data: traces,
    // A route called several times in one trace has several rows
    getRowId: (t) => `${t.id} ${t.ts} ${t.duration}`,
    manualSorting: true,
    enableSorting: sorting !== undefined,
    state: { sorting: sorting?.sorting ?? [] },
    onSortingChange: sorting?.onSortingChange,
  })
  return (
    <div className="@container">
      <DataTable table={table} label={label} />
    </div>
  )
}
