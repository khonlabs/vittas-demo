import { Link } from '@tanstack/react-router'
import { functionalUpdate, type SortingState } from '@tanstack/react-table'
import type { ExploreGroup, Measure, Split } from '@vitthas/contracts'
import type { ReactNode } from 'react'
import { createAppColumnHelper, DataTable, useAppTable } from '~/components/data-table'
import { Panel, TextLink } from '~/components/page'
import { DIMENSIONS } from '~/lib/dimensions'
import type { ExploreSearch, RequestsSearch } from '~/lib/search'
import { MEASURES } from './measures'

type Row = ExploreGroup & {
  label: ReactNode
  /** The color of its line. Only the first few have one. */
  color?: string
  /** Leaves only this group on the page. Missing when there is a single one. */
  narrow?: ExploreSearch & { service?: string }
  /** The requests behind the numbers */
  requests: RequestsSearch & { service?: string }
}

const column = createAppColumnHelper<Row>()

const measure = (key: Measure, header: string, className?: string) =>
  column.accessor(key, {
    header,
    meta: { align: 'right', className },
    cell: (cell) => {
      const value = cell.getValue()
      return value === null ? null : MEASURES[key].format(value)
    },
  })

const columnsFor = (heading: string) =>
  column.columns([
    column.accessor('name', {
      header: heading,
      enableSorting: false,
      // Takes the room that is left, and cuts off long names
      meta: { className: 'w-full max-w-0' },
      cell: ({ row: { original } }) => (
        <div className="flex items-center gap-2.5">
          <span aria-hidden className="size-2 shrink-0" style={{ background: original.color }} />
          {original.narrow ? (
            <Link
              from="/explore"
              to="/explore"
              search={(prev) => ({ ...prev, ...original.narrow })}
              className="row-link min-w-0 truncate"
            >
              {original.label}
            </Link>
          ) : (
            original.label
          )}
        </div>
      ),
    }),
    measure('count', 'Requests'),
    measure('errorRate', 'Failed'),
    measure('p50', 'p50', 'max-md:hidden'),
    measure('p95', 'p95', 'max-sm:hidden'),
    measure('p99', 'p99', 'max-md:hidden'),
    measure('sentBytes', 'Data sent', 'max-lg:hidden'),
    column.display({
      id: 'requests',
      header: () => <span className="sr-only">Requests</span>,
      meta: { align: 'right', className: 'pl-6 max-sm:hidden' },
      cell: ({ row: { original } }) => (
        // Above the row's click area
        <TextLink to="/requests" search={original.requests} className="relative text-xs">
          See requests
        </TextLink>
      ),
    }),
  ])

const COLUMNS = {
  none: columnsFor('All requests'),
  service: columnsFor(DIMENSIONS.service),
  route: columnsFor(DIMENSIONS.route),
  method: columnsFor(DIMENSIONS.method),
  code: columnsFor(DIMENSIONS.code),
  version: columnsFor(DIMENSIONS.version),
  environment: columnsFor(DIMENSIONS.environment),
  framework: columnsFor(DIMENSIONS.framework),
}

type GroupTableProps = {
  by: Split
  rows: Row[]
  measure: Measure
  onMeasure: (measure: Measure) => void
}

/** The numbers of each group. A click on a heading puts that number on the chart, and the highest ones come first. */
export function GroupTable({ by, rows, measure, onMeasure }: GroupTableProps) {
  const sorting: SortingState = [{ id: measure, desc: true }]
  const table = useAppTable({
    columns: COLUMNS[by],
    data: rows,
    getRowId: ({ name }) => name,
    manualSorting: true,
    state: { sorting },
    onSortingChange: (updater) => {
      const [next] = functionalUpdate(updater, sorting)
      if (next) onMeasure(next.id as Measure)
    },
  })
  return (
    <Panel>
      <DataTable table={table} label="Groups" />
    </Panel>
  )
}
