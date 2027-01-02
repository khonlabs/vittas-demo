import { useQuery } from '@tanstack/react-query'
import type { Bucket } from '@vittas/contracts'
import { useState } from 'react'
import { ChartFrame } from '~/components/charts/chart-frame'
import { Key } from '~/components/charts/key'
import { createAppColumnHelper, DataTable, useAppTable } from '~/components/data-table'
import { Button } from '~/components/ui/button'
import { Skeleton } from '~/components/ui/skeleton'
import { ChartIcon, TableIcon } from '~/icons'
import { barTime, int, ms } from '~/lib/format'
import { queries } from '~/lib/queries'
import type { RequestChartProps } from './props'
import { type Region, RequestCloud } from './request-cloud'

/** Every request as a dot, or their numbers over time as a table. */
export function RequestChart({ scope, filter, height, selected, onSelect }: RequestChartProps) {
  const [asTable, setAsTable] = useState(false)
  const timeline = useQuery(queries.timeline(scope, filter))
  // Thousands of points, so they stay out of the loader and are not embedded in the HTML
  const points = useQuery(queries.points(scope, filter))
  return (
    <ChartFrame
      title="Every request"
      note={
        <>
          <span className="max-sm:hidden pointer-coarse:hidden">
            Click a dot to open its trace, or drag to list the requests in an area
          </span>
          <Key color="var(--critical)">Failed</Key>
        </>
      }
      actions={
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          onClick={() => setAsTable(!asTable)}
        >
          {asTable ? <ChartIcon /> : <TableIcon />}
          {asTable ? 'Show chart' : 'Show table'}
        </Button>
      }
    >
      {!timeline.data ? (
        <Skeleton className="w-full" style={{ height }} />
      ) : asTable ? (
        <BucketTable
          buckets={timeline.data.buckets}
          bucketMs={timeline.data.bucketMs}
          completeUntil={timeline.data.completeUntil}
          height={height}
          onSelect={onSelect}
        />
      ) : (
        <RequestCloud
          {...timeline.data}
          points={points.data}
          height={height}
          region={selected}
          onSelectRegion={onSelect}
        />
      )}
    </ChartFrame>
  )
}

type BucketTableProps = {
  buckets: Bucket[]
  bucketMs: number
  completeUntil: number
  height: number
  onSelect: (region: Region) => void
}

const column = createAppColumnHelper<Bucket>()

/** A time without requests has no latency. It stays at the end in both directions. */
const latency = (id: 'p50' | 'p95' | 'p99') =>
  column.accessor((bucket) => bucket[id] ?? undefined, {
    id,
    header: id,
    sortUndefined: 'last',
    meta: { align: 'right' },
    cell: (cell) => {
      const value = cell.getValue()
      return value === undefined ? 'No data' : ms(value)
    },
  })

/** The same data as the chart, so a time range can be picked without dragging. */
function BucketTable({ buckets, bucketMs, completeUntil, height, onSelect }: BucketTableProps) {
  const columns = column.columns([
    column.accessor('ts', {
      header: 'Time',
      cell: (cell) => {
        const from = cell.getValue()
        const to = from + bucketMs
        return (
          <Button variant="link" className="h-auto p-0" onClick={() => onSelect({ from, to })}>
            {barTime(from, to, completeUntil)}
          </Button>
        )
      },
    }),
    column.accessor('count', {
      header: 'Requests',
      meta: { align: 'right' },
      cell: (cell) => int(cell.getValue()),
    }),
    column.accessor('errors', {
      header: 'Failed',
      meta: { align: 'right' },
      cell: (cell) => int(cell.getValue()),
    }),
    latency('p50'),
    latency('p95'),
    latency('p99'),
  ])
  const table = useAppTable({
    columns,
    data: buckets,
    getRowId: ({ ts }) => `${ts}`,
    initialState: { sorting: [{ id: 'ts', desc: true }] },
    enableSortingRemoval: false,
  })
  return (
    <div className="overflow-hidden border">
      <DataTable table={table} label="Requests over time" height={height} />
    </div>
  )
}
