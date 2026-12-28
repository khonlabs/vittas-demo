import {
  type Column,
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  createTableHook,
  filterFn_includesString,
  functionalUpdate,
  metaHelper,
  type OnChangeFn,
  type ReactTable,
  type RowData,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
} from '@tanstack/react-table'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import { ArrowDownIcon, ArrowUpIcon } from '~/icons'

export type ColumnMeta = {
  /** Numbers line up on the right. */
  align?: 'right'
  /** For the heading and every cell, such as the width or when to hide the column. */
  className?: string
  /** Leaves the column out on small screens, unless the rows are sorted by it. */
  optional?: 'max-sm:hidden' | 'max-md:hidden'
  /** Makes room on a phone for an optional column that the rows are sorted by, so their names stay readable. */
  givesWay?: true
}

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  columnFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  filterFns: { includesString: filterFn_includesString },
  columnMeta: metaHelper<ColumnMeta>(),
})

/** Every table uses this hook, then shows itself with `DataTable`. The highest value comes first, because that is where problems are. */
export const { useAppTable, createAppColumnHelper } = createTableHook({
  features,
  sortDescFirst: true,
  enableMultiSort: false,
})

type UrlSorting<Key extends string> = { sort?: Key; order?: 'asc' }

/** Table options that keep the sorting in the URL. The usual order stays out of it, and comes back on the third click on a heading. */
export function sortingInUrl<Key extends string>(
  { sort, order }: UrlSorting<Key>,
  usual: Key,
  onChange: (sorting: UrlSorting<Key>) => void,
) {
  const sorting: SortingState = [{ id: sort ?? usual, desc: order !== 'asc' }]
  const onSortingChange: OnChangeFn<SortingState> = (updater) => {
    const [next = { id: usual, desc: true }] = functionalUpdate(updater, sorting)
    onChange({
      sort: next.id === usual ? undefined : (next.id as Key),
      order: next.desc ? undefined : 'asc',
    })
  }
  return { sorting, onSortingChange }
}

type DataTableProps<Row extends RowData> = {
  table: ReactTable<typeof features, Row>
  label: string
  /** Scrolls inside this height, below headings that stay in place. */
  height?: number
}

export function DataTable<Row extends RowData>({ table, label, height }: DataTableProps<Row>) {
  // Without a heading to sort by, the keyboard has nothing to focus and could not scroll the table
  const sortable = table.getAllLeafColumns().some((column) => column.getCanSort())
  const sortedBy = table.getAllLeafColumns().find((column) => column.getIsSorted())
  const classOf = (column: Column<typeof features, Row>) => {
    const { align, className, optional, givesWay } = column.columnDef.meta ?? {}
    return cn(
      align === 'right' && 'text-right',
      className,
      column.id !== sortedBy?.id && optional,
      givesWay && sortedBy?.columnDef.meta?.optional && 'max-sm:hidden',
    )
  }
  return (
    <div
      className="overflow-auto border-b outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      style={{ height }}
      {...(!sortable && { tabIndex: 0, role: 'region', 'aria-label': label })}
    >
      <Table
        aria-label={label}
        className="tabular-nums [&_:is(td,th):first-child]:pl-3 [&_:is(td,th):last-child]:pr-3"
      >
        <TableHeader className="sticky top-0 z-10 bg-(--surface)">
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id} className="hover:bg-transparent">
              {group.headers.map((header) => {
                const sorted = header.column.getIsSorted()
                const content = <table.FlexRender header={header} />
                return (
                  <TableHead
                    key={header.id}
                    aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={classOf(header.column)}
                  >
                    {header.column.getCanSort() ? (
                      <SortButton
                        sorted={sorted}
                        align={header.column.columnDef.meta?.align}
                        onSort={() => header.column.toggleSorting()}
                      >
                        {content}
                      </SortButton>
                    ) : (
                      content
                    )}
                  </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            // Only a row that leads somewhere reacts to the pointer
            <TableRow
              key={row.id}
              className="relative hover:bg-transparent has-[.row-link]:hover:bg-muted/60 in-the-panel:bg-accent in-the-panel:shadow-[inset_2px_0_var(--foreground)] in-the-panel:hover:bg-accent"
            >
              {row.getAllCells().map((cell) => (
                <TableCell key={cell.id} className={classOf(cell.column)}>
                  <table.FlexRender cell={cell} />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

type SortButtonProps = {
  sorted: false | 'asc' | 'desc'
  align?: 'right'
  onSort: () => void
  children: ReactNode
}

/** The arrow sits on the inner side of the label, so labels stay in line with the values below them. */
function SortButton({ sorted, align, onSort, children }: SortButtonProps) {
  const Arrow = sorted === 'asc' ? ArrowUpIcon : ArrowDownIcon
  return (
    <button
      type="button"
      onClick={onSort}
      className={cn(
        '-mx-1.5 inline-flex h-8 items-center gap-1 px-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
        align !== 'right' && 'flex-row-reverse',
        sorted && 'font-medium',
      )}
    >
      <Arrow className={cn('size-3.5 transition-opacity', !sorted && 'opacity-0')} />
      {children}
    </button>
  )
}
