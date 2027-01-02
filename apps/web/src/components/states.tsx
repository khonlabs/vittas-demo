import { useQueryClient, useQueryErrorResetBoundary, type UseQueryResult } from '@tanstack/react-query'
import { type ErrorComponentProps, isNotFound, useRouter } from '@tanstack/react-router'
import { cn } from 'cn'
import { type ReactNode, useEffect, useEffectEvent } from 'react'
import type { SceneName } from '~/animations/player'
import { TextLink } from '~/components/page'
import { Scene } from '~/components/scene'
import { Button } from '~/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '~/components/ui/empty'
import { Skeleton } from '~/components/ui/skeleton'
import { type Icon, LockIcon } from '~/icons'
import { ApiError, isForbidden, isTemporary } from '~/lib/api-error'
import { setPageStatus } from '~/lib/page-status'
import { readMissing, RECOVERY_MS } from '~/lib/query-client'

type EmptyStateProps = {
  /** An icon of the thing that is missing, or a scene for the few moments that deserve one. */
  picture: Icon | SceneName
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
}

export function EmptyState({ picture: Picture, title, children, action }: EmptyStateProps) {
  return (
    <Empty className="py-14">
      <EmptyHeader>
        <EmptyMedia className="relative isolate h-28 w-56">
          <span
            aria-hidden
            className="absolute inset-0 -z-10 dot-grid mask-radial-from-20% mask-radial-farthest-side"
          />
          {typeof Picture === 'string' ? (
            <Scene name={Picture} className="h-24 w-42" />
          ) : (
            <span className="grid size-14 place-items-center border border-input bg-card">
              <Picture className="size-7" />
            </span>
          )}
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {children && <EmptyDescription>{children}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  )
}

const MISTYPED = 'The link may be mistyped, or the data may have been deleted.'

type MissingPageProps = { title: string; action: ReactNode; children: string }

function MissingPage({ title, action, children }: MissingPageProps) {
  useEffect(() => {
    document.title = `${title} | Vittas`
  }, [title])
  return (
    <EmptyState picture="lost" title={<h1>{title}</h1>} action={action}>
      {children}
    </EmptyState>
  )
}

/** Pages in the menu replace only the content, so the user can still go elsewhere */
export const NotFound = () => (
  <MissingPage title="We can't find that page" action={<TextLink to="/">Back to overview</TextLink>}>
    {MISTYPED}
  </MissingPage>
)

export const ProjectNotFound = () => (
  <MissingPage
    title="We can't find this project"
    action={
      <TextLink to="/projects" search={{ project: undefined, service: undefined }}>
        See all projects
      </TextLink>
    }
  >
    The link may be mistyped, someone may have deleted the project, or you may not be in its organization.
  </MissingPage>
)

/** The page failed to load. It comes back by itself, and the menu is still there, so the user can also go elsewhere. */
export function PageError({ error }: ErrorComponentProps) {
  const router = useRouter()
  const client = useQueryClient()
  const { reset } = useQueryErrorResetBoundary()
  const retry = () => {
    reset()
    void router.invalidate()
  }
  // A mistake in the page itself would only happen again
  const willTry = error instanceof ApiError && isTemporary(error)
  const retryWhenBack = useEffectEvent(async () => {
    if (await readMissing(client)) retry()
  })
  useEffect(() => {
    if (!willTry) return
    const timer = setInterval(() => void retryWhenBack(), RECOVERY_MS)
    return () => clearInterval(timer)
  }, [willTry])
  if (isForbidden(error)) {
    setPageStatus(error.status)
    return (
      <EmptyState picture={LockIcon} title={<h1>You don't have access to this page</h1>}>
        {error.message}
      </EmptyState>
    )
  }
  return (
    <EmptyState
      picture="unplugged"
      title={<h1>We can't show this page</h1>}
      action={
        <Button size="lg" onClick={retry}>
          Try again
        </Button>
      }
    >
      {error instanceof ApiError ? error.message : 'Something went wrong on this page.'}
      {willTry && ' The page opens by itself as soon as it can.'}
    </EmptyState>
  )
}

/** One part of the page failed to load. The rest still works. */
export function SectionError({ query }: { query: Pick<UseQueryResult, 'error' | 'refetch' | 'isFetching'> }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border border-dashed p-5">
      <p>{query.error?.message}</p>
      <Button variant="outline" onClick={() => query.refetch()} disabled={query.isFetching}>
        Try again
      </Button>
    </div>
  )
}

type LoadedProps<T> = {
  query: Pick<UseQueryResult<T>, 'data' | 'error' | 'refetch' | 'isFetching'>
  children: (data: T) => ReactNode
}

/**
 * A part that waits for its own data, and keeps it when reading it again fails.
 * Its query needs `throwOnError: false`, so the page around it stays when the first read fails.
 */
export function Loaded<T>({ query, children }: LoadedProps<T>) {
  if (query.data !== undefined) return children(query.data)
  if (isNotFound(query.error))
    return (
      <EmptyState picture="lost" title="We can't find this">
        {MISTYPED}
      </EmptyState>
    )
  return query.error ? <SectionError query={query} /> : <PageSkeleton />
}

/** Page outline while waiting for data. Appears after a short delay so fast data does not flicker. */
export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="animate-in space-y-6 fade-in delay-150 fill-mode-both">
      <div className="space-y-2">
        <Skeleton className="h-8 w-80 max-w-full" />
        <Skeleton className="h-5 w-120 max-w-full" />
      </div>
      <div className="grid *:col-start-1 *:row-start-1">
        <Skeleton className="h-72 w-full" />
        {/* The outline alone looks like an empty page after a while. A server that can't answer takes a few seconds to say so. */}
        <p className="animate-in place-self-center px-4 text-center fade-in delay-1000 fill-mode-both">
          Still loading. This takes longer than usual.
        </p>
      </div>
      <div className="space-y-3">
        {[92, 78, 85, 64, 73].map((w) => (
          <Skeleton key={w} className="h-5" style={{ width: `${w}%` }} />
        ))}
      </div>
    </div>
  )
}

/** Fades while new data loads, but the current data stays readable */
export function Stale({
  active,
  className,
  children,
}: {
  active: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <div
      aria-busy={active}
      className={cn('transition-opacity duration-200', active && 'opacity-60', className)}
    >
      {children}
    </div>
  )
}
