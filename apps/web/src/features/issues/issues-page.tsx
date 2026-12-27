import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import {
  type Issue,
  type IssueKind,
  IssueKindSchema,
  type IssueStatus,
  IssueStatusSchema,
} from '@vittas/contracts'
import { cn } from 'cn'
import { IssueGroups } from '~/components/issue-list'
import { PageHeader } from '~/components/page'
import { SearchInput } from '~/components/search-input'
import { Segmented } from '~/components/segmented'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { NoMatchIcon } from '~/icons'
import { count } from '~/lib/format'
import { KINDS } from '~/lib/issue-kinds'
import { STATUS_ICON, STATUS_LABEL } from '~/lib/issue-status'
import { heldWhile, queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import type { IssuesSearch } from '~/lib/search'
import { IssuesInPanel } from './issues-in-panel'

const pageRoute = getRouteApi('/_app/issues/')

const EMPTY: Record<IssueStatus, { title: string; note?: string }> = {
  open: {
    title: 'No open issues',
    note: 'Vittas checks every minute. New errors, slower requests and repeated queries show up here.',
  },
  resolved: { title: 'No resolved issues yet' },
  ignored: { title: 'No ignored issues' },
}

const matches = ({ kind, q = '' }: IssuesSearch) => {
  const text = q.trim().toLowerCase()
  return (issue: Issue) =>
    (!kind || issue.kind === kind) &&
    // The message of an error is in its evidence
    `${issue.title} ${issue.service} ${JSON.stringify(issue.evidence)}`.toLowerCase().includes(text)
}

/** Everything Vittas found on its own, the newest cause first. */
export function IssuesPage() {
  const { project, service } = useScope()
  const search = pageRoute.useSearch()
  const navigate = pageRoute.useNavigate()
  const { data, isPlaceholderData } = useQuery({
    ...queries.issues(project, service),
    ...heldWhile(search.open),
  })
  if (!data) return <PageSkeleton />

  const { status = 'open', kind, q } = search
  const update = (patch: IssuesSearch) =>
    navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true, resetScroll: false })
  const open = data.filter((issue) => issue.status === 'open')
  const fromDeploy = open.filter((issue) => issue.suspectDeploy).length
  const found = Object.groupBy(data.filter(matches(search)), (issue) => issue.status)
  const shown = found[status] ?? []
  const filtered = kind !== undefined || Boolean(q?.trim())
  return (
    <IssuesInPanel>
      <PageHeader
        title={open.length ? count(open.length, 'open issue') : EMPTY.open.title}
        note={fromDeploy > 0 && `${fromDeploy} of them started after a deploy.`}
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
        label="Status"
        look="tabs"
        value={status}
        onChange={(next) => update({ status: next === 'open' ? undefined : next })}
        options={IssueStatusSchema.options.map((value) => ({
          value,
          label: (
            <>
              {STATUS_LABEL[value]}{' '}
              <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                {found[value]?.length ?? 0}
              </span>
            </>
          ),
        }))}
      />
      <Stale active={isPlaceholderData} className={cn('mt-6', search.open && 'beside-panel')}>
        {shown.length > 0 ? (
          <>
            <h2 className="sr-only">{STATUS_LABEL[status]} issues</h2>
            <IssueGroups issues={shown} />
          </>
        ) : filtered ? (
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
          <EmptyState picture={status === 'open' ? 'ok' : STATUS_ICON[status]} title={EMPTY[status].title}>
            {EMPTY[status].note}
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
