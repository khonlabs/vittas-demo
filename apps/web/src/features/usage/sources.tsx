import { Link } from '@tanstack/react-router'
import type { Project, ServiceUsage, Used, UsedByKind } from '@vitthas/contracts'
import { createAppColumnHelper, DataTable, sortingInUrl, useAppTable } from '~/components/data-table'
import { Section } from '~/components/page'
import { Ratio } from '~/components/ratio'
import { Segmented } from '~/components/segmented'
import { bytes, int } from '~/lib/format'
import type { UsageSearch } from '~/lib/search'
import { USAGE_KINDS } from '~/lib/usage-kinds'
import { KINDS, mergeKinds, shareOf, totalOf } from './totals'

type Source = {
  id: string
  name: string
  /** The project of a service, when there are several */
  note?: string
  /** The slug of a project, which has a page of its own */
  project?: string
  kinds: UsedByKind
  size: number
  share: number
}

/** A longer table scrolls, so the routes below it stay easy to reach */
const ROWS_WITHOUT_SCROLL = 10
const TABLE_HEIGHT = 520

const column = createAppColumnHelper<Source>()
const COLUMNS = column.columns([
  column.accessor('name', {
    header: 'Name',
    enableSorting: false,
    cell: ({ row: { original: source } }) => (
      <div className="py-0.5">
        {source.project ? (
          <Link
            to="/settings/project-usage"
            search={(prev) => ({ month: prev.month, project: source.project, service: undefined })}
            className="row-link font-medium"
          >
            {source.name}
          </Link>
        ) : (
          <p className="font-medium">{source.name}</p>
        )}
        {source.note && <p className="text-xs text-muted-foreground">{source.note}</p>}
      </div>
    ),
  }),
  ...KINDS.map((kind) =>
    column.accessor((source) => source.kinds[kind].records, {
      id: kind,
      header: USAGE_KINDS[kind].label,
      meta: { align: 'right', className: 'max-md:hidden' },
      cell: (cell) => int(cell.getValue()),
    }),
  ),
  column.accessor('size', {
    header: 'Size',
    meta: { align: 'right' },
    cell: (cell) => <span className="font-medium">{bytes(cell.getValue())}</span>,
  }),
  column.accessor('share', {
    header: 'Share',
    enableSorting: false,
    meta: { align: 'right', className: 'md:w-56' },
    cell: (cell) => <Ratio ratio={cell.getValue()} />,
  }),
])

type SourcesProps = {
  services: ServiceUsage[]
  projects: Project[]
  total: Used
  search: UsageSearch
  onChange: (patch: UsageSearch) => void
}

/** Which projects or services stored the most. With one project, there is nothing to choose. */
export function Sources({ services, projects, total, search, onChange }: SourcesProps) {
  const nameOf = (slug: string) => projects.find((project) => project.slug === slug)?.name ?? slug
  const several = projects.length > 1
  const byProject = several && search.by !== 'service'
  const toSource = (source: Omit<Source, 'size' | 'share'>): Source => {
    const { bytes: size } = totalOf(source.kinds)
    return { ...source, size, share: shareOf(size, total.bytes) }
  }
  const sources = byProject
    ? [...Map.groupBy(services, ({ project }) => project)].map(([slug, parts]) =>
        toSource({
          id: slug,
          name: nameOf(slug),
          project: slug,
          kinds: mergeKinds(parts.map(({ kinds }) => kinds)),
        }),
      )
    : services.map(({ project, service, kinds }) =>
        toSource({
          id: `${project}/${service}`,
          name: service,
          note: several ? nameOf(project) : undefined,
          kinds,
        }),
      )
  const { sorting, onSortingChange } = sortingInUrl(search, 'size', onChange)
  const table = useAppTable({
    columns: COLUMNS,
    data: sources,
    getRowId: (source) => source.id,
    state: { sorting },
    onSortingChange,
  })
  return (
    <Section
      title="Where it comes from"
      actions={
        several && (
          <Segmented
            label="Show"
            value={byProject ? 'project' : 'service'}
            onChange={(by) => onChange({ by: by === 'service' ? by : undefined })}
            options={[
              { value: 'project', label: 'Projects' },
              { value: 'service', label: 'Services' },
            ]}
          />
        )
      }
    >
      <DataTable
        table={table}
        label={byProject ? 'Projects' : 'Services'}
        height={sources.length > ROWS_WITHOUT_SCROLL ? TABLE_HEIGHT : undefined}
      />
    </Section>
  )
}
