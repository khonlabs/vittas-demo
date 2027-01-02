import type { Delivery } from '@vittas/contracts'
import { cn } from 'cn'
import { dateTime, time } from '~/lib/format'

/** `what` names the message, such as "alert" */
type DeliveryNoteProps = { delivery: Delivery; what: string }

/** Says when a message arrived, and where it didn't. Otherwise the team would think all is well. */
export const DeliveryNote = ({ delivery, what }: DeliveryNoteProps) => (
  <>
    {delivery.sentAt && (
      <p className="mt-1 text-xs text-muted-foreground tabular-nums">
        Last {what} sent on {dateTime(delivery.sentAt)}
      </p>
    )}
    <DeliveryProblems delivery={delivery} what={what} />
  </>
)

/** Where a message didn't arrive and why, for the person who can fix it */
export const DeliveryProblems = ({ delivery, what }: DeliveryNoteProps) =>
  delivery.problems.map(({ to, error, nextAttemptAt }) => (
    <p
      key={`${to} ${error}`}
      className={cn(
        'mt-2 px-3 py-2 text-xs break-words tabular-nums',
        nextAttemptAt ? 'bg-warn-soft text-warn-ink' : 'bg-critical-soft text-critical-ink',
      )}
    >
      The {what} did not reach {to}. {error}
      {error.endsWith('.') ? '' : '.'}{' '}
      {nextAttemptAt ? `Trying again at ${time(nextAttemptAt)}.` : 'Vittas no longer tries to send it.'}
    </p>
  ))
