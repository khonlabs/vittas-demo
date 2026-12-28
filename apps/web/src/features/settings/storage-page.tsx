import { useSuspenseQuery } from '@tanstack/react-query'
import type { Storage, StoredTable } from '@vittas/contracts'
import { DAY_MS, dayName, dayOf } from '@vittas/core/month'
import { forecastStorage, importedProjects, KEPT_FOR, maxSizeOf, sizeOf } from '@vittas/core/retention'
import { createAppColumnHelper, DataTable, useAppTable } from '~/components/data-table'
import { PageHeader, Section } from '~/components/page'
import { Ratio } from '~/components/ratio'
import { Stat, Stats } from '~/components/stats'
import { bytes, count, date } from '~/lib/format'
import { queries } from '~/lib/queries'
import { RetentionForm } from './retention-form'

/** How long this installation keeps data, what that takes on the disk, and the settings for both. */
export function StoragePage() {
  const { data } = useSuspenseQuery(queries.storage())
  return (
    <>
      <PageHeader
        title="Storage"
        note="How long this server keeps data, and how much of the disk it may use. Every organization shares it."
      />
      <div className="space-y-section">
        <Summary storage={data} />
        <Section
          title="How much to keep"
          note={`Vittas checks every 10 minutes and deletes whole days in UTC, the oldest first. Today always stays. Projects, issues, settings and the monthly usage are never deleted.${importNote(data)}`}
        >
          <RetentionForm storage={data} />
        </Section>
        {data.parts.length > 0 && (
          <Section
            title="What takes the space"
            note="The size on the disk, after compression. The Usage page counts data before compression, so its numbers are higher."
          >
            <Tables storage={data} />
          </Section>
        )}
      </div>
    </>
  )
}

/** Explains why there is data that is older than the settings allow */
function importNote({ imports, retention, at }: Storage) {
  const { length } = importedProjects(imports, retention.numberDays, at)
  if (length === 0) return ''
  const latest = Math.max(...imports.map(({ importedAt }) => importedAt))
  return ` The older data of ${count(length, 'imported project')} counts from the day of the import, which was ${date(latest)} for the last one.`
}

function Summary({ storage }: { storage: Storage }) {
  const { retention, at, parts, disk } = storage
  const used = sizeOf(parts)
  const limit = maxSizeOf(retention, disk)
  const expected = forecastStorage(storage, retention, limit, at)
  const requests = parts.filter(({ table }) => table === 'requests')
  const oldest = Math.min(...requests.map(({ from }) => from))
  return (
    <Stats>
      <Stat label="On the disk now" value={bytes(used)}>
        Of at most {bytes(limit)}
        <span className="mt-2 block h-2 bg-accent" aria-hidden>
          <span
            className="block h-full bg-primary"
            style={{ width: `${Math.min(1, used / limit) * 100}%` }}
          />
        </span>
      </Stat>
      <Stat label="Expected" value={expected ? bytes(expected.bytes) : 'Not yet'}>
        {expected ? 'At the current pace' : 'Needs one full day of data'}
      </Stat>
      <Stat label="Requests go back to" value={requests.length > 0 ? dayName(dayOf(oldest)) : 'None yet'}>
        {requests.length > 0 && count(Math.ceil((at - oldest) / DAY_MS), 'day')}
      </Stat>
      <Stat label="Free on the disk" value={bytes(disk.freeBytes)}>
        Of {bytes(disk.totalBytes)}
      </Stat>
    </Stats>
  )
}

const TABLES: Record<StoredTable, { name: string; note: string }> = {
  spans: { name: 'Traces', note: 'Every step of the requests that sampling kept' },
  requests: { name: 'Requests and jobs', note: 'One row for each, also without its trace' },
  logs: { name: 'Logs', note: 'Every line that the apps wrote' },
  exceptions: { name: 'Errors', note: 'Every time that one happened' },
  metric_points: { name: 'Metrics', note: 'Such as memory and processor use' },
  request_stats_1m: { name: 'Counts per minute', note: 'What alerts are measured with' },
}

type Row = { table: StoredTable; days: number; size: number; share: number }

const column = createAppColumnHelper<Row>()
const COLUMNS = column.columns([
  column.accessor('table', {
    header: 'Data',
    enableSorting: false,
    meta: { className: 'max-sm:w-full max-sm:max-w-0' },
    cell: (cell) => {
      const { name, note } = TABLES[cell.getValue()]
      return (
        <div className="py-0.5 whitespace-normal">
          <p className="font-medium">{name}</p>
          <p className="text-xs text-muted-foreground">{note}</p>
        </div>
      )
    },
  }),
  column.accessor('days', {
    header: 'Kept for',
    enableSorting: false,
    meta: { align: 'right' },
    cell: (cell) => count(cell.getValue(), 'day'),
  }),
  column.accessor('size', {
    header: 'Size',
    enableSorting: false,
    meta: { align: 'right' },
    cell: (cell) => <span className="font-medium">{bytes(cell.getValue())}</span>,
  }),
  column.accessor('share', {
    header: 'Share',
    enableSorting: false,
    meta: { align: 'right', className: 'max-sm:hidden md:w-56' },
    cell: (cell) => <Ratio ratio={cell.getValue()} />,
  }),
])

function Tables({ storage: { retention, parts } }: { storage: Storage }) {
  const total = sizeOf(parts)
  const rows = [...Map.groupBy(parts, ({ table }) => table)]
    .map(([table, days]): Row => {
      const size = sizeOf(days)
      return { table, days: retention[KEPT_FOR[table]], size, share: size / total }
    })
    .toSorted((a, b) => b.size - a.size)
  const table = useAppTable({ columns: COLUMNS, data: rows, getRowId: (row) => row.table })
  return <DataTable table={table} label="Data on the disk" />
}
