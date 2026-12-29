import { createFileRoute } from '@tanstack/react-router'
import { cases } from '../server/cases'
import { getOrder, payOrder } from '../server/orders'

/** The address of each server function, which has a hash in it */
export const Route = createFileRoute('/api/functions')({
  server: {
    handlers: {
      GET: () =>
        Response.json(
          Object.fromEntries(
            Object.entries({ getOrder, payOrder, ...cases }).map(([name, { url }]) => [name, url]),
          ),
        ),
    },
  },
})
