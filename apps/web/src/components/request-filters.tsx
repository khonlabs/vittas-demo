import { RouteSelect } from '~/components/route-select'
import { SearchInput } from '~/components/search-input'
import { Segmented } from '~/components/segmented'
import { Button } from '~/components/ui/button'
import { CloseIcon } from '~/icons'
import { DIMENSIONS, dimensionValue } from '~/lib/dimensions'
import { useProject, useScope } from '~/lib/scope'
import type { RequestFilterSearch } from '~/lib/search'

/** These have no field of their own, because people pick them from what they see on the explore page. */
const PICKED = ['method', 'code', 'version', 'environment', 'framework'] as const

export const NO_FILTERS: RequestFilterSearch = {
  q: undefined,
  status: undefined,
  route: undefined,
  method: undefined,
  code: undefined,
  version: undefined,
  environment: undefined,
  framework: undefined,
}

type RequestFiltersProps = {
  search: RequestFilterSearch
  onChange: (patch: RequestFilterSearch) => void
}

export function RequestFilters({ search, onChange }: RequestFiltersProps) {
  const { routes } = useProject()
  const { service } = useScope()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SearchInput
        label="Search requests"
        placeholder="Path or trace ID"
        className="w-full sm:w-64"
        value={search.q ?? ''}
        onChange={(q) => onChange({ q: q || undefined })}
      />
      <RouteSelect
        routes={service === 'all' ? routes : routes.filter((r) => r.service === service)}
        value={search.route ?? null}
        onChange={(id) => onChange({ route: id ?? undefined })}
      />
      <Segmented
        label="Status"
        value={search.status ?? 'all'}
        onChange={(status) => onChange({ status: status === 'all' ? undefined : status })}
        options={[
          { value: 'all', label: 'All' },
          { value: 'ok', label: 'OK' },
          { value: '4xx', label: '4xx' },
          { value: 'error', label: 'Failed' },
        ]}
      />
      {PICKED.map((dimension) => {
        const value = search[dimension]
        return (
          value !== undefined && (
            <Button
              key={dimension}
              variant="secondary"
              className="h-9"
              onClick={() => onChange({ [dimension]: undefined })}
            >
              {DIMENSIONS[dimension]}: {dimensionValue(dimension, value)}
              <CloseIcon />
              <span className="sr-only">Clear this filter</span>
            </Button>
          )
        )
      })}
    </div>
  )
}
