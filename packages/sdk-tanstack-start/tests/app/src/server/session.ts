import { createMiddleware } from '@tanstack/react-start'
import { pause } from './pause'

/** Knows who the caller is and waits a moment after the answer */
export const session = createMiddleware().server(async function readSession({ next, request }) {
  const user = request.headers.get('authorization') === 'Bearer ok' ? 'mali' : undefined
  const result = await next({ context: { user } })
  await pause(2)
  return result
})
