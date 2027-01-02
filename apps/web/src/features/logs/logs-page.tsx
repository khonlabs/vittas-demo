import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import type { Log, LogsPage as Page, LogVolume } from '@vittas/contracts'
import type { LogLevel } from '@vittas/semantics'
import { CountChart, type Part } from '~/components/charts/count-chart'
import { Key } from '~/components/charts/key'
import { LogList } from '~/components/log-list'
import { PageHeader, TextLink } from '~/components/page'
import { Pagination } from '~/components/pagination'
import { SearchInput } from '~/components/search-input'
import { Segmented } from '~/components/segmented'
import { PausedNote, useRowLink } from '~/components/side-panel'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Button } from '~/components/ui/button'
import { RequestsInPanel } from '~/features/trace/requests-in-panel'
import { CloseIcon, LogsIcon, NoMatchIcon } from '~/icons'
import { count, dateTimeSec, span } from '~/lib/format'
import { heldWhile, queries } from '~/lib/queries'
import { useCanEdit, useProject, useScope } from '~/lib/scope'
import type { LogsSearch } from '~/lib/search'

const pageRoute = getRouteApi('/_app/logs')

const PARTS: Part<LogVolume['buckets'][number]>[] = [
  { label: 'Errors', color: 'var(--critical)', of: ({ errors }) => errors },
  { label: 'Warnings', color: 'var(--warn)', of: ({ warnings }) => warnings },
  { label: 'The rest', color: 'var(--ok)', of: ({ count, errors, warnings }) => count - errors - warnings },
]

/** Each level also shows everything more serious. */
const LEVELS: { value: LogLevel | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'info', label: 'Info and up' },
  { value: 'warn', label: 'Warnings and up' },
  { value: 'error', label: 'Errors' },
]

const when = ({ ts }: Log) => dateTimeSec(ts)

/** From a line to the rest of what is known about its request. */
function Links({ traceId, spanId, requestError }: Page['items'][number]) {
  const rowLink = useRowLink()
  if (!traceId) return null
  const step = spanId ?? undefined
  return (
    <p className="flex flex-wrap gap-x-6 gap-y-2">
      <TextLink to="/traces/$traceId" params={{ traceId }} search={{ step }} {...rowLink(traceId, step)}>
        Open the request that wrote this
      </TextLink>
      {requestError && (
        <TextLink to="/errors/$fingerprint" params={{ fingerprint: requestError.fingerprint }}>
          Open the {requestError.type} in that request
        </TextLink>
      )}
    </p>
  )
}

export function LogsPage() {
  const scope = useScope()
  const canEdit = useCanEdit()
  const { environments, services } = useProject()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery({ ...queries.logs(scope, search), ...heldWhile(search.open) })
  const volume = useQuery(queries.logVolume(scope, search))
  if (!data || !volume.data) return <PageSkeleton />

  // Changing a filter always starts at the first page
  const update = (patch: LogsSearch) =>
    navigate({
      search: (prev) => ({ ...prev, page: undefined, ...patch }),
      replace: true,
      resetScroll: false,
    })
  const { q, level, from, to } = search
  const selected = from !== undefined && to !== undefined ? { from, to } : undefined
  const inSeveral = scope.environment === 'all' && environments.length > 1
  const clear = { q: undefined, level: undefined, from: undefined, to: undefined }
  return (
    <RequestsInPanel>
      <PageHeader title="Logs" note="What your apps wrote, the newest first." />
      <div>
        <p className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {PARTS.map(({ label, color }) => (
            <Key key={label} color={color}>
              {label}
            </Key>
          ))}
          <span className="pointer-coarse:hidden">Click a bar to see only the logs of that time.</span>
        </p>
        <CountChart
          {...volume.data}
          label="Logs over time"
          noun="log"
          parts={PARTS}
          selected={selected}
          onSelect={update}
          height={170}
        />
      </div>
      <div className="mt-8 mb-4 flex flex-wrap items-center gap-2">
        <SearchInput
          label="Search logs"
          placeholder="Text, value or trace ID"
          className="w-full sm:w-72"
          value={q ?? ''}
          onChange={(next) => update({ q: next || undefined })}
        />
        <Segmented
          label="Level"
          className="max-sm:w-full max-sm:[&_button]:px-1.5!"
          value={level ?? 'all'}
          onChange={(next) => update({ level: next === 'all' ? undefined : next })}
          options={LEVELS}
        />
      </div>
      <div className="mb-2 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
        <p aria-live="polite" className="font-medium tabular-nums">
          {count(data.total, 'log')}
        </p>
        {selected && (
          <Button
            variant="secondary"
            size="sm"
            className="tabular-nums"
            onClick={() => update({ from: undefined, to: undefined })}
          >
            {span(selected.from, selected.to)}
            <CloseIcon />
            <span className="sr-only">Clear the selected time</span>
          </Button>
        )}
      </div>
      {data.total > 0 ? (
        <Stale active={isPlaceholderData}>
          <Pagination {...data} shown={data.items.length} onChange={(page) => update({ from, to, page })}>
            <LogList
              logs={data.items}
              label="Logs"
              when={when}
              hideService={!inSeveral && (services.length === 1 || scope.service !== 'all')}
              showEnvironment={inSeveral}
              actions={(log) => <Links {...log} />}
            />
          </Pagination>
        </Stale>
      ) : q || level || selected ? (
        <EmptyState
          picture={NoMatchIcon}
          title="No logs match these filters"
          action={
            <Button variant="outline" onClick={() => update(clear)}>
              Clear filters
            </Button>
          }
        >
          Try a longer time range or clear the filters.
        </EmptyState>
      ) : (
        <EmptyState
          picture={LogsIcon}
          title="No logs in this period"
          action={canEdit && <TextLink to="/settings/connect">See how to connect an app</TextLink>}
        >
          Try a longer time range. Apps send their logs with version 0.5.0 of the SDK or a newer one.
        </EmptyState>
      )}
      <PausedNote />
    </RequestsInPanel>
  )
}
