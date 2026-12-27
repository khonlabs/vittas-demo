import type { Delivery } from '@vitthas/contracts'
import type { schema } from '@vitthas/postgres'
import { type NamedDestination, nameOf } from './destinations'

type Saved = Pick<
  typeof schema.delivery.$inferSelect,
  'status' | 'sentAt' | 'nextAttemptAt' | 'lastError' | 'destinationId'
> & { destination: NamedDestination; user: { email: string } | null }

/** What a query of a notice has to load for `toDelivery`. */
export const WITH_DELIVERIES = {
  deliveries: {
    with: {
      destination: { with: { organization: { columns: { name: true } } } },
      user: { columns: { email: true } },
    },
  },
} as const

/** Who a problem is about. When a message goes to everyone, it usually only fails for some of them. */
const reachOf = ([first, ...others]: Saved[]) =>
  first!.user
    ? others.length > 0
      ? `${others.length + 1} people`
      : first!.user.email
    : nameOf(first!.destination)

/** How one message went, over every place and person it goes to. */
export function toDelivery(deliveries: Saved[]): Delivery {
  const failing = deliveries.filter(({ lastError }) => lastError !== null)
  const sentAt = deliveries.flatMap((delivery) => delivery.sentAt?.getTime() ?? [])
  return {
    sentAt: sentAt.length > 0 ? Math.max(...sentAt) : null,
    // A mail server that is down fails for everyone with the same reason, which is one problem and not many
    problems: [
      ...Map.groupBy(failing, ({ destinationId, lastError }) => `${destinationId} ${lastError}`).values(),
    ].map((alike) => {
      const waiting = alike.flatMap(({ status, nextAttemptAt }) =>
        status === 'pending' ? nextAttemptAt.getTime() : [],
      )
      return {
        to: reachOf(alike),
        error: alike[0]!.lastError!,
        nextAttemptAt: waiting.length > 0 ? Math.min(...waiting) : null,
      }
    }),
  }
}
