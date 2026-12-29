import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start'
import { session } from './server/session'

/** Has no name, and rejects a request before the app has a router for it */
const maintenance = createMiddleware().server(async ({ next, request }) => {
  if (request.headers.has('x-closed')) return new Response('Closed', { status: 503 })
  return next()
})

const timing = createMiddleware({ type: 'function' }).server(async function measure({ next }) {
  return next()
})

export const startInstance = createStart(() => ({
  requestMiddleware: [
    createCsrfMiddleware({ filter: ({ handlerType }) => handlerType === 'serverFn' }),
    maintenance,
    session,
  ],
  functionMiddleware: [timing],
}))
