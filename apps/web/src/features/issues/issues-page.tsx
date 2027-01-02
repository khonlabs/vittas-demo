import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { type IssueKind, IssueKindSchema, type IssueView, IssueViewSchema } from '@vittas/contracts'
import { cn } from 'cn'
import { IssueGroups } from '~/components/issue-list'
import { PageHeader, TextLink } from '~/components/page'
import { Pagination } from '~/components/pagination'
import { SearchInput } from '~/components/search-input'
import { Segmented } from '~/components/segmented'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { useIsLate } from '~/hooks/use-is-late'
import { type Icon, IgnoreIcon, NoMatchIcon, OkIcon } from '~/icons'
import { count, int } from '~/lib/format'
import { KINDS } from '~/lib/issue-kinds'
import { summaryOf, totalOf } from '~/lib/issue-lists'
import { heldWhile, queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import type { IssuesSearch } from '~/lib/search'
import { isWrong, titleOf } from '~/lib/situation'
import { IssuesInPanel } from './issues-in-panel'

const pageRoute = getRouteApi('/_app/issues/')

type Empty = { title: string; note?: string; picture: Icon | 'ok' }
type List = { label: string; empty: Empty; note?: string }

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

/** Everything Vittas found on its own, the newest cause first. */
export function IssuesPage() {
  const scope = useScope()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery({
    ...queries.issues(scope, search),
    ...heldWhile(search.open),
  })
  const isLate = useIsLate('group-errors', 'detect-issues')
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
  const noneOpen = isLate ? 'No open issues when Vittas last looked' : LISTS.open.empty.title
  return (
    <IssuesInPanel>
      <PageHeader title={total ? count(total, 'open issue') : noneOpen} note={summaryOf(data.open)} />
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
        {data.total > 0 ? (
          <>
            <h2 className="sr-only">{label} issues</h2>
            {note && <p className="mb-4 max-w-[80ch] text-pretty text-muted-foreground">{note}</p>}
            <Pagination
              total={data.total}
              start={data.start}
              shown={data.items.length}
              previous={data.previous}
              next={data.next}
              onChange={(page) => update({ page })}
            >
              <IssueGroups issues={data.items} />
            </Pagination>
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
        ) : view === 'open' ? (
          <NothingOpen title={noneOpen} isLate={isLate} />
        ) : (
          <EmptyState picture={empty.picture} title={empty.title}>
            {empty.note}
          </EmptyState>
        )}
      </Stale>
    </IssuesInPanel>
  )
}

type NothingOpenProps = { title: string; isLate: boolean }

/** An empty list is only good news while Vittas looks, and while nothing else says that the app is in trouble. */
function NothingOpen({ title, isLate }: NothingOpenProps) {
  const { data: situation } = useQuery({ ...queries.situation(useScope()), throwOnError: false })
  const { note, picture } = LISTS.open.empty
  if (situation && isWrong(situation))
    return (
      <EmptyState picture={NoMatchIcon} title={title} action={<TextLink to="/">See the overview</TextLink>}>
        Still, something is wrong: {titleOf(situation)}.
      </EmptyState>
    )
  if (isLate)
    return (
      <EmptyState picture={NoMatchIcon} title={title}>
        New ones show up here once Vittas checks again.
      </EmptyState>
    )
  return (
    <EmptyState picture={picture} title={title}>
      {note}
    </EmptyState>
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
