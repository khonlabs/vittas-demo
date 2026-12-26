import type { Occurrences } from '@vitthas/contracts'
import { ErrorIcon } from '~/icons'
import { int } from '~/lib/format'

/** An error that nothing catches is worse than a failed request, because it stops the work of everyone */
export function Uncaught({ occurrences: { count, uncaught } }: { occurrences: Occurrences }) {
  if (uncaught === 0) return null
  return (
    <p className="mb-8 flex items-start gap-3 bg-critical-soft px-4 py-3 text-critical-ink">
      <ErrorIcon className="mt-0.5" />
      <span>
        Nothing in the app caught this error
        {uncaught < count && ` ${int(uncaught)} of the ${int(count)} times in the last 24 hours`}. That
        normally stops the process.
      </span>
    </p>
  )
}
