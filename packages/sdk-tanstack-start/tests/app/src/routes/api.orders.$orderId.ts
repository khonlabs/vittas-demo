import { createFileRoute } from '@tanstack/react-router'
import { createMiddleware } from '@tanstack/react-start'
import { orders } from '../server/orders'
import { session } from '../server/session'

const guard = createMiddleware()
  .middleware([session])
  .server(async function requireUser({ next, context }) {
    return context.user ? next() : new Response('Sign in first', { status: 401 })
  })

export const Route = createFileRoute('/api/orders/$orderId')({
  server: {
    middleware: [guard],
    handlers: {
      GET: async ({ params }) => Response.json(await orders.find(Number(params.orderId))),
      POST: async ({ request }) => Response.json(await request.json()),
      DELETE: () => {
        throw new Error('Nothing can be deleted')
      },
    },
  },
})
