import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect } from 'react'
import { RouteName } from '~/components/badges'
import { RepairAdvice } from '~/components/repair-advice'
import { Scene } from '~/components/scene'
import { buttonVariants } from '~/components/ui/button'
import { ArrowRightIcon } from '~/icons'
import { queries } from '~/lib/queries'

const POLL_MS = 2_000

/** Waits for the first trace and shows it right away, with nothing to click or reload. */
export function FirstTrace({ project }: { project: string }) {
  const queryClient = useQueryClient()
  const { data, isError } = useQuery({
    ...queries.activity(project),
    refetchInterval: (query) => (query.state.data?.firstTrace ? false : POLL_MS),
    throwOnError: false,
  })
  const { data: status } = useQuery({ ...queries.status(), throwOnError: false })
  const trace = data?.firstTrace
  // Every page read that there is nothing, and the project had no service yet. Also reads what is not open, so nobody sees that again.
  useEffect(() => {
    if (trace) void queryClient.invalidateQueries({ refetchType: 'all' })
  }, [trace, queryClient])

  return (
    <div role="status" className="border p-5">
      {trace ? (
        <div className="flex animate-in flex-wrap items-center justify-between gap-4 fade-in slide-in-from-bottom-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-4">
            <Scene name="ok" className="h-24 w-42" />
            <div className="min-w-0">
              <p className="font-semibold">Your first trace is here</p>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 text-muted-foreground">
                <RouteName method={trace.method} path={trace.path} /> from {trace.service}
              </p>
            </div>
          </div>
          <Link
            to="/traces/$traceId"
            params={{ traceId: trace.id }}
            search={{ project }}
            className={buttonVariants({ size: 'lg', className: 'px-4' })}
          >
            Open this trace <ArrowRightIcon />
          </Link>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
          <Scene name="waiting" className="h-16 w-42" />
          <p className="min-w-0 flex-1 basis-56">
            {isError ? (
              "Can't reach the server. Trying again."
            ) : status?.isDiskFull ? (
              <>
                The disk of Vittas is full, so no trace can arrive, whatever your app does.{' '}
                <RepairAdvice broken="disk" />
              </>
            ) : (
              'Waiting for the first trace. This page updates on its own.'
            )}
          </p>
        </div>
      )}
    </div>
  )
}
