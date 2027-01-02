import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import {
  type IssueKind,
  IssueKindSchema,
  type IssuesPage as IssuesPageData,
  type IssueView,
  IssueViewSchema,
} from '@vittas/contracts'
import { cn } from 'cn'
import { IssueGroups } from '~/components/issue-list'
import { PageHeader } from '~/components/page'
import { Pagination } from '~/components/pagination'
import { SearchInput } from '~/components/search-input'
import { Segmented } from '~/components/segmented'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { type Icon, IgnoreIcon, NoMatchIcon, OkIcon } from '~/icons'
import { count, int } from '~/lib/format'
import { KINDS } from '~/lib/issue-kinds'
import { totalOf } from '~/lib/issue-lists'
import { heldWhile, queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import type { IssuesSearch } from '~/lib/search'
import { IssuesInPanel } from './issues-in-panel'

const pageRoute = getRouteApi('/_app/issues/')

type List = { label: string; empty: { title: string; note?: string; picture: Icon | 'ok' }; note?: string }

/** The tabs, and what each says when it has nothing to show. */
const LISTS: Record<IssueView, List> = {
  open: {
    label: 'Open',
    empty: {
      title: 'No open issues',
      note: 'Vittas checks every minute. New errors, slower requests and repeated queries show up here.',
      picture: 'ok',
    },
  },
  background: {
    label: 'Background',
    empty: {
      title: 'No errors in the background',
      note: 'Errors that a library runs into by itself wait here, such as a connection that it opens again.',
      picture: 'ok',
    },
    note: 'Libraries ran into these by themselves, outside of any request. They don’t count as open issues, and no alert tells about them.',
  },
  resolved: { label: 'Resolved', empty: { title: 'No resolved issues yet', picture: OkIcon } },
  ignored: { label: 'Ignored', empty: { title: 'No ignored issues', picture: IgnoreIcon } },
}

/** What to know about the open ones before reading them one by one */
function summaryOf({ open }: IssuesPageData) {
  const { count: total, fromDeploy, handled } = totalOf(open)
  const parts = [
    fromDeploy > 0 && `${fromDeploy} of them started with a deploy.`,
    handled > 0 &&
      (handled === total ? 'The app handled all of them.' : `The app handled ${handled} of them.`),
  ]
  return parts.filter(Boolean).join(' ')
}

/** Everything Vittas found on its own, the newest cause first. */
export function IssuesPage() {
  const scope = useScope()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery({
    ...queries.issues(scope, search),
    ...heldWhile(search.open),
  })
  if (!data) return <PageSkeleton />

  const { view = 'open', kind, q } = search
  const { label, empty, note } = LISTS[view]
  // Changing a filter always starts at the first page
  const update = (patch: IssuesSearch) =>
    navigate({
      search: (prev) => ({ ...prev, page: undefined, ...patch }),
      replace: true,
      resetScroll: false,
    })
  const { count: total } = totalOf(data.open)
  return (
    <IssuesInPanel>
      <PageHeader
        title={total ? count(total, 'open issue') : LISTS.open.empty.title}
        note={summaryOf(data)}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchInput
          label="Search issues"
          placeholder="Title, message or service"
          className="w-full sm:w-72"
          value={q ?? ''}
          onChange={(next) => update({ q: next || undefined })}
        />
        <KindSelect value={kind} onChange={(next) => update({ kind: next })} />
      </div>
      <Segmented
        label="List"
        look="tabs"
        value={view}
        onChange={(next) => update({ view: next === 'open' ? undefined : next })}
        options={IssueViewSchema.options.map((value) => ({
          value,
          label: (
            <>
              {LISTS[value].label}{' '}
              <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                {int(data.counts[value])}
              </span>
            </>
          ),
        }))}
      />
      <Stale active={isPlaceholderData} className={cn('mt-6', search.open && 'beside-panel')}>
        {data.counts[data.view] > 0 ? (
          <>
            <h2 className="sr-only">{label} issues</h2>
            {note && <p className="mb-4 max-w-[80ch] text-pretty text-muted-foreground">{note}</p>}
            <IssueGroups issues={data.items} />
            <Pagination
              total={data.counts[data.view]}
              start={(data.page - 1) * data.pageSize}
              shown={data.items.length}
              previous={data.page > 1 ? data.page - 1 : null}
              next={data.page * data.pageSize < data.counts[data.view] ? data.page + 1 : null}
              onChange={(page) => update({ page })}
            />
          </>
        ) : kind || q ? (
          <EmptyState
            picture={NoMatchIcon}
            title="No issues match"
            action={
              <Button variant="outline" onClick={() => update({ kind: undefined, q: undefined })}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState picture={empty.picture} title={empty.title}>
            {empty.note}
          </EmptyState>
        )}
      </Stale>
    </IssuesInPanel>
  )
}

type KindSelectProps = { value?: IssueKind; onChange: (kind: IssueKind | undefined) => void }

const KindSelect = ({ value, onChange }: KindSelectProps) => (
  <Select value={value ?? null} onValueChange={(next) => onChange(next ?? undefined)}>
    <SelectTrigger aria-label="Kind" className="h-8!">
      <SelectValue>{value ? KINDS[value].label : 'All kinds'}</SelectValue>
    </SelectTrigger>
    <SelectContent align="start" alignItemWithTrigger={false}>
      <SelectItem value={null} className="h-9">
        All kinds
      </SelectItem>
      {IssueKindSchema.options.map((kind) => {
        const { label, Icon } = KINDS[kind]
        return (
          <SelectItem key={kind} value={kind} className="h-9">
            <Icon className="text-muted-foreground" /> {label}
          </SelectItem>
        )
      })}
    </SelectContent>
  </Select>
)
