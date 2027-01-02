import { useQuery } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { type JobName, JobNameSchema, type LateJob } from '@vittas/contracts'
import { Notice } from '~/components/notice'
import { RepairAdvice } from '~/components/repair-advice'
import { useBehindSince } from '~/hooks/use-behind-since'
import { dateTime } from '~/lib/format'
import { queries } from '~/lib/queries'

const LISTED = new Intl.ListFormat('en', { type: 'conjunction' })

/** What Vittas is behind with while a job is late */
const WORK: Record<JobName, string> = {
  'group-errors': 'errors',
  'detect-issues': 'issues',
  'detect-deployments': 'deploys',
  'check-uptime': 'uptime',
  'evaluate-alerts': 'alerts',
  'tell-new-issues': 'telling about new issues',
  'deliver-notifications': 'sending messages',
  'watch-usage-limits': 'the monthly limit',
  'explain-issues': 'AI explanations',
  'answer-questions': 'answers of the AI',
  'prepare-samples': 'sample data',
  'delete-old-telemetry': 'deleting old data',
  'remove-deleted-telemetry': 'deleting the data of deleted projects',
  'forget-unused-assistants': 'unused assistants',
  'forget-expired-shares': 'expired links',
}

/** Says on every page when Vittas does not work or can't be reached. A page that stays quiet would look like good news. */
export function StatusBanner() {
  const { data } = useQuery(queries.status())
  // That page says more about it
  const isStorage = useLocation({ select: ({ pathname }) => pathname === '/server/storage' })
  const isDiskFull = data?.isDiskFull && !isStorage
  const late = data?.late ?? []
  const behindSince = useBehindSince()
  if (!isDiskFull && late.length === 0 && behindSince === null) return null
  return (
    <div className="mb-8 space-y-2" role="status">
      {behindSince !== null && (
        <Notice tone="critical">
          <p className="max-w-[80ch]">
            <strong className="font-medium">New data fails to load.</strong> This page shows what Vittas knew
            on {dateTime(behindSince)}. It tries again by itself.
          </p>
        </Notice>
      )}
      {isDiskFull && (
        <Notice tone="critical">
          <p className="max-w-[80ch]">
            <strong className="font-medium">The disk is full, so nothing new is stored.</strong>{' '}
            <RepairAdvice broken="disk" />
          </p>
        </Notice>
      )}
      {late.length > 0 && (
        <Notice tone="critical">
          <p className="max-w-[80ch]">
            <Behind late={late} /> <RepairAdvice broken="worker" />
          </p>
        </Notice>
      )}
    </div>
  )
}

function Behind({ late }: { late: LateJob[] }) {
  const isAll = late.length === JobNameSchema.options.length
  // The jobs run at different times. The last one that ended well is when the worker was last there.
  const since = (isAll ? Math.max : Math.min)(...late.map(({ since }) => since ?? 0))
  const error = late.find((job) => job.error)?.error
  return (
    <>
      <strong className="font-medium">
        {isAll ? 'Nothing' : 'Not everything'} has been checked{' '}
        {since === 0 ? 'yet' : `since ${dateTime(since)}`}.
      </strong>{' '}
      {isAll
        ? "Vittas doesn't notice new errors, issues, deploys or downtime now, and sends no alerts."
        : `Vittas is behind with ${LISTED.format(late.map(({ job }) => WORK[job]))}.`}
      {error && ` The last problem was: ${error.replace(/\.$/, '')}.`}
    </>
  )
}
