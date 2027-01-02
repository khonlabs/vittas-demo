import type { Overview } from '@vittas/contracts'
import { TextLink } from '~/components/page'
import { count, int } from '~/lib/format'
import { JOB } from '~/lib/work'

type LeftOutNoteProps = Pick<Overview, 'healthChecks'> & {
  /** Background jobs, where the page doesn't show them. */
  jobs?: number
}

/** What is left out has to be mentioned, or people would trust a total that hides something. */
export function LeftOutNote({ healthChecks, jobs = 0 }: LeftOutNoteProps) {
  if (healthChecks.count === 0 && jobs === 0) return null
  return (
    <p className="mt-3 text-xs text-muted-foreground tabular-nums">
      Leaves out{' '}
      {jobs > 0 && (
        <TextLink to="/requests" search={{ method: JOB }}>
          {count(jobs, 'background job')}
        </TextLink>
      )}
      {jobs > 0 && healthChecks.count > 0 && ' and '}
      {healthChecks.count > 0 && (
        <TextLink to="/requests" search={{ list: 'healthChecks' }}>
          {count(healthChecks.count, 'health check')}
        </TextLink>
      )}
      {healthChecks.failures > 0 && (
        <>
          ,{' '}
          <span className="font-medium text-critical-ink">{int(healthChecks.failures)} of which failed</span>
        </>
      )}
    </p>
  )
}
