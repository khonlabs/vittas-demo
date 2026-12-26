import type { Delivery } from '@vitthas/contracts'
import { cn } from 'cn'
import { dateTime, time } from '~/lib/format'

type DeliveryNoteProps = { delivery: Delivery; what: string }

/** Says when a message didn't arrive. Otherwise the team would think all is well. `what` names it, such as "alert". */
export function DeliveryNote({
  delivery: { status, sentAt, nextAttemptAt, error },
  what,
}: DeliveryNoteProps) {
  if (sentAt)
    return (
      <p className="mt-1 text-xs text-muted-foreground tabular-nums">
        Last {what} sent on {dateTime(sentAt)}
      </p>
    )
  if (!error) return null
  return (
    <p
      className={cn(
        'mt-2 px-3 py-2 text-xs tabular-nums',
        status === 'failed' ? 'bg-critical-soft text-critical-ink' : 'bg-warn-soft text-warn-ink',
      )}
    >
      The {what} could not be sent. {error}{' '}
      {nextAttemptAt ? `Trying again at ${time(nextAttemptAt)}.` : 'No more tries left.'}
    </p>
  )
}
