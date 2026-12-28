import type { Dimension } from '@vittas/contracts'
import { type ReactNode, use } from 'react'
import { RouteName } from '~/components/badges'
import { SearchInput } from '~/components/search-input'
import { Segmented } from '~/components/segmented'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { CloseIcon } from '~/icons'
import { DIMENSIONS, dimensionValue } from '~/lib/dimensions'
import { SeveralEnvironments } from '~/lib/environments'
import { useProject } from '~/lib/scope'
import type { RequestFilterSearch, ScopeSearch, TrafficSearch } from '~/lib/search'
import { useAdvanced } from '~/lib/view'

/** These have no field of their own, because people pick them from what they see on the page. */
const PICKED = ['route', 'method', 'code', 'version', 'framework'] as const

export const NO_FILTERS: RequestFilterSearch = {
  q: undefined,
  status: undefined,
  route: undefined,
  method: undefined,
  code: undefined,
  version: undefined,
  framework: undefined,
}

type FiltersProps = {
  search: TrafficSearch
  onChange: (patch: TrafficSearch & Pick<ScopeSearch, 'environment'>) => void
}

/** Decides which requests the whole page is about, and in Advanced what they are split by. */
export function Filters({ search, onChange }: FiltersProps) {
  const advanced = useAdvanced()
  return (
    <div className="mb-6 flex flex-wrap items-center gap-2">
      <SearchInput
        label="Search requests"
        placeholder="Path or trace ID"
        className="w-full sm:w-64"
        value={search.q ?? ''}
        onChange={(q) => onChange({ q: q || undefined })}
      />
      <Segmented
        label="Status"
        value={search.status ?? 'all'}
        onChange={(status) => onChange({ status: status === 'all' ? undefined : status })}
        options={[
          { value: 'all', label: 'All' },
          { value: 'ok', label: 'OK' },
          { value: 'error', label: 'Failed' },
          { value: '4xx', label: '4xx' },
        ]}
      />
      {PICKED.map((dimension) => {
        const value = search[dimension]
        return (
          value !== undefined && (
            <Chip key={dimension} onClear={() => onChange({ [dimension]: undefined })}>
              {dimension === 'route' ? (
                <PickedRoute id={String(value)} />
              ) : (
                `${DIMENSIONS[dimension]}: ${dimensionValue(dimension, value)}`
              )}
            </Chip>
          )
        )
      })}
      {(advanced || search.by) && (
        <CompareBy
          value={search.by}
          // One environment alone has nothing to compare it with
          onChange={(by) => onChange({ by, ...(by === 'environment' && { environment: 'all' }) })}
        />
      )}
    </div>
  )
}

const Chip = ({ onClear, children }: { onClear: () => void; children: ReactNode }) => (
  <Button variant="secondary" className="h-8" onClick={onClear}>
    {children}
    <CloseIcon />
    <span className="sr-only">Clear this filter</span>
  </Button>
)

function PickedRoute({ id }: { id: string }) {
  const route = useProject().routes.find((known) => known.id === id)
  return route ? <RouteName method={route.method} path={route.path} /> : 'A route without requests'
}

const SPLITS = Object.entries(DIMENSIONS) as [Dimension, string][]

type CompareByProps = { value?: Dimension; onChange: (by: Dimension | undefined) => void }

/** Splits the chart and the list, such as to see if a new version is slower than the one before. */
function CompareBy({ value, onChange }: CompareByProps) {
  const several = use(SeveralEnvironments)
  const splits = SPLITS.filter(([dimension]) => several || dimension !== 'environment' || dimension === value)
  return (
    <Select value={value ?? null} onValueChange={(next) => onChange(next ?? undefined)}>
      <SelectTrigger aria-label="Compare by" className="h-8! sm:ml-auto">
        <SelectValue>
          <span className="text-muted-foreground">Compare by</span> {value ? DIMENSIONS[value] : 'nothing'}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false}>
        <SelectItem value={null} className="h-9">
          Nothing
        </SelectItem>
        {splits.map(([dimension, label]) => (
          <SelectItem key={dimension} value={dimension} className="h-9">
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
