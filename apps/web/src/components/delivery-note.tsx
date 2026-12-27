import type { Delivery } from '@vitthas/contracts'
import { cn } from 'cn'
import { dateTime, time } from '~/lib/format'

type DeliveryNoteProps = { delivery: Delivery; what: string }

/** Says when a message arrived, and where it didn't. Otherwise the team would think all is well. `what` names it, such as "alert". */
export const DeliveryNote = ({ delivery: { sentAt, problems }, what }: DeliveryNoteProps) => (
  <>
    {sentAt && (
      <p className="mt-1 text-xs text-muted-foreground tabular-nums">
        Last {what} sent on {dateTime(sentAt)}
      </p>
    )}
    {problems.map(({ to, error, nextAttemptAt }) => (
      <p
        key={`${to} ${error}`}
        className={cn(
          'mt-2 px-3 py-2 text-xs break-words tabular-nums',
          nextAttemptAt ? 'bg-warn-soft text-warn-ink' : 'bg-critical-soft text-critical-ink',
        )}
      >
        The {what} did not reach {to}. {error}
        {error.endsWith('.') ? '' : '.'}{' '}
        {nextAttemptAt ? `Trying again at ${time(nextAttemptAt)}.` : 'No more tries left.'}
      </p>
    ))}
  </>
)
