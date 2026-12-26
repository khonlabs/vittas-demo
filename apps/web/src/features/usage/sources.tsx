import type { ServiceUsage, Used, UsedByKind } from '@vitthas/contracts'
import { createAppColumnHelper, DataTable, sortingInUrl, useAppTable } from '~/components/data-table'
import { Panel, Section } from '~/components/page'
import { Segmented } from '~/components/segmented'
import { Share } from '~/components/share'
import { bytes, int } from '~/lib/format'
import { useOrganization, useProjectsIn } from '~/lib/scope'
import type { UsageSearch } from '~/lib/search'
import { USAGE_KINDS } from '~/lib/usage-kinds'
import { KINDS, mergeKinds, shareOf, totalOf } from './totals'

type Source = {
  id: string
  name: string
  /** The project of a service, when there are several */
  note?: string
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
        <p className="font-medium">{source.name}</p>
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
    cell: (cell) => <Share ratio={cell.getValue()} />,
  }),
])

type SourcesProps = {
  services: ServiceUsage[]
  total: Used
  search: UsageSearch
  onChange: (patch: UsageSearch) => void
}

/** Which services or projects stored the most. With one project, there is nothing to choose. */
export function Sources({ services, total, search, onChange }: SourcesProps) {
  const projects = useProjectsIn(useOrganization().id)
  const nameOf = (slug: string) => projects.find((project) => project.slug === slug)?.name ?? slug
  const several = projects.length > 1
  const byProject = several && search.by === 'project'
  const toSource = (source: Omit<Source, 'size' | 'share'>): Source => {
    const { bytes: size } = totalOf(source.kinds)
    return { ...source, size, share: shareOf(size, total.bytes) }
  }
  const sources = byProject
    ? [...Map.groupBy(services, ({ project }) => project)].map(([slug, parts]) =>
        toSource({ id: slug, name: nameOf(slug), kinds: mergeKinds(parts.map(({ kinds }) => kinds)) }),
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
            onChange={(by) => onChange({ by: by === 'project' ? by : undefined })}
            options={[
              { value: 'service', label: 'Services' },
              { value: 'project', label: 'Projects' },
            ]}
          />
        )
      }
    >
      <Panel>
        <DataTable
          table={table}
          label={byProject ? 'Projects' : 'Services'}
          height={sources.length > ROWS_WITHOUT_SCROLL ? TABLE_HEIGHT : undefined}
        />
      </Panel>
    </Section>
  )
}
