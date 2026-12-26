import { Link } from '@tanstack/react-router'
import type { RouteUsage, Usage, Used } from '@vitthas/contracts'
import { addUp } from '@vitthas/core/usage'
import { RouteName } from '~/components/badges'
import { createAppColumnHelper, DataTable, useAppTable } from '~/components/data-table'
import { Panel, Section } from '~/components/page'
import { Share } from '~/components/share'
import { bytes, int } from '~/lib/format'
import { useOrganization, useProjectsIn } from '~/lib/scope'
import { shareOf } from './totals'
import { Treemap } from './treemap'

/** A route with what its row shows */
export type RouteRow = RouteUsage & {
  /** The service, and its project when there are several */
  source: string
  share: number
}

const TABLE_HEIGHT = 420

const column = createAppColumnHelper<RouteRow>()
const COLUMNS = column.columns([
  column.accessor('path', {
    header: 'Route or job',
    enableSorting: false,
    cell: ({ row: { original: route } }) => (
      <div className="py-0.5">
        <Link
          to="/routes/$routeId"
          params={{ routeId: route.id }}
          search={{ project: route.project, service: undefined }}
          className="row-link"
        >
          <RouteName method={route.method} path={route.path} />
        </Link>
        <p className="text-xs text-muted-foreground">{route.source}</p>
      </div>
    ),
  }),
  column.accessor('calls', {
    header: 'Calls',
    meta: { align: 'right', className: 'max-md:hidden' },
    cell: (cell) => int(cell.getValue()),
  }),
  column.accessor((route) => shareOf(route.bytes, route.calls), {
    id: 'perCall',
    header: 'Size per call',
    meta: { align: 'right', className: 'max-md:hidden' },
    cell: (cell) => bytes(cell.getValue()),
  }),
  column.accessor('bytes', {
    header: 'Size',
    meta: { align: 'right' },
    cell: (cell) => <span className="font-medium">{bytes(cell.getValue())}</span>,
  }),
  column.accessor('share', {
    header: 'Share',
    enableSorting: false,
    meta: { align: 'right', className: 'md:w-56' },
    cell: (cell) => <Share ratio={cell.getValue()} />,
  }),
])

/** What to look at first when less has to be stored: the routes and jobs that store the most, as a map and as a list. */
export function RouteUsageSection({ usage: { routes, noRoute }, total }: { usage: Usage; total: Used }) {
  const projects = useProjectsIn(useOrganization().id)
  const several = projects.length > 1
  const rows = routes.map((route): RouteRow => ({
    ...route,
    source: several
      ? `${route.service} in ${projects.find(({ slug }) => slug === route.project)?.name ?? route.project}`
      : route.service,
    share: shareOf(route.bytes, total.bytes),
  }))
  const table = useAppTable({
    columns: COLUMNS,
    data: rows,
    getRowId: (route) => `${route.project}/${route.id}`,
    initialState: { sorting: [{ id: 'bytes', desc: true }] },
  })
  if (rows.length === 0) return null
  // The server sends the largest ones only
  const unlistedBytes = total.bytes - noRoute.bytes - addUp(routes).bytes
  return (
    <Section
      title="Routes and jobs that store the most"
      note="A route counts with the spans and errors of its requests. A larger block stores more."
    >
      <Treemap routes={rows} unlistedBytes={unlistedBytes} noRouteBytes={noRoute.bytes} total={total} />
      <Panel className="mt-4">
        <DataTable
          table={table}
          label="Routes and jobs"
          height={rows.length > 8 ? TABLE_HEIGHT : undefined}
        />
      </Panel>
    </Section>
  )
}
