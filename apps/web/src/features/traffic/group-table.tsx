import { Link } from '@tanstack/react-router'
import { functionalUpdate, type SortingState } from '@tanstack/react-table'
import type { Breakdown, BreakdownGroup, BreakdownMeasure, Dimension } from '@vittas/contracts'
import type { ReactNode } from 'react'
import { type ColumnMeta, createAppColumnHelper, DataTable, useAppTable } from '~/components/data-table'
import { DIMENSIONS } from '~/lib/dimensions'
import { bytes, int, ms, percent } from '~/lib/format'
import { lineColors } from '~/lib/metrics'
import type { ScopeSearch, TrafficSearch } from '~/lib/search'
import { useSpeedName } from '~/lib/speeds'
import { groupNames } from './group-name'
import { Meter, shareOfHighest } from './meter'

type Row = BreakdownGroup & {
  label: ReactNode
  /** The color of its line. Only the first few have one. */
  color?: string
  /** Leaves only this part on the page. */
  narrow: TrafficSearch & Pick<ScopeSearch, 'environment' | 'service'>
  measure: BreakdownMeasure
  share: number
}

const column = createAppColumnHelper<Row>()

const number = (
  key: BreakdownMeasure,
  header: string | (() => string),
  format: (value: number) => string,
  onSmallScreens?: Pick<ColumnMeta, 'optional' | 'givesWay'>,
) =>
  column.accessor(key, {
    header,
    meta: { align: 'right', ...onSmallScreens },
    cell: (cell) => {
      const value = cell.getValue()
      return value === null ? null : format(value)
    },
  })

const SlowestHeading = () => useSpeedName()('p95')

const columnsFor = (heading: string) =>
  column.columns([
    column.accessor('name', {
      header: heading,
      enableSorting: false,
      // Takes the room that is left, so a long name is cut before a number is
      meta: { className: 'max-lg:w-full max-lg:max-w-0' },
      cell: ({ row: { original } }) => (
        <div className="flex items-center gap-2.5">
          <span aria-hidden className="size-2 shrink-0" style={{ background: original.color }} />
          <Link
            from="/requests"
            to="/requests"
            search={(prev) => ({ ...prev, ...original.narrow })}
            className="row-link min-w-0 max-lg:truncate"
          >
            {original.label}
          </Link>
        </div>
      ),
    }),
    column.display({
      id: 'meter',
      meta: { className: 'w-full min-w-24 max-lg:hidden' },
      cell: ({ row: { original } }) => <Meter {...original} />,
    }),
    number('count', 'Requests', int, { givesWay: true }),
    number('errorRate', 'Failed', percent),
    number('p95', SlowestHeading, ms, { optional: 'max-sm:hidden' }),
    number('sentBytes', 'Data sent', bytes, { optional: 'max-md:hidden' }),
  ])

const COLUMNS: Record<Dimension, ReturnType<typeof columnsFor>> = {
  service: columnsFor(DIMENSIONS.service),
  route: columnsFor(DIMENSIONS.route),
  method: columnsFor(DIMENSIONS.method),
  code: columnsFor(DIMENSIONS.code),
  version: columnsFor(DIMENSIONS.version),
  environment: columnsFor(DIMENSIONS.environment),
  framework: columnsFor(DIMENSIONS.framework),
}

type GroupTableProps = {
  breakdown: Breakdown
  onMeasure: (measure: BreakdownMeasure) => void
}

/**
 * The parts of the requests, such as each version, with their numbers. A click on a row leaves only that part.
 * A click on a heading puts that number on the chart, and the parts with the most of it come first.
 */
export function GroupTable({ breakdown, onMeasure }: GroupTableProps) {
  const { by, groups, lines, measure } = breakdown
  const nameOf = groupNames(breakdown)
  const drawn = lines.map(({ name }) => name)
  const colorOf = lineColors(drawn)
  const shareOf = shareOfHighest(groups.map((group) => group[measure]))
  const sorting: SortingState = [{ id: measure, desc: true }]
  const table = useAppTable({
    columns: COLUMNS[by],
    data: groups.map((group) => ({
      ...group,
      label: nameOf(group.name).label,
      color: drawn.includes(group.name) ? colorOf(group.name) : undefined,
      narrow: { [by]: by === 'code' ? Number(group.name) : group.name, by: undefined },
      measure,
      share: shareOf(group[measure]),
    })),
    getRowId: ({ name }) => name,
    manualSorting: true,
    state: { sorting },
    onSortingChange: (updater) => {
      const [next] = functionalUpdate(updater, sorting)
      if (next) onMeasure(next.id as BreakdownMeasure)
    },
  })
  return <DataTable table={table} label={DIMENSIONS[by]} />
}
